//! The connector hub groups registered actions by origin. The optional label is
//! presentation only. It cannot become a URL, change bindings or grant access.
use super::{
    Tool, decode, endpoint, http_response, lookup, prepare, read_bytes, resolved, validate_token,
};
use crate::{App, Error, Reply};
use anyhow::{Result, anyhow, ensure};
use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use rusqlite::{Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    time::Instant,
};

pub(super) fn names(db: &Connection) -> Result<HashMap<String, String>> {
    let mut stmt = db.prepare("SELECT origin,name FROM tool_systems")?;
    let pairs = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
    Ok(pairs.collect::<rusqlite::Result<_>>()?)
}

pub(super) fn origin(tool: &Tool) -> Result<String> {
    ensure!(
        !crate::practice::is_demo(tool) && !crate::dsh::matches(tool),
        "内置操作由工作区管理"
    );
    Ok(endpoint(&tool.url)?.origin().ascii_serialization())
}

// A future registration at the same local address may be an unrelated system.
pub(super) fn remove(db: &mut Connection, id: &str) -> Result<usize> {
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let referenced: bool = tx.query_row(
        "SELECT EXISTS(
          SELECT 1 FROM workflows w, json_each(w.flow, '$.delivery') d
            WHERE json_extract(d.value, '$.tool_id')=?1
          UNION ALL
          SELECT 1 FROM workflows w, json_each(w.published, '$.flow.delivery') d
            WHERE json_extract(d.value, '$.tool_id')=?1
          UNION ALL
          SELECT 1 FROM runs r, json_each(r.data, '$.flow.delivery') d
            WHERE json_extract(d.value, '$.tool_id')=?1
              AND json_extract(r.data,'$.approval.external_reference') IS NULL
              AND (json_extract(r.data,'$.status') IN ('waiting','processing','failed')
                OR json_extract(r.data,'$.approval.write_receipt.http_status')=202
                OR json_extract(r.data,'$.delivery.status') IN ('pending','running','check','confirm','overdue'))
        )",
        [id],
        |row| row.get(0),
    )?;
    ensure!(
        !referenced,
        "该操作仍用于审批后的自动执行，请先调整草稿、发布版本并处理未完成申请"
    );
    let url: Option<String> = tx
        .query_row(
            "DELETE FROM http_tools WHERE id=? RETURNING url",
            [id],
            |r| r.get(0),
        )
        .optional()?;
    let Some(url) = url else { return Ok(0) };
    if let Ok(url) = endpoint(&url) {
        tx.execute(
            "DELETE FROM tool_systems WHERE origin=? AND NOT EXISTS (
                SELECT 1 FROM http_tools WHERE instr(url,tool_systems.origin || '/')=1
            )",
            [url.origin().ascii_serialization()],
        )?;
    }
    tx.commit()?;
    Ok(1)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SystemName {
    tool_id: String,
    origin: String,
    name: String,
}

