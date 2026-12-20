//! WeCom requires a credential in the query string. Keep that URL out of
//! the generic tool transport, logs, snapshots, errors and approvals. Only
//! a projected department or a safe failure category leaves this module.
use super::{Request, Tool, decode, parameters, read_bytes, validate_token};
use crate::App;
use anyhow::{Context, Result, anyhow, ensure};
use reqwest::{Client, Method, Url, redirect::Policy};
use serde_json::{Value, json};
use std::{collections::HashSet, time::Duration};

pub(super) const ORIGIN: &str = "https://qyapi.weixin.qq.com";
pub(super) const PATH: &str = "/cgi-bin/department/get";

fn valid_id(id: &str) -> bool {
    (1..=15).contains(&id.len()) && !id.starts_with('0') && id.bytes().all(|b| b.is_ascii_digit())
}

pub(super) fn validate_grant(ids: &[String], token: &str) -> Result<()> {
    ensure!(
        (1..=64).contains(&ids.len())
            && ids.iter().all(|s| valid_id(s))
            && ids.iter().collect::<HashSet<_>>().len() == ids.len(),
        "请授权 1 至 64 个不同的部门编号，每个编号须为 1 至 15 位正整数，不能以 0 开头"
    );
    ensure!(
        token.is_empty() || ids.iter().all(|id| !id.contains(token)),
        "部门编号不能包含令牌"
    );
    Ok(())
}

fn allowed(tool: &Tool, id: &str) -> bool {
    valid_id(id)
        && tool
            .request_schema
            .as_ref()
            .and_then(|schema| schema["query"]["properties"]["department_id"]["enum"].as_array())
            .is_some_and(|ids| ids.iter().any(|item| item == id))
}

pub(super) fn prepare(tool: &Tool, input: &str) -> Result<Request> {
    let schema = tool.request_schema.as_ref().context("缺少部门授权配置")?;
    let data = if valid_id(input) {
        json!({"department_id":input})
    } else {
        serde_json::from_str::<Value>(input).map_err(|_| anyhow!("请填写已授权的部门编号"))?
    };
    // Do not let a one-element enum supply a missing business ID.
    let id = data
        .get("department_id")
        .or_else(|| data.pointer("/query/department_id"))
        .and_then(Value::as_str)
        .filter(|id| allowed(tool, id))
        .context("请填写名单中已授权的部门编号")?;
    parameters::build(schema, &tool.url, &tool.method, &data.to_string())?;
    let mut url = Url::parse(&format!("{ORIGIN}{PATH}"))?;
    url.query_pairs_mut().append_pair("id", id);
    Ok(Request {
        method: Method::GET,
        url,
        body: None,
    })
}

pub(super) struct Lookup {
    pub status: Option<u16>,
    pub kind: &'static str,
    pub department: Option<Value>,
}

fn failure(status: Option<u16>, kind: &'static str) -> Lookup {
    Lookup {
        status,
        kind,
        department: None,
    }
}

fn project(bytes: &[u8], id: &str, token: &str) -> Option<Value> {
    let result: Value = serde_json::from_str(&decode(bytes, "", Some(token)).ok()?).ok()?;
    let department = &result["department"];
    let name = department["name"].as_str()?.trim();
    let parent = department["parentid"].as_u64()?;
    if result["errcode"].as_i64() != Some(0)
        || department["id"].as_u64()?.to_string() != id
        || name.is_empty()
        || name.chars().count() > 256
        || name.chars().any(char::is_control)
        || name.to_ascii_lowercase().contains("access_token")
        || parent > 9_007_199_254_740_991
    {
        return None;
    }
    Some(json!({"id":id,"name":name,"parentId":parent}))
}

async fn fetch(id: &str, token: &str) -> Lookup {
    let Ok(client) = Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .retry(reqwest::retry::never())
        .timeout(Duration::from_secs(5))
        .build()
    else {
        return failure(None, "transport");
    };
    // Reconstruct from constants. No caller-controlled host, path, query key,
    // redirect or raw error (including reqwest::Error::url) may escape.
    let Ok(mut target) = Url::parse(&format!("{ORIGIN}{PATH}")) else {
        return failure(None, "transport");
    };
    target
        .query_pairs_mut()
        .append_pair("access_token", token)
        .append_pair("id", id);
    let Ok(response) = client
        .request(Method::GET, target)
        .header("Accept", "application/json")
        .send()
        .await
    else {
        return failure(None, "transport");
    };
    let status = Some(response.status().as_u16());
    if status != Some(200) {
        return failure(status, "http");
    }
    if !response
        .headers()
        .get("content-type")
        .and_then(|s| s.to_str().ok())
        .and_then(|s| s.split(';').next())
        .is_some_and(|s| s.trim().eq_ignore_ascii_case("application/json"))
    {
        return failure(status, "format");
    }
    let Ok(body) = read_bytes(response).await else {
        return failure(status, "response");
    };
    if let Ok(data) = serde_json::from_slice::<Value>(&body)
        && matches!(data["errcode"].as_i64(), Some(40014 | 42001))
    {
        return failure(status, "authorization");
    }
    match project(&body, id, token) {
        Some(department) => Lookup {
            status,
            kind: "passed",
            department: Some(department),
        },
        None => failure(status, "contract"),
    }
}

pub(super) async fn lookup(
    app: &App,
    tool: &Tool,
    req: Request,
    key: Option<&str>,
) -> Result<Lookup> {
    super::presets::check_target(tool, &req)?;
    ensure!(
        tool.preset == "department"
            && tool.method == "GET"
            && req.body.is_none()
            && req.url.path() == PATH,
        "预置部门查询配置无效"
    );
    let id = req
        .url
        .query()
        .and_then(|q| q.strip_prefix("id="))
        .filter(|id| allowed(tool, id))
        .context("未授权此部门")?;
    let token = key
        .filter(|s| !s.is_empty())
        .context("请设置企业微信应用令牌")?;
    validate_token(token)?;
    let active = || super::connection::active(app, &tool.id, token);
    ensure!(active().await, "企业微信授权已变更");
    let result = fetch(id, token).await;
    ensure!(active().await, "企业微信授权已变更，已丢弃返回结果");
    if result.kind == "authorization" || result.status == Some(401) {
        super::connection::expire(app, &tool.id, Some(token)).await;
    }
    Ok(result)
}
