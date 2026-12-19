//! Read a failed run, explain it and optionally preview a narrowly scoped edit.
//! Only a fresh, server-recomputed candidate can be saved. Model output is text.
use crate::{
    App, Change, Error, Flow, Provider, Reply, auth, conflict,
    graph::{self, Action},
    missing, model, retrieval,
};
use anyhow::{Context, Result, anyhow};
use axum::{
    Extension, Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::post,
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as BASE64};
use ring::{hmac, rand::SystemRandom};
use rusqlite::params;
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::{SystemTime, UNIX_EPOCH};

pub fn routes() -> Router<App> {
    let key = hmac::Key::generate(hmac::HMAC_SHA256, &SystemRandom::new())
        .expect("diagnostic proposal signing key");
    Router::new()
        .route("/api/runs/{id}/diagnose", post(diagnose))
        .route("/api/runs/{id}/diagnose/confirm", post(confirm))
        .layer(Extension(key))
}

#[derive(Deserialize, Default, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Mode {
    #[default]
    Local,
    Ai,
}

#[derive(Deserialize, Clone, Copy, Default)]
#[serde(rename_all = "lowercase")]
enum Language {
    #[default]
    Zh,
    En,
}

impl Language {
    fn text(self, zh: &'static str, en: &'static str) -> &'static str {
        match self {
            Self::Zh => zh,
            Self::En => en,
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    #[serde(default)]
    mode: Mode,
    #[serde(default)]
    language: Language,
    expected_provider: Option<Provider>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Confirm {
    confirm: bool,
    version: i64,
    proposal: String,
}

struct Failure {
    id: i64,
    workflow: i64,
    version: i64,
    current_version: Option<i64>,
    has_snapshot: bool,
    draft: bool,
    step: String,
    previous: Option<String>,
    node_id: Option<String>,
    error: String,
    question: Option<String>,
    flow: Flow,
    write_risk: bool,
    can_edit: bool,
}

// A database lookup is required both for preview and for confirmation. Do not
// accept steps, errors, providers of past runs or a replacement graph from a client.
async fn load(app: &App, id: i64) -> Result<Failure, Error> {
    let user = auth::current();
    let owner = match user.role.as_str() {
        "admin" => None,
        "editor" => Some(user.name),
        _ => return Err(Error(StatusCode::FORBIDDEN, "当前角色没有此权限".into())),
    };
    let run = app
        .db(move |db| {
            let tx = db.transaction()?;
            let mut stmt = tx.prepare(
                "SELECT r.workflow,r.version,w.version,r.source,
                    json_extract(data,'$.events[#-1].step'),
                    json_extract(data,'$.events[#-2].step'),
                    json_extract(data,'$.events[#-1].node_id'),
                    json_extract(data,'$.error'),
                    CASE WHEN json_extract(data,'$.events[#-1].step')='map'
                         THEN json_extract(data,'$.question') END,
                    json_extract(data,'$.flow'),w.flow,
                    json_extract(data,'$.approval.tool.method'),
                    json_extract(data,'$.approval.decision'),
                    EXISTS(SELECT 1 FROM workflow_versions v
                           WHERE v.workflow=r.workflow AND v.version=r.version)
             FROM runs r LEFT JOIN workflows w ON w.id=r.workflow
             WHERE r.id=?1 AND (?2 IS NULL OR r.owner=?2)
               AND coalesce(json_extract(data,'$.status'),'failed')='failed'
               AND json_extract(data,'$.error') IS NOT NULL",
            )?;
            let mut rows = stmt.query(params![id, owner])?;
            let Some(row) = rows.next()? else {
                return Ok(None);
            };
            let version = row.get(1)?;
            let current_version = row.get(2)?;
            let draft = row.get::<_, String>(3)? == "studio";
            let flow: Flow = serde_json::from_str(row.get_ref(9)?.as_str()?)
                .context("无法读取运行快照 / Unable to read the run snapshot")?;
            let can_edit = draft
                && current_version == Some(version)
                && serde_json::from_str::<Flow>(row.get_ref(10)?.as_str()?)
                    .is_ok_and(|current| json!(current) == json!(flow))
                && retrieval::check_scope(&tx, &flow.document_ids).is_ok();
            Ok(Some(Failure {
                id,
                workflow: row.get(0)?,
                version,
                current_version,
                has_snapshot: row.get(13)?,
                draft,
                step: row
                    .get::<_, Option<String>>(4)?
                    .unwrap_or_else(|| "unknown".into()),
                previous: row.get(5)?,
                node_id: row.get(6)?,
                error: row.get(7)?,
                question: row.get(8)?,
                flow,
                can_edit,
                write_risk: row
                    .get::<_, Option<String>>(11)?
                    .is_some_and(|s| s != "GET")
                    && row.get::<_, Option<bool>>(12)? == Some(true),
            }))
        })
        .await?;
    run.ok_or_else(missing)
}

// Return an enum-like key and two display strings. The raw error is used only
// here and in matching the missing mapping; it may contain private input.
fn finding(run: &Failure, lang: Language) -> (&'static str, &'static str, &'static str) {
    let t = |zh, en| lang.text(zh, en);
    let error = run.error.as_str();
    match run.step.as_str() {
        _ if error.contains("审批通过后运行中断") => (
            "interrupted",
            t(
                "审批通过后执行中断，写入结果未知。",
                "Execution was interrupted after approval. The outcome is unknown.",
            ),
            t(
                "先用运行编号核对目标系统的回执，避免重复提交。",
                "Check the destination system for a receipt using the run ID. Avoid duplicate submissions.",
            ),
        ),
        "retrieve" if error.contains("文档已删除") => (
            "scope",
            t(
                "当前检索范围引用了已删除的文档。",
                "A document in the selected scope was deleted.",
            ),
            t(
                "在编排中逐项核对文档编号，重新选择获准使用的文档。清空列表会检索全部文档。",
                "Review document IDs in Settings and select only authorized documents. An empty list searches all documents.",
            ),
        ),
        "retrieve"
            if run.flow.retrieval != retrieval::Mode::Keyword
                && (error.contains("向量") || error.contains("forge-embed")) =>
        {
            (
                "embedding",
                t(
                    "向量服务或所选文档的索引在本次检索时不可用。",
                    "The embedding service or index was unavailable for this search.",
                ),
                t(
                    "在知识库检查向量服务和索引进度，必要时补齐向量。也可在原文档范围内改用关键词检索。",
                    "Check the embedding service and index progress in Knowledge base. Finish indexing or use keyword search in the same scope.",
                ),
            )
        }
        "retrieve" => (
            "retrieval",
            t("检索步骤未能完成查询。", "Search could not complete."),
            t(
                "在知识库用相同范围和关键词做检索测试，检查文档是否仍可用。",
                "Test the query in Knowledge base with the same scope and check document availability.",
            ),
        ),
        "map" if error.ends_with("对应的 JSON 路径不存在") => (
            "missing_pointer",
            t(
                "输入 JSON 中缺少映射指定的字段路径。",
                "The input JSON does not contain a mapped path.",
            ),
            t(
                "对照上一节点的输出逐层检查对象名、大小写和数组下标。若输入格式只变了这一次，优先修正输入。",
                "Check the previous output for object names, capitalization and array indices. For a one-off format change, correct the input first.",
            ),
        ),
        "map" if error.contains("不是有效的 JSON") => (
            "invalid_json",
            t(
                "变量映射收到的内容不是有效的 JSON。",
                "The mapping step did not receive valid JSON.",
            ),
            t(
                "检查输入或上一节点是否返回了说明文字、Markdown 代码围栏或不完整的 JSON。",
                "Check the input or previous output for commentary, Markdown fences or truncated JSON.",
            ),
        ),
        "map" | "json" | "template" => (
            "transform",
            t("数据转换未完成。", "Data transformation failed."),
            t(
                "检查变量是否在当前分支赋值，并核对嵌套深度、单字段大小及输出长度限制。",
                "Check variable definitions on this branch, nesting depth, field sizes and output length.",
            ),
        ),
        "branch" => (
            "condition",
            t(
                "条件节点无法比较当前值。",
                "The condition could not compare the current value.",
            ),
            t(
                "数值比较只接受有限数字。用映射和模板提取数字，去掉单位或外层 JSON。",
                "Numeric comparisons require a finite number. Extract the value without units or surrounding JSON.",
            ),
        ),
        "tool" | "agent" | "agent_tool" if error.contains("练习库存中没有这个商品") => (
            "practice_sku",
            t(
                "练习库存未找到该商品编号。",
                "The practice inventory did not recognize this SKU.",
            ),
            t(
                "直接查询可用 SKU-7、SKU-2 或 SKU-8。若上一步查询了订单，请先检查 data.found，再提取 /data/sku。",
                "Use SKU-7, SKU-2 or SKU-8 for a direct lookup. After an order lookup, check data.found and extract /data/sku.",
            ),
        ),
        "tool" | "agent" | "agent_tool" | "approval"
            if error.contains("缺少必填字段")
                || error.contains("未声明的字段")
                || error.contains("分组输入")
                || error.contains("工具的输入样例")
                || error.contains("应为 JSON 对象")
                || error.contains("应为数组")
                || (error.contains("应为 ") && error.ends_with(" 类型")) =>
        {
            (
                "tool_input",
                t(
                    "工具输入与声明的参数结构不一致。",
                    "The input does not match the tool's parameter schema.",
                ),
                t(
                    "对照工具的输入样例核对必填字段和类型。多个位置有同名参数时，用结构化输出分别生成 path、query 和 body 对象。",
                    "Check required fields and types against the tool's example. For repeated names in different locations, create separate path, query and body objects with structured output.",
                ),
            )
        }
        "tool" | "agent" | "agent_tool"
            if error.contains("工具未返回可解析的 JSON")
                || error.contains("工具响应缺少指定结果字段") =>
        {
            (
                "tool_output",
                t(
                    "工具已返回响应，但未能提取指定字段。",
                    "The tool responded, but the selected field could not be extracted.",
                ),
                t(
                    "对照已有回执检查响应格式和工具的结果路径，核对对象层级及数组下标。若是写入请求，请先确认是否已完成。",
                    "Compare a saved receipt with the expected response format and result pointer, including object nesting and array indices. Verify the outcome of any write first.",
                ),
            )
        }
        _ if error.contains("工具未配置令牌")
            || error.contains("工具不存在")
            || error.contains("工具请求方法与节点不匹配") =>
        {
            (
                "tool_binding",
                t(
                    "工具绑定或授权不再可用。",
                    "Tool binding or credentials are unavailable.",
                ),
                t(
                    "在业务工具中核对工具、请求方法和令牌状态。请管理员恢复授权，勿把令牌填入工作流。",
                    "Check the tool, method and credential status in Business tools. Ask an administrator to restore access without putting tokens in the workflow.",
                ),
            )
        }
        "generate" | "plan" | "agent" | "agent_tool" if error.contains("模型") => (
            "model",
            t(
                "模型请求或响应校验失败。",
                "The model request or response validation failed.",
            ),
            t(
                "在模型服务核对地址、模型名和访问权限。调用工具时还需模型支持工具选择。",
                "Check the endpoint, model ID and access in Model provider. Tool selection requires a model with tool calling support.",
            ),
        ),
        "approval" => (
            "approval",
            t(
                "审批前的请求检查或审批后的恢复失败。",
                "The approval check or resumption failed.",
            ),
            t(
                "核对审批记录、工具绑定和输入参数。保留人工审批步骤，不要在结果未知时重新提交。",
                "Inspect the approval record, tool binding and input parameters. Keep the approval step and avoid resubmitting an uncertain write.",
            ),
        ),
        "tool" | "agent_tool" | "agent" => (
            "tool",
            t(
                "业务工具或工具选择步骤执行失败。",
                "The tool call or tool selection failed.",
            ),
            t(
                "对照运行轨迹核对工具的输入结构、必填字段和服务状态。写入操作请先查原回执。",
                "Check the input schema, required fields and service status against the trace. For writes, check the original receipt first.",
            ),
        ),
        "output" => (
            "empty_output",
            t(
                "执行路径没有返回可用内容。",
                "The execution path produced no usable output.",
            ),
            t(
                "核对本次经过的分支及最后一个节点，确保每条路径都生成非空输出。",
                "Check the executed branch and final step. Each route should produce a non-empty output.",
            ),
        ),
        _ => (
            "runtime",
            t("此步骤未能完成。", "This step did not finish."),
            t(
                "检查最后一个成功步骤及失败节点的输入。对照当前草稿版本和服务配置排查。",
                "Inspect the last successful step and the failed step's input. Compare the current draft and service configuration.",
            ),
        ),
    }
}

struct Candidate {
    field: &'static str,
    label: String,
    before: String,
    after: String,
    explanation: &'static str,
    flow: Flow,
}

impl Candidate {
    fn change(&self, version: i64) -> Change {
        Change {
            version: Some(version),
            flow: Some(json!(self.flow)),
            yaml: None,
        }
    }
}

// Infer object paths only. Never choose an array element, copy a value into
// a workflow, or guess between two identically named fields.
fn unique_path(input: &str, old: &str) -> Option<String> {
    let leaf = old.rsplit_once('/')?.1;
    let value: Value = serde_json::from_str(input).ok()?;
    if value.pointer(old).is_some() || leaf.is_empty() {
        return None;
    }
    let mut stack = vec![(String::new(), &value, false)];
    let mut found = None;
    while let Some((prefix, v, in_array)) = stack.pop() {
        if let Some(items) = v.as_array() {
            // An identically named field in a list also makes the choice ambiguous.
            stack.extend(items.iter().map(|item| (String::new(), item, true)));
        }
        if let Some(obj) = v.as_object() {
            for (name, child) in obj {
                let escaped = name.replace('~', "~0").replace('/', "~1");
                let path = format!("{prefix}/{escaped}");
                if escaped == leaf {
                    if in_array
                        || found.is_some()
                        || path.len() > 512
                        || path.chars().any(char::is_control)
                    {
                        return None;
                    }
                    found = Some(path.clone());
                }
                if child.is_object() || child.is_array() {
                    stack.push((path, child, in_array));
                }
            }
        }
    }
    found
}

fn candidate(run: &Failure, category: &str, lang: Language) -> Option<Candidate> {
    if !run.can_edit || run.write_risk {
        return None;
    }
    // A new draft would also invalidate pending approvals on the old draft.
    if run.flow.graph.as_ref().is_some_and(|g| {
        g.bindings().next().is_some()
            || g.nodes
                .iter()
                .any(|n| matches!(n.action, Action::Approval { .. }))
    }) {
        return None;
    }
    let t = |zh, en| lang.text(zh, en);
    match category {
        "embedding" => {
            let mut flow = run.flow.clone();
            let before = match flow.retrieval {
                retrieval::Mode::Semantic => "semantic",
                retrieval::Mode::Hybrid => "hybrid",
                retrieval::Mode::Keyword => return None,
            };
            flow.retrieval = retrieval::Mode::Keyword;
            Some(Candidate {
                field: "retrieval",
                label: t("检索方式", "Retrieval mode").into(),
                before: before.into(),
                after: "keyword".into(),
                explanation: t(
                    "此工作流的所有检索节点将改用关键词。文档范围和 Top K 不变，命中结果与排序可能变化。",
                    "All retrieval steps will use keywords. Document scope and Top K stay unchanged. Matches and ranking may change.",
                ),
                flow,
            })
        }
        "missing_pointer" => {
            let mut flow = run.flow.clone();
            let g = flow.graph.as_mut()?;
            let id = run.node_id.as_deref()?;
            if id != g.start
                || !g.nodes.iter().all(|n| {
                    matches!(
                        n.action,
                        Action::Branch { .. }
                            | Action::Template { .. }
                            | Action::Map { .. }
                            | Action::Json { .. }
                    )
                })
            {
                return None;
            }
            let Action::Map { fields } = &mut g.nodes.iter_mut().find(|n| n.id == id)?.action
            else {
                return None;
            };
            let input = run.question.as_ref()?;
            let name = run
                .error
                .strip_prefix("变量 ")?
                .strip_suffix(" 对应的 JSON 路径不存在")?;
            let field = fields.iter_mut().find(|f| f.name == name)?;
            let before = field.pointer.clone();
            let after = unique_path(input, &before)?;
            field.pointer.clone_from(&after);
            // Check every mapping on this node, without executing the workflow.
            graph::extract(input, fields, &mut graph::Variables::new()).ok()?;
            Some(Candidate {
                field: "pointer",
                label: format!("{} · {name}", t("变量路径", "Variable path")),
                before,
                after,
                explanation: t(
                    "仅在本次输入中找到一个同名字段。此节点的映射可以读取该输入，请确认字段含义和今后使用的格式。",
                    "One field with the same name was found in this input. The node can extract all mappings. Verify the meaning and future input format.",
                ),
                flow,
            })
        }
        _ => None,
    }
}

fn now() -> Result<u64> {
    Ok(SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs())
}

// The browser receives only an expiry and a tag. No client-supplied patch is
// replayed. Bind the exact recomputed draft, principal, run and version.
fn payload(run: &Failure, fix: &Candidate, expiry: u64) -> Result<Vec<u8>> {
    Ok(serde_json::to_vec(&(
        auth::principal(),
        run.id,
        run.workflow,
        run.version,
        expiry,
        &fix.flow,
    ))?)
}

fn preview(run: &Failure, fix: &Candidate, key: &hmac::Key) -> Result<Value> {
    let expiry = now()? + 1800;
    let tag = hmac::sign(key, &payload(run, fix, expiry)?);
    Ok(json!({
        "field":fix.field,"label":fix.label,"before":fix.before,"after":fix.after,
        "explanation":fix.explanation,"proposal":format!("{expiry}.{}",BASE64.encode(tag.as_ref()))
    }))
}

fn step_type(step: &str) -> &str {
    match step {
        "input" | "plan" | "retrieve" | "generate" | "branch" | "template" | "map" | "json"
        | "approval" | "agent" | "agent_tool" | "tool" | "output" => step,
        _ => "unknown",
    }
}

async fn explain(app: &App, request: &Request, facts: Value) -> Result<model::Completion, Error> {
    let (p, key) = app.provider.read().await.clone();
    if request.expected_provider.as_ref() != Some(&p) {
        return Err(conflict());
    }
    p.validate()?;
    let _slot = app.slots.try_acquire().map_err(|_| {
        Error(
            StatusCode::TOO_MANY_REQUESTS,
            "模型繁忙，请稍后再试 / Model busy".into(),
        )
    })?;
    let system = request.language.text(
        "你是工作流排障助手。根据已知问题和本地检查建议，给出最多三条具体的核对步骤。每步说明查看什么、如何判断是否需要改配置。若有候选修复，说明什么情况下应保留原配置。只用中文纯文本。不可假设业务数据、要求凭据、绕过授权或审批、建议重复写入，或声称已执行修复。",
        "You diagnose failed workflows. Build on the finding and local guidance. Give up to three brief checks in plain English. Say what to inspect and when to keep the existing configuration. Never invent business data, request secrets, bypass permissions or approvals, recommend resubmitting writes, or claim to have fixed anything.",
    );
    let mut response =
        model::complete(&p.base, &key, &p.model, system, &facts.to_string(), 0.0).await?;
    if let Some((end, _)) = response.text.char_indices().nth(1200) {
        response.text.truncate(end);
        response.text.push('…');
    }
    Ok(response)
}

async fn diagnose(
    State(app): State<App>,
    Extension(key): Extension<hmac::Key>,
    Path(id): Path<i64>,
    Json(request): Json<Request>,
) -> Reply {
    let run = load(&app, id).await?;
    let lang = request.language;
    let (category, cause, advice) = finding(&run, lang);
    // A longer pointer can put a near-limit draft over the save limit.
    let fix = candidate(&run, category, lang).filter(|f| f.change(run.version).parse().is_ok());
    // Only allowlisted enums and static catalog text can reach the provider.
    // Raw messages, graph/node names, pointers, URLs and records stay local.
    let ai = if request.mode == Mode::Ai {
        let mut facts = json!({
            "category":category, "step":step_type(&run.step),
            "previous":run.previous.as_deref().map(step_type),
            "finding":cause, "guidance":advice, "candidate":fix.as_ref().map(|f| f.field)
        });
        if run.step == "retrieve" {
            facts["retrieval"] = json!(run.flow.retrieval);
        }
        Some(explain(&app, &request, facts).await?)
    } else {
        None
    };
    let preview = fix.as_ref().map(|f| preview(&run, f, &key)).transpose()?;
    let warning = if run.write_risk || category == "interrupted" {
        Some(lang.text("可能已发出写入请求。请核对外部系统回执，勿重复提交。", "A write may already have been sent. Check the external receipt before any further action."))
    } else if run.current_version.is_none() {
        Some(lang.text(
            "原工作流已删除，仅可查看诊断。",
            "The original workflow was deleted. This diagnosis is read-only.",
        ))
    } else if run.current_version != Some(run.version) {
        Some(lang.text(
            "当前草稿已变更。请先核对版本差异。",
            "The draft has changed. Compare versions before editing.",
        ))
    } else if !run.draft {
        Some(lang.text(
            "此记录来自已发布版本。请在草稿中核对配置。",
            "This run used a published version. Check the draft separately.",
        ))
    } else {
        None
    };
    Ok(Json(json!({
        "id":id,"workflow":run.workflow,"version":run.version,"current_version":run.current_version,
        "has_snapshot":run.has_snapshot,
        "step":step_type(&run.step),"node_id":run.node_id,"category":category,
        "cause":cause,"advice":advice,"warning":warning,
        "source":if ai.is_some() { "ai" } else { "local" },
        "ai_advice":ai.as_ref().map(|a| &a.text),"tokens":ai.as_ref().and_then(|a| a.tokens),"fix":preview
    })))
}

async fn confirm(
    State(app): State<App>,
    Extension(key): Extension<hmac::Key>,
    Path(id): Path<i64>,
    Json(input): Json<Confirm>,
) -> Reply {
    if !input.confirm {
        return Err(anyhow!("需要确认变更 / Confirmation required").into());
    }
    let run = load(&app, id).await?;
    let (category, _, _) = finding(&run, Language::Zh);
    let fix = candidate(&run, category, Language::Zh).ok_or_else(conflict)?;
    if run.version != input.version || input.proposal.len() > 96 {
        return Err(conflict());
    }
    let (timestamp, tag) = input.proposal.split_once('.').ok_or_else(conflict)?;
    let expiry = timestamp.parse::<u64>().map_err(|_| conflict())?;
    if timestamp != expiry.to_string() || expiry <= now()? {
        return Err(conflict());
    }
    hmac::verify(
        &key,
        &payload(&run, &fix, expiry)?,
        &BASE64.decode(tag).map_err(|_| conflict())?,
    )
    .map_err(|_| conflict())?;
    // save() rechecks bindings, document scope and version under the write lock.
    let _ = crate::save(
        State(app),
        Path(run.workflow),
        Json(fix.change(run.version)),
    )
    .await?;
    Ok(Json(json!({"id":run.workflow,"version":run.version+1})))
}
