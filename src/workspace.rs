//! Workspace snapshots. Index polling only needs documents and embedding
//! progress, regardless of how many workflows are stored in the workspace.
use crate::{App, Flow, Reply, approvals, auth, embedding, rag, retrieval};
use anyhow::{Context, Result};
use axum::{
    Json,
    extract::{Query, State},
};
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
pub struct StateFilter {
    scope: Option<String>,
}

fn workflows(db: &Connection, admin: bool, who: &str) -> Result<Vec<Value>> {
    let tools = crate::tools::catalog(db)?;
    let mut stmt = db.prepare(
        "SELECT id, version, flow, json_extract(published,'$.version'),
            json_extract(published,'$.flow.name'),json_extract(published,'$.release'),provider_route,
            (SELECT provider FROM provider_routes WHERE id=workflows.provider_route),
          json_extract(published,'$.handoff'),json_extract(published,'$.flow'),json_extract(published,'$.handoff_only') IS 1
         FROM workflows ORDER BY id",
    )?;
    let mut rows = stmt.query([])?;
    let mut entries = vec![];
    while let Some(row) = rows.next()? {
        let flow: Flow = serde_json::from_str(&row.get::<_, String>(2)?)?;
        let mut entry = json!({
            "release":crate::release::describe(db,row.get(0)?,row.get(1)?,admin,who)?,
            "id": row.get::<_, i64>(0)?,
            "version": row.get::<_, i64>(1)?,
            "yaml": serde_yaml_ng::to_string(&flow)?,
            "flow": flow,
            "published": row.get::<_, Option<i64>>(3)?,
            "published_name": row.get::<_, Option<String>>(4)?,
        });
        if let Some(revision) = row.get::<_, Option<String>>(5)? {
            entry["published_revision"] = json!(revision);
        }
        if let Some(route) = row.get::<_, Option<i64>>(6)? {
            entry["provider_route"] = json!(route);
            let provider = row
                .get::<_, Option<String>>(7)?
                .context("工作流指定的模型不存在")?;
            entry["provider"] = serde_json::from_str(&provider)?;
        }
        if let Some(form) = crate::designer::input_form(&flow, &tools) {
            entry["input_form"] = form;
        }
        entry["handoff_only"] = json!(row.get::<_, bool>(10)?);
        entry["audience"] = crate::directory::settings(db, row.get(0)?)?;
        if let Some(raw) = row.get::<_, Option<String>>(8)? {
            entry["handoff"] = serde_json::from_str(&raw)?;
        }
        if let Some(raw) = row.get::<_, Option<String>>(9)? {
            let live: Flow = serde_json::from_str(&raw)?;
            entry["has_live_records"] = json!(live.workspace.is_some());
            entry["has_pages"] = json!(live.workspace.as_ref().is_some_and(|v| v.multipage()));
            if live.graph.as_ref().is_some_and(|g| {
                g.nodes
                    .iter()
                    .any(|n| matches!(n.action, crate::graph::Action::Approval { .. }))
            }) && let Some(form) = crate::designer::published_form(&live, &tools)
            {
                entry["receive_fields"] = json!(
                    form["input_fields"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter(|f| f["type"] == "string" && f["display"]["extra"] != true)
                        .map(|f| f["name"].clone())
                        .collect::<Vec<_>>()
                );
            }
        }
        entries.push(entry);
    }
    Ok(entries)
}

fn index_snapshot(db: &Connection) -> Result<Value> {
    let counts = retrieval::stats(db)?;
    let mut docs = vec![];
    let mut indexed = 0usize;
    let mut total = 0usize;
    for doc in rag::list(db)? {
        let n = counts.get(&doc.id).copied().unwrap_or_default();
        indexed += n;
        total += doc.chunks;
        let mut d = json!(doc);
        d["indexed"] = json!(n);
        docs.push(d);
    }
    let mut snapshot = json!({"embedding": {
        "model": embedding::MODEL_ID, "total": total, "indexed": indexed,
    }});
    snapshot["docs"] = Value::Array(docs);
    Ok(snapshot)
}

pub async fn state(State(app): State<App>, Query(filter): Query<StateFilter>) -> Reply {
    let index_only = filter.scope.as_deref() == Some("index");
    let viewer = auth::current();
    let team = viewer.team;
    let admin = viewer.role == "admin";
    let owner = (viewer.role == "editor").then(|| viewer.name.clone());
    let available = match &app.embedder {
        Some(e) => e.available().await,
        None => false,
    };
    // If indexing finishes during the read, request one final poll so the
    // caller never stops on counts from before the last batch was committed.
    let running = app.index.running();
    let mut data = app
        .db(move |db| {
            let tx = db.transaction()?;
            let mut snapshot = index_snapshot(&tx)?;
            if !index_only {
                let waiting: i64 = tx.query_row(
                    "SELECT count(*) FROM runs WHERE json_extract(data,'$.status')='waiting'
                     AND (?1 IS NULL OR owner=?1)",
                    [owner.as_deref()],
                    |r| r.get(0),
                )?;
                snapshot["waiting"] = json!(waiting);
                snapshot["flows"] = Value::Array(workflows(&tx,admin,owner.as_deref().unwrap_or("admin"))?);
                if admin && team {snapshot["groups"]=json!(crate::directory::groups(&tx)?);}
                let mut reviewers = Vec::new();
                if team {
                    reviewers.push("admin".to_string());
                    let mut names = tx.prepare(
                        "SELECT name FROM members WHERE role='reviewer' AND digest IS NOT NULL ORDER BY name",
                    )?;
                    for name in names.query_map([], |row| row.get::<_, String>(0))? {
                        reviewers.push(name?);
                    }
                }
                snapshot["reviewers"] = json!(reviewers);
            }
            Ok(snapshot)
        })
        .await?;
    data["embedding"]["available"] = json!(available);
    data["embedding"]["enabled"] = json!(app.embedder.is_some());
    data["embedding"]["running"] = json!(running || app.index.running());
    data["embedding"]["error"] = json!(*app.index.error.read().await);
    if index_only {
        return Ok(Json(data));
    }

    data["approver_protected"] = json!(approvals::protected());
    data["version"] = json!(env!("CARGO_PKG_VERSION"));
    data["me"] = json!(viewer);
    if viewer.role == "admin" {
        data["executable"] = json!(std::env::current_exe().context("无法获取运行路径")?);
    }
    let p = app.provider.read().await;
    data["provider"] = json!(p.0);
    data["has_key"] = json!(!p.1.is_empty());
    Ok(Json(data))
}
