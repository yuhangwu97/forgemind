//! Bounded fan-out of read-only HTTP operations. All calls stay in the
//! request's task. No background job survives a cancelled request.
use super::{Active, Event, Flow, Frame, Run, elapsed};
use crate::{
    App,
    graph::{self, Action, ReadStep},
    tools,
};
use anyhow::{Result, anyhow, ensure};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    time::{Duration, Instant},
};
use tokio::time::{sleep, timeout};

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReadPolicy {
    pub parallelism: usize,
    pub timeout_seconds: u64,
    pub retries: u8,
}

impl ReadPolicy {
    pub(super) fn validate(self) -> Result<()> {
        ensure!(
            (1..=4).contains(&self.parallelism),
            "每组只能同时查询 1 至 4 项"
        );
        ensure!(
            (1..=20).contains(&self.timeout_seconds),
            "单次查询等待时间应为 1 至 20 秒"
        );
        ensure!(self.retries <= 2, "临时故障最多重试 2 次");
        Ok(())
    }
    pub(crate) fn eligible(tool: &tools::Tool) -> bool {
        tool.method == "GET"
            && tool.mcp_tool.is_empty()
            && !crate::dsh::matches(tool)
            && !crate::practice::is_demo(tool)
    }
}

impl Flow {
    /// Compiler previews use the same dependency checks as the execution
    /// path. The compiler only enables this for ordinary HTTP registrations.
    pub(crate) fn read_groups(&self) -> Vec<Vec<String>> {
        let (Some(graph), Some(policy)) = (&self.graph, self.read_policy) else {
            return vec![];
        };
        let mut seen = HashSet::new();
        let mut groups = vec![];
        for node in &graph.nodes {
            if seen.contains(node.id.as_str()) {
                continue;
            }
            let batch = graph.read_batch(&node.id, policy.parallelism);
            if batch.len() > 1 {
                seen.extend(batch.iter().map(|r| r.query.id.as_str()));
                groups.push(batch.iter().map(|r| r.query.id.clone()).collect());
            }
        }
        groups
    }
}

struct Call<'a> {
    step: ReadStep<'a>,
    id: String,
    revision: Option<u64>,
    name: String,
    input: String,
    argument_event: Option<Event>,
}

struct Outcome {
    result: Result<String>,
    retries: u8,
    ms: u64,
}

impl Call<'_> {
    async fn read(&self, app: &App, policy: ReadPolicy) -> Outcome {
        let start = Instant::now();
        let mut retries = 0;
        let result = loop {
            let request = super::invoke_read(app, &self.id, &self.input, self.revision);
            let wait = Duration::from_secs(policy.timeout_seconds);
            let (err, retryable) = match timeout(wait, request).await {
                Ok(Ok(text)) => break Ok(text),
                Ok(Err(err)) => {
                    let retryable = tools::retryable_read(&err);
                    (err, retryable)
                }
                Err(_) => (anyhow!("查询等待超过 {} 秒", policy.timeout_seconds), true),
            };
            if !retryable || retries >= policy.retries {
                break Err(err);
            }
            retries += 1;
            sleep(Duration::from_millis(300 * u64::from(retries))).await;
        };
        Outcome {
            result,
            retries,
            ms: elapsed(start),
        }
    }
}

