//! Fixed HTTP destinations. Only one value in a query or JSON body comes from
//! the workflow. A new registration always gets a new identity.
use crate::{App, Reply, missing};
use anyhow::{Result, anyhow, bail, ensure};
use axum::{
    Json,
    extract::{Path, State},
};
use reqwest::{Client, Method, Url, redirect::Policy};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{net::IpAddr, time::Duration};

const MAX_INPUT: usize = 32 * 1024;
const MAX_RESPONSE: usize = 256 * 1024;
const MAX_TEMPLATE: usize = 16 * 1024;
const MAX_RENDERED: usize = 64 * 1024;
const INPUT: &str = "{{input}}";

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Tool {
    pub id: String,
    pub name: String,
    pub description: String,
    pub url: String,
    pub method: String,
    pub input_field: String,
    #[serde(default)]
    pub body_template: String,
    pub result_pointer: String,
    pub requires_token: bool,
    pub has_token: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Registration {
    name: String,
    #[serde(default)]
    description: String,
    url: String,
    method: String,
    #[serde(default)]
    input_field: String,
    #[serde(default)]
    body_template: String,
    #[serde(default)]
    result_pointer: Option<String>,
    #[serde(default)]
    requires_token: bool,
    token: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Token {
    token: String,
}

pub fn init(db: &Connection) -> Result<()> {
    let tx = rusqlite::Transaction::new_unchecked(db, rusqlite::TransactionBehavior::Immediate)?;
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS http_tools(
            id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))),
            name TEXT NOT NULL, description TEXT NOT NULL, url TEXT NOT NULL,
            method TEXT NOT NULL, input_field TEXT NOT NULL,
            result_pointer TEXT NOT NULL, requires_token INTEGER NOT NULL,
            body_template TEXT NOT NULL DEFAULT ''
        );",
    )?;
    if !tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('http_tools') WHERE name='body_template')",
        [],
        |row| row.get::<_, bool>(0),
    )? {
        tx.execute_batch(
            "ALTER TABLE http_tools ADD COLUMN body_template TEXT NOT NULL DEFAULT ''",
        )?;
    }
    tx.commit()?;
    Ok(())
}

const SELECT: &str = "SELECT id,name,description,url,method,input_field,result_pointer,requires_token,body_template FROM http_tools";

fn read(row: &rusqlite::Row<'_>) -> rusqlite::Result<Tool> {
    Ok(Tool {
        id: row.get(0)?,
        name: row.get(1)?,
        description: row.get(2)?,
        url: row.get(3)?,
        method: row.get(4)?,
        input_field: row.get(5)?,
        result_pointer: row.get(6)?,
        requires_token: row.get(7)?,
        body_template: row.get(8)?,
        has_token: false,
    })
}

pub fn lookup(db: &Connection, id: &str) -> Result<Tool> {
    db.query_row(&format!("{SELECT} WHERE id=?"), [id], read)
        .optional()?
        .ok_or_else(|| anyhow!("工具不存在或已移除，请重新选择"))
}

pub async fn list(State(app): State<App>) -> Reply {
    let keys = app.tool_keys.read().await;
    let mut tools = app
        .db(|db| {
            let mut stmt = db.prepare(&format!("{SELECT} ORDER BY rowid DESC"))?;
            let rows = stmt.query_map([], read)?;
            Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
        })
        .await?;
    for tool in &mut tools {
        tool.has_token = keys.contains_key(&tool.id);
    }
    Ok(Json(json!(tools)))
}

fn endpoint(raw: &str) -> Result<Url> {
    let authority = raw
        .split_once("://")
        .and_then(|(_, rest)| rest.split('/').next())
        .unwrap_or("");
    ensure!(
        raw.len() <= 2048
            && !raw.contains(['\\', '?', '#'])
            && !raw.chars().any(|c| c.is_control() || c.is_whitespace())
            && !authority.is_empty()
            && !authority.contains('@'),
        "工具要求固定 URL，不能包含凭据、参数、片段或空白"
    );
    let mut url = Url::parse(raw).map_err(|_| anyhow!("工具 URL 无效"))?;
    ensure!(
        url.has_host()
            && url.username().is_empty()
            && url.password().is_none()
            && url.query().is_none()
            && url.fragment().is_none(),
        "工具 URL 无效"
    );
    match url.scheme() {
        "https" => {}
        "http" => {
            let host = url.host_str().unwrap_or_default().trim_matches(['[', ']']);
            if host == "localhost" {
                url.set_ip_host(IpAddr::from([127, 0, 0, 1]))
                    .map_err(|_| anyhow!("本机地址无效"))?;
            } else {
                ensure!(
                    host.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback()),
                    "非本机工具必须使用 HTTPS"
                );
            }
        }
        _ => bail!("工具仅支持 HTTPS 或本机 HTTP"),
    }
    Ok(url)
}

