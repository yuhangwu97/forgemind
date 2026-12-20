//! Run history and the approval queue share the same summary fields but
//! have different visibility, ordering and paging rules.
use crate::{
    App, Error, Reply,
    approvals::{self, CURRENT, Review, Roster},
    auth, missing,
};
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
// Named approval chains are visible to their participants, including
// delegates. Unassigned seats and legacy open gates use the reviewer pool.
// Apply this before LIMIT, also to individual records and the polling badge.
pub(crate) const REVIEW_SCOPE:&str = "(:review_user IS NULL
    OR coalesce(json_array_length(data,'$.approval.stages'),0)=0
    OR json_extract(data,'$.approval.manager')=:review_user
    OR EXISTS(SELECT 1 FROM json_each(data,'$.approval.stages') s WHERE
      (json_extract(s.value,'$.reviewer') IS NULL AND coalesce(json_array_length(s.value,'$.reviewers'),0)=0)
      OR json_extract(s.value,'$.reviewer')=:review_user
      OR EXISTS(SELECT 1 FROM json_each(s.value,'$.reviewers') p WHERE p.value=:review_user))
    OR EXISTS(SELECT 1 FROM json_each(data,'$.approval.handoffs') h
        WHERE json_extract(h.value,'$.to')=:review_user))";
const PRIORITY: &str = "CASE json_extract(data,'$.status')
                        WHEN 'waiting' THEN 0 WHEN 'processing' THEN 1 ELSE 2 END";

// Match runtime::Run for records saved before explicit statuses existed.
// Keep this identical for dashboard counts, history filters and run details.
pub(crate) const STATUS_SQL: &str = "coalesce(nullif(json_extract(data,'$.status'),''),
    CASE WHEN json_extract(data,'$.error') IS NULL THEN 'succeeded' ELSE 'failed' END)";

// Resolve the task-local identity before crossing App::db's thread boundary.
pub(crate) fn run_owner(viewer: auth::Identity) -> Result<Option<String>, Error> {
    match viewer.role.as_str() {
        "admin" => Ok(None),
        "editor" => Ok(Some(viewer.name)),
        _ => Err(Error(StatusCode::FORBIDDEN, "当前角色没有此权限".into())),
    }
}

fn history_scope(viewer: auth::Identity) -> Result<(Option<String>, bool), Error> {
    if viewer.role == "reviewer" {
        return Ok((None, true));
    }
    Ok((run_owner(viewer)?, false))
}

