//! Saved definitions live alongside the workflow. A save and its snapshot
//! commit together, regardless of whether it came from YAML, canvas or chat.
use crate::{App, Flow, Reply, auth, conflict, drafts, missing, retrieval};
use anyhow::{Result, ensure};
use axum::{
    Json, Router,
    extract::{Path, State},
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};

pub fn init(db: &Connection) -> Result<()> {
    let tx = db.unchecked_transaction()?;
    // On upgrade only the live draft and the active publication are reliable.
    // Keep their original version numbers and mark unknown save times as NULL.
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS workflow_versions(
            workflow INTEGER NOT NULL,
            version INTEGER NOT NULL,
            saved_at INTEGER DEFAULT (unixepoch()),
            name TEXT NOT NULL,
            flow TEXT NOT NULL,
            restored_from INTEGER,
            PRIMARY KEY(workflow,version)
         );
         CREATE TRIGGER IF NOT EXISTS snapshot_new_workflow AFTER INSERT ON workflows
         BEGIN
            INSERT INTO workflow_versions(workflow,version,name,flow)
            VALUES(NEW.id,NEW.version,json_extract(NEW.flow,'$.name'),NEW.flow);
         END;
         CREATE TRIGGER IF NOT EXISTS snapshot_saved_workflow AFTER UPDATE OF version ON workflows
         WHEN NEW.version != OLD.version
         BEGIN
            INSERT INTO workflow_versions(workflow,version,name,flow)
            VALUES(NEW.id,NEW.version,json_extract(NEW.flow,'$.name'),NEW.flow);
         END;
         CREATE TRIGGER IF NOT EXISTS forget_workflow_versions AFTER DELETE ON workflows
         BEGIN
            DELETE FROM workflow_versions WHERE workflow=OLD.id;
         END;
         INSERT INTO workflow_versions(workflow,version,saved_at,name,flow)
         SELECT id,version,NULL,json_extract(flow,'$.name'),flow
         FROM workflows w WHERE NOT EXISTS (
            SELECT 1 FROM workflow_versions v WHERE v.workflow=w.id AND v.version=w.version
         );
         INSERT INTO workflow_versions(workflow,version,saved_at,name,flow)
         SELECT id,json_extract(published,'$.version'),NULL,
                json_extract(published,'$.flow.name'),json_extract(published,'$.flow')
         FROM workflows w WHERE published IS NOT NULL
           AND json_type(published,'$.flow')='object'
           AND json_extract(published,'$.version') BETWEEN 1 AND w.version
           AND NOT EXISTS (
             SELECT 1 FROM workflow_versions v
             WHERE v.workflow=w.id AND v.version=json_extract(w.published,'$.version')
           );",
    )?;
    tx.commit()?;
    Ok(())
}

pub fn routes() -> Router<App> {
    Router::new()
        .route("/api/flows/{id}/versions", get(list))
        .route("/api/flows/{id}/versions/{version}", get(detail))
        .route("/api/flows/{id}/versions/{version}/restore", post(restore))
        .route("/api/flows/{id}/versions/{version}/copy", post(copy))
}

async fn list(State(app): State<App>, Path(id): Path<i64>) -> Reply {
    let viewer = auth::current();
    let owner = (viewer.role == "editor").then_some(viewer.name);
    let data = app
        .db(move |db| {
            let tx = db.transaction()?;
            let Some((current, published)) = tx
                .query_row(
                    "SELECT version,json_extract(published,'$.version') FROM workflows WHERE id=?",
                    [id],
                    |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<i64>>(1)?)),
                )
                .optional()?
            else {
                return Ok(None);
            };
            let pending = drafts::pending(&tx, id, current, owner.as_deref())?;
            // Do not deserialize every prompt and graph to display the timeline.
            let mut stmt = tx.prepare(
                "SELECT version,saved_at,name,restored_from FROM workflow_versions
                 WHERE workflow=? ORDER BY version DESC",
            )?;
            let versions = stmt
                .query_map([id], |r| {
                    Ok(json!({
                        "version": r.get::<_, i64>(0)?,
                        "saved_at": r.get::<_, Option<i64>>(1)?,
                        "name": r.get::<_, String>(2)?,
                        "restored_from": r.get::<_, Option<i64>>(3)?,
                    }))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(Some(json!({
                "current": current,
                "published": published,
                "pending_approvals": pending,
                "versions": versions,
            })))
        })
        .await?
        .ok_or_else(missing)?;
    Ok(Json(data))
}