fn validate_token(token: &str) -> Result<()> {
    ensure!(
        token.len() <= 4096 && token.bytes().all(|c| c.is_ascii_graphic()),
        "令牌必须为不含空格的可见 ASCII 字符，长度不超过 4096"
    );
    Ok(())
}

// Substitute only decoded JSON string values, then re-serialize. Input is
// always literal, even if it includes JSON syntax or another placeholder.
fn fill(value: &mut Value, input: &str, count: &mut usize) -> Result<()> {
    match value {
        Value::Array(items) => {
            for item in items {
                fill(item, input, count)?;
            }
        }
        Value::Object(fields) => {
            for (key, item) in fields {
                ensure!(
                    !key.contains("{{") && !key.contains("}}"),
                    "JSON 字段名不能含占位符"
                );
                let normalized = key
                    .to_ascii_lowercase()
                    .replace(|c: char| !c.is_alphanumeric(), "");
                ensure!(
                    !matches!(
                        normalized.as_str(),
                        "auth"
                            | "authentication"
                            | "authorization"
                            | "proxyauthorization"
                            | "apikey"
                            | "xapikey"
                            | "token"
                            | "accesstoken"
                            | "refreshtoken"
                            | "secret"
                            | "clientsecret"
                            | "password"
                            | "cookie"
                            | "bearer"
                            | "authtoken"
                            | "xauthtoken"
                            | "apitoken"
                            | "bearertoken"
                            | "apisecret"
                    ),
                    "模板不能包含鉴权字段，请单独配置令牌"
                );
                fill(item, input, count)?;
            }
        }
        Value::String(text) => {
            let lower = text.trim_start().to_ascii_lowercase();
            ensure!(
                !lower.starts_with("bearer ") && !lower.starts_with("basic "),
                "模板不能包含鉴权凭据，请单独配置令牌"
            );
            for part in text.split(INPUT) {
                ensure!(
                    !part.contains("{{") && !part.contains("}}"),
                    "模板仅支持 {{{{input}}}} 占位符"
                );
            }
            *count += text.matches(INPUT).count();
            ensure!(*count <= 8, "模板最多使用 8 个占位符");
            *text = text.replace(INPUT, input);
        }
        _ => {}
    }
    Ok(())
}

fn render(template: &str, input: &str) -> Result<String> {
    ensure!(template.len() <= MAX_TEMPLATE, "JSON 模板超过 16 KiB");
    let mut value: Value =
        serde_json::from_str(template).map_err(|_| anyhow!("模板必须是有效的 JSON 对象"))?;
    ensure!(value.is_object(), "模板必须是 JSON 对象");
    let mut count = 0;
    fill(&mut value, input, &mut count)?;
    ensure!(count > 0, "请在字符串值中使用 {{{{input}}}} 占位符");
    let body = value.to_string();
    ensure!(
        body.len() <= MAX_RENDERED,
        "模板生成的 JSON 超过 64 KiB，请缩短输入"
    );
    Ok(body)
}

