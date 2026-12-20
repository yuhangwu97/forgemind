//! Follow-up writes are opt-in, versioned and part of the approval itself.
//! No field in the original application is implicitly forwarded to another system.
mod journal;
mod recovery;
mod rules;
mod tickets;

use crate::{
    App, Flow, Reply,
    designer::scenarios,
    graph::Action,
    runtime::Run,
    tools::{self, Keyring, Tool},
};
use anyhow::{Context, Result, ensure};
use axum::{
    Json, Router,
    extract::{Path, State},
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

pub(crate) use journal::{attach, execute, public_progress, recover, worker};

// The earliest outstanding deadline lives in the journal. A read needs no
// timer, process-local clock state, or database write to expose expiry.
pub(crate) const STATUS_SQL: &str = "CASE
  WHEN json_extract(data,'$.delivery.status')='confirm'
   AND json_extract(data,'$.delivery.due_at')<=unixepoch() THEN 'overdue'
  ELSE json_extract(data,'$.delivery.status') END";

// Only for a response copy of a run. The persisted state stays at
// "confirm" until someone records evidence for this particular task.
pub(crate) fn refresh_status(data: &mut Value) {
    if let Some(record) = data.get_mut("delivery").filter(|v| v.is_object()) {
        let time = journal::now();
        record["status"] = journal::displayed(record, time);
        if let Some(steps) = record["steps"].as_array_mut() {
            for step in steps.iter_mut().filter(|step| step.is_object()) {
                step["status"] = journal::displayed(step, time);
            }
        }
    }
}

pub(crate) type Plan = Vec<Step>;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Step {
    tool_id: String,
    instruction: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    parallel: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    confirm: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    timeout_minutes: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    when: Option<rules::Condition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    delay_minutes: Option<u32>,
}

impl Step {
    fn target(&self, name: &str, url: &str, branch: Option<&rules::Branch>) -> Value {
        let mut target = json!(self);
        target["name"] = json!(name);
        target["url"] = json!(url);
        if let Some(branch) = branch {
            target["branch"] = json!(branch);
        }
        target
    }
}

pub(crate) fn routes() -> Router<App> {
    Router::new()
        .route("/api/delivery/options/{id}", get(options))
        .route("/api/delivery", get(recovery::list))
        .route("/api/delivery/{id}/lookup", get(recovery::lookup))
        .route("/api/delivery/{id}/resolve", post(recovery::resolve))
        .route("/api/delivery/{id}/ticket", post(tickets::issue))
        .route("/api/delivery/{id}/complete", post(tickets::complete))
}

pub(crate) fn validate(flow: &Flow) -> Result<()> {
    let Some(plan) = &flow.delivery else {
        return Ok(());
    };
    ensure!(
        (1..=6).contains(&plan.len()),
        "请选择一至六项审批后操作，或移除自动执行计划"
    );
    let graph = flow.graph.as_ref().context("自动执行需要业务审批流程")?;
    let primary = graph
        .nodes
        .iter()
        .find(|n| matches!(&n.action,Action::Tool{method,..} if method=="POST"))
        .context("自动执行需要审批后建单的主操作")?;
    ensure!(
        receipt_projection(graph, &primary.next),
        "建单后只允许直接返回结果，或原样返回单号和状态。请移除额外的结果处理后再设置自动执行。"
    );
    let mut used: HashSet<&str> = graph.bindings().map(|(id, _)| id).collect();
    let mut width = 0;
    for item in plan {
        ensure!(
            item.delay_minutes.is_none_or(|n| (1..=43200).contains(&n)),
            "延时需为 1 分钟至 30 天"
        );
        if item.parallel {
            ensure!(
                (1..3).contains(&width),
                "第一项不能与上一项同时开始，每组最多同时办理三项"
            );
            width += 1;
        } else {
            width = 1;
        }
        ensure!(
            item.timeout_minutes
                .is_none_or(|m| item.confirm && (1..=43200).contains(&m)),
            "只有需要确认办结的任务可以设时限，范围为 1 分钟至 30 天"
        );
        ensure!(
            item.tool_id.len() == 32
                && item.tool_id.bytes().all(|b| b.is_ascii_hexdigit())
                && used.insert(&item.tool_id),
            "请选择不同的后续操作，不能重复调用主流程的接口"
        );
        ensure!(
            (1..=300).contains(&item.instruction.trim().chars().count())
                && !item
                    .instruction
                    .chars()
                    .any(|c| c.is_control() && c != '\n'),
            "每项操作请填写 1 至 300 字的办理说明"
        );
    }
    Ok(())
}

// Do not allow arbitrary transformations between the primary write and
// delivery. The scenario compiler may project id (and status) unchanged.
fn receipt_projection(graph: &crate::graph::Graph, next: &str) -> bool {
    if next == "output" {
        return true;
    }
    let Some(map) = graph.nodes.iter().find(|node| node.id == next) else {
        return false;
    };
    let Action::Map { fields: vars } = &map.action else {
        return false;
    };
    let Some(output) = graph.nodes.iter().find(|node| node.id == map.next) else {
        return false;
    };
    let Action::Json { fields } = &output.action else {
        return false;
    };
    output.next == "output"
        && fields.len() == vars.len()
        && fields.iter().any(|f| f.name == "id")
        && fields.iter().all(|f| {
            matches!(f.name.as_str(), "id" | "status")
                && vars.iter().any(|m| {
                    m.pointer == format!("/{}", f.name)
                        && f.value == crate::designer::compiler::variable(&m.name)
                })
        })
}

// IDs are immutable. Reserve the entire origin of each sandbox service so a
// second manual registration at the same address cannot cross the boundary.
struct Profile {
    scenario: &'static str,
    source_field: &'static str,
    sandbox: bool,
    destinations: HashMap<String, String>,
    reserved: HashSet<String>,
}
fn origin(tool: &Tool) -> Option<String> {
    reqwest::Url::parse(&tool.url)
        .ok()
        .map(|url| url.origin().ascii_serialization())
}
impl Profile {
    fn load(db: &Connection, flow: &Flow) -> Result<Self> {
        let graph = flow.graph.as_ref().context("请先选择一个业务场景")?;
        let mut reads = Vec::new();
        let mut writes = Vec::new();
        let mut approvals = Vec::new();
        for node in &graph.nodes {
            match &node.action {
                Action::Tool { tool_id, method } if method == "GET" => {
                    reads.push(tools::lookup(db, tool_id)?)
                }
                Action::Tool { tool_id, method } if method == "POST" => {
                    writes.push((&node.id, tools::lookup(db, tool_id)?))
                }
                Action::Approval { .. } => approvals.push(&node.next),
                Action::Map { .. }
                | Action::Json { .. }
                | Action::Template { .. }
                | Action::Branch { .. } => {}
                _ => anyhow::bail!("自动执行仅适用于两项业务查询和一项审批建单的流程"),
            }
        }
        ensure!(
            reads.len() == 2 && writes.len() == 1 && approvals == [writes[0].0],
            "请保留两项查询、一次审批及紧跟审批的建单操作"
        );
        let primary = &writes[0].1;
        if flow.delivery.is_some()
            && let Some(write) = graph.nodes.iter().find(|n| &n.id == writes[0].0)
            && let Some(next) = graph.nodes.iter().find(|n| n.id == write.next)
            && let Action::Map { fields } = &next.action
        {
            ensure!(
                fields
                    .iter()
                    .all(|field| primary.output_fields.contains(&field.pointer)),
                "建单后的单号或状态未在主接口返回字段中声明，请核对连接"
            );
        }
        let (scenario, source_field) = [
            ("service", "order_id"),
            ("expense", "invoice_id"),
            ("onboarding", "offer_id"),
        ]
        .into_iter()
        .find(|(name, _)| {
            scenarios::matches_operation(primary, name, 2)
                && [0, 1].into_iter().any(|first| {
                    scenarios::matches_operation(&reads[first], name, 0)
                        && scenarios::matches_operation(&reads[1 - first], name, 1)
                })
        })
        .context("请使用客户服务、费用报销或员工入职场景的查询与建单操作")?;
        ensure!(
            primary.requires_token && primary.result_pointer.is_empty(),
            "主建单接口必须使用授权连接，并在响应根对象返回 id"
        );

        let mut stmt = db.prepare("SELECT tool,origin FROM department_operations")?;
        let (local, mut reserved): (HashSet<String>, HashSet<String>) = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?
            .into_iter()
            .unzip();
        let mut stmt = db.prepare("SELECT tool,scenario,origin FROM department_destinations")?;
        let mut destinations = HashMap::new();
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            destinations.insert(row.get(0)?, row.get(1)?);
            reserved.insert(row.get(2)?);
        }
        let sandbox = local.contains(&primary.id);
        for tool in reads.iter().chain([primary]) {
            ensure!(
                local.contains(&tool.id) == sandbox
                    && (sandbox || origin(tool).is_some_and(|host| !reserved.contains(&host))),
                "演练与企业系统不能混用"
            );
        }
        Ok(Self {
            scenario,
            source_field,
            sandbox,
            destinations,
            reserved,
        })
    }

    fn accepts(&self, t: &Tool) -> bool {
        if t.method != "POST"
            || !t.requires_token
            || !t.mcp_tool.is_empty()
            || !t.preset.is_empty()
            || !t.body_template.is_empty()
            || !t.result_pointer.is_empty()
            || !t.output_fields.iter().any(|p| p == "/id")
            || t.path_param
            || crate::practice::is_demo(t)
            || crate::dsh::matches(t)
        {
            return false;
        }
        if self.sandbox {
            if self
                .destinations
                .get(&t.id)
                .is_none_or(|s| s != self.scenario)
            {
                return false;
            }
        } else if origin(t).is_none_or(|host| self.reserved.contains(&host)) {
            return false;
        }
        let Some(schema) = t.request_schema.as_ref() else {
            return false;
        };
        let body = &schema["body"];
        let fields = &body["properties"];
        // Exclude hidden constants, optional fields and extra path/query args.
        schema.as_object().is_some_and(|s| s.len() == 1)
            && fields.as_object().is_some_and(|f| f.len() == 3)
            && body["required"].as_array().is_some_and(|required| {
                ["record_id", "source_id", "instruction"]
                    .iter()
                    .all(|&name| {
                        required.iter().any(|v| v == name)
                            && fields[name]["type"] == "string"
                            && fields[name].get("const").is_none()
                    })
            })
    }
}

