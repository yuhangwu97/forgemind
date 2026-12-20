mod applications;
mod approvals;
mod auth;
mod automation;
mod conversation;
mod dashboard;
mod delivery;
mod designer;
mod diagnostics;
mod directory;
mod documents;
mod drafts;
mod dsh;
mod editing;
mod embedding;
mod execution;
mod forms;
mod graph;
mod history;
mod market;
mod mcp;
mod mcp_client;
mod model;
mod openapi;
mod practice;
mod providers;
mod rag;
mod release;
mod retrieval;
mod runtime;
mod tools;
mod versions;
mod web;
mod workflows;
mod workspace;

use anyhow::{Context, Result, anyhow, ensure};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Request, State},
    http::{HeaderValue, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post, put},
};
use runtime::{Flow, Provider};
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{env, path::PathBuf, sync::Arc};
use tokio::sync::{RwLock, Semaphore};

#[derive(Clone)]
struct App {
    path: Arc<PathBuf>,
    provider: Arc<RwLock<(Provider, String)>>,
    slots: Arc<Semaphore>,
    tool_keys: Arc<RwLock<tools::Keyring>>,
    departments: Option<Arc<designer::scenarios::Sandbox>>,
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
    auth::init(&db)?;
    applications::init(&db)?;
    directory::init(&db)?;
    history::init(&db)?;
    dashboard::init(&db)?;
    versions::init(&db)?;
    release::init(&db)?;
    providers::init(&db)?;
    market::init(&db)?;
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
    let mut keys = tools::Keyring::default();
    let departments = designer::scenarios::init(&mut db, &mut keys)?.map(Arc::new);
    tools::restore_gateways(&db, &mut keys)?;
    Ok(App {
        path: Arc::new(path),
        provider: Arc::new(RwLock::new((provider, key))),
        slots: Arc::new(Semaphore::new(3)),
        tool_keys: Arc::new(RwLock::new(keys)),
        departments,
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
            && h.get("x-forgemind").is_none_or(|v| v != "1"))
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
fn router(app: App, port: u16, origin: Option<String>, access: auth::Access) -> Router {
    Router::new()
        .merge(web::routes())
        .merge(applications::routes())
        .merge(auth::routes())
        .merge(release::routes())
        .merge(directory::routes())
        .merge(providers::routes())
        .merge(dsh::routes())
        .merge(market::routes())
        .merge(designer::scenarios::routes())
        .merge(documents::routes())
        .merge(workflows::routes())
        .merge(execution::routes())
        .merge(editing::routes())
        .merge(versions::routes())
        .merge(diagnostics::routes())
        .merge(delivery::routes())
        .merge(dashboard::routes())
        .merge(automation::routes())
        .merge(conversation::router())
        .route(
            "/health",
            get(|| async { Json(json!({"status":"ok","version":env!("CARGO_PKG_VERSION")})) }),
        )
        .route("/api/state", get(workspace::state))
        .route("/api/designer/preview", post(designer::preview))
        .route("/api/designer/advice", post(designer::advise))
        .route("/api/designer/rehearse", post(designer::rehearse))
        .route("/api/designer/practice", post(practice::install))
        .route(
            "/api/openapi/preview",
            post(openapi::preview).layer(DefaultBodyLimit::max(7 * 1024 * 1024)),
        )
        .route(
            "/api/tools/presets",
            get(tools::presets).post(tools::install_preset),
        )
        .route("/api/tools/gateway", post(tools::gateway))
        .route("/api/tools/import", post(tools::import))
        .route("/api/mcp/discover", post(mcp_client::discover))
        .route("/api/tools", get(tools::list).post(tools::create))
        .route("/api/tools/tokens", put(tools::set_tokens))
        .route("/api/tools/connection", put(tools::connect))
        .route("/api/tools/{id}/refresh", post(tools::refresh))
        .route("/api/tools/system", put(tools::name_system))
        .route("/api/tools/{id}/probe", post(tools::probe))
        .route("/api/tools/{id}", axum::routing::delete(tools::remove))
        .route("/api/tools/{id}/token", put(tools::set_token))
        .route("/api/runs/{id}/decision", post(approvals::decision))
        .route("/api/published/{id}/runs/{rid}", get(approvals::status))
        .route("/api/provider", put(configure))
        .route("/api/provider/test", post(test_model))
        .route(
            "/api/examples/openapi",
            get(|| async {
                Json(json!({"spec":include_str!("../examples/business-openapi.yaml")}))
            }),
        )
        .route("/api/approvals/waiting", get(approvals::waiting))
        .route("/api/runs", get(history::list))
        .route(
            "/api/runs/{id}",
            get(history::record).delete(history::remove_run),
        )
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
    tokio::spawn(delivery::worker(app.clone()));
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
