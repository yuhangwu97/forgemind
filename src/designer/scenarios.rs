//! A scenario is a constrained input to the ordinary workflow compiler.
//! Creating a draft never publishes it, calls a connector or skips review.
mod brief;
mod catalog;
mod sandbox;

use super::{Request, Tool, compiler, guide, intent, outputs};
use crate::{
    App, Flow, Reply, auth, drafts,
    graph::{Action, ApprovalStage, Node},
    tools,
};
use anyhow::{Context, Result, ensure};
use axum::{
    Json, Router,
    extract::State,
    routing::{get, post},
};
use catalog::{CATALOG, Guard, Operation, Scenario, find, label};
use rusqlite::{Connection, TransactionBehavior, params};
pub(crate) use sandbox::{Sandbox, init};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;

pub(crate) fn routes() -> Router<App> {
    Router::new()
        .route("/api/scenarios", get(list))
        .route("/api/scenarios/interpret", post(brief::interpret))
        .route("/api/scenarios/preview", post(preview))
        .route("/api/scenarios/create", post(create))
        .route("/api/scenarios/used-samples", get(sandbox::used_samples))
        .route("/api/scenarios/records", get(sandbox::records))
        .route(
            "/api/scenarios/records/{id}/complete",
            post(sandbox::complete),
        )
}

// Match the full input contract. Do not silently direct unmapped data to a real write.
fn compatible(t: &Tool, spec: &Operation, slot: usize) -> bool {
    let read = slot < 2;
    if t.method != if read { "GET" } else { "POST" }
        || !t.mcp_tool.is_empty()
        || !t.preset.is_empty()
        || !t.body_template.is_empty()
        || crate::practice::is_demo(t)
        || crate::dsh::matches(t)
    {
        return false;
    }
    let Ok(required) = compiler::required(t) else {
        return false;
    };
    if required.len() != spec.inputs.len() || !spec.inputs.iter().all(|n| required.contains(n)) {
        return false;
    }
    if let Some(schema) = &t.request_schema {
        for name in spec.inputs {
            let kind = ["path", "query", "body"]
                .into_iter()
                .find_map(|g| schema[g]["properties"][name]["type"].as_str());
            if !matches!(
                (kind, *name),
                (Some("integer" | "number"), "amount") | (Some("string"), _)
            ) {
                return false;
            }
        }
        if !read
            && schema
                .as_object()
                .is_none_or(|s| s.len() != 1 || !s.contains_key("body"))
        {
            return false;
        }
    } else if !read {
        return false;
    }
    let fields = outputs(t);
    spec.outputs
        .iter()
        .all(|name| fields.contains(&format!("/{name}").as_str()))
}

pub(crate) fn matches_operation(t: &Tool, scenario: &str, slot: usize) -> bool {
    find(scenario).is_ok_and(|s| slot < s.ops.len() && compatible(t, &s.ops[slot], slot))
}

struct Registry {
    tools: Vec<Tool>,
    sandbox: HashSet<String>,
    demo_hosts: HashSet<String>,
}
fn origin(tool: &Tool) -> String {
    reqwest::Url::parse(&tool.url)
        .map(|v| v.origin().ascii_serialization())
        .unwrap_or_default()
}
impl Registry {
    fn load(
        db: &Connection,
        authorized: &HashSet<String>,
        active: &HashSet<String>,
    ) -> Result<Self> {
        let mut stmt = db.prepare("SELECT tool,origin FROM department_operations UNION ALL SELECT tool,origin FROM department_destinations")?;
        let entries = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let (sandbox, demo_hosts): (HashSet<String>, HashSet<String>) = entries.into_iter().unzip();
        let tools = tools::catalog(db)?
            .into_iter()
            .filter(|t| {
                (!t.requires_token || authorized.contains(&t.id))
                    && (!sandbox.contains(&t.id) || active.contains(&t.id))
            })
            .collect();
        Ok(Self {
            tools,
            sandbox,
            demo_hosts,
        })
    }
    fn allowed(&self, t: &Tool, s: &Scenario, i: usize, demo: bool) -> bool {
        self.sandbox.contains(&t.id) == demo
            && (demo || !self.demo_hosts.contains(&origin(t)))
            && compatible(t, &s.ops[i], i)
    }
    fn resolve<'a>(&'a self, s: &Scenario, ids: &[String]) -> Result<(Vec<&'a Tool>, bool)> {
        ensure!(
            ids.len() == 3 && ids.iter().collect::<HashSet<_>>().len() == 3,
            "请选择两项不同的查询和一个写入操作"
        );
        let demo = self.sandbox.contains(&ids[0]);
        let tools = ids
            .iter()
            .enumerate()
            .map(|(i, id)| {
                self.tools
                    .iter()
                    .find(|t| &t.id == id && self.allowed(t, s, i, demo))
                    .context("操作或授权已变化，请重新选择。演练连接与企业操作不能混用。")
            })
            .collect::<Result<_>>()?;
        Ok((tools, demo))
    }
}

