//! App credentials, derived access tokens and the refresh cache live only
//! in this workspace process. Never put these types in a Tool or run snapshot.
use super::{Tool, endpoint, hub, lookup, presets, read_bytes, validate_token, wecom};
use crate::{App, Reply};
use anyhow::{Context, Result, anyhow, bail, ensure};
use axum::{
    Json,
    extract::{Path, State},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use reqwest::{Client, Url, redirect::Policy};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    ops::Deref,
    sync::Arc,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::sync::Mutex;

// The existing provider and approval paths consume an immutable key map.
// Managed tool IDs carry only a non-HTTP sentinel there. Only access() below
// may resolve those IDs into a live token. Provider IDs use a separate prefix.
#[derive(Default)]
pub struct Keyring {
    keys: HashMap<String, String>,
    revisions: HashMap<String, u64>,
    bindings: HashMap<String, Arc<Grant>>,
    pub(super) gateway_sources: super::gateway::Sources,
    pub(super) generation: u64,
    pub(super) checks: HashMap<String, Value>,
}
impl Deref for Keyring {
    type Target = HashMap<String, String>;
    fn deref(&self) -> &Self::Target {
        &self.keys
    }
}
impl Keyring {
    pub(crate) fn insert(&mut self, id: String, value: String) {
        self.remove(&id);
        self.revisions.insert(id.clone(), self.generation);
        self.keys.insert(id, value);
    }
    pub(crate) fn remove(&mut self, id: &str) {
        self.generation = self.generation.wrapping_add(1);
        self.bindings.remove(id);
        self.checks.remove(id);
        self.keys.remove(id);
        self.revisions.remove(id);
    }
    pub(super) fn bind(&mut self, id: &str, grant: Arc<Grant>) {
        self.insert(id.to_owned(), "\0app".to_owned());
        self.bindings.insert(id.to_owned(), grant);
    }
    pub(super) fn info(&self, id: &str) -> Option<Value> {
        let grant = self.bindings.get(id)?;
        let count = self
            .bindings
            .values()
            .filter(|g| Arc::ptr_eq(g, grant))
            .count();
        let mut info =
            json!({"mode":"app","system":grant.system,"shared_actions":count,"state":"refreshing"});
        if let Ok(state) = grant.cache.try_lock() {
            let remaining = state.remaining();
            info["expires_in"] = json!(remaining);
            info["checked_at"] = json!(state.checked_at);
            info["state"] = json!(if state.failed {
                "error"
            } else if state.due() {
                "due"
            } else {
                "ready"
            });
        }
        Some(info)
    }
    // A credential rebind changes this even when the supplied secret is
    // identical. Transparent renewal for the same app keeps its identity.
    pub(crate) fn revision(&self, id: &str) -> Option<u64> {
        self.revisions.get(id).copied()
    }
    pub fn last_probe(&self, id: &str) -> Option<&Value> {
        self.checks.get(id)
    }
    pub(crate) fn contains_secret(&self, text: &str) -> bool {
        self.gateway_sources
            .values()
            .any(|s| text.contains(&s.token))
            || self.keys.values().any(|s| text.contains(s))
            || self.bindings.values().any(|g| {
                text.contains(&g.application.client_secret)
                    || g.cache
                        .try_lock()
                        .map_or(true, |s| !s.token.is_empty() && text.contains(&s.token))
            })
    }
}

// All refreshes of the same grant (possibly several actions) share one
// per-grant lock. Network IO never holds the workspace-wide keyring lock.
pub(super) struct Grant {
    system: String,
    application: Application,
    cache: Mutex<Cache>,
}
struct Cache {
    checked_at: u64,
    issued: Instant,
    ttl: u64,
    failed: bool,
    token: String,
}
pub(super) fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
impl Cache {
    fn remaining(&self) -> u64 {
        // Sleeping laptops and changed wall clocks must not extend a token.
        self.ttl.saturating_sub(
            self.issued
                .elapsed()
                .as_secs()
                .max(now().saturating_sub(self.checked_at)),
        )
    }
    fn due(&self) -> bool {
        self.remaining() <= (self.ttl / 10).clamp(1, 300)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Application {
    client_id: String,
    client_secret: String,
    #[serde(default)]
    token_url: String,
    #[serde(default)]
    scope: String,
}
impl Application {
    fn validate(&self, system: &str, origin: &str) -> Result<()> {
        ensure!(
            (2..=256).contains(&self.client_id.len())
                && self.client_id.bytes().all(|v| v.is_ascii_graphic())
                && (8..=1024).contains(&self.client_secret.len())
                && self.client_secret.bytes().all(|v| v.is_ascii_graphic())
                && self.client_id != self.client_secret,
            "请检查应用标识和应用密钥，不能包含空格或换行"
        );
        if system == "oauth2" {
            let url = endpoint(&self.token_url)?;
            ensure!(
                url.origin().ascii_serialization() == origin
                    && url.as_str() == self.token_url
                    && matches!(
                        url.path(),
                        "/oauth/token" | "/oauth2/token" | "/connect/token"
                    ),
                "授权地址须与业务操作同源，路径为 /oauth/token、/oauth2/token 或 /connect/token"
            );
            ensure!(
                self.scope.len() <= 512
                    && self
                        .scope
                        .bytes()
                        .all(|b| matches!(b, 32..=126) && !matches!(b, b'"' | b'\\'))
                    && self
                        .scope
                        .split(' ')
                        .all(|s| !s.is_empty() || self.scope.is_empty()),
                "授权范围应为以单个空格分隔的权限名称"
            );
        } else {
            ensure!(
                matches!(system, "feishu" | "dingtalk" | "wecom")
                    && self.token_url.is_empty()
                    && self.scope.is_empty(),
                "请使用受支持的企业应用，授权地址不可更换"
            );
        }
        Ok(())
    }
    pub(super) fn check_public(&self, value: &str) -> Result<()> {
        ensure!(
            self.client_secret.len() >= 8 && !value.contains(&self.client_secret),
            "请检查密钥，公开配置中不能包含应用密钥"
        );
        Ok(())
    }
}
impl Grant {
    pub(super) async fn new(system: &str, app: Application, origin: &str) -> Result<Arc<Self>> {
        app.validate(system, origin)?;
        let cache = exchange(system, &app).await?;
        Ok(Arc::new(Self {
            system: system.to_owned(),
            application: app,
            cache: Mutex::new(cache),
        }))
    }
    async fn token(&self, force: bool) -> Result<String> {
        let mut cache = self.cache.lock().await;
        if cache.failed && cache.issued.elapsed() < Duration::from_secs(10) {
            bail!("续期失败，请稍后重试或重新连接企业应用")
        }
        if cache.failed
            || cache.due()
            || (force && cache.issued.elapsed() >= Duration::from_secs(5))
        {
            match exchange(&self.system, &self.application).await {
                Ok(fresh) => *cache = fresh,
                Err(e) => {
                    cache.failed = true;
                    cache.issued = Instant::now();
                    cache.checked_at = now();
                    cache.ttl = 0;
                    cache.token.clear();
                    return Err(e);
                }
            }
        }
        Ok(cache.token.clone())
    }
}

// OAuth 2.0 client_secret_basic encodes both credentials as form components
// before composing Basic. Use the same serializer as HTTP query parameters.
fn component(url: &Url, value: &str) -> String {
    let mut copy = url.clone();
    copy.query_pairs_mut().append_pair("x", value);
    copy.query()
        .unwrap_or_default()
        .trim_start_matches("x=")
        .to_owned()
}

async fn exchange(system: &str, app: &Application) -> Result<Cache> {
    let client = Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .retry(reqwest::retry::never())
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|_| anyhow!("无法初始化企业授权服务"))?;
    let id = &app.client_id;
    let secret = &app.client_secret;
    let req = match system {
        "feishu" => client
            .post("https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal")
            .json(&json!({"app_id":id,"app_secret":secret})),
        "dingtalk" => client
            .post("https://api.dingtalk.com/v1.0/oauth2/accessToken")
            .json(&json!({"appKey":id,"appSecret":secret})),
        "wecom" => {
            let mut url = Url::parse(&format!("{}/cgi-bin/gettoken", wecom::ORIGIN))?;
            url.query_pairs_mut()
                .append_pair("corpid", id)
                .append_pair("corpsecret", secret);
            client.get(url)
        }
        "oauth2" => {
            let url = endpoint(&app.token_url)?;
            let pair = format!("{}:{}", component(&url, id), component(&url, secret));
            let mut body = String::from("grant_type=client_credentials");
            if !app.scope.is_empty() {
                body.push_str("&scope=");
                body.push_str(&component(&url, &app.scope));
            }
            client
                .post(url)
                .header("Authorization", format!("Basic {}", STANDARD.encode(pair)))
                .header("Content-Type", "application/x-www-form-urlencoded")
                .body(body)
        }
        _ => bail!("不支持此系统的授权方式"),
    };
    // No upstream URL, response body or error may leave this function.
    let issued = Instant::now();
    let checked_at = now();
    let response = req
        .send()
        .await
        .map_err(|_| anyhow!("连接授权服务失败，请检查网络、证书和授权地址"))?;
    let status = response.status().as_u16();
    if status == 429 {
        bail!("授权过于频繁，请稍后重试")
    }
    ensure!(
        status == 200,
        "授权服务返回 HTTP {status}，请核对应用凭据和访问范围"
    );
    let body = read_bytes(response)
        .await
        .map_err(|_| anyhow!("未收到完整的授权回执"))?;
    let data: Value =
        serde_json::from_slice(&body).map_err(|_| anyhow!("授权服务未返回有效凭据"))?;
    let (ok, key, lifetime) = match system {
        "feishu" => (data["code"] == 0, "tenant_access_token", "expire"),
        "wecom" => (data["errcode"] == 0, "access_token", "expires_in"),
        "dingtalk" => (data.get("code").is_none(), "accessToken", "expireIn"),
        _ => (
            data["token_type"]
                .as_str()
                .is_some_and(|t| t.eq_ignore_ascii_case("Bearer")),
            "access_token",
            "expires_in",
        ),
    };
    ensure!(
        ok && data.get("error").is_none(),
        "授权未通过，请核对应用标识、密钥、授权范围和企业网络限制"
    );
    let token = data[key]
        .as_str()
        .filter(|v| !v.is_empty() && validate_token(v).is_ok() && !v.contains(secret.as_str()))
        .context("授权回执缺少有效的访问令牌")?
        .to_owned();
    let ttl = data[lifetime]
        .as_u64()
        .filter(|ttl| *ttl >= 3)
        .context("授权回执缺少有效期或时效过短")?
        .min(86400);
    let cache = Cache {
        checked_at,
        issued,
        ttl,
        failed: false,
        token,
    };
    ensure!(!cache.due(), "授权回执已临近过期，请重新连接");
    Ok(cache)
}

pub(super) async fn access(app: &App, tool: &Tool, force: bool) -> Result<String> {
    let grant = {
        let keys = app.tool_keys.read().await;
        match keys.bindings.get(&tool.id) {
            Some(g) => g.clone(),
            None if force => bail!("此操作未连接企业应用"),
            None => {
                return keys
                    .get(&tool.id)
                    .cloned()
                    .context("工具未配置令牌，请在连接器中心授权");
            }
        }
    };
    let token = grant.token(force).await?;
    let keys = app.tool_keys.read().await;
    ensure!(
        keys.bindings
            .get(&tool.id)
            .is_some_and(|g| Arc::ptr_eq(g, &grant)),
        "授权已变更，请重新核对"
    );
    Ok(token)
}

// WeCom puts the token in the query string. Confirm it has not changed
// while waiting for the response, without initiating any exchange.
pub(super) async fn active(app: &App, id: &str, token: &str) -> bool {
    let grant = {
        let keys = app.tool_keys.read().await;
        match keys.bindings.get(id) {
            Some(g) => g.clone(),
            None => return keys.get(id).is_some_and(|v| v == token),
        }
    };
    let cache = grant.cache.lock().await;
    cache.token == token
        && app
            .tool_keys
            .read()
            .await
            .bindings
            .get(id)
            .is_some_and(|g| Arc::ptr_eq(g, &grant))
}

// A provider may revoke a token before its advertised lifetime. Drop only
// that token, never replay the business request (especially a write).
pub(super) async fn expire(app: &App, id: &str, used: Option<&str>) {
    let grant = app.tool_keys.read().await.bindings.get(id).cloned();
    if let (Some(grant), Some(used)) = (grant, used) {
        let mut cache = grant.cache.lock().await;
        if cache.token == used {
            cache.ttl = 0;
            cache.token.clear();
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Connect {
    system: String,
    tool_ids: Vec<String>,
    application: Application,
}
pub async fn connect(State(app): State<App>, Json(value): Json<Value>) -> Reply {
    let Connect {
        system,
        tool_ids,
        application,
    } = serde_json::from_value(value).map_err(|_| anyhow!("请核对企业系统、操作和授权资料"))?;
    if !(1..=64).contains(&tool_ids.len()) {
        return Err(anyhow!("请选择 1 至 64 个操作").into());
    }
    let generation = app.tool_keys.read().await.generation;
    let expected = system.clone();
    let (origin, tools) = app
        .db(move |db| {
            let mut seen = HashSet::new();
            let mut tools = Vec::new();
            let mut source = None;
            for id in tool_ids {
                ensure!(seen.insert(id.clone()), "请勿重复选择操作");
                let tool = lookup(db, &id)?;
                super::gateway::manual(db, &id, false)?;
                let host = hub::origin(&tool)?;
                ensure!(
                    tool.requires_token
                        && tool.mcp_tool.is_empty()
                        && source.get_or_insert_with(|| host.clone()) == &host,
                    "只能连接同一系统中标明需要授权的 HTTP 操作"
                );
                if expected == "oauth2" {
                    ensure!(tool.preset.is_empty(), "预置操作请使用指定的授权方式");
                } else {
                    presets::check_grant(&tool, &expected)?;
                }
                tools.push(tool);
            }
            Ok((source.context("请指定业务系统")?, tools))
        })
        .await?;
    for tool in &tools {
        application.check_public(&json!(tool).to_string())?;
        if tool.url == application.token_url {
            return Err(anyhow!("授权地址不能是业务操作地址").into());
        }
    }
    let grant = Grant::new(&system, application, &origin).await?;
    let mut keys = app.tool_keys.write().await;
    if keys.generation != generation {
        return Err(crate::conflict());
    }
    for tool in &tools {
        keys.bind(&tool.id, grant.clone());
    }
    Ok(Json(
        json!({"updated":tools.len(),"connection":keys.info(&tools[0].id)}),
    ))
}
pub async fn refresh(State(app): State<App>, Path(id): Path<String>) -> Reply {
    let tool = app.db(move |db| lookup(db, &id)).await?;
    access(&app, &tool, true).await?;
    let keys = app.tool_keys.read().await;
    Ok(Json(json!({"connection":keys.info(&tool.id)})))
}