pub fn init(db: &Connection) -> Result<()> {
    // auth::init adds the owner column to legacy workspaces. Keep the queue
    // index partial so ordinary runs never need a sort key for approvals.
    db.execute_batch(&format!(
        "CREATE INDEX IF NOT EXISTS pending_runs ON runs(json_extract(data,'$.status'))
           WHERE json_extract(data,'$.status')='waiting';
         CREATE INDEX IF NOT EXISTS runs_by_delivery ON runs(workflow, owner)
           WHERE json_type(data,'$.delivery')='object';
         CREATE INDEX IF NOT EXISTS runs_by_primary ON runs(json_extract(data,'$.approval.tool.id'))
           WHERE source='api';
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

fn summary_query(conditions: &str) -> String {
    let delivery = crate::delivery::STATUS_SQL;
    format!(
        "SELECT id,created,workflow,version,source,json_extract(data,'$.flow.name'),
          json_extract(data,'$.question'),json_extract(data,'$.ms'),
          json_extract(data,'$.tokens'),{STATUS_SQL} AS run_status,owner,reviewer,
          json_extract(data,'$.approval.write_receipt.http_status'),
          CASE WHEN {APPROVAL} THEN json_object(
            'stages',json(coalesce(json_extract(data,'$.approval.stages'),'[]')),
            'stage_index',coalesce(json_extract(data,'$.approval.stage_index'),0),
            'attempt',coalesce(json_extract(data,'$.approval.attempt'),1),
            'external_reference',json_extract(data,'$.approval.external_reference'),
            'manager',json_extract(data,'$.approval.manager'),
            'handoffs',json(coalesce(json_extract(data,'$.approval.handoffs'),'[]')),
            'return_note',json_extract(data,'$.approval.return_note'),
            'revision_id',json_extract(data,'$.approval.revision_id'),
            'revision_of',json_extract(data,'$.approval.revision_of'),
            'decisions',json(coalesce(json_extract(data,'$.approval.decisions'),'[]'))
          ) END,
          json_type(data,'$.approval.write_receipt') IS 'object',
          CASE WHEN {STATUS_SQL} IN ('failed','waiting') THEN {CURRENT} ELSE 1 END,
          EXISTS(SELECT 1 FROM request_links l WHERE l.previous=runs.id OR l.child=runs.id),
          {delivery}, json_extract(data,'$.flow.form.fields')
         FROM runs WHERE {conditions}"
    )
}

// Keep the excerpt small, but don't hide a match beyond the first line.
fn excerpt(question: &str, term: &str) -> String {
    let offset = if term.bytes().any(|b| b.is_ascii_lowercase()) {
        question.to_ascii_lowercase().find(term)
    } else {
        question.find(term)
    };
    let start = question[..offset.unwrap_or(0)]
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

fn summary(
    row: &Row<'_>,
    term: &str,
    viewer: &auth::Identity,
    admin: Option<&Roster>,
) -> rusqlite::Result<Value> {
    let status = row.get_ref(9)?.as_str()?;
    let mut result = json!({
        "id": row.get::<_, i64>(0)?,
        "created": row.get::<_, i64>(1)?,
        "workflow": row.get::<_, i64>(2)?,
        "version": row.get::<_, i64>(3)?,
        "source": row.get::<_, String>(4)?,
        "name": row.get::<_, String>(5)?,
        "question": excerpt(row.get_ref(6)?.as_str()?, term),
        "ms": row.get::<_, i64>(7)?,
        "tokens": row.get::<_, Option<u64>>(8)?,
        "failed": status == "failed",
        "status": status,
        "owner": row.get::<_, String>(10)?,
        "reviewer": row.get::<_, Option<String>>(11)?,
        "write_http_status": row.get::<_, Option<u16>>(12)?,
        "delivery_status": row.get::<_, Option<String>>(17)?,
    });
    // Resolve labels against the immutable form at submission time, before
    // shortening the question (a truncated JSON object cannot be parsed).
    if let Some(raw) = row.get::<_, Option<String>>(18)?
        && let Ok(Value::Array(fields)) = serde_json::from_str::<Value>(&raw)
        && let Ok(Value::Object(input)) = serde_json::from_str::<Value>(row.get_ref(6)?.as_str()?)
    {
        let summary = fields
            .iter()
            .filter_map(|f| {
                let value = input.get(f["name"].as_str()?)?;
                if value.is_null() || value.as_str() == Some("") {
                    return None;
                }
                let text = crate::forms::review_value(f, value)
                    .or_else(|| value.as_str().map(str::to_owned))
                    .unwrap_or_else(|| value.to_string());
                Some(format!("{} {}", f["label"].as_str()?, text))
            })
            .collect::<Vec<_>>()
            .join(" · ");
        if !summary.is_empty() {
            result["question_summary"] = json!(excerpt(&summary, term));
        }
    }
    if let Some(raw) = row.get::<_, Option<String>>(13)? {
        let review = serde_json::from_str::<Review>(&raw).map_err(|e| {
            rusqlite::Error::FromSqlConversionFailure(13, rusqlite::types::Type::Text, Box::new(e))
        })?;
        review.decorate(&mut result, viewer, admin, row.get(15)?, row.get(14)?);
        if row.get::<_, bool>(16)? {
            result["linked"] = json!(true);
        }
    }
    Ok(result)
}

fn queue(db: &Connection, owner: Option<&str>, viewer: &auth::Identity) -> Result<Vec<Value>> {
    // Older incidents must remain discoverable, even after another 200
    // ordinary requests close. Keep resolved references alongside failures.
    let scope = format!("{APPROVAL} AND (?1 IS NULL OR owner=?1) AND {REVIEW_SCOPE}");
    let follow_up = "json_type(data,'$.approval.write_receipt')='object' AND
        (json_extract(data,'$.status')='failed' OR json_extract(data,'$.approval.write_receipt.http_status')=202)";
    let conditions = format!(
        "{scope} ORDER BY {PRIORITY},CASE WHEN {follow_up} THEN 0 ELSE 1 END,id DESC
         LIMIT 200 + (SELECT count(*) FROM runs WHERE {scope} AND (({PRIORITY}) < 2 OR ({follow_up})))"
    );
    let admin = Roster::for_admin(db, viewer)?;
    let mut statement = db.prepare(&summary_query(&conditions))?;
    let rows = statement.query_map(
        params![owner, (viewer.role == "reviewer").then_some(&viewer.name)],
        |row| summary(row, "", viewer, admin.as_ref()),
    )?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn page(
    db: &Connection,
    owner: Option<&str>,
    filter: HistoryFilter,
    viewer: &auth::Identity,
) -> Result<Vec<Value>> {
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
    let (search, query, excerpt_term) = match term.strip_prefix('#') {
        Some(id) if id.parse::<i64>().is_ok() => ("id=?8", id, ""),
        _ => (
            "(?8='' OR instr('#'||id,?8)>0 OR instr(lower(owner),?8)>0
                OR instr(lower(json_extract(data,'$.flow.name')),?8)>0
                OR instr(lower(json_extract(data,'$.question')),?8)>0)",
            term.as_str(),
            term.as_str(),
        ),
    };
    let conditions = format!(
        "id<=?1 AND {scope}
         AND (?4 IS NULL OR workflow=?4)
         AND (?5 IS NULL OR created>=?5) AND (?6 IS NULL OR created<=?6)
         AND (?7 IS NULL OR run_status=?7)
         AND {search}
         ORDER BY id DESC LIMIT ?2"
    );
    let admin = Roster::for_admin(db, viewer)?;
    let mut statement = db.prepare(&summary_query(&conditions))?;
    let rows = statement.query_map(
        params![
            latest,
            limit,
            owner,
            filter.workflow,
            filter.start,
            filter.end,
            status,
            query
        ],
        |row| summary(row, excerpt_term, viewer, admin.as_ref()),
    )?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub async fn list(State(app): State<App>, Query(filter): Query<HistoryFilter>) -> Reply {
    let viewer = auth::current();
    let (owner, reviewer_only) = history_scope(viewer.clone())?;
    let rows = app
        .db(move |db| {
            if filter.approvals || reviewer_only {
                queue(db, owner.as_deref(), &viewer)
            } else {
                page(db, owner.as_deref(), filter, &viewer)
            }
        })
        .await?;
    Ok(Json(Value::Array(rows)))
}

pub async fn record(State(app): State<App>, Path(id): Path<i64>) -> Reply {
    let viewer = auth::current();
    let team = viewer.team;
    let (editor, reviewer_only) = history_scope(viewer.clone())?;
    let admin_view = viewer.clone();
    let ((data, version, source, workflow, owner, reviewer, status, valid), admin) = app
        .db(move |db| {
            let record = db
                .query_row(
                    &format!(
                        "SELECT data,version,source,workflow,owner,reviewer,{STATUS_SQL},{CURRENT}
                         FROM runs WHERE id=?1 AND (?2 IS NULL OR owner=?2)
                         AND (?3=0 OR {APPROVAL}) AND {REVIEW_SCOPE}"
                    ),
                    params![
                        id,
                        editor,
                        reviewer_only,
                        reviewer_only.then_some(&admin_view.name)
                    ],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, i64>(1)?,
                            row.get::<_, String>(2)?,
                            row.get::<_, i64>(3)?,
                            row.get::<_, String>(4)?,
                            row.get::<_, Option<String>>(5)?,
                            row.get::<_, String>(6)?,
                            row.get::<_, bool>(7)?,
                        ))
                    },
                )
                .optional()?;
            let admin = if admin_view.team && admin_view.role == "reviewer" {
                Some(Roster::read(db)?)
            } else {
                Roster::for_admin(db, &admin_view)?
            };
            let mut record = record;
            if let Some((_, _, source, workflow, owner, _, _, valid)) = &mut record
                && source == "api"
                && owner != "automation"
            {
                *valid = *valid && crate::directory::can_continue(db, *workflow, id, owner)?;
            }
            Ok(record.map(|r| (r, admin)))
        })
        .await?
        .ok_or_else(missing)?;
    let mut r: Value = serde_json::from_str(&data).context("历史记录解析失败")?;
    if let Some(obj) = r.as_object_mut() {
        obj.remove("release");
        approvals::hide_binding(obj);
    }
    crate::delivery::refresh_status(&mut r);
    r["id"] = json!(id);
    r["version"] = json!(version);
    if owner != "local" || team {
        r["owner"] = json!(owner);
        r["reviewer"] = json!(reviewer);
    }
    r["status"] = Value::String(status);
    if r["approval"].is_object() {
        r["approver_protected"] = json!(approvals::protected());
        r["source"] = json!(source);
        r["workflow"] = json!(workflow);
        let review = Review::deserialize(&r["approval"]).context("审批进度解析失败")?;
        let receipt = r["approval"]["write_receipt"].is_object();
        let allow_cancel = admin.as_ref().filter(|_| viewer.role == "admin");
        review.decorate(&mut r, &viewer, allow_cancel, valid, receipt);
        if let Some(roster) = admin.as_ref()
            && valid
            && r["can_decide"] == true
            && !review.can_cancel(Some(roster), &owner)
        {
            r["transfer_targets"] = json!(review.transfer_targets(roster, &owner, &viewer.name));
        }
    }
    Ok(Json(r))
}

pub async fn remove_run(State(app): State<App>, Path(id): Path<i64>) -> Reply {
    let removed = app
        .db(move |db| {
            Ok(db.execute(
                "DELETE FROM runs WHERE id=?
                 AND coalesce(json_extract(data,'$.delivery.status'),'done')='done'
                 AND coalesce(json_extract(data,'$.status'),'') NOT IN ('waiting','processing')
                 AND json_extract(data,'$.approval.return_note') IS NULL
                 AND json_extract(data,'$.approval.revision_of') IS NULL
                 AND json_extract(data,'$.approval.revision_id') IS NULL
                 AND NOT EXISTS (SELECT 1 FROM request_links l WHERE l.previous=runs.id OR l.child=runs.id)
                 AND NOT (json_type(data,'$.approval.write_receipt') IS 'object'
                     AND json_extract(data,'$.approval.external_reference') IS NULL
                     AND (json_extract(data,'$.status')='failed'
                          OR json_extract(data,'$.approval.write_receipt.http_status') IS 202))",
                [id],
            )?)
        })
        .await?;
    if removed == 0 {
        return Err(Error(
            StatusCode::CONFLICT,
            "运行不存在、待审批、执行中、涉及关联申请或回执未核对，无法删除".into(),
        ));
    }
    Ok(Json(json!({"deleted":true})))
}
