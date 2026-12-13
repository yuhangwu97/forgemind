mod approvals;
mod auth;
mod automation;
mod conversation;
mod designer;
mod editing;
mod embedding;
mod graph;
mod mcp;
mod mcp_client;
mod model;
mod openapi;
mod practice;
mod rag;
mod retrieval;
mod runtime;
mod tools;

use anyhow::{Context, Result, anyhow, ensure};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Multipart, Path, Query, Request, State},
    http::{HeaderValue, StatusCode},
    middleware::{self, Next},
    response::{Html, IntoResponse, Response},
    routing::{get, post, put},
};
use runtime::{Flow, Provider};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{env, path::PathBuf, sync::Arc};
use tokio::sync::{RwLock, Semaphore};

#[derive(Clone)]
struct App {
    path: Arc<PathBuf>,
    provider: Arc<RwLock<(Provider, String)>>,
    slots: Arc<Semaphore>,
    tool_keys: Arc<RwLock<std::collections::HashMap<String, String>>>,
    embedder: Option<embedding::Embedder>,
    index: Arc<retrieval::Index>,
}
impl App {
    async fn db<R, F>(&self, f: F) -> Result<R>
    where
        F: FnOnce(&mut Connection) -> Result<R> + Send + 'static,
        R: Send + 'static,
    {
        let file = self.path.clone();
        tokio::task::spawn_blocking(move || {
            let mut db = Connection::open(file.as_path())?;
            db.busy_timeout(std::time::Duration::from_secs(5))?;
            f(&mut db)
        })
        .await
        .context("本地数据库任务失败")?
    }
}
fn default_dir() -> PathBuf {
    if let Some(v) = env::var_os("FORGEMIND_HOME") {
        return v.into();
    }
    let home = PathBuf::from(env::var_os("HOME").unwrap_or_else(|| ".".into()));
    if cfg!(target_os = "macos") {
        home.join("Library/Application Support/ForgeMind/data")
    } else {
        home.join(".forgemind")
    }
}
fn init() -> Result<App> {
    let dir = default_dir();
    let mut builder = std::fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.recursive(true).create(&dir)?;
    let path = dir.join("studio.sqlite3");
    let mut db = Connection::open(&path)?;
    db.execute_batch("PRAGMA journal_mode=WAL;CREATE TABLE IF NOT EXISTS config(id INTEGER PRIMARY KEY,provider TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS workflows(id INTEGER PRIMARY KEY AUTOINCREMENT,version INTEGER DEFAULT 1,flow TEXT NOT NULL, published TEXT);
 CREATE TABLE IF NOT EXISTS runs(id INTEGER PRIMARY KEY AUTOINCREMENT,created INTEGER DEFAULT (unixepoch()),workflow INTEGER,version INTEGER,source TEXT,data TEXT NOT NULL);")?;
    db.execute_batch("CREATE INDEX IF NOT EXISTS pending_runs ON runs(json_extract(data,'$.status')) WHERE json_extract(data,'$.status')='waiting'")?;
    auth::init(&db)?;
    automation::init(&db)?;
    conversation::init(&db)?;
    tools::init(&db)?;
    rag::init(&db)?;
    retrieval::init(&db)?;
    let embedder = match env::var("FORGEMIND_EMBED_PORT") {
        Ok(value) if value != "0" => {
            let port: u16 = value
                .parse()
                .context("FORGEMIND_EMBED_PORT 必须为本机端口")?;
            ensure!(port > 0, "向量服务端口无效");
            Some(embedding::Embedder::new(port))
        }
        _ => None,
    };
    let tx = db.transaction()?;
    let default = Provider {
        base: "http://127.0.0.1:18789/v1".into(),
        model: "qwen-local".into(),
    };
    tx.execute(
        "INSERT OR IGNORE INTO config VALUES (1,?)",
        [serde_json::to_string(&default)?],
    )?;
    if tx.query_row("SELECT count(*) FROM workflows", [], |r| r.get::<_, i64>(0))? == 0 {
        for f in [Flow::new("知识库助手", true), Flow::new("原文检索", false)] {
            tx.execute(
                "INSERT INTO workflows(flow) VALUES(?)",
                [serde_json::to_string(&f)?],
            )?;
        }
    }
    let provider: Provider = serde_json::from_str(&tx.query_row(
        "SELECT provider FROM config WHERE id=1",
        [],
        |r| r.get::<_, String>(0),
    )?)?;
    tx.commit()?;
    let key = if env::var("FORGEMIND_KEY_BASE").ok().as_ref() == Some(&provider.base) {
        env::var("FORGEMIND_API_KEY").unwrap_or_default()
    } else {
        String::new()
    };
    Ok(App {
        path: Arc::new(path),
        provider: Arc::new(RwLock::new((provider, key))),
        slots: Arc::new(Semaphore::new(3)),
        tool_keys: Default::default(),
        embedder,
        index: Arc::new(retrieval::Index::default()),
    })
}
struct Error(StatusCode, String);
impl IntoResponse for Error {
    fn into_response(self) -> Response {
        (self.0, Json(json!({"error":self.1}))).into_response()
    }
}
impl From<anyhow::Error> for Error {
    fn from(e: anyhow::Error) -> Self {
        Self(StatusCode::BAD_REQUEST, e.to_string())
    }
}
type Reply = std::result::Result<Json<Value>, Error>;
fn missing() -> Error {
    Error(StatusCode::NOT_FOUND, "该记录不存在".into())
}
fn conflict() -> Error {
    Error(StatusCode::CONFLICT, "配置已变更，请刷新后重试".into())
}

async fn state(State(app): State<App>) -> Reply {
    let available = match &app.embedder {
        Some(e) => e.available().await,
        None => false,
    };
    let p = app.provider.read().await;
    let viewer = auth::current();
    let mut data = app
        .db(move |db| {
            let mut stmt = db.prepare(
                "SELECT id, version, flow, json_extract(published,'$.version'),
                    json_extract(published,'$.flow.name'),json_extract(published,'$.release')
               FROM workflows ORDER BY id",
            )?;
            let mut rows = stmt.query([])?;
            let mut entries = vec![];
            while let Some(row) = rows.next()? {
                let flow: Flow = serde_json::from_str(&row.get::<_, String>(2)?)?;
                let mut entry = json!({
                    "id": row.get::<_,i64>(0)?,
                    "version": row.get::<_,i64>(1)?,
                    "yaml": serde_yaml_ng::to_string(&flow)?,
                    "flow": flow,
                    "published": row.get::<_,Option<i64>>(3)?,
                    "published_name": row.get::<_,Option<String>>(4)?,
                });
                if let Some(revision) = row.get::<_, Option<String>>(5)? {
                    entry["published_revision"] = json!(revision);
                }
                entries.push(entry);
            }
            let tx = db.unchecked_transaction()?;
            let counts = retrieval::stats(&tx)?;
            let waiting: i64 = tx.query_row(
                "SELECT count(*) FROM runs WHERE json_extract(data,'$.status')='waiting' AND (?1 IS NULL OR owner=?1)",
                [(viewer.role=="editor").then_some(viewer.name)],
                |r| r.get(0),
            )?;
            let mut docs = vec![];
            let mut indexed = 0usize;
            let mut total = 0usize;
            for doc in rag::list(&tx)? {
                let n = counts.get(&doc.id).copied().unwrap_or_default();
                indexed += n;
                total += doc.chunks;
                let mut d = json!(doc);
                d["indexed"] = json!(n);
                docs.push(d);
            }
            Ok(
                json!({"waiting":waiting,"flows":entries,"docs":docs,"embedding":{
                    "model":embedding::MODEL_ID, "total":total, "indexed":indexed,
                    "available":available
                }}),
            )
        })
        .await?;
    data["embedding"]["enabled"] = json!(app.embedder.is_some());
    data["approver_protected"] = json!(approvals::protected());
    data["version"] = json!(env!("CARGO_PKG_VERSION"));
    data["embedding"]["running"] = json!(app.index.running());
    data["embedding"]["error"] = json!(*app.index.error.read().await);
    data["me"] = json!(auth::current());
    if auth::current().role == "admin" {
        data["executable"] = json!(std::env::current_exe().context("无法获取运行路径")?);
    }
    data["provider"] = json!(p.0);
    data["has_key"] = json!(!p.1.is_empty());
    Ok(Json(data))
}
#[derive(Deserialize)]
struct SetProvider {
    provider: Provider,
    key: Option<String>,
}
async fn configure(State(app): State<App>, Json(set): Json<SetProvider>) -> Reply {
    set.provider.validate()?;
    let mut current = app.provider.write().await;
    let key = set.key.unwrap_or_else(|| {
        if set.provider.base == current.0.base {
            current.1.clone()
        } else {
            String::new()
        }
    });
    let data = json!(set.provider).to_string();
    app.db(move |db| {
        db.execute("UPDATE config SET provider=? WHERE id=1", [data])?;
        Ok(())
    })
    .await?;
    *current = (set.provider, key);
    Ok(Json(json!({"saved":true})))
}
async fn test_model(State(app): State<App>) -> Reply {
    let (p, key) = app.provider.read().await.clone();
    let _slot = app
        .slots
        .try_acquire()
        .map_err(|_| anyhow!("模型繁忙，请稍后再试"))?;
    let result = model::complete(&p.base, &key, &p.model, "请简短回答。", "只回复 OK", 0.).await?;
    Ok(Json(json!({"text":result.text,"tokens":result.tokens})))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    version: Option<i64>,
    flow: Option<Value>,
    yaml: Option<String>,
}
struct Definition {
    flow: Flow,
    has_scope: bool,
    has_mode: bool,
}
impl Change {
    fn parse(self) -> Result<Definition> {
        let value = match (self.flow, self.yaml) {
            (Some(f), None) => f,
            (None, Some(y)) => {
                ensure!(y.len() <= 256 * 1024, "配置文件超过 256 KiB");
                serde_yaml_ng::from_str(&y)?
            }
            _ => anyhow::bail!("只接受一种工作流定义"),
        };
        let has_scope = value.get("document_ids").is_some();
        let has_mode = value.get("retrieval").is_some();
        let flow: Flow = serde_json::from_value(value)?;
        flow.validate()?;
        ensure!(
            serde_yaml_ng::to_string(&flow)?.len() <= 256 * 1024,
            "工作流配置超过 256 KiB"
        );
        Ok(Definition {
            flow,
            has_scope,
            has_mode,
        })
    }
}
async fn templates() -> Reply {
    let examples = [
        (
            "工单按关键词交给财务或客服，共用一个摘要。无需模型和文档。",
            include_str!("../examples/ticket-router.yaml"),
            "",
        ),
        (
            "命中资料时调用模型，未命中时提示补充信息。",
            include_str!("../examples/knowledge-router.yaml"),
            "",
        ),
        (
            "汇总带来源的原文，查无结果时给出提示。无需生成模型。",
            include_str!("../examples/source-lookup.yaml"),
            "",
        ),
        (
            "Agent 选择是否查物流，人工核对后创建工单。需绑定 GET、POST 两个工具。",
            include_str!("../examples/order-approval.yaml"),
            "",
        ),
        (
            "把嵌套客户资料转换为标准字段。无需模型或工具，保留数字与数组。",
            include_str!("../examples/normalize-lead.yaml"),
            r#"{"account":{"name":"云杉工作室","tags":["试用","设计"],"seats":12},"channel":"官网"}"#,
        ),
        (
            "根据订单号查商品，再使用商品编号查库存。按顺序绑定订单、库存两个只读工具，均保留完整 JSON。",
            include_str!("../examples/order-inventory.yaml"),
            "FM1024",
        ),
        (
            "将客户与席位数整理成工单，审批后写入，返回结构化回执。绑定创建客服工单，保留完整 JSON。",
            include_str!("../examples/sales-intake.yaml"),
            r#"{"company":"云杉工作室","seats":12}"#,
        ),
        (
            "按商品编号生成库存报告。绑定库存 GET 或只读 MCP stock_lookup，保留完整 JSON。",
            include_str!("../examples/stock-report.yaml"),
            "SKU-7",
        ),
        (
            "模型决定调用顺序，最多查询三次。依次绑定订单查询与库存查询。",
            include_str!("../examples/business-agent.yaml"),
            "先用订单号 FM1024 查订单，再用订单返回的 sku 查询库存",
        ),
    ];
    let mut result = Vec::new();
    for (description, yaml, sample) in examples {
        let flow: Flow = serde_yaml_ng::from_str(yaml).context("内置模板读取失败")?;
        flow.validate()?;
        result.push(json!({"description":description,"flow":flow,"sample":sample}));
    }
    Ok(Json(json!(result)))
}
async fn preview(Json(change): Json<Change>) -> Reply {
    // A template can come from another workspace. Its document IDs are not
    // looked up here. The editor maps them to local documents before creating.
    Ok(Json(json!(change.parse()?.flow)))
}
async fn create(State(app): State<App>, Json(change): Json<Change>) -> Reply {
    let f = change.parse()?.flow;
    let id = app
        .db(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            retrieval::check_scope(&tx, &f.document_ids)?;
            approvals::check_bindings(&tx, &f)?;
            tx.execute(
                "INSERT INTO workflows(flow) VALUES (?)",
                [serde_json::to_string(&f)?],
            )?;
            let id = tx.last_insert_rowid();
            tx.commit()?;
            Ok(id)
        })
        .await?;
    Ok(Json(json!({"id":id})))
}
async fn save(State(app): State<App>, Path(id): Path<i64>, Json(change): Json<Change>) -> Reply {
    let v = change.version;
    let Definition {
        flow: f,
        has_scope,
        has_mode,
    } = change.parse()?;
    let n = app
        .db(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            // Old definitions are valid, but their missing fields must never
            // silently clear a scope or switch an existing retrieval mode.
            if !has_scope || !has_mode || f.graph.is_none() {
                let Some(raw) = tx.query_row(
                    "SELECT flow FROM workflows WHERE id=? AND version=?",
                    params![id, v], |row| row.get::<_, String>(0)
                ).optional()? else { return Ok(0) };
                let old: Flow = serde_json::from_str(&raw)?;
                ensure!(old.graph.is_none() || f.graph.is_some(),
                    "不能省略已保存的节点图。如需使用固定流程，请新建工作流。");
                ensure!(has_scope || old.document_ids.is_empty(),
                    "此流程已指定文档，请保留 document_ids。如需改为全部文档，请明确填写 document_ids: []。");
                ensure!(has_mode || old.retrieval == retrieval::Mode::Keyword,
                    "请保留 retrieval 字段并明确指定检索方式。");
            }
            retrieval::check_scope(&tx, &f.document_ids)?;
            approvals::check_bindings(&tx, &f)?;
            let n = tx.execute(
                "UPDATE workflows SET flow=?,version=version+1 WHERE id=? AND version=?",
                params![serde_json::to_string(&f)?, id, v],
            )?;
            tx.commit()?;
            Ok(n)
        })
        .await?;
    if n == 0 {
        return Err(conflict());
    }
    Ok(Json(json!({"id":id})))
}
#[derive(Deserialize)]
struct Removal {
    version: i64,
}
async fn remove_flow(State(app): State<App>, Path(id): Path<i64>, Json(r): Json<Removal>) -> Reply {
    let changed = app
        .db(move |db| {
            Ok(db.execute(
                "DELETE FROM workflows WHERE id=? AND version=?
           AND published IS NULL AND (SELECT count(*) FROM workflows)>1",
                params![id, r.version],
            )?)
        })
        .await?;
    if changed == 0 {
        return Err(Error(
            StatusCode::CONFLICT,
            "只能删除未发布的最新草稿，并需保留至少一个工作流。".into(),
        ));
    }
    Ok(Json(json!({"deleted":true})))
}

