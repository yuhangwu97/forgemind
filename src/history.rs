//! Run history and the approval queue share the same summary fields but
//! have different visibility, ordering and paging rules.
use crate::{App, Error, Reply, approvals, auth, missing};
use anyhow::{Context, Result, ensure};
use axum::{
    Json,
    extract::{Path, Query, State},
    http::StatusCode,
};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::Deserialize;
use serde_json::{Value, json};

const APPROVAL: &str = "json_type(data,'$.approval')='object'";
const PRIORITY: &str = "CASE json_extract(data,'$.status')
                        WHEN 'waiting' THEN 0 WHEN 'processing' THEN 1 ELSE 2 END";

pub fn init(db: &Connection) -> Result<()> {
    // auth::init adds the owner column to legacy workspaces. Keep the queue
    // index partial so ordinary runs never need a sort key for approvals.
    db.execute_batch(&format!(
        "CREATE INDEX IF NOT EXISTS pending_runs ON runs(json_extract(data,'$.status'))
           WHERE json_extract(data,'$.status')='waiting';
         CREATE INDEX IF NOT EXISTS runs_by_owner ON runs(owner,id DESC);
         CREATE INDEX IF NOT EXISTS runs_approval_queue ON runs({PRIORITY},id DESC,owner)
           WHERE {APPROVAL};"
    ))?;
    Ok(())
}

#[derive(Deserialize)]
pub struct HistoryFilter {
    #[serde(default)]
    approvals: bool,
    before_id: Option<i64>,
    limit: Option<i64>,
    q: Option<String>,
    status: Option<String>,
    workflow: Option<i64>,
    start: Option<i64>,
    end: Option<i64>,
}

const SELECT: &str = "SELECT id,created,workflow,version,source,json_extract(data,'$.flow.name'),
       json_extract(data,'$.question'),json_extract(data,'$.ms'),
       json_extract(data,'$.tokens'),json_extract(data,'$.error') IS NOT NULL,
       coalesce(nullif(json_extract(data,'$.status'),''),
         CASE WHEN json_extract(data,'$.error') IS NULL THEN 'succeeded' ELSE 'failed' END) AS run_status,
       owner,reviewer FROM runs";

// Keep the excerpt small, but don't hide a match beyond the first line.
fn excerpt(question: &str, term: &str) -> String {
    let offset = if term.is_empty() {
        0
    } else {
        question.to_ascii_lowercase().find(term).unwrap_or(0)
    };
    let start = question[..offset]
        .char_indices()
        .rev()
        .nth(6)
        .map_or(0, |(i, _)| i);
    let mut text = String::new();
    if start > 0 {
        text.push('…');
    }
    text.extend(question[start..].chars().take(128 - usize::from(start > 0)));
    text
}

fn summary(row: &Row<'_>, term: &str) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": row.get::<_, i64>(0)?,
        "created": row.get::<_, i64>(1)?,
        "workflow": row.get::<_, i64>(2)?,
        "version": row.get::<_, i64>(3)?,
        "source": row.get::<_, String>(4)?,
        "name": row.get::<_, String>(5)?,
        "question": excerpt(row.get_ref(6)?.as_str()?, term),
        "ms": row.get::<_, i64>(7)?,
        "tokens": row.get::<_, Option<u64>>(8)?,
        "failed": row.get::<_, bool>(9)?,
        "status": row.get::<_, String>(10)?,
        "owner": row.get::<_, String>(11)?,
        "reviewer": row.get::<_, Option<String>>(12)?,
    }))
}