pub async fn name_system(State(app): State<App>, Json(input): Json<SystemName>) -> Reply {
    let name = input.name.trim().to_owned();
    if name.chars().count() > 48 || name.chars().any(char::is_control) {
        return Err(anyhow!("系统名称请使用 48 字以内的单行文本").into());
    }
    let keys = app.tool_keys.read().await;
    if keys.contains_secret(&name) {
        return Err(anyhow!("系统名称不能包含令牌").into());
    }
    app.db(move |db| {
        let tx = db.transaction()?;
        let key = origin(&lookup(&tx, &input.tool_id)?)?;
        ensure!(input.origin == key, "系统地址不一致，请刷新后重试");
        if name.is_empty() {
            tx.execute("DELETE FROM tool_systems WHERE origin=?", [key])?;
        } else {
            tx.execute(
                "INSERT INTO tool_systems(origin,name) VALUES(?,?)
                 ON CONFLICT(origin) DO UPDATE SET name=excluded.name",
                [key, name],
            )?;
        }
        tx.commit()?;
        Ok(())
    })
    .await?;
    Ok(Json(json!({"saved":true})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Tokens {
    origin: String,
    tool_ids: Vec<String>,
    token: String,
}

// Use the same lock as set_token and remove. Resolve every immutable ID from
// storage before changing any key. Future tools never inherit these keys.
pub async fn set_tokens(State(app): State<App>, Json(input): Json<Tokens>) -> Reply {
    validate_token(&input.token)?;
    if !(1..=64).contains(&input.tool_ids.len()) {
        return Err(anyhow!("请选择同一系统的 1 至 64 个操作").into());
    }
    let mut keys = app.tool_keys.write().await;
    let clear = input.token.is_empty();
    let (ids, token) = app
        .db(move |db| {
            let tx = db.transaction()?;
            let mut seen = HashSet::new();
            let mut via_dingtalk = None;
            for id in &input.tool_ids {
                ensure!(seen.insert(id), "请勿重复选择操作");
                let tool = lookup(&tx, id)?;
                super::gateway::manual(&tx, id, clear)?;
                ensure!(tool.requires_token, "选中的操作未启用令牌授权");
                ensure!(!super::wecom::matches(&tool), "请单独设置企业微信应用令牌");
                ensure!(
                    clear
                        || tool.preset != "feishu_department"
                        || !tool
                            .request_schema
                            .as_ref()
                            .is_some_and(|schema| super::echoes(schema, &input.token)),
                    "操作配置不能包含令牌"
                );
                super::presets::check_public_scope(&tool, &input.token)?;
                let ding = tool.preset == "instance";
                ensure!(
                    *via_dingtalk.get_or_insert(ding) == ding,
                    "钉钉应用令牌和普通 Bearer 令牌需要分别设置"
                );
                ensure!(
                    origin(&tool)? == input.origin,
                    "请只选择同一协议、主机和端口下的操作"
                );
            }
            tx.commit()?;
            Ok((input.tool_ids, input.token))
        })
        .await?;
    let updated = ids.len();
    for id in ids {
        if clear {
            keys.remove(&id);
        } else {
            keys.insert(id, token.clone());
        }
    }
    Ok(Json(json!({"updated":updated,"has_token":!clear})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Probe {
    input: String,
}

// Never return user input, a rendered URL, response data, external error text
// or headers. Even a successful probe says nothing about another operation.
pub async fn probe(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(input): Json<Probe>,
) -> Reply {
    // A credential replacement, revocation or deletion while the probe was
    // pending must not make the new connection look verified.
    let generation = app.tool_keys.read().await.generation;
    let Json(mut result) = probe_lookup(&app, &id, input).await?;
    let mut keys = app.tool_keys.write().await;
    if keys.generation != generation {
        return Err(crate::conflict());
    }
    result["checked_at"] = json!(super::connection::now());
    keys.checks.insert(id, result.clone());
    Ok(Json(result))
}

async fn probe_lookup(app: &App, id: &str, input: Probe) -> Reply {
    let _slot = app.slots.clone().try_acquire_owned().map_err(|_| {
        Error(
            StatusCode::TOO_MANY_REQUESTS,
            "当前任务较多，请稍后再试".into(),
        )
    })?;
    let (tool, token, gateway) = resolved(app, id, "GET").await?;
    if !tool.mcp_tool.is_empty() {
        return Err(anyhow!("只允许验证已登记的 HTTP 查询操作").into());
    }
    let expected = origin(&tool)?;
    let req = prepare(&tool, &input.input)?;
    if req.method != reqwest::Method::GET
        || req.body.is_some()
        || req.url.origin().ascii_serialization() != expected
    {
        return Err(anyhow!("查询与登记地址不一致，已停止").into());
    }
    let start = Instant::now();
    if super::wecom::matches(&tool) {
        let result = super::wecom::lookup(app, &tool, req, token.as_deref()).await?;
        let ok = result.record.is_some();
        return Ok(Json(json!({
            "ok":ok,"kind":result.kind,"http_status":result.status,
            "ms":start.elapsed().as_millis() as u64,
            "matched_fields":if ok {tool.output_fields.len()} else {0},"declared_fields":tool.output_fields.len()
        })));
    }
    let mut status = None;
    let mut matched = 0;
    let logical_url = (tool.preset == super::bitable::GET).then(|| req.url.clone());
    let kind = match http_response(&tool, req, token.as_deref(), None).await {
        Err(_) => "transport",
        Ok(response) => {
            let code = response.status();
            let url = logical_url.unwrap_or_else(|| response.url().clone());
            status = Some(code.as_u16());
            let content_type = response
                .headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok())
                .and_then(|header| header.split(';').next())
                .unwrap_or_default()
                .trim()
                .to_ascii_lowercase();
            if code == StatusCode::UNAUTHORIZED {
                super::connection::expire(app, id, token.as_deref()).await;
                "http"
            } else if !code.is_success() {
                "http"
            } else if code == StatusCode::ACCEPTED {
                "pending"
            } else if matches!(content_type.as_str(), "text/html" | "application/xhtml+xml") {
                "html"
            } else if let Ok(data) = read_bytes(response).await {
                let body = if tool.preset.is_empty() {
                    serde_json::from_slice::<Value>(&data).ok()
                } else {
                    let projected = super::presets::project(&tool, &data, token.as_deref(), &url);
                    if projected
                        .as_ref()
                        .is_err_and(|e| e.is::<super::AccessRejected>())
                    {
                        super::connection::expire(app, id, token.as_deref()).await;
                    }
                    projected.ok()
                };
                matched = tool
                    .output_fields
                    .iter()
                    .filter(|path| {
                        body.as_ref()
                            .and_then(|v| v.pointer(path))
                            .is_some_and(|v| !gateway || !v.is_null())
                    })
                    .count();
                if data.iter().all(u8::is_ascii_whitespace) {
                    "empty"
                } else if !tool.preset.is_empty() && body.is_none() {
                    "contract"
                } else if body
                    .as_ref()
                    .is_some_and(|v| v["success"] == false || v["ok"] == false)
                {
                    "business"
                } else if gateway && code.as_u16() != 200 {
                    "contract"
                } else if gateway
                    && !body
                        .as_ref()
                        .is_some_and(|v| super::gateway::valid_read(&tool, &input.input, v))
                {
                    "contract"
                } else if decode(&data, &tool.result_pointer, token.as_deref()).is_err()
                    || ((content_type == "application/json" || content_type.ends_with("+json"))
                        && body.is_none())
                    || (!tool.output_fields.is_empty() && matched == 0)
                {
                    "format"
                } else {
                    "passed"
                }
            } else {
                "response"
            }
        }
    };
    Ok(Json(json!({
        "ok":kind=="passed","kind":kind,"http_status":status,
        "ms":start.elapsed().as_millis() as u64,
        "matched_fields":matched,"declared_fields":tool.output_fields.len()
    })))
}