#[derive(Deserialize)]
struct Publish {
    expected_provider: Option<Provider>,
    // 0 means unpublished. Legacy clients do not send this precondition.
    expected_published: Option<i64>,
    expected_revision: Option<String>,
    version: i64,
    enabled: bool,
}
async fn publish(State(app): State<App>, Path(id): Path<i64>, Json(input): Json<Publish>) -> Reply {
    let p = app.provider.read().await;
    if input.enabled
        && input
            .expected_provider
            .is_some_and(|current| current != p.0)
    {
        return Err(conflict());
    }
    let provider = json!(p.0).to_string();
    let n = app
        .db(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if input.enabled {
                let raw: Option<String> = tx
                    .query_row(
                        "SELECT flow FROM workflows WHERE id=? AND version=?",
                        [id, input.version],
                        |r| r.get(0),
                    )
                    .optional()?;
                if let Some(raw) = raw {
                    let flow: Flow = serde_json::from_str(&raw)?;
                    flow.validate()?;
                    retrieval::check_scope(&tx, &flow.document_ids)?;
                    approvals::check_bindings(&tx, &flow)?;
                }
            }
            let sql = "UPDATE workflows SET published = CASE WHEN ?
            THEN json_object('release',lower(hex(randomblob(16))),'version',version,'flow',json(flow),'provider',json(?))
            END WHERE id=? AND version=?
            AND (?5 IS NULL OR coalesce(json_extract(published,'$.version'),0)=?5)
            AND (?6 IS NULL OR coalesce(json_extract(published,'$.release'),'')=?6)";
            let n = tx.execute(
                sql,
                params![
                    input.enabled,
                    provider,
                    id,
                    input.version,
                    input.expected_published,
                    input.expected_revision
                ],
            )?;
            tx.commit()?;
            Ok(n)
        })
        .await?;
    if n == 0 {
        return Err(conflict());
    }
    Ok(Json(json!({"enabled":input.enabled})))
}
async fn published(State(app): State<App>) -> Reply {
    let list = app
        .db(|db| {
            let mut stmt = db.prepare(
                "SELECT id,json_extract(published,'$.flow.name') FROM workflows
               WHERE published IS NOT NULL ORDER BY id",
            )?;
            let rows = stmt.query_map([], |r| {
                Ok(json!({"id": r.get::<_,i64>(0)?, "name": r.get::<_,String>(1)?}))
            })?;
            Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
        })
        .await?;
    Ok(Json(json!(list)))
}
async fn published_app(State(app): State<App>, Path(id): Path<i64>) -> Reply {
    let info = app
        .db(move |db| {
            Ok(db.query_row(
            "SELECT json_extract(published,'$.flow.name'),json_extract(published,'$.version'),
             EXISTS (SELECT 1 FROM json_each(published,'$.flow.graph.nodes') n WHERE json_extract(n.value,'$.kind') IN ('tool','agent_tool','agent')),
             EXISTS (SELECT 1 FROM json_each(published,'$.flow.graph.nodes') n WHERE json_extract(n.value,'$.kind')='approval')
             FROM workflows WHERE id=? AND published IS NOT NULL",
            [id],
            |r| {
                let mut info = json!({"id":id, "name":r.get::<_,String>(0)?, "version":r.get::<_,i64>(1)?});
                let mut notice = String::new();
                if r.get::<_,bool>(2)? { notice.push_str("输入可能发送给业务接口。"); }
                if r.get::<_,bool>(3)? { notice.push_str("等待审批时请勿重复提交。"); }
                if !notice.is_empty() { info["notice"]=json!(notice); }
                Ok(info)
            },
        ).optional()?)
        })
        .await?
        .ok_or_else(missing)?;
    Ok(Json(info))
}
async fn upload(State(app): State<App>, mut data: Multipart) -> Reply {
    let field = data
        .next_field()
        .await
        .map_err(|_| anyhow!("无法解析上传内容"))?
        .context("请选择文件")?;
    let name = field.file_name().context("缺少文件名")?.to_owned();
    let bytes = field
        .bytes()
        .await
        .map_err(|_| anyhow!("文件读取失败，每份不能超过 10 MiB"))?;
    let d = app.db(move |db| rag::import(db, &name, &bytes)).await?;
    if app.embedder.is_some() {
        app.index.notify()
    }
    Ok(Json(json!(d)))
}
async fn doc(State(app): State<App>, Path(id): Path<i64>) -> Reply {
    let (doc, body) = app
        .db(move |db| rag::get(db, id))
        .await?
        .ok_or_else(missing)?;
    Ok(Json(json!({"doc":doc,"body":body})))
}
async fn remove_doc(State(app): State<App>, Path(id): Path<i64>) -> Reply {
    if !app.db(move |db| rag::delete(db, id)).await? {
        return Err(missing());
    }
    Ok(Json(json!({"deleted":true})))
}
#[derive(Deserialize)]
struct Search {
    query: String,
    k: usize,
    #[serde(default)]
    retrieval: retrieval::Mode,
    #[serde(default)]
    document_ids: Vec<i64>,
}
async fn index(State(app): State<App>) -> Reply {
    let n = app.index.fill(&app).await?;
    Ok(Json(json!({"indexed":n})))
}
async fn search(State(app): State<App>, Json(input): Json<Search>) -> Reply {
    if !(1..=8).contains(&input.k) || input.query.trim().is_empty() || input.query.len() > 16384 {
        return Err(anyhow!("请检查关键词或 Top K").into());
    }
    let hits = retrieval::search(
        &app,
        input.query,
        input.k,
        input.retrieval,
        input.document_ids,
    )
    .await?;
    Ok(Json(json!(hits)))
}
#[derive(Deserialize)]
struct Question {
    conversation_id: Option<String>,
    expected_provider: Option<Provider>,
    question: String,
    version: Option<i64>,
}
async fn draft(State(app): State<App>, Path(id): Path<i64>, Json(q): Json<Question>) -> Reply {
    execute(app, id, q, false).await
}
async fn live(State(app): State<App>, Path(id): Path<i64>, Json(q): Json<Question>) -> Reply {
    execute(app, id, q, true).await
}
async fn execute(app: App, id: i64, q: Question, live: bool) -> Reply {
    let _slot = app.slots.try_acquire().map_err(|_| {
        Error(
            StatusCode::TOO_MANY_REQUESTS,
            "同时最多运行 3 个任务".into(),
        )
    })?;
    let question = q.question.trim().to_owned();
    if question.is_empty() || question.chars().count() > 4000 {
        return Err(anyhow!("问题应为 1 到 4000 字").into());
    }
    let (provider, key) = app.provider.read().await.clone();
    let (version, f, expected, release) = app
        .db(move |db| {
            let sql = if live {
                "SELECT json_extract(published,'$.version'),json_extract(published,'$.flow'),
                    json_extract(published,'$.provider'),json_extract(published,'$.release')
               FROM workflows WHERE id=? AND published IS NOT NULL"
            } else {
                "SELECT version,flow,NULL,NULL FROM workflows WHERE id=?"
            };
            Ok(db
                .query_row(sql, [id], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, Option<String>>(2)?,
                        r.get::<_, Option<String>>(3)?,
                    ))
                })
                .optional()?)
        })
        .await?
        .ok_or_else(missing)?;
    let flow: Flow = serde_json::from_str(&f).context("工作流读取失败")?;
    flow.validate()?;
    if !live && flow.uses_model() && q.expected_provider.is_some_and(|p| p != provider) {
        return Err(conflict());
    }
    if q.version.is_some_and(|v| v != version) {
        return Err(conflict());
    }
    if let Some(snapshot) = expected
        && flow.uses_model()
        && json!(provider)
            != serde_json::from_str::<Value>(&snapshot).context("模型快照读取失败")?
    {
        return Err(Error(
            StatusCode::CONFLICT,
            "模型配置已更改，请核对后重新发布".into(),
        ));
    }
    let source = if live { "api" } else { "studio" };
    let owner = auth::principal();
    let turn = conversation::begin(
        &app,
        q.conversation_id,
        id,
        version,
        source,
        release.as_deref(),
        &provider,
    )
    .await?;
    let run = runtime::run_with_history(&app, flow, question, provider, &key, turn.history()).await;
    let raw = approvals::stored(&run, &release);
    let rid = app
        .db(move |db| {
            let tx = db.transaction()?;
            tx.execute(
                "INSERT INTO runs(workflow,version,source,data,owner) VALUES(?,?,?,?,?)",
                params![id, version, source, raw, owner],
            )?;
            let rid = tx.last_insert_rowid();
            turn.finish(&tx, rid)?;
            tx.commit()?;
            Ok(rid)
        })
        .await?;
    let mut result = json!(run);
    result["id"] = json!(rid);
    result["version"] = json!(version);
    if live && let Some(error) = run.error {
        return Err(Error(StatusCode::BAD_GATEWAY, error));
    }
    if live && (run.approval.is_some() || auth::current().role == "runner") {
        return Ok(Json(approvals::receipt(&result)));
    }
    if run.approval.is_some() {
        result["source"] = json!(source);
        result["workflow"] = json!(id);
    }
    Ok(Json(result))
}
#[derive(Deserialize)]
struct HistoryFilter {
    #[serde(default)]
    approvals: bool,
}
async fn history(State(app): State<App>, Query(filter): Query<HistoryFilter>) -> Reply {
    let viewer = auth::current();
    let data=app.db(move |db| {
            let columns = "SELECT id,created,workflow,version,source,json_extract(data,'$.flow.name'),
               substr(json_extract(data,'$.question'),1,128),json_extract(data,'$.ms'),
               json_extract(data,'$.tokens'),json_extract(data,'$.error') IS NOT NULL,
               coalesce(json_extract(data,'$.status'), CASE WHEN json_extract(data,'$.error') IS NULL THEN 'succeeded' ELSE 'failed' END), owner, reviewer
             FROM runs WHERE (?1 IS NULL OR owner=?1)";
            let suffix = if filter.approvals || viewer.role=="reviewer" {
                "AND json_type(data,'$.approval')='object'
                 ORDER BY CASE json_extract(data,'$.status') WHEN 'waiting' THEN 0 WHEN 'processing' THEN 1 ELSE 2 END, id DESC
                 LIMIT 200 + (SELECT count(*) FROM runs WHERE json_extract(data,'$.status') IN ('waiting','processing'))"
            } else {
                "ORDER BY id DESC LIMIT 200"
            };
            let mut stmt = db.prepare(&format!("{columns} {suffix}"))?;
            let rows = stmt.query_map([ (viewer.role=="editor").then_some(viewer.name) ], |r| {
                Ok(json!({
                   "owner":r.get::<_,String>(11)?,"reviewer":r.get::<_,Option<String>>(12)?,
                   "id": r.get::<_,i64>(0)?, "created": r.get::<_,i64>(1)?,
                   "workflow": r.get::<_,i64>(2)?, "version": r.get::<_,i64>(3)?,
                   "source": r.get::<_,String>(4)?, "name": r.get::<_,String>(5)?,
                   "question": r.get::<_,String>(6)?, "ms": r.get::<_,i64>(7)?,
                   "tokens": r.get::<_,Option<u64>>(8)?, "failed": r.get::<_,bool>(9)?, "status": r.get::<_,String>(10)?
                }))
            })?;
            Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
        })
        .await?;
    Ok(Json(json!(data)))
}
async fn record(State(app): State<App>, Path(id): Path<i64>) -> Reply {
    let viewer = auth::current();
    let (data, v, source, workflow, owner, reviewer) = app.db(move|db|{
        Ok(db.query_row("SELECT data,version,source,workflow,owner,reviewer FROM runs WHERE id=? AND (? IS NULL OR owner=?) AND (?=0 OR json_type(data,'$.approval')='object')",
            params![id,(viewer.role=="editor").then_some(&viewer.name),viewer.name,viewer.role=="reviewer"],
            |r|Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?,r.get::<_,String>(2)?, r.get::<_,i64>(3)?,r.get::<_,String>(4)?,r.get::<_,Option<String>>(5)?))).optional()?)
    }).await?.ok_or_else(missing)?;
    let mut r: Value = serde_json::from_str(&data).context("历史记录解析失败")?;
    if let Some(obj) = r.as_object_mut() {
        obj.remove("release");
        approvals::hide_binding(obj);
    }
    r["id"] = json!(id);
    r["version"] = json!(v);
    if owner != "local" || auth::current().team {
        r["owner"] = json!(owner);
        r["reviewer"] = json!(reviewer);
    }
    if r["approval"].is_object() {
        r["source"] = json!(source);
        r["workflow"] = json!(workflow);
    }
    if r["status"].is_null() {
        r["status"] = json!(if r["error"].is_null() {
            "succeeded"
        } else {
            "failed"
        });
    }
    Ok(Json(r))
}
async fn remove_run(State(app): State<App>, Path(id): Path<i64>) -> Reply {
    let removed = app.db(move |db| {
        Ok(db.execute("DELETE FROM runs WHERE id=? AND coalesce(json_extract(data,'$.status'),'') NOT IN ('waiting','processing')", [id])?)
    })
    .await?;
    if removed == 0 {
        return Err(Error(
            StatusCode::CONFLICT,
            "运行不存在、待审批或仍在执行，无法删除".into(),
        ));
    }
    Ok(Json(json!({"deleted":true})))
}