fn validate_argument(tool: &Tool, field: &str, text: &str, title: &str) -> Result<()> {
    let schema = tool.request_schema.as_ref().context("缺少目标请求字段")?;
    tools::parameters::scalar(&schema["body"]["properties"][field], &json!(text))
        .map_err(|error| anyhow::anyhow!("「{}」的{title}不符合目标要求，{error}", tool.name))
}

fn destinations(db: &Connection, flow: &Flow, profile: &Profile) -> Result<Vec<Tool>> {
    let mut urls = HashSet::new();
    let mut result = vec![];
    for step in flow.delivery.iter().flatten() {
        let tool = tools::lookup(db, &step.tool_id)?;
        ensure!(
            profile.accepts(&tool),
            "后续接口或授权类型不匹配，请重新选择操作"
        );
        ensure!(
            urls.insert(tool.url.clone()),
            "同一目标不能重复写入，请检查后续操作"
        );
        validate_argument(&tool, "instruction", &step.instruction, "办理说明")?;
        result.push(tool);
    }
    Ok(result)
}

pub(crate) fn check_bindings(db: &Connection, flow: &Flow) -> Result<()> {
    if flow.delivery.is_some() {
        validate(flow)?;
        let conditions: Vec<_> = flow
            .delivery
            .iter()
            .flatten()
            .filter_map(|s| s.when.as_ref())
            .collect();
        if !conditions.is_empty() {
            let fields = rules::fields(db, flow)?;
            for c in conditions {
                c.spec(&fields)?;
            }
        }
        destinations(db, flow, &Profile::load(db, flow)?)?;
    }
    Ok(())
}