impl Run {
    pub(super) async fn run_reads<'a>(
        &mut self,
        app: &App,
        batch: Vec<ReadStep<'a>>,
        policy: ReadPolicy,
        frame: &mut Frame,
        active: &mut Active,
        grants: Option<&super::Grants>,
    ) -> Result<Option<&'a str>> {
        // Project each independent argument from the original input. Never
        // send the complete form to an operation expecting one of its fields.
        let mut calls = Vec::new();
        for step in batch {
            let Action::Tool { tool_id, .. } = &step.query.action else {
                anyhow::bail!("查询节点类型已更改")
            };
            *active = Active::new("tool", Some(&step.query.id));
            let id = tool_id.clone();
            let tool = app.db(move |db| tools::lookup(db, &id)).await?;
            if !ReadPolicy::eligible(&tool) {
                break;
            }
            let (input, argument_event) = if let Some(node) = step.arguments {
                *active = Active::new(node.action.step(), Some(&node.id));
                let context = self.context();
                let inputs = frame.inputs(self, &context);
                let input = match &node.action {
                    Action::Template { text } => inputs.render(text)?,
                    Action::Json { fields } => inputs.json(fields)?,
                    _ => anyhow::bail!("查询参数节点类型已更改"),
                };
                (
                    input,
                    Some(Event {
                        node_id: Some(node.id.clone()),
                        step: node.action.step().into(),
                        detail: "已从本组查询开始前的数据准备参数".into(),
                        ms: elapsed(active.since),
                    }),
                )
            } else {
                (frame.text.clone(), None)
            };
            *active = Active::new("tool", Some(&step.query.id));
            tools::preview(&tool, &input)?;
            calls.push(Call {
                step,
                name: tool.name,
                revision: grants.and_then(|g| g.revision(&tool.id)),
                id: tool.id,
                input,
                argument_event,
            });
        }
        let Some(last) = calls.last() else {
            return Ok(None);
        };
        let next = last.step.next();
        let pending = &calls;
        let do_read = |index: usize| async move {
            let call = pending.get(index)?;
            Some(call.read(app, policy).await)
        };
        let started = Instant::now();
        let (a, b, c, d) = tokio::join!(
            Box::pin(do_read(0)),
            Box::pin(do_read(1)),
            Box::pin(do_read(2)),
            Box::pin(do_read(3))
        );
        let total_ms = elapsed(started);
        let size = calls.len();
        let outcomes = [a, b, c, d];
        let failed = outcomes.iter().flatten().any(|o| o.result.is_err());
        let mut failure = None;
        // Apply projections in the original order, never by arrival time.
        // A failed batch contributes no variables and cannot reach a write.
        for (index, (call, outcome)) in calls
            .into_iter()
            .zip(outcomes.into_iter().flatten())
            .enumerate()
        {
            if let Some(event) = call.argument_event {
                self.events.push(event);
            }
            let mut detail = if size > 1 {
                format!(
                    "并行查询 {}/{} · {} · 全组用时 {total_ms} ms",
                    index + 1,
                    size,
                    call.name
                )
            } else {
                format!("查询 {}", call.name)
            };
            if outcome.retries != 0 {
                detail.push_str(&format!(" · 已重试 {} 次", outcome.retries));
            }
            let text = match outcome.result {
                Ok(text) => {
                    detail.push_str(&format!(" · 返回 {} 字", text.chars().count()));
                    Some(text)
                }
                Err(err) => {
                    if failure.is_none() {
                        // Keep names and timings in the internal trace. The
                        // public receipt receives only the connector error.
                        *active = Active::new("tool", Some(&call.step.query.id));
                        active.failure_event = Some(Event {
                            node_id: active.id.clone(),
                            step: "tool".into(),
                            detail: format!("{detail} · {err}"),
                            ms: outcome.ms,
                        });
                        failure = Some(anyhow!("{err}，已停止后续步骤"));
                        continue;
                    }
                    detail.push_str(&format!(" · {err}"));
                    None
                }
            };
            self.events.push(Event {
                node_id: Some(call.step.query.id.clone()),
                step: "tool".into(),
                ms: outcome.ms,
                detail,
            });
            if failed || failure.is_some() {
                continue;
            }
            if let Some(text) = text {
                frame.replace(text);
            }
            if let Some(node) = call.step.extract
                && let Action::Map { fields } = &node.action
            {
                *active = Active::new("map", Some(&node.id));
                match graph::extract(&frame.text, fields, &mut frame.vars) {
                    Ok(()) => self.note(active, format!("已提取 {} 个变量", fields.len())),
                    Err(err) => {
                        // Other reads already ran, so keep their timings even
                        // when one response did not match the expected shape.
                        failure = Some(err);
                    }
                }
            }
        }
        if let Some(err) = failure {
            return Err(err);
        }
        Ok(Some(next))
    }
}
