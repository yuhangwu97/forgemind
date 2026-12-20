//! Pre-registered HTTP and MCP tools. Workflow text can supply one value
//! or a typed JSON input. Registrations have immutable IDs.
mod bitable;
mod connection;
mod gateway;
pub use gateway::{gateway, restore_gateways};
mod hub;
pub(crate) mod parameters;
mod presets;
mod wecom;
use crate::{App, Reply, missing};
use anyhow::{Result, anyhow, bail, ensure};
use axum::{
    Json,
    extract::{Path, State},
};
pub use connection::{Keyring, connect, refresh};
pub use hub::{name_system, probe, set_tokens};
pub use presets::{install_preset, presets};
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
pub(crate) const MAX_OUTPUTS: usize = 64;
pub(crate) const OUTPUT_BYTES: usize = 8 * 1024;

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
    #[serde(default)]
    pub path_param: bool,
    #[serde(default)]
    pub mcp_tool: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_schema: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input_example: Option<String>,
    pub result_pointer: String,
    /// Absolute JSON Pointers into the original response, before result_pointer.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub output_fields: Vec<String>,
    pub requires_token: bool,
    pub has_token: bool,
    /// Assigned only by the server. Registrations and imports cannot set it.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub preset: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    bitable: Option<bitable::Table>,
}

impl Tool {
    pub fn agent_description(&self) -> String {
        match &self.input_example {
            Some(example) => format!(
                "{}\nquery 必须是 JSON 字符串。按此结构替换示例值，勿猜测缺失的必填参数：{}",
                self.description, example
            ),
            None => self.description.clone(),
        }
    }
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
    path_param: bool,
    #[serde(default)]
    mcp_tool: String,
    #[serde(default)]
    result_pointer: Option<String>,
    #[serde(default)]
    output_fields: Vec<String>,
    request_schema: Option<Value>,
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
        "CREATE TABLE IF NOT EXISTS tool_systems(
            origin TEXT PRIMARY KEY NOT NULL,
            name TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS http_tools(
            id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))),
            name TEXT NOT NULL, description TEXT NOT NULL, url TEXT NOT NULL,
            method TEXT NOT NULL, input_field TEXT NOT NULL,
            result_pointer TEXT NOT NULL, requires_token INTEGER NOT NULL,
            body_template TEXT NOT NULL DEFAULT ''
        );",
    )?;
    for (column, definition) in [
        ("body_template", "TEXT NOT NULL DEFAULT ''"),
        ("path_param", "INTEGER NOT NULL DEFAULT 0"),
        ("mcp_tool", "TEXT NOT NULL DEFAULT ''"),
        ("request_schema", "TEXT NOT NULL DEFAULT ''"),
        ("output_fields", "TEXT NOT NULL DEFAULT '[]'"),
        ("preset", "TEXT NOT NULL DEFAULT ''"),
        ("bitable", "TEXT NOT NULL DEFAULT 'null'"),
    ] {
        if !tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('http_tools') WHERE name=?)",
            [column],
            |row| row.get::<_, bool>(0),
        )? {
            tx.execute_batch(&format!(
                "ALTER TABLE http_tools ADD COLUMN {column} {definition}"
            ))?;
        }
    }
    gateway::init(&tx)?;
    tx.commit()?;
    Ok(())
}

const SELECT: &str = "SELECT id,name,description,url,method,input_field,result_pointer,requires_token,body_template,path_param,mcp_tool,request_schema,output_fields,preset,bitable FROM http_tools";

fn read(row: &rusqlite::Row<'_>) -> rusqlite::Result<Tool> {
    let encoded: String = row.get(11)?;
    let request_schema: Option<Value> = if encoded.is_empty() {
        None
    } else {
        Some(serde_json::from_str(&encoded).map_err(|e| {
            rusqlite::Error::FromSqlConversionFailure(11, rusqlite::types::Type::Text, Box::new(e))
        })?)
    };
    let input_example = request_schema.as_ref().map(parameters::example);
    let output_fields = serde_json::from_str(&row.get::<_, String>(12)?).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(12, rusqlite::types::Type::Text, Box::new(e))
    })?;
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
        path_param: row.get(9)?,
        mcp_tool: row.get(10)?,
        request_schema,
        input_example,
        output_fields,
        has_token: false,
        preset: row.get(13)?,
        bitable: serde_json::from_str(&row.get::<_, String>(14)?).map_err(|e| {
            rusqlite::Error::FromSqlConversionFailure(14, rusqlite::types::Type::Text, Box::new(e))
        })?,
    })
}

pub fn lookup(db: &Connection, id: &str) -> Result<Tool> {
    db.query_row(&format!("{SELECT} WHERE id=?"), [id], read)
        .optional()?
        .ok_or_else(|| anyhow!("工具不存在或已移除，请重新选择"))
}