fn queue(db: &Connection, owner: Option<&str>) -> Result<Vec<Value>> {
    // Always return every open approval, then the latest 200 closed ones.
    // Use the same scope in the count and the listing, including for editors.
    let scope = format!("{APPROVAL} AND (?1 IS NULL OR owner=?1)");
    let mut statement = db.prepare(&format!(
        "{SELECT} WHERE {scope} ORDER BY {PRIORITY},id DESC
         LIMIT 200 + (SELECT count(*) FROM runs WHERE {scope} AND ({PRIORITY}) < 2)"
    ))?;
    let rows = statement.query_map([owner], |row| summary(row, ""))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn page(db: &Connection, owner: Option<&str>, filter: HistoryFilter) -> Result<Vec<Value>> {
    let limit = filter.limit.unwrap_or(200);
    ensure!((1..=200).contains(&limit), "limit 应为 1 到 200");
    let latest = match filter.before_id {
        Some(id) => {
            ensure!(id > 0, "before_id 应为正整数");
            id - 1
        }
        None => i64::MAX,
    };
    let status = filter.status.as_deref().filter(|s| !s.is_empty());
    ensure!(
        matches!(
            status,
            None | Some("waiting" | "processing" | "rejected" | "succeeded" | "failed")
        ),
        "运行状态无效 / Invalid run status"
    );
    ensure!(
        filter.workflow.is_none_or(|id| id > 0),
        "workflow 应为正整数"
    );
    if let (Some(start), Some(end)) = (filter.start, filter.end) {
        ensure!(start <= end, "起始时间晚于结束时间 / Invalid time range");
    }
    let term = filter.q.as_deref().unwrap_or_default().to_ascii_lowercase();
    ensure!(
        term.chars().count() <= 4000,
        "搜索内容最多 4000 字 / Search is limited to 4000 characters"
    );
    // Preserve the editor's indexed owner lookup. instr() matches literal
    // spaces, % and _ in the full question, while the response stays compact.
    let scope = if owner.is_some() {
        "owner=?3"
    } else {
        "?3 IS NULL"
    };
    let exact_id = term.strip_prefix('#').and_then(|id| id.parse::<i64>().ok());
    let search = if exact_id.is_some() {
        "id=?8"
    } else {
        "(?8='' OR instr('#'||id,?8)>0 OR instr(lower(owner),?8)>0
              OR instr(lower(json_extract(data,'$.flow.name')),?8)>0
              OR instr(lower(json_extract(data,'$.question')),?8)>0)"
    };
    let mut statement = db.prepare(&format!(
        "{SELECT} WHERE id<=?1 AND {scope}
         AND (?4 IS NULL OR workflow=?4)
         AND (?5 IS NULL OR created>=?5) AND (?6 IS NULL OR created<=?6)
         AND (?7 IS NULL OR run_status=?7)
         AND {search}
         ORDER BY id DESC LIMIT ?2"
    ))?;
    let rows = statement.query_map(
        params![
            latest,
            limit,
            owner,
            filter.workflow,
            filter.start,
            filter.end,
            status,
            exact_id.map_or_else(|| term.clone(), |id| id.to_string())
        ],
        |row| summary(row, &term),
    )?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub async fn list(State(app): State<App>, Query(filter): Query<HistoryFilter>) -> Reply {
    let viewer = auth::current();
    let owner = (viewer.role == "editor").then_some(viewer.name);
    let rows = app
        .db(move |db| {
            if filter.approvals || viewer.role == "reviewer" {
                queue(db, owner.as_deref())
            } else {
                page(db, owner.as_deref(), filter)
            }
        })
        .await?;
    Ok(Json(Value::Array(rows)))
}

pub async fn record(State(app): State<App>, Path(id): Path<i64>) -> Reply {
    let viewer = auth::current();
    let team = viewer.team;
    let editor = (viewer.role == "editor").then_some(viewer.name);
    let reviewer_only = viewer.role == "reviewer";
    let (data, version, source, workflow, owner, reviewer) = app
        .db(move |db| {
            Ok(db
                .query_row(
                    "SELECT data,version,source,workflow,owner,reviewer
                     FROM runs WHERE id=?1 AND (?2 IS NULL OR owner=?2)
                     AND (?3=0 OR json_type(data,'$.approval')='object')",
                    params![id, editor, reviewer_only],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, i64>(1)?,
                            row.get::<_, String>(2)?,
                            row.get::<_, i64>(3)?,
                            row.get::<_, String>(4)?,
                            row.get::<_, Option<String>>(5)?,
                        ))
                    },
                )
                .optional()?)
        })
        .await?
        .ok_or_else(missing)?;
    let mut r: Value = serde_json::from_str(&data).context("历史记录解析失败")?;
    if let Some(obj) = r.as_object_mut() {
        obj.remove("release");
        approvals::hide_binding(obj);
    }
    r["id"] = json!(id);
    r["version"] = json!(version);
    if owner != "local" || team {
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

pub async fn remove_run(State(app): State<App>, Path(id): Path<i64>) -> Reply {
    let removed = app
        .db(move |db| {
            Ok(db.execute(
                "DELETE FROM runs WHERE id=?
                 AND coalesce(json_extract(data,'$.status'),'') NOT IN ('waiting','processing')",
                [id],
            )?)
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