fn register(db: &Connection, reg: Registration) -> Result<Tool> {
    let url = endpoint(&reg.url)?;
    let name = reg.name.trim();
    let field = reg.input_field.trim();
    ensure!(
        !name.is_empty() && name.chars().count() <= 64 && !name.chars().any(char::is_control),
        "工具名应为 1 到 64 字"
    );
    ensure!(
        reg.description.chars().count() <= 1000,
        "工具描述不能超过 1000 字"
    );
    ensure!(
        (!field.is_empty() || !reg.body_template.is_empty())
            && field.len() <= 128
            && !field.chars().any(char::is_control),
        "输入字段无效"
    );
    ensure!(
        matches!(reg.method.as_str(), "GET" | "POST" | "PUT" | "PATCH"),
        "不支持该 HTTP 方法"
    );
    if !reg.body_template.is_empty() {
        ensure!(reg.method != "GET", "GET 工具不支持 JSON 请求体模板");
        render(&reg.body_template, "")?;
    }
    let pointer = reg.result_pointer.as_deref().unwrap_or_default();
    ensure!(
        pointer.len() <= 512
            && (pointer.is_empty() || pointer.starts_with('/'))
            && pointer
                .split('~')
                .skip(1)
                .all(|s| s.starts_with(['0', '1'])),
        "结果路径必须为空或有效的 JSON Pointer，例如 /data/0/name"
    );
    let id: String = db.query_row(
        "INSERT INTO http_tools(name,description,url,method,input_field,result_pointer,requires_token,body_template)
         VALUES(?,?,?,?,?,?,?,?) RETURNING id",
        params![name,reg.description.trim(),url.as_str(),reg.method,field,pointer,reg.requires_token,reg.body_template],
        |row| row.get(0),
    )?;
    lookup(db, &id)
}

pub async fn create(State(app): State<App>, Json(mut reg): Json<Registration>) -> Reply {
    let token = reg.token.take().unwrap_or_default();
    validate_token(&token)?;
    if !reg.requires_token && !token.is_empty() {
        return Err(anyhow!("请先启用 Bearer 鉴权").into());
    }
    if reg.body_template.len() > MAX_TEMPLATE {
        return Err(anyhow!("JSON 模板超过 16 KiB").into());
    }
    if !token.is_empty()
        && !reg.body_template.is_empty()
        && (reg.body_template.contains(&token)
            || serde_json::from_str::<Value>(&reg.body_template).is_ok_and(|v| echoes(&v, &token)))
    {
        return Err(anyhow!("请勿在模板中填写令牌").into());
    }
    let mut keys = app.tool_keys.write().await;
    let mut tool = app.db(move |db| register(db, reg)).await?;
    if !token.is_empty() {
        keys.insert(tool.id.clone(), token);
        tool.has_token = true;
    }
    Ok(Json(json!(tool)))
}

pub async fn remove(State(app): State<App>, Path(id): Path<String>) -> Reply {
    let mut keys = app.tool_keys.write().await;
    let tool_id = id.clone();
    let removed = app
        .db(move |db| Ok(db.execute("DELETE FROM http_tools WHERE id=?", [tool_id])?))
        .await?;
    keys.remove(&id);
    if removed == 0 {
        return Err(missing());
    }
    Ok(Json(json!({"removed":true})))
}

pub async fn set_token(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(input): Json<Token>,
) -> Reply {
    validate_token(&input.token)?;
    let mut keys = app.tool_keys.write().await;
    let mut tool = app.db(move |db| lookup(db, &id)).await?;
    if !tool.requires_token {
        return Err(anyhow!("此工具未启用 Bearer 鉴权").into());
    }
    if input.token.is_empty() {
        keys.remove(&tool.id);
    } else {
        keys.insert(tool.id.clone(), input.token);
        tool.has_token = true;
    }
    Ok(Json(json!(tool)))
}

async fn resolved(app: &App, id: &str, method: &str) -> Result<(Tool, Option<String>)> {
    let keys = app.tool_keys.read().await;
    let id = id.to_owned();
    let mut tool = app.db(move |db| lookup(db, &id)).await?;
    ensure!(
        tool.method == method,
        "工具请求方法与节点不匹配，请重新配置"
    );
    let token = if tool.requires_token {
        tool.has_token = true;
        Some(
            keys.get(&tool.id)
                .cloned()
                .ok_or_else(|| anyhow!("工具未配置令牌，请在工具页填写"))?,
        )
    } else {
        None
    };
    Ok((tool, token))
}

pub async fn resolve(app: &App, id: &str, method: &str) -> Result<Tool> {
    Ok(resolved(app, id, method).await?.0)
}

struct Request {
    method: Method,
    url: Url,
    body: Option<String>,
}

