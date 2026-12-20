//! Plan against a bounded snapshot of registrations. Only the model request
//! may leave this endpoint. Saving and executing use their usual separate APIs.
mod advisor;
pub use advisor::{advise, rehearse};
pub(crate) mod compiler;
mod dialogue;
mod form;
mod guide;
mod intent;
pub(crate) mod scenarios;

pub(crate) use form::{input_form, published_form};

use crate::{
    App, Error, Provider, Reply, approvals, conflict, model, practice,
    tools::{self, Tool},
};
use anyhow::{Result, ensure};
use axum::{Json, extract::State, http::StatusCode};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

#[derive(Default, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Mode {
    #[default]
    Ai,
    Local,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    requirement: String,
    previous_requirement: Option<String>,
    #[serde(default)]
    stages: Vec<crate::graph::ApprovalStage>,
    /// Interactive clients can resolve ambiguity before a draft is compiled.
    #[serde(default)]
    guided: bool,
    #[serde(default)]
    answers: guide::Answers,
    #[serde(default)]
    mode: Mode,
    tool_ids: Option<Vec<String>>,
    language: Option<String>,
    expected_provider: Option<Provider>,
    /// User-confirmed pointers relative to each tool's delivered text.
    #[serde(default)]
    pointers: HashMap<String, String>,
}

impl Request {
    fn en(&self) -> bool {
        self.language.as_deref() == Some("en")
    }
    fn candidates(&self, mut all: Vec<Tool>) -> Result<Vec<Tool>> {
        ensure!(
            (1..=1000).contains(&self.requirement.trim().chars().count()),
            "请输入 1 到 1000 字的需求 / Enter 1–1000 characters"
        );
        ensure!(
            matches!(self.language.as_deref(), None | Some("zh" | "en")),
            "请选择中文或英文 / Choose zh or en"
        );
        if let Some(ids) = &self.tool_ids {
            let allowed: HashSet<_> = ids.iter().collect();
            all.retain(|t| allowed.contains(&t.id));
            ensure!(
                all.len() == ids.len(),
                "候选接口重复或已移除，请刷新 / Invalid or duplicate selection"
            );
        } else if all.iter().any(|t| !practice::is_demo(t)) {
            all.retain(|t| !practice::is_demo(t));
        }
        ensure!(
            all.len() <= 64,
            "请缩小范围至 64 个工具以内 / Select at most 64 tools"
        );
        ensure!(
            !all.iter().any(practice::is_demo) || all.iter().all(practice::is_demo),
            "练习与真实接口请分开选择 / Keep practice tools separate"
        );
        for (id, p) in &self.pointers {
            ensure!(
                all.iter().any(|t| t.id == *id)
                    && p.starts_with('/')
                    && p.len() <= 512
                    && p.split('~').skip(1).all(|s| s.starts_with(['0', '1'])),
                "请检查结果路径 / Check the output pointer"
            );
        }
        // Stable generation order across refreshes and changing candidate sets.
        all.reverse();
        all.sort_by_key(|t| t.method != "GET");
        Ok(all)
    }
}

fn inputs(t: &Tool) -> Vec<&str> {
    let Some(schema) = &t.request_schema else {
        return vec![t.input_field.as_str()];
    };
    let mut names = Vec::new();
    for group in ["path", "query", "body"] {
        if let Some(props) = schema[group]["properties"].as_object() {
            names.extend(props.keys().map(String::as_str));
        }
    }
    names
}

pub(crate) fn outputs(t: &Tool) -> Vec<&str> {
    t.output_fields
        .iter()
        .filter_map(|p| {
            p.strip_prefix(&t.result_pointer)
                .filter(|s| s.starts_with('/'))
        })
        .collect()
}

fn alias(i: usize) -> String {
    format!("t{}", i + 1)
}

fn catalog(tools: &[Tool]) -> Value {
    Value::Array(
        tools
            .iter()
            .enumerate()
            .map(|(i, t)| {
                json!({
                    "id":alias(i),"name":t.name,"method":t.method,"purpose":t.description,
                    "input":inputs(t),"output":outputs(t)
                })
            })
            .collect(),
    )
}

pub async fn preview(State(app): State<App>, Json(mut q): Json<Request>) -> Reply {
    let _slot = app.slots.try_acquire().map_err(|_| {
        Error(
            StatusCode::TOO_MANY_REQUESTS,
            "当前任务较多，请稍后再试 / Busy, try again shortly".into(),
        )
    })?;
    dialogue::merge(&mut q)?;
    let (all, docs) = app
        .db(|db| {
            Ok((
                tools::catalog(db)?,
                db.query_row("SELECT EXISTS(SELECT 1 FROM rag_documents)", [], |r| {
                    r.get::<_, bool>(0)
                })?,
            ))
        })
        .await?;
    let candidates = q.candidates(all)?;
    if let Some(question) = guide::before_matching(&q, &candidates)? {
        return Ok(Json(question));
    }
    // A sequence selected by the user is authoritative. Never ask a model
    // again for answers such as member names, links or threshold values.
    let use_model = q.mode == Mode::Ai && q.answers.operations.is_none();
    let (steps, tokens) = if use_model {
        let (p, k) = app.provider.read().await.clone();
        if q.expected_provider.as_ref().is_some_and(|v| *v != p) {
            return Err(conflict());
        }
        p.validate()?;
        let (steps, tokens) = model::design(
            &p.base,
            &k,
            &p.model,
            q.requirement.trim(),
            &catalog(&candidates),
        )
        .await?;
        (Some(steps), tokens)
    } else {
        (None, None)
    };
    let mut warnings = Vec::new();
    let plan = match intent::resolve(&q, &candidates, steps, &mut warnings) {
        Ok(plan) => plan,
        Err(error) if q.guided && q.answers.operations.is_none() => {
            return Ok(Json(guide::operations(&q, &candidates, &error.to_string())));
        }
        Err(error) => return Err(error.into()),
    };
    let options = guide::options(&q, &plan)?;
    if let Some(question) = guide::after_matching(&q, &plan, &options)? {
        return Ok(Json(question));
    }
    if q.guided && plan.approval && q.stages.is_empty() {
        // An explicit open seat uses today's team separation-of-duties policy.
        // A completely absent stage list retains legacy behavior for old clients.
        q.stages.push(crate::graph::ApprovalStage {
            label: if q.en() {
                "Human approval"
            } else {
                "人工审批"
            }
            .into(),
            reviewer: None,
            reviewers: vec![],
        });
    }
    if !docs && plan.retrieve {
        warnings.push(if q.en() {
            "Upload documents before testing retrieval."
        } else {
            "知识库还没有文档，请先上传资料再试运行。"
        });
    }
    let (flow, form) = compiler::build(&q, &plan, &mut warnings)?;
    flow.validate()?;
    let keys = app.tool_keys.read().await;
    if plan
        .tools
        .iter()
        .any(|t| t.requires_token && !keys.contains_key(&t.id))
    {
        warnings.push(if q.en() {
            "A tool needs credentials before it can run."
        } else {
            "所选工具缺少凭据，运行前请在工具管理中配置。"
        });
    }
    drop(keys);
    let checked = app
        .db(move |db| {
            approvals::check_bindings(db, &flow)?;
            Ok(flow)
        })
        .await?;
    Ok(Json(json!({
        "flow":checked,
        "read_groups":checked.read_groups(),
        "effective_requirement":q.requirement,
        "sample":form.sample,
        "input_format":form.format,
        "input_fields":form.fields,
        "source":if use_model{"ai"}else{"local"},
        "guide":options,
        "tokens":tokens,
        "warnings":warnings
    })))
}