pub(crate) fn authorized(db: &Connection, flow: &Flow, keys: &Keyring) -> Result<()> {
    for step in flow.delivery.iter().flatten() {
        ensure!(
            !keys.contains_secret(&step.instruction)
                && !step
                    .when
                    .as_ref()
                    .and_then(|rule| rule.value.as_deref())
                    .is_some_and(|s| keys.contains_secret(s)),
            "办理说明或执行条件中不能包含连接凭据"
        );
        ensure!(
            keys.contains_key(&step.tool_id),
            "请先在连接器中心授权「{}」再继续",
            tools::lookup(db, &step.tool_id)?.name
        );
    }
    Ok(())
}

async fn options(State(app): State<App>, Path(id): Path<i64>) -> Reply {
    let keys = app.tool_keys.clone().read_owned().await;
    let info = app
        .db(move |db| {
            let tx = db.transaction()?;
            let row = tx
                .query_row("SELECT version,flow FROM workflows WHERE id=?", [id], |r| {
                    Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
                })
                .optional()?;
            let Some((version, raw)) = row else {
                return Ok(None);
            };
            let flow: Flow = serde_json::from_str(&raw)?;
            let profile = Profile::load(&tx, &flow)?;
            let choices: Vec<_> = tools::catalog(&tx)?
                .iter()
                .filter(|t| profile.accepts(t))
                .map(|t| {
                    json!({
                        "tool_id": t.id,
                        "name": t.name,
                        "url": t.url,
                        "ready": keys.contains_key(&t.id)
                    })
                })
                .collect();
            Ok(Some(json!({
                "workflow": id, "version": version,
                "name": flow.name, "delivery": flow.delivery,
                "source_field": profile.source_field, "sandbox": profile.sandbox,
                "scenario": profile.scenario, "options": choices, "condition_fields":rules::fields(&tx,&flow)?
            })))
        })
        .await?
        .ok_or_else(crate::missing)?;
    Ok(Json(info))
}

