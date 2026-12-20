//! Read one consistent snapshot. Stream only the fields needed for the charts;
//! questions, answers, error bodies and event details stay in the run record.
use crate::{
    App, Reply, auth,
    history::{STATUS_SQL, run_owner},
};
use anyhow::{Result, ensure};
use axum::{
    Json, Router,
    extract::{Query, State},
    routing::{get, put},
};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;

mod value;

const DAY: i64 = 86_400;
const OFFSET: i64 = 8 * 3600; // Same calendar as daily automation triggers.

pub fn routes() -> Router<App> {
    Router::new()
        .route("/api/dashboard", get(overview))
        .route("/api/dashboard/baseline", put(value::save))
}

pub fn init(db: &Connection) -> Result<()> {
    // Keep both filtering columns in the date index so the picker can find
    // each workflow's latest visible snapshot without reading every JSON blob.
    db.execute_batch(
        "CREATE INDEX IF NOT EXISTS runs_by_date
         ON runs(created DESC, id DESC, owner, workflow)",
    )?;
    value::init(db)
}

#[derive(Deserialize)]
struct Filter {
    days: Option<i64>,
    workflow: Option<i64>,
}

#[derive(Clone, Default, Serialize)]
struct Counts {
    total: u64,
    succeeded: u64,
    failed: u64,
    rejected: u64,
    waiting: u64,
    processing: u64,
}

impl Counts {
    fn add(&mut self, status: &str) {
        self.total += 1;
        match status {
            "succeeded" => self.succeeded += 1,
            "failed" => self.failed += 1,
            "rejected" => self.rejected += 1,
            "waiting" => self.waiting += 1,
            "processing" => self.processing += 1,
            _ => (),
        }
    }
}

// Include the last visible names of deleted workflows. Keep this list stable
// when the user switches between the two time windows or drills into one flow.
fn choices(db: &Connection, start: i64, now: i64, owner: Option<&str>) -> Result<Vec<Value>> {
    let mut stmt = db.prepare(
        "SELECT workflow,json_extract(data,'$.flow.name') FROM runs
         WHERE id IN (
           SELECT max(id) FROM runs WHERE created BETWEEN ?1 AND ?2
             AND (?3 IS NULL OR owner=?3) GROUP BY workflow
           UNION ALL
           SELECT max(id) FROM runs WHERE json_extract(data,'$.status')='waiting'
             AND (?3 IS NULL OR owner=?3) GROUP BY workflow
         ) ORDER BY id DESC",
    )?;
    let mut names = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut rows = stmt.query(params![start, now, owner])?;
    while let Some(row) = rows.next()? {
        let id = row.get::<_, i64>(0)?;
        if seen.insert(id) {
            names.push(json!({"id":id, "name":row.get::<_,String>(1)?}));
        }
    }
    Ok(names)
}