pub fn catalog(db: &Connection) -> Result<Vec<Tool>> {
    let mut stmt = db.prepare(&format!("{SELECT} ORDER BY rowid DESC"))?;
    let rows = stmt.query_map([], read)?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

pub async fn list(State(app): State<App>) -> Reply {
    let keys = app.tool_keys.read().await;
    let (tools, names, gateways) = app
        .db(|db| Ok((catalog(db)?, hub::names(db)?, gateway::bindings(db)?)))
        .await?;
    let mut items = Vec::with_capacity(tools.len());
    for mut tool in tools {
        tool.has_token = keys.contains_key(&tool.id);
        let mut item = json!(&tool);
        if let Some(info) = gateways.get(&tool.id) {
            item["gateway"] = info.clone();
        }
        if let Some(info) = keys.info(&tool.id) {
            item["connection"] = info;
        }
        if let Some(check) = keys.checks.get(&tool.id) {
            item["last_probe"] = check.clone();
        }
        if !names.is_empty()
            && let Some(name) = hub::origin(&tool).ok().and_then(|key| names.get(&key))
        {
            item["system_name"] = json!(name);
        }
        items.push(item);
    }
    Ok(Json(Value::Array(items)))
}

pub(crate) fn endpoint(raw: &str) -> Result<Url> {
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
    ensure!(url.as_str().len() <= 2048, "工具 URL 编码后超过 2048 字节");
    Ok(url)
}

pub(crate) fn validate_token(token: &str) -> Result<()> {
    ensure!(
        token.len() <= 4096 && token.bytes().all(|c| c.is_ascii_graphic()),
        "令牌必须为不含空格的可见 ASCII 字符，长度不超过 4096"
    );
    Ok(())
}

pub(crate) fn auth_key(key: &str) -> bool {
    let normalized = key
        .to_ascii_lowercase()
        .replace(|c: char| !c.is_alphanumeric(), "");
    matches!(
        normalized.as_str(),
        "auth"
            | "authentication"
            | "authorization"
            | "proxyauthorization"
            | "apikey"
            | "xapikey"
            | "accesskey"
            | "accesskeyid"
            | "accesskeysecret"
            | "secretaccesskey"
            | "token"
            | "accesstoken"
            | "xaccesstoken"
            | "xacsdingtalkaccesstoken"
            | "tenantaccesstoken"
            | "useraccesstoken"
            | "appaccesstoken"
            | "appsecret"
            | "idtoken"
            | "refreshtoken"
            | "secret"
            | "secretkey"
            | "privatekey"
            | "clientsecret"
            | "password"
            | "passwd"
            | "cookie"
            | "bearer"
            | "authtoken"
            | "xauthtoken"
            | "apitoken"
            | "bearertoken"
            | "apisecret"
    )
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
                ensure!(!auth_key(key), "模板不能包含鉴权字段，请单独配置令牌");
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

fn path_url(raw: &str, fields: &[&str]) -> Result<String> {
    const MARK: &str = "__forgemind_path_value__";
    if fields.is_empty() {
        ensure!(!raw.contains(['{', '}']), "请启用路径参数或填写固定 URL");
        return Ok(endpoint(raw)?.to_string());
    }
    let path = raw
        .split_once("://")
        .and_then(|(_, rest)| rest.split_once('/'))
        .map(|(_, path)| path)
        .unwrap_or_default();
    ensure!(
        raw.len() <= 2048
            && raw.matches('{').count() == fields.len()
            && raw.matches('}').count() == fields.len()
            && !raw.to_ascii_lowercase().contains(MARK),
        "路径占位符数量与字段不匹配"
    );
    let mut marked = raw.to_owned();
    let mut tokens = Vec::new();
    for (index, field) in fields.iter().enumerate() {
        let placeholder = format!("{{{field}}}");
        ensure!(
            !field.is_empty()
                && field
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
                && path.split('/').filter(|part| *part == placeholder).count() == 1,
            "路径参数应是与字段名一致的独立路径段，每个字段只能出现一次"
        );
        let token = format!("{MARK}{index}_");
        marked = marked.replace(&placeholder, &token);
        tokens.push((token, placeholder));
    }
    let url = endpoint(&marked)?;
    let mut canonical = url.to_string();
    for (token, placeholder) in tokens {
        ensure!(
            url.as_str().matches(&token).count() == 1
                && url.path().split('/').any(|part| part == token),
            "路径参数被其他路径段覆盖"
        );
        canonical = canonical.replace(&token, &placeholder);
    }
    ensure!(canonical.len() <= 2048, "路径 URL 超过 2048 字节");
    Ok(canonical)
}

fn path_input(input: &str) -> Result<String> {
    ensure!(
        !matches!(input.trim(), "" | "." | "..")
            && !input.contains(['/', '\\', '%'])
            && !input.chars().any(char::is_control),
        "路径参数须为非空的单个值，不允许点段、斜杠、反斜杠、百分号或控制字符"
    );
    use std::fmt::Write;
    let mut encoded = String::new();
    for byte in input.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~".contains(&byte) {
            encoded.push(byte as char);
        } else {
            write!(encoded, "%{byte:02X}")?;
        }
    }
    Ok(encoded)
}