fn id_text(value: &Value) -> Option<&str> {
    value.as_str().filter(|v| {
        !v.trim().is_empty()
            && *v == v.trim()
            && v.chars().count() <= 128
            && !v.chars().any(char::is_control)
    })
}

// Opaque process identity and per-tool epochs are independent of credentials.
// Replacing an unrelated tool need not invalidate open approvals. A restart
// cannot prove the same enterprise identity has been authorized again.
fn session_id() -> Result<&'static str> {
    static SESSION: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    if let Some(value) = SESSION.get() {
        return Ok(value);
    }
    let mut bytes = [0; 16];
    getrandom::fill(&mut bytes).map_err(|_| anyhow::anyhow!("无法生成连接会话标识"))?;
    Ok(SESSION.get_or_init(|| bytes.iter().map(|b| format!("{b:02x}")).collect()))
}

// Preserve these epochs independently of the optional post-approval plan.
// Gateway and native enterprise workflows also pin identity when there is no downstream plan.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub(crate) struct Grants {
    session: String,
    revisions: HashMap<String, u64>,
}

impl Grants {
    pub(crate) fn revision(&self, id: &str) -> Option<u64> {
        self.revisions.get(id).copied()
    }

    fn load(db: &Connection, flow: &Flow, keys: &Keyring) -> Result<Option<Self>> {
        let Some(graph) = flow.graph.as_ref() else {
            return Ok(None);
        };
        if !graph.bindings().any(|(_, method)| method != "GET") {
            return Ok(None);
        }
        let ids: Vec<_> = graph
            .bindings()
            .map(|(id, _)| id)
            .chain(flow.delivery.iter().flatten().map(|s| s.tool_id.as_str()))
            .collect();
        let mut stmt = db.prepare(
            "SELECT t.id,t.requires_token,(g.tool IS NOT NULL OR t.preset IN (
                'bitable_get','bitable_create','feishu_department','wecom_member','department','approval','instance','task','create_task'))
             FROM http_tools t LEFT JOIN tool_gateway_bindings g ON t.id=g.tool
             WHERE t.id IN (SELECT value FROM json_each(?))",
        )?;
        let mut rows = stmt.query([serde_json::to_string(&ids)?])?;
        let mut enterprise = false;
        let mut guarded = vec![];
        while let Some(row) = rows.next()? {
            enterprise |= row.get::<_, bool>(2)?;
            if row.get::<_, bool>(1)? {
                guarded.push(row.get::<_, String>(0)?);
            }
        }
        if !enterprise && (flow.delivery.is_none() || Profile::load(db, flow)?.sandbox) {
            return Ok(None);
        }
        let mut revisions = HashMap::new();
        for id in guarded {
            let revision = keys
                .revision(&id)
                .context("企业连接未授权或已失效，请联系管理员核对")?;
            revisions.insert(id, revision);
        }
        Ok(Some(Self {
            session: session_id()?.to_owned(),
            revisions,
        }))
    }

    pub(crate) async fn capture(app: &App, flow: &Flow) -> Result<Option<Self>> {
        if !flow
            .graph
            .as_ref()
            .is_some_and(|g| g.bindings().any(|(_, method)| method != "GET"))
        {
            return Ok(None);
        }
        let keys = app.tool_keys.clone().read_owned().await;
        let flow = flow.clone();
        app.db(move |db| {
            let tx = db.transaction()?;
            Self::load(&tx, &flow, &keys)
        })
        .await
    }

    fn check(db: &Connection, flow: &Flow, keys: &Keyring, expected: Option<&Self>) -> Result<()> {
        ensure!(
            Self::load(db, flow, keys)?.as_ref() == expected,
            "企业连接授权已变化，已停止办理。请核对原单，未写入时请重新申请。"
        );
        Ok(())
    }
}