async fn local_only(
    State((port, origin)): State<(u16, Option<String>)>,
    req: Request,
    next: Next,
) -> Response {
    let h = req.headers();
    let host = h
        .get("host")
        .and_then(|x| x.to_str().ok())
        .unwrap_or_default();
    let expected = if origin
        .as_deref()
        .is_some_and(|s| s.strip_prefix("https://") == Some(host))
    {
        format!("https://{host}")
    } else if host == format!("localhost:{port}") || host == format!("127.0.0.1:{port}") {
        format!("http://{host}")
    } else {
        return StatusCode::FORBIDDEN.into_response();
    };
    let matched = req
        .extensions()
        .get::<axum::extract::MatchedPath>()
        .map(|p| p.as_str())
        .unwrap_or("");
    if h.get("origin").is_some_and(|v| v != expected.as_str())
        || ((matched.starts_with("/api/") || req.uri().path().starts_with("/api/"))
            && !h.get("x-forgemind").is_some_and(|v| v == "1"))
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let mut r = next.run(req).await;
    for (key, val) in [
        ("cache-control", "no-store"),
        ("x-content-type-options", "nosniff"),
        (
            "content-security-policy",
            "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
        ),
    ] {
        r.headers_mut().insert(key, HeaderValue::from_static(val));
    }
    r
}
fn ui_assets() -> Router<App> {
    let mut routes = Router::new();
    macro_rules! assets {
  ($mime:literal, $($name:literal),+)=>{$(
    routes=routes.route(concat!("/",$name),get(||async{([("content-type",concat!($mime,"; charset=utf-8"))],include_str!(concat!("../web/",$name)))}));
  )+};
 }
    assets!(
        "text/javascript",
        "app.js",
        "graph.js",
        "workflow.js",
        "published.js",
        "connectors.js",
        "tools.js",
        "team.js",
        "i18n.js",
        "tools-en.js",
        "graph-en.js",
        "designer.js",
        "editing.js",
        "workspace.js"
    );
    assets!(
        "text/css",
        "graph.css",
        "tools.css",
        "team.css",
        "designer.css",
        "editing.css",
        "workspace.css"
    );
    routes
}
fn router(app: App, port: u16, origin: Option<String>, access: auth::Access) -> Router {
    Router::new()
        .merge(auth::routes())
        .merge(editing::routes())
        .merge(automation::routes())
        .merge(conversation::router())
        .route(
            "/health",
            get(|| async { Json(json!({"status":"ok","version":env!("CARGO_PKG_VERSION")})) }),
        )
        .route(
            "/",
            get(|| async { Html(include_str!("../web/index.html")) }),
        )
        .route(
            "/app/{id}",
            get(|| async { Html(include_str!("../web/published.html")) }),
        )
        .merge(ui_assets())
        .route(
            "/guide.md",
            get(|| async { include_str!("../examples/入门指南.md") }),
        )
        .route("/api/state", get(state))
        .route("/api/designer/preview", post(designer::preview))
        .route("/api/designer/practice", post(practice::install))
        .route(
            "/api/openapi/preview",
            post(openapi::preview).layer(DefaultBodyLimit::max(7 * 1024 * 1024)),
        )
        .route("/api/tools/import", post(tools::import))
        .route("/api/mcp/discover", post(mcp_client::discover))
        .route("/api/tools", get(tools::list).post(tools::create))
        .route("/api/tools/{id}", axum::routing::delete(tools::remove))
        .route("/api/tools/{id}/token", put(tools::set_token))
        .route("/api/runs/{id}/decision", post(approvals::decision))
        .route("/api/published/{id}/runs/{rid}", get(approvals::status))
        .route("/api/provider", put(configure))
        .route("/api/provider/test", post(test_model))
        .route(
            "/api/docs",
            post(upload).layer(DefaultBodyLimit::max(11 * 1024 * 1024)),
        )
        .route("/api/docs/{id}", get(doc).delete(remove_doc))
        .route("/api/index", post(index))
        .route("/api/search", post(search))
        .route(
            "/api/examples/openapi",
            get(|| async {
                Json(json!({"spec":include_str!("../examples/business-openapi.yaml")}))
            }),
        )
        .route("/api/templates", get(templates))
        .route("/api/templates/preview", post(preview))
        .route("/api/flows", post(create))
        .route("/api/flows/{id}", put(save).delete(remove_flow))
        .route("/api/flows/{id}/publish", put(publish))
        .route("/api/flows/{id}/run", post(draft))
        .route("/api/published", get(published))
        .route("/api/published/{id}", get(published_app))
        .route("/api/published/{id}/run", post(live))
        .route("/api/approvals/waiting", get(approvals::waiting))
        .route("/api/runs", get(history))
        .route("/api/runs/{id}", get(record).delete(remove_run))
        .layer(middleware::from_fn_with_state(access, auth::check))
        .layer(middleware::from_fn_with_state((port, origin), local_only))
        .with_state(app)
}
#[tokio::main]
async fn main() -> Result<()> {
    let port: u16 = env::var("FORGEMIND_PORT")
        .unwrap_or_else(|_| "18788".into())
        .parse()?;
    ensure!(port > 0, "FORGEMIND_PORT 不能为 0");
    match env::args().nth(1).as_deref() {
        Some("mcp") => return mcp::serve(port).await,
        Some("health") => {
            let client = reqwest::Client::builder()
                .no_proxy()
                .timeout(std::time::Duration::from_secs(3))
                .build()?;
            client
                .get(format!("http://127.0.0.1:{port}/health"))
                .send()
                .await?
                .error_for_status()?;
            return Ok(());
        }
        None | Some("start") => {}
        _ => anyhow::bail!("Usage: forgemind [start|mcp|health]"),
    }
    let app = init()?;
    let bind = env::var("FORGEMIND_BIND").unwrap_or_else(|_| "127.0.0.1".into());
    let origin = env::var("FORGEMIND_ORIGIN").ok().filter(|s| !s.is_empty());
    if let Some(s) = &origin {
        let url = reqwest::Url::parse(s)?;
        ensure!(
            url.scheme() == "https" && url.origin().ascii_serialization() == *s,
            "FORGEMIND_ORIGIN 需要完整 HTTPS 来源，不含路径"
        );
    }
    let team = auth::Access::requested()?;
    ensure!(
        matches!(bind.as_str(), "127.0.0.1" | "0.0.0.0"),
        "FORGEMIND_BIND 仅支持 127.0.0.1 或 0.0.0.0"
    );
    ensure!(
        team || (bind == "127.0.0.1" && origin.is_none()),
        "对外监听必须开启团队模式"
    );
    let listener = tokio::net::TcpListener::bind((bind.as_str(), port))
        .await
        .context("端口被占用，请检查已有服务或设置 FORGEMIND_PORT")?;
    let _workspace = approvals::recover(&app, team)?;
    let access = auth::Access::new(&app, origin.is_some(), team)?;
    tokio::spawn(automation::worker(app.clone()));
    eprintln!(
        "ForgeMind Studio  http://127.0.0.1:{port}  ·  {}",
        app.path.display()
    );
    if app.embedder.is_some() {
        tokio::spawn(retrieval::Index::worker(app.clone()));
        app.index.notify();
    }
    axum::serve(listener, router(app, port, origin, access)).await?;
    Ok(())
}