fn valid_pointer(pointer: &str) -> bool {
    pointer.len() <= 512
        && pointer.starts_with('/')
        && pointer
            .split('~')
            .skip(1)
            .all(|s| s.starts_with(['0', '1']))
}

pub(crate) fn validate(reg: &Registration) -> Result<String> {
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
        (!field.is_empty() || !reg.body_template.is_empty() || reg.request_schema.is_some())
            && field.len() <= 128
            && !field.chars().any(char::is_control),
        "输入字段无效"
    );
    ensure!(!auth_key(field), "请通过令牌授权，不能将凭据作为业务字段");
    ensure!(
        matches!(reg.method.as_str(), "GET" | "POST" | "PUT" | "PATCH"),
        "不支持该 HTTP 方法"
    );
    let mcp = !reg.mcp_tool.is_empty();
    if mcp {
        ensure!(
            crate::mcp_client::valid_name(&reg.mcp_tool),
            "MCP 工具名无效"
        );
        ensure!(
            matches!(reg.method.as_str(), "GET" | "POST"),
            "MCP 仅支持只读或审批写入策略"
        );
    }
    let url = if let Some(schema) = &reg.request_schema {
        ensure!(
            !mcp && !reg.path_param && reg.input_field.is_empty() && reg.body_template.is_empty(),
            "多参数映射不能和单字段、模板、MCP 或单路径参数同时使用"
        );
        parameters::validate(schema, &reg.url, &reg.method)?
    } else if reg.path_param {
        ensure!(
            !mcp && reg.method == "GET",
            "仅普通 GET 工具可以使用路径参数"
        );
        path_url(&reg.url, &[field])?
    } else {
        path_url(&reg.url, &[])?
    };
    if !reg.body_template.is_empty() {
        ensure!(reg.method != "GET" || mcp, "GET 工具不支持 JSON 请求体模板");
        render(&reg.body_template, "")?;
    }
    let pointer = reg.result_pointer.as_deref().unwrap_or_default();
    ensure!(
        pointer.is_empty() || valid_pointer(pointer),
        "结果路径必须为空或有效的 JSON Pointer，例如 /data/0/name"
    );
    ensure!(
        reg.output_fields.len() <= MAX_OUTPUTS
            && reg.output_fields.iter().map(String::len).sum::<usize>() <= OUTPUT_BYTES,
        "输出字段最多 64 个，合计不超过 8 KiB"
    );
    let mut seen = std::collections::HashSet::new();
    for field in &reg.output_fields {
        ensure!(
            valid_pointer(field) && seen.insert(field),
            "输出字段必须为不重复的 JSON Pointer"
        );
        for key in field.split('/').skip(1) {
            parameters::field_name(&key.replace("~1", "/").replace("~0", "~"))?;
        }
    }
    Ok(url)
}

