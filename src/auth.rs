//! One shared workspace. Team mode is sticky for a database once enabled.
//! All machine keys are random. Browser sessions use independent, short-lived IDs.
use crate::{App, Error, Reply, missing};
use anyhow::{Result, ensure};
use axum::{
    Json, Router,
    extract::{MatchedPath, Path, Request, State},
    http::{HeaderMap, Method, StatusCode, header},
    middleware::Next,
    response::{Html, IntoResponse, Response},
    routing::{delete, get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    env,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

tokio::task_local! { static USER: Identity; }
#[derive(Clone, Serialize)]
pub struct Identity {
    pub name: String,
    pub role: String,
    pub team: bool,
}
fn local() -> Identity {
    Identity {
        name: "local".into(),
        role: "admin".into(),
        team: false,
    }
}
pub fn current() -> Identity {
    USER.try_with(Clone::clone).unwrap_or_else(|_| local())
}
pub fn principal() -> String {
    current().name
}

pub fn init(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS members(
 name TEXT PRIMARY KEY,role TEXT NOT NULL, digest BLOB UNIQUE,created INTEGER NOT NULL DEFAULT(unixepoch()));
 CREATE TABLE IF NOT EXISTS workspace_policy(id INTEGER PRIMARY KEY CHECK(id=1));")?;
    for (name, def) in [
        ("owner", "TEXT NOT NULL DEFAULT 'local'"),
        ("reviewer", "TEXT"),
    ] {
        if !db.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('runs') WHERE name=?)",
            [name],
            |r| r.get::<_, bool>(0),
        )? {
            db.execute_batch(&format!("ALTER TABLE runs ADD COLUMN {name} {def}"))?;
        }
    }
    Ok(())
}