fn prepare(tool: &Tool, input: &str) -> Result<Request> {
    ensure!(input.len() <= MAX_INPUT, "工具输入超过 32 KiB");
    let mut url = endpoint(&tool.url)?;
    let method = match tool.method.as_str() {
        "GET" => Method::GET,
        "POST" => Method::POST,
        "PUT" => Method::PUT,
        "PATCH" => Method::PATCH,
        _ => bail!("不支持该 HTTP 方法"),
    };
    let body = if method == Method::GET {
        ensure!(
            tool.body_template.is_empty(),
            "GET 工具不支持 JSON 请求体模板"
        );
        url.query_pairs_mut().append_pair(&tool.input_field, input);
        ensure!(
            url.as_str().len() <= 8192,
            "工具查询 URL 超过 8192 字节，请缩短输入"
        );
        None
    } else if !tool.body_template.is_empty() {
        Some(render(&tool.body_template, input)?)
    } else {
        Some(json!({(tool.input_field.as_str()): input}).to_string())
    };
    Ok(Request { method, url, body })
}

/// Approval shows exactly the same URL and body as execution. Credentials
/// and the idempotency key are added as headers only when sending.
pub fn preview(tool: &Tool, input: &str) -> Result<String> {
    let req = prepare(tool, input)?;
    let mut out = format!("{} {}", req.method, req.url);
    if let Some(body) = req.body {
        out.push_str("\nContent-Type: application/json\n\n");
        out.push_str(&body);
    }
    Ok(out)
}

fn echoes(value: &Value, token: &str) -> bool {
    match value {
        Value::String(s) => s.contains(token),
        Value::Array(items) => items.iter().any(|v| echoes(v, token)),
        Value::Object(fields) => fields
            .iter()
            .any(|(k, v)| k.contains(token) || echoes(v, token)),
        _ => false,
    }
}

fn decode(raw: &[u8], pointer: &str, token: Option<&str>) -> Result<String> {
    let text = std::str::from_utf8(raw).map_err(|_| anyhow!("工具响应必须为 UTF-8 文本"))?;
    // A JSON serializer can escape characters in credentials, e.g. "/" as "\/".
    let parsed = if !pointer.is_empty() || token.is_some() {
        serde_json::from_str::<Value>(text).ok()
    } else {
        None
    };
    if let Some(secret) = token {
        ensure!(
            !text.contains(secret) && !parsed.as_ref().is_some_and(|v| echoes(v, secret)),
            "工具回显了令牌，已丢弃响应"
        );
    }
    if pointer.is_empty() {
        return Ok(text.to_owned());
    }
    let value = parsed.ok_or_else(|| anyhow!("工具未返回可解析的 JSON"))?;
    let picked = value
        .pointer(pointer)
        .ok_or_else(|| anyhow!("工具响应缺少指定结果字段"))?;
    Ok(match picked {
        Value::String(s) => s.clone(),
        _ => picked.to_string(),
    })
}

async fn response_body(
    mut response: reqwest::Response,
    pointer: &str,
    token: Option<&str>,
) -> Result<String> {
    let mut data = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| anyhow!("工具响应读取失败"))?
    {
        ensure!(
            data.len() + chunk.len() <= MAX_RESPONSE,
            "工具响应超过 256 KiB"
        );
        data.extend_from_slice(&chunk);
    }
    decode(&data, pointer, token)
}

async fn send(
    tool: &Tool,
    input: &str,
    run_id: Option<i64>,
    token: Option<&str>,
) -> Result<String> {
    let req = prepare(tool, input)?;
    let client = Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .retry(reqwest::retry::never())
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|_| anyhow!("无法初始化 HTTP 工具"))?;
    let write = req.body.is_some();
    let mut request = client.request(req.method, req.url);
    if let Some(body) = req.body {
        let id = run_id
            .filter(|id| *id > 0)
            .ok_or_else(|| anyhow!("写入工具缺少运行 ID"))?;
        request = request
            .header("Idempotency-Key", format!("forgemind-{id}-{}", tool.id))
            .header("Content-Type", "application/json")
            .body(body);
    }
    if let Some(token) = token {
        request = request.bearer_auth(token);
    }
    let response = request.send().await.map_err(|err| {
        let reason = if err.is_timeout() {
            "工具请求超时"
        } else {
            "工具请求失败，请检查地址与连接"
        };
        if write {
            anyhow!("{reason}，请核对外部状态，勿重复提交")
        } else {
            anyhow!(reason)
        }
    })?;
    let status = response.status();
    let code = status.as_u16();
    ensure!(!status.is_redirection(), "工具拒绝重定向，请使用最终地址");
    ensure!(status.is_success(), "工具返回 HTTP {code}");
    let body = response_body(response, &tool.result_pointer, token).await;
    if !write {
        return body;
    }
    let text =
        body.map_err(|e| anyhow!("请求已发出（HTTP {code}），{e}。请核对外部状态，勿重复提交"))?;
    if text.trim().is_empty() {
        return Ok(format!("请求已被接受（HTTP {code}）"));
    }
    Ok(text)
}