pub(crate) fn register(db: &Connection, reg: Registration) -> Result<Tool> {
    let url = validate(&reg)?;
    let id: String = db.query_row(
        "INSERT INTO http_tools(name,description,url,method,input_field,result_pointer,requires_token,body_template,path_param,mcp_tool,request_schema,output_fields)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id",
        params![reg.name.trim(),reg.description.trim(),url,reg.method,reg.input_field.trim(),
            reg.result_pointer.unwrap_or_default(),reg.requires_token,reg.body_template,reg.path_param,reg.mcp_tool,reg.request_schema.map(|s|s.to_string()).unwrap_or_default(),
            serde_json::to_string(&reg.output_fields)?],
        |row|row.get(0),
    )?;
    lookup(db, &id)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Batch {
    tools: Vec<Registration>,
}

fn register_batch(db: &mut Connection, tools: Vec<Registration>) -> Result<Vec<Tool>> {
    ensure!((1..=50).contains(&tools.len()), "每次需导入 1 至 50 个工具");
    let tx = db.transaction()?;
    let mut saved = Vec::new();
    for (i, reg) in tools.into_iter().enumerate() {
        ensure!(
            reg.token.is_none(),
            "批量导入不能包含令牌，请在导入后单独配置"
        );
        saved.push(register(&tx, reg).map_err(|e| anyhow!("第 {} 项导入失败：{e}", i + 1))?);
    }
    tx.commit()?;
    Ok(saved)
}

pub async fn import(State(app): State<App>, Json(batch): Json<Batch>) -> Reply {
    let tools = app.db(move |db| register_batch(db, batch.tools)).await?;
    Ok(Json(json!(tools)))
}

pub async fn create(State(app): State<App>, Json(mut reg): Json<Registration>) -> Reply {
    let token = reg.token.take().unwrap_or_default();
    validate_token(&token)?;
    if !reg.requires_token && !token.is_empty() {
        return Err(anyhow!("请先启用 Bearer 鉴权").into());
    }
    if !token.is_empty() && reg.output_fields.iter().any(|f| f.contains(&token)) {
        return Err(anyhow!("请勿在输出字段中填写令牌").into());
    }
    if !token.is_empty()
        && reg
            .request_schema
            .as_ref()
            .is_some_and(|s| echoes(s, &token))
    {
        return Err(anyhow!("请勿在参数映射中填写令牌").into());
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
    let removed = app.db(move |db| hub::remove(db, &tool_id)).await?;
    if removed == 0 {
        return Err(missing());
    }
    keys.remove(&id);
    Ok(Json(json!({"removed":true})))
}

pub async fn set_token(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(input): Json<Token>,
) -> Reply {
    validate_token(&input.token)?;
    let mut keys = app.tool_keys.write().await;
    let clear = input.token.is_empty();
    let mut tool = app
        .db(move |db| {
            let tool = lookup(db, &id)?;
            gateway::manual(db, &id, clear)?;
            Ok(tool)
        })
        .await?;
    if !tool.requires_token {
        return Err(anyhow!("此工具未启用 Bearer 鉴权").into());
    }
    if matches!(
        tool.preset.as_str(),
        "department" | "wecom_member" | "feishu_department"
    ) && !input.token.is_empty()
        && tool
            .request_schema
            .as_ref()
            .is_some_and(|s| echoes(s, &input.token))
    {
        return Err(anyhow!("部门配置不能包含令牌").into());
    }
    presets::check_public_scope(&tool, &input.token)?;
    if input.token.is_empty() {
        keys.remove(&tool.id);
    } else {
        keys.insert(tool.id.clone(), input.token);
        tool.has_token = true;
    }
    Ok(Json(json!(tool)))
}

async fn resolved(app: &App, id: &str, method: &str) -> Result<(Tool, Option<String>, bool)> {
    let (tool, gateway) = binding(app, id, method).await?;
    let token = if tool.requires_token {
        Some(connection::access(app, &tool, false).await?)
    } else {
        None
    };
    Ok((tool, token, gateway))
}

// Preview and preflight check bindings without calling an identity provider.
pub async fn resolve(app: &App, id: &str, method: &str) -> Result<Tool> {
    Ok(binding(app, id, method).await?.0)
}

async fn binding(app: &App, id: &str, method: &str) -> Result<(Tool, bool)> {
    let keys = app.tool_keys.read().await;
    let id = id.to_owned();
    let (mut tool, gateway) = app
        .db(move |db| {
            let t = lookup(db, &id)?;
            let gateway: bool = t.requires_token
                && db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM tool_gateway_bindings WHERE tool=?)",
                    [id],
                    |row| row.get(0),
                )?;
            Ok((t, gateway))
        })
        .await?;
    ensure!(
        tool.method == method,
        "工具请求方法与节点不匹配，请重新配置"
    );
    if tool.requires_token {
        ensure!(
            keys.contains_key(&tool.id),
            "工具未配置令牌，请在连接器中心授权"
        );
        tool.has_token = true;
    }
    Ok((tool, gateway))
}

struct Request {
    method: Method,
    url: Url,
    body: Option<String>,
}

// Keep the request identifier even if the process stops between sending a
// write and recording its response. Only the approved run can use this key.
#[derive(Serialize, Deserialize)]
pub struct WriteReceipt {
    idempotency_key: String,
    pub http_status: Option<u16>,
    output: Option<String>,
    truncated: bool,
}

impl WriteReceipt {
    pub fn pending(tool: &Tool, id: i64) -> Option<Self> {
        if id <= 0
            || tool.method == "GET"
            || !tool.mcp_tool.is_empty()
            || crate::dsh::matches(tool)
            || crate::practice::is_demo(tool)
        {
            return None;
        }
        Some(Self {
            idempotency_key: {
                let key = format!("forgemind-{id}-{}", tool.id);
                if tool.preset == bitable::CREATE {
                    bitable::client_token(&key)
                } else {
                    key
                }
            },
            http_status: None,
            output: None,
            truncated: false,
        })
    }

    fn record(&mut self, output: &str) {
        let end = output.floor_char_boundary(OUTPUT_BYTES);
        self.truncated = end < output.len();
        self.output = Some(output[..end].to_owned());
    }
}