type Hash = [u8; 32];
fn hash(key: &str) -> Hash {
    Sha256::digest(key.as_bytes()).into()
}
fn random() -> Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| anyhow::anyhow!("无法生成密钥"))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}
#[derive(Clone)]
struct Session {
    digest: Hash,
    expires: Instant,
}
#[derive(Clone)]
pub struct Access {
    app: App,
    root: Option<Hash>,
    sessions: Arc<Mutex<HashMap<Hash, Session>>>,
    secure: bool,
}
impl Access {
    pub fn requested() -> Result<bool> {
        let team = match env::var("FORGEMIND_TEAM").as_deref() {
            Ok("1") => true,
            Ok("0") | Err(_) => false,
            _ => anyhow::bail!("FORGEMIND_TEAM 仅支持 0 或 1"),
        } || env::var_os("FORGEMIND_ADMIN_TOKEN").is_some();
        Ok(team)
    }
    pub fn new(app: &App, secure: bool, team: bool) -> Result<Self> {
        let db = Connection::open(app.path.as_path())?;
        let root = if team {
            let key = if let Ok(value) = env::var("FORGEMIND_ADMIN_TOKEN") {
                value
            } else {
                let file = app.path.with_file_name("admin.token");
                if !file.try_exists()? {
                    use std::io::Write;
                    let mut opts = std::fs::OpenOptions::new();
                    opts.write(true).create_new(true);
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::OpenOptionsExt;
                        opts.mode(0o600);
                    }
                    let mut out = opts.open(&file)?;
                    writeln!(out, "{}", random()?)?;
                    out.sync_all()?;
                }
                eprintln!("管理员令牌文件  {}", file.display());
                std::fs::read_to_string(file)?.trim().to_string()
            };
            ensure!(
                (32..=256).contains(&key.len()) && key.bytes().all(|b| b.is_ascii_graphic()),
                "管理员令牌需为 32 到 256 个非空白 ASCII 字符"
            );
            db.execute("INSERT OR IGNORE INTO workspace_policy VALUES(1)", [])?;
            Some(hash(&key))
        } else {
            ensure!(
                !db.query_row("SELECT EXISTS(SELECT 1 FROM workspace_policy)", [], |r| {
                    r.get::<_, bool>(0)
                })?,
                "团队工作区需设置 FORGEMIND_TEAM=1 或 FORGEMIND_ADMIN_TOKEN"
            );
            None
        };
        Ok(Self {
            app: app.clone(),
            root,
            sessions: Default::default(),
            secure,
        })
    }
    async fn identify(&self, digest: Hash) -> Result<Option<Identity>> {
        if self.root == Some(digest) {
            return Ok(Some(Identity {
                name: "admin".into(),
                role: "admin".into(),
                team: true,
            }));
        }
        self.app
            .db(move |db| {
                Ok(db
                    .query_row(
                        "SELECT name,role FROM members WHERE digest=?",
                        [digest.as_slice()],
                        |r| {
                            Ok(Identity {
                                name: r.get(0)?,
                                role: r.get(1)?,
                                team: true,
                            })
                        },
                    )
                    .optional()?)
            })
            .await
    }
}
fn cookie(headers: &HeaderMap) -> Option<Hash> {
    headers
        .get(header::COOKIE)?
        .to_str()
        .ok()?
        .split(';')
        .find_map(|pair| pair.trim().strip_prefix("fm_session=").map(hash))
}
fn permitted(role: &str, method: &Method, path: &str) -> bool {
    if role == "admin" || path == "/api/me" {
        return true;
    }
    if matches!(path, "/api/dsh/state" | "/api/dsh/{action}") {
        return matches!(role, "editor" | "reviewer");
    }
    if path == "/api/apps" || path == "/api/published" || path.starts_with("/api/published/") {
        return role != "reviewer";
    }
    match role {
        "editor" => {
            matches!(
                path,
                "/api/state"
                    | "/api/market"
                    | "/api/scenarios"
                    | "/api/scenarios/preview"
                    | "/api/scenarios/interpret"
                    | "/api/applications/plan"
                    | "/api/scenarios/create"
                    | "/api/designer/preview"
                    | "/api/designer/advice"
                    | "/api/flows/{id}/release-review"
                    | "/api/designer/rehearse"
                    | "/api/flows/{id}/edits/preview"
                    | "/api/flows/{id}/edits/confirm"
                    | "/api/templates"
                    | "/api/templates/preview"
                    | "/api/search"
                    | "/api/flows"
                    | "/api/flows/{id}"
                    | "/api/flows/{id}/run"
                    | "/api/flows/{id}/conversations"
                    | "/api/flows/{id}/conversations/{cid}"
                    | "/api/approvals/waiting"
            ) || (*method == Method::POST
                && matches!(
                    path,
                    "/api/flows/{id}/versions/{version}/restore"
                        | "/api/flows/{id}/versions/{version}/copy"
                        | "/api/runs/{id}/diagnose"
                        | "/api/runs/{id}/diagnose/confirm"
                ))
                || (*method == Method::GET
                    && matches!(
                        path,
                        "/api/tools"
                            | "/api/docs/{id}"
                            | "/api/runs"
                            | "/api/runs/{id}"
                            | "/api/dashboard"
                            | "/api/delivery"
                            | "/api/delivery/options/{id}"
                            | "/api/flows/{id}/versions"
                            | "/api/flows/{id}/versions/{version}"
                    ))
        }
        "reviewer" => {
            matches!(
                path,
                "/api/runs"
                    | "/api/approvals/waiting"
                    | "/api/runs/{id}/decision"
                    | "/api/runs/{id}/recovery"
            ) || (*method == Method::GET && path == "/api/runs/{id}")
        }
        _ => false,
    }
}
fn reject(code: StatusCode, msg: &str) -> Response {
    Error(code, msg.into()).into_response()
}
pub async fn check(State(access): State<Access>, req: Request, next: Next) -> Response {
    let path = req
        .extensions()
        .get::<MatchedPath>()
        .map(|v| v.as_str())
        .unwrap_or("");
    // External job acknowledgements authenticate a single step with a
    // short-lived ticket. They never inherit the browser's workspace session.
    if req.method() == Method::POST && path == "/api/delivery/{id}/complete" {
        return next.run(req).await;
    }
    if access.root.is_none()
        || !matches!(path, "/" | "/app/{id}" | "/app/{id}/records") && !path.starts_with("/api/")
    {
        return next.run(req).await;
    }
    let sid = cookie(req.headers());
    let cookie_attrs = if access.secure {
        "Path=/; HttpOnly; SameSite=Strict; Secure"
    } else {
        "Path=/; HttpOnly; SameSite=Strict"
    };
    if path == "/api/auth/logout" && req.method() == Method::POST {
        if let Some(id) = sid {
            access.sessions.lock().unwrap().remove(&id);
        }
        return (
            [(
                header::SET_COOKIE,
                format!("fm_session=; Max-Age=0; {cookie_attrs}"),
            )],
            Json(json!({"ok":true})),
        )
            .into_response();
    }
    let login = path == "/api/auth/login" && req.method() == Method::POST;
    let digest = if let Some(h) = req.headers().get(header::AUTHORIZATION) {
        h.to_str()
            .ok()
            .and_then(|s| s.strip_prefix("Bearer "))
            .map(hash)
    } else if login {
        None
    } else {
        let sessions = access.sessions.lock().unwrap();
        sid.and_then(|id| {
            sessions
                .get(&id)
                .filter(|s| s.expires > Instant::now())
                .map(|s| s.digest)
        })
    };
    let identity = if let Some(key) = digest {
        match access.identify(key).await {
            Ok(v) => v,
            Err(_) => return reject(StatusCode::SERVICE_UNAVAILABLE, "无法读取用户"),
        }
    } else {
        None
    };
    let ui = matches!(path, "/" | "/app/{id}" | "/app/{id}/records");
    let Some(identity) = identity else {
        if ui {
            return Html(include_str!("../web/login.html")).into_response();
        }
        return reject(StatusCode::UNAUTHORIZED, "请使用有效的访问令牌登录");
    };
    if login {
        let Ok(token) = random() else {
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        };
        let mut sessions = access.sessions.lock().unwrap();
        sessions.retain(|_, s| s.expires > Instant::now());
        if let Some(id) = sid {
            sessions.remove(&id);
        }
        if sessions.len() >= 4096 {
            return StatusCode::TOO_MANY_REQUESTS.into_response();
        }
        sessions.insert(
            hash(&token),
            Session {
                digest: digest.unwrap(),
                expires: Instant::now() + Duration::from_secs(43200),
            },
        );
        return (
            [(
                header::SET_COOKIE,
                format!("fm_session={token}; Max-Age=43200; {cookie_attrs}"),
            )],
            Json(identity),
        )
            .into_response();
    }
    if (path == "/" && identity.role == "runner") || (ui && identity.role == "reviewer") {
        return Html(include_str!("../web/portal.html")).into_response();
    }
    if !ui && !permitted(&identity.role, req.method(), path) {
        return reject(StatusCode::FORBIDDEN, "当前角色没有此权限");
    }
    // Cover every nested published endpoint, including conversations,
    // individual receipts and calls from API/MCP clients.
    if identity.role != "admin"
        && (path.starts_with("/api/published/")
            || matches!(path, "/app/{id}" | "/app/{id}/records"))
    {
        let id = req
            .uri()
            .path()
            .split('/')
            .nth(if ui { 2 } else { 3 })
            .and_then(|v| v.parse::<i64>().ok());
        let Some(id) = id else {
            return crate::missing().into_response();
        };
        let viewer = identity.clone();
        match access
            .app
            .db(move |db| crate::directory::can_use(db, id, &viewer))
            .await
        {
            Ok(true) => (),
            Ok(false) => return crate::missing().into_response(),
            Err(_) => return reject(StatusCode::SERVICE_UNAVAILABLE, "无法确认应用访问范围"),
        }
    }
    USER.scope(identity, next.run(req)).await
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Member {
    name: String,
    role: String,
    #[serde(default)]
    profile: crate::directory::Profile,
}
pub(crate) fn manager_for(db: &Connection, owner: &str) -> Result<Option<String>> {
    Ok(db.query_row("SELECT p.manager FROM member_profiles p JOIN members m ON m.name=p.name
        WHERE p.name=? AND m.digest IS NOT NULL AND (p.manager='admin' OR EXISTS(
          SELECT 1 FROM members a WHERE a.name=p.manager AND a.role='reviewer' AND a.digest IS NOT NULL))",
        [owner],|r|r.get(0)).optional()?)
}
fn team_only() -> Result<()> {
    ensure!(current().team, "请先启用团队模式");
    Ok(())
}
async fn list(State(app): State<App>) -> Reply {
    team_only()?;
    let data=app.db(|db|{
  let mut q=db.prepare("SELECT m.name,m.role,m.created,m.digest IS NOT NULL,coalesce(p.department,''),coalesce(p.position,''),p.manager FROM members m LEFT JOIN member_profiles p ON m.name=p.name ORDER BY m.created DESC,m.name")?;
  Ok(q.query_map([],|r|Ok(json!({"name":r.get::<_,String>(0)?,"role":r.get::<_,String>(1)?,"created":r.get::<_,i64>(2)?,"active":r.get::<_,bool>(3)?,"department":r.get::<_,String>(4)?,"position":r.get::<_,String>(5)?,"manager":r.get::<_,Option<String>>(6)?})))?.collect::<rusqlite::Result<Vec<_>>>()?)
 }).await?;
    Ok(Json(json!(data)))
}
async fn add(State(app): State<App>, Json(mut member): Json<Member>) -> Reply {
    team_only()?;
    member.name = member.name.trim().to_ascii_lowercase();
    let Member {
        name,
        role,
        profile,
    } = member;
    ensure_name(&name)?;
    if !matches!(role.as_str(), "editor" | "reviewer" | "runner") {
        return Err(anyhow::anyhow!("请选择有效角色").into());
    }
    let token = random()?;
    let digest = hash(&token);
    app.db(move |db| {
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        ensure!(
            tx.execute(
                "INSERT OR IGNORE INTO members(name,role,digest) VALUES(?,?,?)",
                params![name, role, digest.as_slice()]
            )? == 1,
            "用户名已使用，停用后保留历史身份"
        );
        crate::directory::save_profile(&tx, &name, &profile)?;
        tx.commit()?;
        Ok(())
    })
    .await?;
    Ok(Json(json!({"token":token})))
}
fn ensure_name(name: &str) -> Result<()> {
    ensure!(
        (1..=48).contains(&name.len())
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))
            && !matches!(name, "." | ".." | "admin" | "automation" | "local"),
        "用户名需为 1 到 48 位字母、数字、点、下划线或短横线，不能使用保留名称"
    );
    Ok(())
}
async fn revoke(State(app): State<App>, Path(name): Path<String>) -> Reply {
    team_only()?;
    let n = app
        .db(move |db| {
            Ok(db.execute(
                "UPDATE members SET digest=NULL WHERE name=? AND digest IS NOT NULL",
                [name],
            )?)
        })
        .await?;
    if n == 0 {
        return Err(missing());
    }
    Ok(Json(json!({"revoked":true})))
}
pub fn routes() -> Router<App> {
    Router::new()
        .route("/api/me", get(|| async { Json(current()) }))
        .route(
            "/api/auth/login",
            post(|| async { StatusCode::BAD_REQUEST }),
        )
        .route(
            "/api/auth/logout",
            post(|| async { StatusCode::BAD_REQUEST }),
        )
        .route("/api/members", get(list).post(add))
        .route("/api/members/{name}", delete(revoke))
}