fn snapshot(db: &Connection, id: i64, version: i64) -> Result<Option<Value>> {
    let raw: Option<String> = db
        .query_row(
            "SELECT v.flow FROM workflow_versions v JOIN workflows w ON w.id=v.workflow
             WHERE v.workflow=? AND v.version=?",
            [id, version],
            |r| r.get(0),
        )
        .optional()?;
    Ok(raw.map(|s| serde_json::from_str(&s)).transpose()?)
}

async fn detail(State(app): State<App>, Path((id, version)): Path<(i64, i64)>) -> Reply {
    let raw = app
        .db(move |db| snapshot(db, id, version))
        .await?
        .ok_or_else(missing)?;
    let flow: Flow = serde_json::from_value(raw).map_err(anyhow::Error::from)?;
    Ok(Json(json!({"version": version, "flow": flow})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Selection {
    version: i64,
    confirm: bool,
    name: Option<String>,
}

enum Action {
    Copy,
    Restore,
}

async fn restore(
    State(app): State<App>,
    Path((id, source)): Path<(i64, i64)>,
    Json(input): Json<Selection>,
) -> Reply {
    apply(app, id, source, input, Action::Restore).await
}

async fn copy(
    State(app): State<App>,
    Path((id, source)): Path<(i64, i64)>,
    Json(input): Json<Selection>,
) -> Reply {
    apply(app, id, source, input, Action::Copy).await
}

async fn apply(app: App, id: i64, source: i64, input: Selection, action: Action) -> Reply {
    if !input.confirm {
        return Err(anyhow::anyhow!("请确认版本操作 / Confirmation required").into());
    }
    app.db(move |db| {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let Some((version, current)) = tx
            .query_row(
                "SELECT version,flow FROM workflows WHERE id=?",
                [id],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()?
        else {
            return Ok(Err(missing()));
        };
        if input.version != version {
            return Ok(Err(conflict()));
        }
        let Some(mut raw) = snapshot(&tx, id, source)? else {
            return Ok(Err(missing()));
        };
        // Only the server's saved definition is accepted, never a client graph.
        // Explicit restore may return an edited graph to its original fixed flow.
        match action {
            Action::Restore => {
                ensure!(
                    input.name.is_none() && source < version,
                    "请选择更早的版本 / Select an earlier version"
                );
            }
            Action::Copy => {
                let name = input.name.unwrap_or_else(|| {
                    let base: String = raw["name"]
                        .as_str()
                        .unwrap_or_default()
                        .chars()
                        .take(59)
                        .collect();
                    format!("{base} · 副本")
                });
                raw["name"] = json!(name.trim());
            }
        }
        let definition = drafts::Definition::parse(raw)?;
        if matches!(action, Action::Restore) {
            let old: Flow = serde_json::from_str(&current)?;
            ensure!(
                definition.has_scope || old.document_ids.is_empty(),
                "历史版本未记录文档范围，请复制后核对 / Missing document scope. Copy and review first."
            );
            ensure!(
                definition.has_mode || old.retrieval == retrieval::Mode::Keyword,
                "历史版本未记录检索方式，请复制后核对 / Missing retrieval mode. Copy and review first."
            );
        }
        let flow = definition.flow;
        let (id, version) = match action {
            Action::Restore => {
                if !drafts::update(&tx, id, version, &flow)? {
                    return Ok(Err(conflict()));
                }
                let next = version + 1;
                tx.execute(
                    "UPDATE workflow_versions SET restored_from=? WHERE workflow=? AND version=?",
                    [source, id, next],
                )?;
                (id, next)
            }
            Action::Copy => {
                let copy = drafts::insert(&tx, &flow)?;
                tx.execute("INSERT INTO scenario_apps(workflow,scenario,sandbox)
                            SELECT ?,scenario,sandbox FROM scenario_apps WHERE workflow=?", params![copy,id])?;
                (copy,1)
            }
        };
        tx.commit()?;
        Ok(Ok(Json(json!({"id": id, "version": version}))))
    })
    .await?
}