fn prepare(tool: &Tool, input: &str) -> Result<Request> {
    ensure!(input.len() <= MAX_INPUT, "工具输入超过 32 KiB");
    if wecom::matches(tool) {
        return wecom::prepare(tool, input);
    }
    let method = match tool.method.as_str() {
        "GET" => Method::GET,
        "POST" => Method::POST,
        "PUT" => Method::PUT,
        "PATCH" => Method::PATCH,
        _ => bail!("不支持该 HTTP 方法"),
    };
    if let Some(schema) = &tool.request_schema {
        ensure!(tool.mcp_tool.is_empty(), "MCP 不支持 HTTP 参数映射");
        if tool.preset == "feishu_department" {
            // Require an explicit selection even for a one-department grant.
            let args: Value = serde_json::from_str(input)
                .map_err(|_| anyhow!("请填写已授权的飞书开放部门编号"))?;
            ensure!(
                args.get("open_department_id")
                    .or_else(|| args.pointer("/path/open_department_id"))
                    .is_some_and(Value::is_string),
                "请从已授权的飞书部门清单选择一项"
            );
        }
        let (url, mut body) = parameters::build(schema, &tool.url, &tool.method, input)?;
        if tool.preset == "create_task" {
            body = Some(presets::task_body(body.as_deref())?);
        } else if matches!(tool.preset.as_str(), bitable::GET | bitable::CREATE) {
            bitable::map_request(tool, &url, &mut body)?;
        }
        return Ok(Request { method, url, body });
    }
    let mut url = if tool.path_param {
        ensure!(
            tool.mcp_tool.is_empty() && tool.method == "GET",
            "路径参数配置错误"
        );
        let fixed = path_url(&tool.url, &[&tool.input_field])?;
        let target = fixed.replace(&format!("{{{}}}", tool.input_field), &path_input(input)?);
        ensure!(
            target.len() <= 8192,
            "工具请求 URL 超过 8192 字节，请缩短输入"
        );
        Url::parse(&target).map_err(|_| anyhow!("工具 URL 无效"))?
    } else {
        endpoint(&tool.url)?
    };
    let body = if method == Method::GET && tool.mcp_tool.is_empty() {
        ensure!(
            tool.body_template.is_empty(),
            "GET 工具不支持 JSON 请求体模板"
        );
        if !tool.path_param {
            url.query_pairs_mut().append_pair(&tool.input_field, input);
        }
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
    let mut req = prepare(tool, input)?;
    if tool.preset == bitable::GET {
        let body = bitable::lookup_body(tool, &mut req.url)?;
        return Ok(format!("POST {}（只读查询）\n\n{body}", req.url));
    }
    if tool.preset == "wecom_member" {
        let (account, department) = wecom::member_input(tool, &req.url)?;
        let mut url = req.url;
        url.set_query(None);
        url.query_pairs_mut().append_pair("userid", &account);
        return Ok(format!("GET {url}\n本机核对主部门编号 {department}"));
    }
    if crate::dsh::matches(tool) && tool.method == "POST" {
        let target = req.url.path().trim_start_matches("/apps/");
        return Ok(format!(
            "DSH · 应用 / 发布版本　{target}\n将以申请人的权限调用，可能产生业务写入。\n\n{}",
            req.body.unwrap_or_default()
        ));
    }
    if !tool.mcp_tool.is_empty() {
        let args = req.body.ok_or_else(|| anyhow!("MCP 工具缺少参数"))?;
        return Ok(format!(
            "MCP {}\ntools/call {}\narguments: {}",
            req.url, tool.mcp_tool, args
        ));
    }
    let mut out = format!("{} {}", req.method, req.url);
    if let Some(body) = req.body {
        out.push_str("\nContent-Type: application/json\n\n");
        out.push_str(&body);
    }
    Ok(out)
}

pub(crate) fn echoes(value: &Value, token: &str) -> bool {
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

async fn read_bytes(mut response: reqwest::Response) -> Result<Vec<u8>> {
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
    Ok(data)
}

async fn response_body(
    response: reqwest::Response,
    tool: &Tool,
    token: Option<&str>,
    write: bool,
    logical_url: Option<Url>,
) -> Result<String> {
    let url = logical_url.unwrap_or_else(|| response.url().clone());
    let data = read_bytes(response).await?;
    if !tool.preset.is_empty() {
        return presets::project(tool, &data, token, &url).map(|result| result.to_string());
    }
    let pointer = tool.result_pointer.as_str();
    if write && let Ok(body) = serde_json::from_slice::<Value>(&data) {
        // A result pointer may select an ID even when the envelope reports
        // failure. Do not infer application status from numeric codes or text.
        for key in ["success", "ok"] {
            ensure!(
                body.get(key) != Some(&Value::Bool(false)),
                "业务系统返回 {key}=false"
            );
        }
        if let Some(selected) = body.pointer(pointer) {
            ensure!(
                !pointer.split('/').any(auth_key) && !has_credentials(selected),
                "响应包含凭据字段，已丢弃。请将结果路径限定到业务回执字段"
            );
        }
    }
    decode(&data, pointer, token)
}

// Strict business gateway and delivery receipts must not lose contradictory
// failure flags when projecting a small set of approved output fields.
pub(crate) fn rejected_envelope(body: &Value) -> bool {
    body.get("error")
        .is_some_and(|v| !v.is_null() && v != false && v != "")
        || ["success", "ok"]
            .iter()
            .any(|&k| body.get(k).is_some_and(|v| v != true))
        || body
            .get("code")
            .is_some_and(|v| !matches!(v.as_i64(), Some(0 | 200 | 201)))
}

fn has_credentials(value: &Value) -> bool {
    match value {
        Value::Array(items) => items.iter().any(has_credentials),
        Value::Object(fields) => fields
            .iter()
            .any(|(k, v)| auth_key(k) || has_credentials(v)),
        _ => false,
    }
}

async fn send(
    tool: &Tool,
    input: &str,
    run_id: Option<i64>,
    token: Option<&str>,
) -> Result<String> {
    let req = prepare(tool, input)?;
    if !tool.mcp_tool.is_empty() {
        ensure!(
            crate::mcp_client::valid_name(&tool.mcp_tool)
                && matches!(tool.method.as_str(), "GET" | "POST"),
            "MCP 工具配置无效"
        );
        let write = tool.method == "POST";
        ensure!(
            !write || run_id.is_some_and(|id| id > 0),
            "写入工具缺少运行 ID"
        );
        let arguments = serde_json::from_str(
            req.body
                .as_deref()
                .ok_or_else(|| anyhow!("MCP 工具缺少参数"))?,
        )?;
        let reply = crate::mcp_client::call(tool, arguments, token, run_id).await?;
        let output = decode(reply.as_bytes(), &tool.result_pointer, token);
        if !write {
            return output;
        }
        let text =
            output.map_err(|e| anyhow!("MCP 请求已发出，{e}。请核对外部状态，勿重复提交"))?;
        return Ok(if text.trim().is_empty() {
            "MCP 工具调用完成".to_owned()
        } else {
            text
        });
    }
    let mut receipt = run_id.and_then(|id| WriteReceipt::pending(tool, id));
    send_http(tool, req, token, receipt.as_mut(), None).await
}

#[derive(Debug)]
struct TransientRead(String);
impl std::fmt::Display for TransientRead {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for TransientRead {}

pub(crate) fn retryable_read(err: &anyhow::Error) -> bool {
    err.is::<TransientRead>()
}

#[derive(Debug)]
struct AccessRejected(String);
impl std::fmt::Display for AccessRejected {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for AccessRejected {}

// Probes and actual tool calls must use the same redirect, retry, timeout
// and authentication policies.
async fn http_response(
    tool: &Tool,
    mut req: Request,
    token: Option<&str>,
    receipt: Option<&WriteReceipt>,
) -> Result<reqwest::Response> {
    ensure!(!wecom::matches(tool), "企业微信查询须使用专属授权");
    if !tool.preset.is_empty() {
        presets::check_target(tool, &req)?;
        if tool.preset == "create_task" {
            let key = &receipt
                .ok_or_else(|| anyhow!("写入工具缺少运行 ID"))?
                .idempotency_key;
            let mut body: Value = serde_json::from_str(req.body.as_deref().unwrap_or_default())?;
            body["client_token"] = json!(key);
            req.body = Some(body.to_string());
        } else if tool.preset == bitable::CREATE {
            let key = &receipt
                .ok_or_else(|| anyhow!("新增记录须先完成人工审批"))?
                .idempotency_key;
            req.url.query_pairs_mut().append_pair("client_token", key);
        }
    }
    let client = Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .retry(reqwest::retry::never())
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|_| anyhow!("无法初始化 HTTP 工具"))?;
    let write = req.method != Method::GET;
    if tool.preset == bitable::GET {
        req.body = Some(bitable::lookup_body(tool, &mut req.url)?);
        req.method = Method::POST;
    }
    // Identify the connector without sending the operator's identity or
    // deployment details. Some public business APIs require a User-Agent.
    let mut request = client
        .request(req.method, req.url)
        .header("User-Agent", "ForgeMind");
    if write {
        let key = &receipt
            .as_ref()
            .ok_or_else(|| anyhow!("写入工具缺少运行 ID"))?
            .idempotency_key;
        request = request.header("Idempotency-Key", key);
    }
    if let Some(body) = req.body {
        request = request
            .header("Content-Type", "application/json")
            .body(body);
    }
    if let Some(token) = token {
        request = if tool.preset == "instance" {
            request.header("x-acs-dingtalk-access-token", token)
        } else {
            request.bearer_auth(token)
        };
        if !write && !tool.preset.is_empty() && tool.preset != bitable::GET {
            request = request.header("Content-Type", "application/json; charset=utf-8");
        }
    }
    request.send().await.map_err(|err| {
        let reason = if err.is_timeout() {
            "工具请求超时"
        } else {
            "工具请求失败，请检查地址与连接"
        };
        if write {
            anyhow!("{reason}，请核对外部状态，勿重复提交")
        } else if err.is_timeout() || err.is_connect() {
            anyhow!(TransientRead(reason.into()))
        } else {
            anyhow!(reason)
        }
    })
}

async fn send_http(
    tool: &Tool,
    req: Request,
    token: Option<&str>,
    mut receipt: Option<&mut WriteReceipt>,
    gateway_input: Option<&str>,
) -> Result<String> {
    let write = req.method != Method::GET;
    let logical_url = (tool.preset == bitable::GET).then(|| req.url.clone());
    let response = http_response(tool, req, token, receipt.as_deref()).await?;
    let status = response.status();
    let code = status.as_u16();
    if let Some(receipt) = receipt.as_deref_mut() {
        receipt.http_status = Some(code);
    }
    let caution = if write {
        "。请核对外部状态，勿重复提交"
    } else {
        ""
    };
    ensure!(
        !status.is_redirection(),
        "工具拒绝重定向，请使用最终地址{caution}"
    );
    if !write && matches!(code, 408 | 502 | 503 | 504) {
        return Err(anyhow!(TransientRead(format!("工具返回 HTTP {code}"))));
    }
    if code == 401 {
        return Err(anyhow!(AccessRejected(format!(
            "工具返回 HTTP {code}{caution}"
        ))));
    }
    ensure!(status.is_success(), "工具返回 HTTP {code}{caution}");
    ensure!(
        tool.preset.is_empty() || status != reqwest::StatusCode::ACCEPTED,
        "业务系统已受理，最终结果尚未确认{caution}"
    );
    let body = response_body(response, tool, token, write, logical_url)
        .await
        .and_then(|body| match gateway_input {
            Some(input) => gateway::project(tool, input, code, &body),
            None => Ok(body),
        });
    let Some(receipt) = receipt else {
        return body;
    };
    let text = body.map_err(|e| {
        let message = format!("请求已发出（HTTP {code}），{e}。请核对外部状态，勿重复提交");
        e.context(message)
    })?;
    if text.trim().is_empty() {
        return Ok(format!("请求已被接受（HTTP {code}）"));
    }
    receipt.record(&text);
    Ok(text)
}

pub async fn invoke(
    app: &App,
    id: &str,
    method: &str,
    input: &str,
    run_id: Option<i64>,
    receipt: Option<&mut WriteReceipt>,
) -> Result<String> {
    invoke_approved(app, id, method, input, run_id, receipt, None).await
}

// Check the binding after resolving the exact credential that will be sent.
// The request uses this local token, never a second lookup after validation.
pub(crate) async fn invoke_approved(
    app: &App,
    id: &str,
    method: &str,
    input: &str,
    run_id: Option<i64>,
    receipt: Option<&mut WriteReceipt>,
    revision: Option<u64>,
) -> Result<String> {
    let (tool, token, gateway) = resolved(app, id, method).await?;
    if let Some(expected) = revision {
        ensure!(
            app.tool_keys.read().await.revision(id) == Some(expected),
            "连接授权已变更，已停止请求，请核对系统与授权后重新审批"
        );
    }
    if wecom::matches(&tool) {
        ensure!(receipt.is_none(), "企业微信查询不能作为写入操作");
        let result = wecom::lookup(app, &tool, prepare(&tool, input)?, token.as_deref()).await?;
        return result.record.map(|v| v.to_string()).ok_or_else(|| {
            if tool.preset == "wecom_member" {
                anyhow!("成员状态不可用，请核对成员账号、主部门编号和应用通讯录权限")
            } else {
                anyhow!("未查到可用部门，请核对企业微信应用令牌、部门可见范围、名称权限和服务状态")
            }
        });
    }
    let result = if let Some(receipt) = receipt {
        let expected = run_id.and_then(|id| WriteReceipt::pending(&tool, id));
        ensure!(
            expected.is_some_and(|r| r.idempotency_key == receipt.idempotency_key),
            "写入工具与审批请求不匹配"
        );
        send_http(
            &tool,
            prepare(&tool, input)?,
            token.as_deref(),
            Some(receipt),
            gateway.then_some(input),
        )
        .await
    } else if gateway {
        ensure!(method == "GET", "网关建单需要审批和执行回执");
        send_http(
            &tool,
            prepare(&tool, input)?,
            token.as_deref(),
            None,
            Some(input),
        )
        .await
    } else if crate::dsh::matches(&tool) {
        return crate::dsh::tool(app, &tool, input, run_id).await;
    } else if let Some(result) = crate::practice::invoke(&tool, input, run_id) {
        return result;
    } else {
        send(&tool, input, run_id, token.as_deref()).await
    };
    if result.is_ok() && matches!(tool.preset.as_str(), "feishu_department" | bitable::GET) {
        let used = token
            .as_deref()
            .ok_or_else(|| anyhow!("缺少飞书查询授权"))?;
        ensure!(
            connection::active(app, id, used).await,
            "飞书授权已变更，已丢弃返回结果"
        );
    }
    if result.as_ref().is_err_and(|e| e.is::<AccessRejected>()) {
        connection::expire(app, id, token.as_deref()).await;
    }
    result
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
            path_param: false,
            mcp_tool: String::new(),
            request_schema: None,
            result_pointer: None,
            output_fields: vec![],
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
        assert!(tool.body_template.is_empty() && !tool.path_param && tool.mcp_tool.is_empty());
        assert!(tool.request_schema.is_none() && tool.input_example.is_none());
        assert!(tool.output_fields.is_empty());
        let mut value = json!(tool);
        for key in ["body_template", "path_param", "mcp_tool"] {
            value.as_object_mut().unwrap().remove(key);
        }
        let old: Tool = serde_json::from_value(value)?;
        assert!(old.output_fields.is_empty());
        assert_eq!(preview(&tool, "test")?, preview(&old, "test")?);
        assert_eq!(prepare(&tool, "test")?.body.unwrap(), r#"{"title":"test"}"#);
        Ok(())
    }

    #[test]
    fn paths_keep_the_target_and_one_encoded_segment() -> Result<()> {
        let db = Connection::open_in_memory()?;
        init(&db)?;
        let path = |url: &str| {
            let mut r = registration(url, "GET");
            r.path_param = true;
            r
        };
        let url = "http://localhost:8080/orders/{query}/status";
        let tool = register(&db, path(url))?;
        assert_eq!(
            preview(&tool, "A#? 中文")?,
            "GET http://127.0.0.1:8080/orders/A%23%3F%20%E4%B8%AD%E6%96%87/status"
        );
        for bad in [
            "", " ", ".", " ..", "a/b", "a\\b", "../x", "%2e", "a%2fb", "\n",
        ] {
            assert!(preview(&tool, bad).is_err(), "{bad}");
        }
        for bad in [
            "https://{query}/orders",
            "https://example.invalid/orders/{query}.json",
            "https://example.invalid/orders/{query}/{query}",
            "https://example.invalid/orders/{id}",
            "https://example.invalid/orders/{query}/../other",
            "https://example.invalid/orders?q={query}",
        ] {
            assert!(register(&db, path(bad)).is_err(), "{bad}");
        }
        let mut write = path(url);
        write.method = "POST".into();
        assert!(register(&db, write).is_err());
        assert!(register(&db, registration(url, "GET")).is_err());
        Ok(())
    }

    #[test]
    fn batch_import_is_atomic_and_has_no_credentials() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        init(&db)?;
        let reg = || registration("http://127.0.0.1:8080/orders", "GET");
        let mut invalid = reg();
        invalid.method = "DELETE".into();
        let mut credential = reg();
        credential.token = Some("secret".into());
        assert!(register_batch(&mut db, vec![]).is_err());
        assert!(register_batch(&mut db, (0..51).map(|_| reg()).collect()).is_err());
        assert!(register_batch(&mut db, vec![reg(), invalid]).is_err());
        assert!(register_batch(&mut db, vec![reg(), credential]).is_err());
        assert_eq!(
            db.query_row("SELECT count(*) FROM http_tools", [], |row| row
                .get::<_, usize>(0))?,
            0
        );
        let mut guarded = reg();
        guarded.requires_token = true;
        let saved = register_batch(&mut db, vec![reg(), guarded])?;
        assert_eq!(saved.len(), 2);
        assert!(saved[1].requires_token && !saved[1].has_token);
        assert_ne!(saved[0].id, saved[1].id);
        Ok(())
    }

    #[tokio::test]
    async fn mcp_uses_json_arguments_and_write_policy() -> Result<()> {
        let db = Connection::open_in_memory()?;
        init(&db)?;
        let url = "http://127.0.0.1:8080/mcp";
        let mcp = |method: &str| {
            let mut reg = registration(url, method);
            reg.mcp_tool = "orders.lookup".into();
            reg
        };
        for method in ["GET", "POST"] {
            let mut reg = mcp(method);
            reg.body_template = r#"{"q":"{{input}}","priority":1}"#.into();
            let tool = register(&db, reg)?;
            let req = prepare(&tool, "单号")?;
            assert_eq!(req.url.as_str(), url);
            let body = json!({"q":"单号","priority":1}).to_string();
            assert_eq!(
                preview(&tool, "单号")?,
                format!("MCP {url}\ntools/call orders.lookup\narguments: {body}")
            );
            if method == "POST" {
                assert!(
                    send(&tool, "单号", None, None)
                        .await
                        .unwrap_err()
                        .to_string()
                        .contains("运行 ID")
                );
            }
        }
        let simple = register(&db, mcp("GET"))?;
        assert_eq!(prepare(&simple, "#&")?.body.unwrap(), r##"{"query":"#&"}"##);
        assert!(register(&db, mcp("PATCH")).is_err());
        let mut invalid = mcp("GET");
        invalid.path_param = true;
        invalid.url.push_str("/{query}");
        assert!(register(&db, invalid).is_err());
        let mut invalid = mcp("GET");
        invalid.mcp_tool = "x/y".into();
        assert!(register(&db, invalid).is_err());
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
            output_fields: vec!["/data/a~0~1b".into()],
            ..registration("http://127.0.0.1:3333/query", "GET")
        };
        let mut unsafe_fields = make();
        unsafe_fields.output_fields.push("/private-example".into());
        assert!(
            create(State(app.clone()), Json(unsafe_fields))
                .await
                .is_err()
        );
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
        let tools = catalog(&db)?;
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0].output_fields, ["/data/a~0~1b"]);
        assert!(!tools[0].has_token && !json!(tools).to_string().contains("private-example"));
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
            .route("/item/{id}", get(|uri: Uri| async move { uri.to_string() }))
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
        let mut by_id = registration(&format!("{base}/item/{{query}}"), "GET");
        by_id.path_param = true;
        let by_id = register(&db, by_id)?;
        assert_eq!(
            send(&by_id, "中?b#9", None, None).await?,
            "/item/%E4%B8%AD%3Fb%239"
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