pub async fn invoke(
    app: &App,
    id: &str,
    method: &str,
    input: &str,
    run_id: Option<i64>,
) -> Result<String> {
    let (tool, token) = resolved(app, id, method).await?;
    send(&tool, input, run_id, token.as_deref()).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        Router,
        http::{HeaderMap, StatusCode, Uri},
        response::Redirect,
        routing::{get, post},
    };
    use std::sync::Arc;

    fn registration(url: &str, method: &str) -> Registration {
        Registration {
            name: "测试工具".into(),
            description: "本机回显".into(),
            url: url.into(),
            method: method.into(),
            input_field: "query".into(),
            body_template: String::new(),
            result_pointer: None,
            requires_token: false,
            token: None,
        }
    }

    #[test]
    fn migrate_single_field_tools_and_approval_snapshots() -> Result<()> {
        let db = Connection::open_in_memory()?;
        db.execute_batch(
            "CREATE TABLE http_tools(id TEXT PRIMARY KEY,name TEXT,description TEXT,
            url TEXT,method TEXT,input_field TEXT,result_pointer TEXT,requires_token INTEGER);
            INSERT INTO http_tools VALUES ('legacy','tool','','http://127.0.0.1:4000/',
            'POST','title','',0);",
        )?;
        init(&db)?;
        init(&db)?;
        let tool = lookup(&db, "legacy")?;
        assert!(tool.body_template.is_empty());
        let mut value = json!(tool);
        value.as_object_mut().unwrap().remove("body_template");
        let old: Tool = serde_json::from_value(value)?;
        assert_eq!(preview(&tool, "test")?, preview(&old, "test")?);
        assert_eq!(prepare(&tool, "test")?.body.unwrap(), r#"{"title":"test"}"#);
        Ok(())
    }

    #[test]
    fn template_is_literal_bounded_json() -> Result<()> {
        let db = Connection::open_in_memory()?;
        init(&db)?;
        let template =
            r#"{"project":"ops","fields":["售后 · {{input}}",{"title":"{{input}}!"},true,2,null]}"#;
        let value = "引号\"\n\\ {{input}}\",\"extra\":true";
        let reg = |method: &str, s: &str| {
            serde_json::from_value::<Registration>(json!({
                "url":"http://127.0.0.1:8080/", "method":method,
                "name":"模板", "body_template":s
            }))
            .unwrap()
        };
        for method in ["POST", "PUT", "PATCH"] {
            let tool = register(&db, reg(method, template))?;
            assert_eq!(tool.body_template, template);
            let expected = json!({"project":"ops","fields":[format!("售后 · {value}"),{"title":format!("{value}!")},true,2,null]});
            assert_eq!(prepare(&tool, value)?.body.unwrap(), expected.to_string());
            assert!(preview(&tool, value)?.ends_with(&expected.to_string()));
            assert!(preview(&tool, &"x".repeat(MAX_INPUT)).is_err());
        }
        assert!(register(&db, reg("GET", template)).is_err());
        for invalid in [
            "",
            " ",
            "{}",
            "null",
            r#"["{{input}}"]"#,
            r#"{"q":"fixed"}"#,
            r#"{"q":"{{input}} {{other}}"}"#,
            r#"{"{{input}}":"{{input}}"}"#,
            r#"{"a":[{"X-Api-Key":"hidden"}],"b":"{{input}}"}"#,
            r#"{"q":"{{input}}","auth":"token"}"#,
            r#"{"a":"BEARER secret","q":"{{input}}"}"#,
        ] {
            assert!(register(&db, reg("POST", invalid)).is_err(), "{invalid}");
        }
        assert!(register(&db, reg("POST", &json!({"q":INPUT.repeat(9)}).to_string())).is_err());
        assert!(
            register(
                &db,
                reg(
                    "POST",
                    &json!({"q":INPUT,"text":"x".repeat(MAX_TEMPLATE)}).to_string()
                )
            )
            .is_err()
        );
        Ok(())
    }

    #[test]
    fn validation_and_preview() -> Result<()> {
        for url in [
            "http://localhost:8765/ok",
            "http://[::1]:8765/",
            "https://example.invalid/tool",
        ] {
            endpoint(url)?;
        }
        for url in [
            "http://example.invalid",
            "ftp://127.0.0.1",
            "file:///tmp/test",
            "https://name:password@example.invalid",
            "https://@example.invalid",
            "https://example.invalid/?query=x",
            "https://example.invalid/#here",
            "https://example.invalid/\npath",
        ] {
            assert!(endpoint(url).is_err(), "{url}");
        }
        let db = Connection::open_in_memory()?;
        init(&db)?;
        let url = "http://localhost:8080/path";
        for pointer in ["name", "/test~", "/missing~3"] {
            let mut reg = registration(url, "GET");
            reg.result_pointer = Some(pointer.into());
            assert!(register(&db, reg).is_err());
        }
        assert!(register(&db, registration(url, "DELETE")).is_err());
        assert!(validate_token("invalid\r\ntoken").is_err());
        let get = register(&db, registration(url, "GET"))?;
        assert_eq!(
            preview(&get, "南 京&a=1#x")?,
            "GET http://127.0.0.1:8080/path?query=%E5%8D%97+%E4%BA%AC%26a%3D1%23x"
        );
        assert!(preview(&get, &"字".repeat(1000)).is_err());
        for verb in ["POST", "PUT", "PATCH"] {
            let write = register(&db, registration(url, verb))?;
            let p = preview(&write, "问\"题\n")?;
            assert_eq!(
                p,
                format!(
                    "{verb} http://127.0.0.1:8080/path\nContent-Type: application/json\n\n{}",
                    json!({"query":"问\"题\n"})
                )
            );
            assert!(preview(&write, &"a".repeat(MAX_INPUT + 1)).is_err());
        }
        let data = br#"{"a/b":[{"~x":"ok"},false]}"#;
        assert_eq!(decode(data, "/a~1b/0/~0x", None)?, "ok");
        assert_eq!(decode(data, "/a~1b/1", None)?, "false");
        assert!(decode(data, "/a~1b/3", None).is_err());
        assert!(decode(br#"{"x":"sec\u0072et"}"#, "/x", Some("secret")).is_err());
        assert!(decode(br#"{"x":"sec\u0072et"}"#, "", Some("secret")).is_err());
        Ok(())
    }

    #[tokio::test]
    async fn registration_and_in_memory_credentials() -> Result<()> {
        let app = App {
            path: Arc::new("file:tools-test?mode=memory&cache=shared".into()),
            provider: Arc::new(tokio::sync::RwLock::new((
                crate::Provider {
                    base: String::new(),
                    model: String::new(),
                },
                String::new(),
            ))),
            slots: Arc::new(tokio::sync::Semaphore::new(1)),
            tool_keys: Default::default(),
            embedder: None,
            index: Arc::default(),
        };
        let db = Connection::open(app.path.as_path())?;
        init(&db)?;
        let mut reg = registration("http://127.0.0.1:3333/query", "GET");
        reg.token = Some("private-example".into());
        assert!(create(State(app.clone()), Json(reg)).await.is_err());
        let make = || Registration {
            requires_token: true,
            token: Some("private-example".into()),
            ..registration("http://127.0.0.1:3333/query", "GET")
        };
        let mut unsafe_template = make();
        unsafe_template.body_template =
            r#"{"value":"private-\u0065xample","text":"{{input}}"}"#.into();
        assert!(
            create(State(app.clone()), Json(unsafe_template))
                .await
                .is_err()
        );
        let reply = create(State(app.clone()), Json(make()))
            .await
            .ok()
            .unwrap()
            .0;
        let id = reply["id"].as_str().unwrap();
        assert_eq!(id.len(), 32);
        assert_eq!(reply["has_token"], true);
        assert!(!reply.to_string().contains("private-example"));
        assert!(!lookup(&db, id)?.has_token);
        assert!(resolve(&app, id, "POST").await.is_err());
        let clear = set_token(
            State(app.clone()),
            Path(id.into()),
            Json(Token {
                token: String::new(),
            }),
        )
        .await
        .ok()
        .unwrap();
        assert_eq!(clear.0["has_token"], false);
        assert!(resolve(&app, id, "GET").await.is_err());
        assert!(
            set_token(
                State(app.clone()),
                Path(id.into()),
                Json(Token {
                    token: "private-two".into()
                })
            )
            .await
            .is_ok()
        );
        assert!(resolve(&app, id, "GET").await?.has_token);
        let tools = list(State(app.clone())).await.ok().unwrap();
        assert!(!tools.0.to_string().contains("private-two"));
        assert!(remove(State(app.clone()), Path(id.into())).await.is_ok());
        assert!(app.tool_keys.read().await.is_empty());
        assert!(lookup(&db, id).is_err());
        let next = create(State(app), Json(make())).await.ok().unwrap().0;
        assert_ne!(next["id"], id);
        Ok(())
    }

    #[tokio::test]
    async fn loopback_http() -> Result<()> {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let base = format!("http://{}", listener.local_addr()?);
        let router = Router::new()
            .route("/echo", get(|uri: Uri| async move { uri.to_string() }))
            .route("/body", post(|body: String| async move { body }))
            .route(
                "/write",
                post(|headers: HeaderMap, Json(body): Json<Value>| async move {
                    assert_eq!(headers["authorization"], "Bearer mock-secret");
                    assert_eq!(body, json!({"query":"新问题"}));
                    Json(json!({"key":headers["idempotency-key"].to_str().unwrap()}))
                }),
            )
            .route("/redirect", get(|| async { Redirect::temporary("/echo") }))
            .route(
                "/fail",
                get(|| async { (StatusCode::BAD_REQUEST, "private detail") }),
            )
            .route("/big", get(|| async { "x".repeat(MAX_RESPONSE + 1) }))
            .route("/empty", post(|| async { StatusCode::NO_CONTENT }))
            .route("/accepted", post(|| async { (StatusCode::ACCEPTED, "{}") }))
            .route("/secret", get(|| async { "Bearer mock-secret" }));
        let task = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let db = Connection::open_in_memory()?;
        init(&db)?;
        let get_tool = |path: &str| register(&db, registration(&format!("{base}/{path}"), "GET"));
        assert_eq!(
            send(&get_tool("echo")?, "a&b", None, None).await?,
            "/echo?query=a%26b"
        );
        let mut reg = registration(&format!("{base}/write"), "POST");
        reg.result_pointer = Some("/key".into());
        reg.requires_token = true;
        let write = register(&db, reg)?;
        let mut templated = registration(&format!("{base}/body"), "POST");
        templated.body_template =
            r#"{"project":"ops","title":"售后 · {{input}}","priority":2}"#.into();
        let templated = register(&db, templated)?;
        let input = "中文\"\n{{another}}";
        let on_wire = send(&templated, input, Some(23), None).await?;
        let expected = preview(&templated, input)?;
        assert_eq!(expected.split_once("\n\n").unwrap().1, on_wire);
        assert!(
            send(&write, "新问题", None, Some("mock-secret"))
                .await
                .is_err()
        );
        for id in [8, 8, 9] {
            let key = send(&write, "新问题", Some(id), Some("mock-secret")).await?;
            assert_eq!(key, format!("forgemind-{id}-{}", write.id));
        }
        for path in ["redirect", "fail", "big", "secret"] {
            let msg = send(&get_tool(path)?, "", None, Some("mock-secret"))
                .await
                .unwrap_err()
                .to_string();
            assert!(!msg.contains("private detail") && !msg.contains("mock-secret"));
        }
        let mut empty = register(&db, registration(&format!("{base}/empty"), "POST"))?;
        assert_eq!(
            send(&empty, "ok", Some(20), None).await?,
            "请求已被接受（HTTP 204）"
        );
        empty.result_pointer = "/identifier".into();
        let missing = send(&empty, "ok", Some(21), None).await.unwrap_err();
        assert!(missing.to_string().contains("勿重复提交"));
        empty.url = format!("{base}/accepted");
        let missing = send(&empty, "ok", Some(22), None)
            .await
            .unwrap_err()
            .to_string();
        assert!(
            missing.contains("HTTP 202")
                && missing.contains("缺少指定结果字段")
                && missing.contains("勿重复提交")
        );
        task.abort();
        Ok(())
    }
}