fn preview(db: &Connection, flow: &Flow, input: &str, question: &str) -> Result<Value> {
    let profile = Profile::load(db, flow)?;
    let body: Value = serde_json::from_str(input)?;
    let source =
        id_text(&body[profile.source_field]).context("请核对主单来源编号，需为 1 至 128 字文本")?;
    let targets = destinations(db, flow, &profile)?;
    let (fields, answers) = if flow.delivery.iter().flatten().any(|s| s.when.is_some()) {
        (
            rules::fields(db, flow)?,
            serde_json::from_str(question).context("执行条件需要完整的申请表")?,
        )
    } else {
        (vec![], Value::Null)
    };
    let mut steps = vec![];
    for (tool, step) in targets.iter().zip(flow.delivery.iter().flatten()) {
        validate_argument(tool, "source_id", source, "原单编号")?;
        let branch = step
            .when
            .as_ref()
            .map(|rule| rule.evaluate(&fields, &answers))
            .transpose()?;
        steps.push(step.target(&tool.name, &tool.url, branch.as_ref()));
    }
    Ok(
        json!({"source_field":profile.source_field,"source_id":source,
        "steps":steps, "sandbox":profile.sandbox}),
    )
}

pub(crate) async fn preflight(
    app: &App,
    flow: &Flow,
    input: &str,
    question: &str,
    grants: Option<&Grants>,
) -> Result<Option<Value>> {
    let keys = app.tool_keys.clone().read_owned().await;
    let flow = flow.clone();
    let input = input.to_owned();
    let question = question.to_owned();
    let grants = grants.cloned();
    app.db(move |db| {
        let tx = db.transaction_with_behavior(if flow.delivery.is_some() {
            rusqlite::TransactionBehavior::Immediate
        } else {
            rusqlite::TransactionBehavior::Deferred
        })?;
        Grants::check(&tx, &flow, &keys, grants.as_ref())?;
        if flow.delivery.is_none() {
            return Ok(None);
        }
        authorized(&tx, &flow, &keys)?;
        let mut plan = preview(&tx, &flow, &input, &question)?;
        if plan["sandbox"] == true {
            plan["sandbox_binding"] = json!(tickets::sandbox_grant(&tx, &flow, &keys, true)?);
        }
        tx.commit()?;
        Ok(Some(plan))
    })
    .await
}

pub(crate) fn verify_decision(
    db: &Connection,
    flow: &Flow,
    input: &str,
    question: &str,
    plan: Option<&Value>,
    grants: Option<&Grants>,
    keys: &Keyring,
) -> Result<()> {
    Grants::check(db, flow, keys, grants)?;
    if flow.delivery.is_some() {
        authorized(db, flow, keys)?;
        let mut current = preview(db, flow, input, question)?;
        // Earlier serial approvals predate the durable sandbox identity.
        if current["sandbox"] == true && plan.is_some_and(|p| p.get("sandbox_binding").is_some()) {
            current["sandbox_binding"] = json!(tickets::sandbox_grant(db, flow, keys, false)?);
        }
        ensure!(
            plan == Some(&current),
            "审批后的操作与原申请不一致，请核对原单"
        );
    } else {
        ensure!(plan.is_none(), "审批后的操作与原申请不一致");
    }
    Ok(())
}

fn verify(db: &Connection, run: &Run, keys: &Keyring) -> Result<()> {
    let a = run.approval.as_ref().context("找不到原审批请求")?;
    verify_decision(
        db,
        &run.flow,
        &a.text,
        &run.question,
        a.delivery.as_ref(),
        a.grants.as_ref(),
        keys,
    )
}