fn installed(db: &Connection, s: &Scenario) -> Result<Vec<Value>> {
    let mut query = db.prepare(
        "SELECT w.id, w.version, json_extract(w.published,'$.version'),
                json_extract(w.flow,'$.name'), a.sandbox
         FROM scenario_apps a JOIN workflows w ON w.id=a.workflow
         WHERE a.scenario=? ORDER BY w.id DESC",
    )?;
    let rows = query.query_map([s.id], |r| {
        Ok(json!({
            "id": r.get::<_, i64>(0)?,
            "version": r.get::<_, i64>(1)?,
            "published": r.get::<_, Option<i64>>(2)?,
            "name": r.get::<_, String>(3)?,
            "sandbox": r.get::<_, bool>(4)?,
        }))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn app_card(db: &Connection, registry: &Registry, s: &Scenario) -> Result<Value> {
    let mut sandbox = vec![];
    let mut choices = vec![];
    for i in 0..s.ops.len() {
        if let Some(t) = registry
            .tools
            .iter()
            .find(|t| registry.allowed(t, s, i, true))
        {
            sandbox.push(&t.id);
        }
        let available = registry
            .tools
            .iter()
            .filter(|t| registry.allowed(t, s, i, false))
            .map(|t| json!({"id": t.id, "name": t.name, "system": origin(t)}))
            .collect::<Vec<_>>();
        choices.push(available);
    }
    if sandbox.len() != s.ops.len() {
        sandbox.clear();
    }
    let guards = s.guards(s.default);
    Ok(json!({
        "id": s.id, "name": s.name, "description": s.description,
        "systems": s.ops.iter().map(|op| op.name).collect::<Vec<_>>(),
        "tasks": s.tasks,
        "rules": guards.iter().take(guards.len() - 1).map(|g| &g.rule).collect::<Vec<_>>(),
        "limit_label": s.limit_label, "limit": s.default, "min": 1, "max": s.max,
        "stages": s.stages(), "samples": s.samples(&guards)?,
        "sandbox": sandbox, "choices": choices, "installed": installed(db, s)?,
    }))
}

async fn list(State(app): State<App>) -> Reply {
    let keys = app.tool_keys.read().await;
    let authorized = keys.keys().cloned().collect();
    let active = sandbox::connected(&app, &keys);
    let team = auth::current().team;
    let result = app
        .db(move |db| {
            let registry = Registry::load(db, &authorized, &active)?;
            let items = CATALOG
                .iter()
                .map(|s| app_card(db, &registry, s))
                .collect::<Result<Vec<_>>>()?;
            let mut reviewers = vec![];
            if team {
                let mut query = db.prepare(
                    "SELECT name FROM members
                 WHERE role='reviewer' AND digest IS NOT NULL ORDER BY name",
                )?;
                reviewers = query
                    .query_map([], |r| Ok(json!({"name": r.get::<_, String>(0)?})))?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
            }
            Ok(json!({"items": items, "reviewers": reviewers}))
        })
        .await?;
    Ok(Json(result))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Setup {
    scenario: String,
    name: String,
    limit: i64,
    stages: Vec<ApprovalStage>,
    tools: Vec<String>,
}

fn compile(s: &Scenario, q: &Setup, tools: Vec<&Tool>, guards: &[Guard]) -> Result<Flow> {
    let source = |i: usize, key: &str| guide::Source {
        tool_id: tools[i].id.clone(),
        pointer: format!("/{key}"),
    };
    let rules = guards
        .iter()
        .map(|g| guide::Rule {
            source: source(g.read, g.field),
            op: g.op,
            value: g.value.clone(),
            compare: g.compare.map(|field| source(1, field)),
        })
        .collect();
    let mut bindings = Vec::new();
    for i in 1..=2 {
        for name in compiler::required(tools[i])? {
            let from = if i == 2 {
                (0..2).find(|&j| s.ops[j].outputs.contains(&name))
            } else {
                None
            };
            bindings.push(guide::Binding {
                target: tools[i].id.clone(),
                field: name.into(),
                source: from.map(|j| source(j, name)),
            });
        }
    }
    let request = Request {
        requirement: s.description.to_string(),
        mode: super::Mode::Local,
        stages: q.stages.clone(),
        previous_requirement: None,
        language: None,
        expected_provider: None,
        tool_ids: Some(q.tools.clone()),
        pointers: Default::default(),
        guided: true,
        answers: guide::Answers {
            operations: Some(q.tools.clone()),
            bindings: Some(bindings),
            review_confirmed: true,
            filter: Some(guide::Filter {
                any: false,
                rules,
                otherwise: guards[0].stop.clone(),
            }),
            ..Default::default()
        },
    };
    let plan = intent::Plan {
        tools,
        retrieve: false,
        generate: false,
        approval: true,
        condition: None,
    };
    let (mut flow, _) = compiler::build(&request, &plan, &mut vec![])?;
    flow.name = q.name.trim().to_owned();
    let graph = flow.graph.as_mut().context("未生成流程")?;
    // Each failed check has its own business explanation. Keep the compiler's
    // first exit, redirect only the remaining branches to new terminal nodes.
    let mut extra = Vec::new();
    let mut branches = graph.nodes.iter_mut().filter_map(|n| match &mut n.action {
        Action::Branch { otherwise, .. } => Some(otherwise),
        _ => None,
    });
    for (i, guard) in guards.iter().enumerate() {
        let exit = branches.next().context("办理条件不完整")?;
        ensure!(exit == "exit1", "请移除额外的自动分支后重新预览");
        if i > 0 {
            *exit = format!("exit{}", i + 1);
            extra.push(Node {
                id: exit.clone(),
                next: "output".into(),
                action: Action::Template {
                    text: guard.stop.clone(),
                },
            });
        }
    }
    ensure!(branches.next().is_none(), "办理条件已变化");
    graph.nodes.extend(extra);
    if let Some(policy) = &mut flow.read_policy {
        policy.retries = 1;
        policy.timeout_seconds = 8;
    }
    drafts::validate(&flow)?;
    Ok(flow)
}
async fn preview(State(app): State<App>, Json(setup): Json<Setup>) -> Reply {
    build(app, setup, false).await
}
async fn create(State(app): State<App>, Json(setup): Json<Setup>) -> Reply {
    build(app, setup, true).await
}
async fn build(app: App, q: Setup, save: bool) -> Reply {
    let keys = app.tool_keys.read().await;
    let authorized = keys.keys().cloned().collect();
    let active = sandbox::connected(&app, &keys);
    let value = app
        .db(move |db| {
            let s = find(&q.scenario)?;
            ensure!(
                (1..=48).contains(&q.name.trim().chars().count())
                    && !q.name.chars().any(char::is_control),
                "应用名需要 1 至 48 字"
            );
            ensure!((1..=s.max).contains(&q.limit), "请检查规则数值范围");
            ensure!((1..=5).contains(&q.stages.len()), "写入前需要一至五级审批");
            let guards = s.guards(q.limit);
            let cases = s.samples(&guards)?;
            let behavior = if save {
                TransactionBehavior::Immediate
            } else {
                TransactionBehavior::Deferred
            };
            let tx = db.transaction_with_behavior(behavior)?;
            let mut sandbox = true;
            if save || !q.tools.is_empty() {
                let registry = Registry::load(&tx, &authorized, &active)?;
                let (tools, demo) = registry.resolve(s, &q.tools)?;
                sandbox = demo;
                let flow = compile(s, &q, tools, &guards)?;
                if save {
                    let exists: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM workflows WHERE json_extract(flow,'$.name')=?)",
                    [&flow.name],
                    |r| r.get(0),
                )?;
                    ensure!(!exists, "已有同名应用，请打开已有草稿或换个名称");
                    let id = drafts::insert(&tx, &flow)?;
                    tx.execute(
                        "INSERT INTO scenario_apps(workflow,scenario,sandbox) VALUES(?,?,?)",
                        params![id, s.id, sandbox],
                    )?;
                    tx.commit()?;
                    let question = if sandbox {
                        cases[0]["question"].clone()
                    } else {
                        Value::Null
                    };
                    return Ok(json!({"workflowId": id, "question": question}));
                }
                drafts::check_bindings(&tx, &flow)?;
            }
            let reads = &s.ops[..2];
            let extra = s.ops[2]
                .inputs
                .iter()
                .filter(|n| !reads.iter().any(|op| op.outputs.contains(n)));
            let fields: Vec<_> = reads
                .iter()
                .flat_map(|op| op.inputs.iter())
                .chain(extra)
                .map(|name| json!({"name": name, "label": label(name)}))
                .collect();
            let mut steps = vec![format!("同时{}、{}", s.ops[0].name, s.ops[1].name)];
            steps.extend(guards.iter().map(|g| g.rule.clone()));
            steps.push(
                q.stages
                    .iter()
                    .map(|s| s.label.as_str())
                    .collect::<Vec<_>>()
                    .join(" → "),
            );
            steps.push(s.ops[2].name.to_string());
            Ok(json!({"steps": steps, "fields": fields, "cases": cases, "sandbox": sandbox}))
        })
        .await?;
    Ok(Json(value))
}