// Open requests older than the chart window still need attention.
fn backlog(db: &Connection, owner: Option<&str>, workflow: Option<i64>) -> Result<Value> {
    let scope = "FROM runs WHERE json_extract(data,'$.status')='waiting'
                 AND (?1 IS NULL OR owner=?1) AND (?2 IS NULL OR workflow=?2)";
    let total: i64 = db.query_row(
        &format!("SELECT count(*) {scope}"),
        params![owner, workflow],
        |r| r.get(0),
    )?;
    let mut stmt = db.prepare(&format!(
        "SELECT id,created,workflow,version,json_extract(data,'$.flow.name')
         {scope} ORDER BY created,id LIMIT 3"
    ))?;
    let oldest = stmt
        .query_map(params![owner, workflow], |r| {
            Ok(json!({
                "id":r.get::<_,i64>(0)?, "created":r.get::<_,i64>(1)?,
                "workflow":r.get::<_,i64>(2)?, "version":r.get::<_,i64>(3)?,
                "name":r.get::<_,String>(4)?,
            }))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(json!({"total":total, "oldest":oldest}))
}

#[derive(Serialize)]
struct Failure {
    id: i64,
    workflow: i64,
    version: i64,
    created: i64,
    name: String,
    step: Option<String>,
    node: Option<String>,
}

fn snapshot(
    db: &Connection,
    owner: Option<&str>,
    days: i64,
    workflow: Option<i64>,
) -> Result<Value> {
    let now: i64 = db.query_row("SELECT unixepoch()", [], |r| r.get(0))?;
    let today = now - (now + OFFSET).rem_euclid(DAY);
    let start = today - (days - 1) * DAY;
    let mut totals = Counts::default();
    let mut daily = vec![Counts::default(); days as usize];
    let mut measured = 0_u64;
    let mut elapsed = 0_f64;
    let mut reported = 0_u64;
    let mut tokens = 0_u64;
    let mut recent = Vec::new();
    let mut groups = HashMap::new();
    let mut stmt = db.prepare(&format!(
        "SELECT created,{STATUS_SQL},
                json_extract(data,'$.ms'),json_extract(data,'$.tokens'),
                id,workflow,version,json_extract(data,'$.flow.name'),
                json_extract(data,'$.events[#-1].step'),json_extract(data,'$.events[#-1].node_id')
         FROM runs WHERE created BETWEEN ?1 AND ?2 AND (?3 IS NULL OR owner=?3)
         AND (?4 IS NULL OR workflow=?4) ORDER BY created DESC,id DESC"
    ))?;
    let mut rows = stmt.query(params![start, now, owner, workflow])?;
    while let Some(r) = rows.next()? {
        let created: i64 = r.get(0)?;
        let status = r.get_ref(1)?.as_str()?;
        totals.add(status);
        daily[((created - start) / DAY) as usize].add(status);
        if matches!(status, "succeeded" | "failed")
            && let Some(ms) = r.get::<_, Option<f64>>(2)?
        {
            measured += 1;
            elapsed += ms;
        }
        if let Some(n) = r.get::<_, Option<u64>>(3)? {
            reported += 1;
            tokens = tokens
                .checked_add(n)
                .ok_or_else(|| anyhow::anyhow!("Token 总量过大"))?;
        }
        if status == "failed" {
            let failure = Failure {
                id: r.get(4)?,
                workflow: r.get(5)?,
                version: r.get(6)?,
                created,
                name: r.get(7)?,
                step: r.get(8)?,
                node: r.get(9)?,
            };
            if recent.len() < 5 {
                recent.push(json!(&failure));
            }
            // Node IDs can be reused in unrelated flows and across revisions.
            let key = (
                failure.workflow,
                failure.version,
                failure.step.clone(),
                failure.node.clone(),
            );
            let group = groups.entry(key).or_insert((0_u64, failure));
            group.0 += 1;
        }
    }
    let mut failures: Vec<_> = groups.into_values().collect();
    failures.sort_unstable_by_key(|(count, f)| std::cmp::Reverse((*count, f.created, f.id)));
    let nodes: Vec<_> = failures
        .iter()
        .take(5)
        .map(|(count, run)| json!({"count":count, "latest":run}))
        .collect();
    let finished = totals.succeeded + totals.failed;
    let mut report = json!({
        "days":days, "start":start, "now":now, "offset":OFFSET,
        "workflow":workflow, "workflows":choices(db,today - 29 * DAY,now,owner)?,
        "totals":totals, "daily":daily,
        "success_rate":(finished > 0).then(|| totals.succeeded as f64 / finished as f64),
        "avg_ms":(measured > 0).then(|| elapsed / measured as f64), "measured":measured,
        "tokens":(reported > 0).then_some(tokens), "reported":reported,
        "operations":operations(db,owner,workflow,start,now)?,
        "backlog":backlog(db,owner,workflow)?, "failure_nodes":nodes, "recent_failures":recent,
    });
    // Editors may inspect their own runs. Team-wide labor inputs and
    // estimates never leave the workspace through their dashboard.
    if owner.is_none() {
        report["impact"] = value::impact(db, workflow, start, now)?;
    }
    Ok(report)
}

async fn overview(State(app): State<App>, Query(filter): Query<Filter>) -> Reply {
    let owner = run_owner(auth::current())?;
    let days = filter.days.unwrap_or(7);
    let data = app
        .db(move |db| {
            ensure!(matches!(days, 7 | 30), "days 应为 7 或 30");
            ensure!(
                filter.workflow.is_none_or(|id| id > 0),
                "workflow 应为正整数"
            );
            let tx = db.transaction()?;
            snapshot(&tx, owner.as_deref(), days, filter.workflow)
        })
        .await?;
    Ok(Json(data))
}

// Workflow wall time includes human waiting. Keep it separate from runtime
// milliseconds. Filter submitted requests by the same owner as the charts.
fn operations(
    db: &Connection,
    owner: Option<&str>,
    workflow: Option<i64>,
    start: i64,
    now: i64,
) -> Result<Value> {
    let mut metrics=db.query_row(
        "WITH reviewed AS (
         SELECT r.id, r.created, json_extract(data,'$.approval.decided_at') AS decided,
           json_extract(data,'$.approval.return_note') IS NOT NULL AS returned,
           json_extract(data,'$.approval.revision_of') IS NOT NULL AS revised,
           json_extract(data,'$.approval.write_receipt.http_status') AS http,
           coalesce(json_array_length(data,'$.approval.handoffs'),0) AS moves,
           json_extract(data,'$.status') AS state,
           EXISTS(SELECT 1 FROM request_links l WHERE l.previous=r.id) AS continued
          FROM runs r WHERE r.created BETWEEN ?1 AND ?2 AND (?3 IS NULL OR r.owner=?3)
          AND (?4 IS NULL OR r.workflow=?4) AND json_type(data,'$.approval')='object')
         SELECT count(*),count(decided),avg(max(0,decided-created)),total(returned),total(revised),
           total(moves),total(continued),total(state='succeeded' AND http BETWEEN 200 AND 299 AND http!=202)
         FROM reviewed", params![start,now,owner,workflow],|r|Ok(json!({
              "requests":r.get::<_,i64>(0)?,"decisions":r.get::<_,i64>(1)?,"mean_review_seconds":r.get::<_,Option<f64>>(2)?,
              "returned":r.get::<_,f64>(3)?,"revised":r.get::<_,f64>(4)?,"transfers":r.get::<_,f64>(5)?,
              "continued":r.get::<_,f64>(6)?,"writes":r.get::<_,f64>(7)?
         })))?;
    let mut stmt=db.prepare("WITH active AS (
      SELECT id,created,workflow,version,json_extract(data,'$.flow.name') AS name,
       CASE WHEN json_extract(data,'$.status')='waiting' THEN 'waiting'
       WHEN json_extract(data,'$.approval.return_note') IS NOT NULL AND json_extract(data,'$.approval.revision_id') IS NULL THEN 'edit'
       WHEN json_type(data,'$.approval.write_receipt')='object' AND json_extract(data,'$.approval.external_reference') IS NULL
        AND (json_extract(data,'$.status')='failed' OR json_extract(data,'$.approval.write_receipt.http_status')=202) THEN 'check'
       END AS kind,
       json_extract(data,'$.approval.stages['||coalesce(json_extract(data,'$.approval.stage_index'),0)||'].label') AS stage
      FROM runs WHERE (?1 IS NULL OR owner=?1) AND (?2 IS NULL OR workflow=?2) AND json_type(data,'$.approval')='object')
      SELECT id,created,workflow,version,name,kind,stage,count(*) OVER (PARTITION BY kind) AS total,
        row_number() OVER (PARTITION BY kind ORDER BY created,id) AS pos FROM active WHERE kind IS NOT NULL")?;
    let mut groups = json!({"waiting":0,"check":0,"edit":0,"oldest":[]});
    let mut rows = stmt.query(params![owner, workflow])?;
    while let Some(r) = rows.next()? {
        if r.get::<_, i64>(8)? != 1 {
            continue;
        }
        let kind = r.get::<_, String>(5)?;
        groups[&kind] = json!(r.get::<_, i64>(7)?);
        groups["oldest"].as_array_mut().unwrap().push(json!({
            "id":r.get::<_,i64>(0)?, "created":r.get::<_,i64>(1)?,
            "workflow":r.get::<_,i64>(2)?,"version":r.get::<_,i64>(3)?,"name":r.get::<_,String>(4)?,
            "kind":kind,"stage":r.get::<_,Option<String>>(6)?
        }));
    }
    // Completed receipts follow the selected reporting interval. Unresolved
    // operations must stay visible even if the original request is older.
    metrics["delivery"] = db.query_row(
        &format!("SELECT count(*) FILTER (WHERE created BETWEEN ?3 AND ?4 AND json_extract(data,'$.delivery.status')='done'),
                count(*) FILTER (WHERE json_extract(data,'$.delivery.status')='check'),
                count(*) FILTER (WHERE json_extract(data,'$.delivery.status') IN ('running','pending')),
                count(*) FILTER (WHERE {delivery}='confirm'),count(*) FILTER (WHERE {delivery}='overdue')
         FROM runs WHERE (?1 IS NULL OR owner=?1) AND (?2 IS NULL OR workflow=?2)
          AND json_type(data,'$.delivery')='object'",delivery=crate::delivery::STATUS_SQL),params![owner,workflow,start,now],
        |r|Ok(json!({"done":r.get::<_,i64>(0)?,"check":r.get::<_,i64>(1)?,"active":r.get::<_,i64>(2)?,"confirm":r.get::<_,i64>(3)?,"overdue":r.get::<_,i64>(4)?})))?;
    metrics["open"] = groups;
    metrics["bottlenecks"] = Value::Array(value::bottlenecks(db, owner, workflow, start, now)?);
    Ok(metrics)
}
