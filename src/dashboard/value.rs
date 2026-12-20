//! Scenario estimates use a manager-supplied manual baseline. Never infer
//! human labor savings from wall-clock time or the number of model calls.
use crate::{App, Reply, auth};
use anyhow::{Result, ensure};
use axum::{Json, extract::State};
use rusqlite::{Connection, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

pub(super) fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS business_baselines(
           workflow INTEGER PRIMARY KEY, revision INTEGER NOT NULL,
           manual_minutes INTEGER, remaining_minutes INTEGER, hourly_cost_cents INTEGER,
           updated INTEGER NOT NULL)",
    )?;
    Ok(())
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Baseline {
    manual_minutes: i64,
    remaining_minutes: i64,
    hourly_cost_cents: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Update {
    workflow: i64,
    expected_revision: i64,
    // Explicit null removes the estimate. A missing baseline cannot clear it.
    #[serde(deserialize_with = "Option::deserialize")]
    baseline: Option<Baseline>,
}

fn validate(input: &Update) -> Result<()> {
    ensure!(auth::current().role == "admin", "仅管理员可设置业务基准");
    let b = input.baseline.as_ref();
    if let Some(b) = b {
        ensure!(
            (1..=1440).contains(&b.manual_minutes) && (0..=1440).contains(&b.remaining_minutes),
            "改造前每单人工用时为 1 至 1440 分钟，改造后为 0 至 1440 分钟"
        );
        ensure!(
            (0..=10_000_000).contains(&b.hourly_cost_cents),
            "每小时人工成本须在 0 至 100000 元之间"
        );
    }
    Ok(())
}

pub(super) async fn save(State(app): State<App>, Json(input): Json<Update>) -> Reply {
    validate(&input)?;
    let revision = app.db(move |db| {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let id = input.workflow;
        ensure!(tx.query_row("SELECT EXISTS(SELECT 1 FROM workflows WHERE id=?)",[id],|r|r.get::<_,bool>(0))?,
            "工作流已删除，请刷新页面");
        let current = tx.query_row("SELECT coalesce((SELECT revision FROM business_baselines WHERE workflow=?),0)",
            [id],|r|r.get::<_,i64>(0))?;
        ensure!(current==input.expected_revision,"其他人已更改此基准，请刷新后重试");
        let b = input.baseline;
        tx.execute("INSERT OR REPLACE INTO business_baselines
                (workflow,revision,manual_minutes,remaining_minutes,hourly_cost_cents,updated) VALUES(?,?,?,?,?,unixepoch())",
            params![id,current+1,b.as_ref().map(|v|v.manual_minutes),b.as_ref().map(|v|v.remaining_minutes),b.as_ref().map(|v|v.hourly_cost_cents)])?;
        tx.commit()?;
        Ok(current+1)
    }).await?;
    Ok(Json(json!({"revision":revision})))
}

pub(super) fn impact(
    db: &Connection,
    workflow: Option<i64>,
    start: i64,
    now: i64,
) -> Result<Value> {
    let mut stmt=db.prepare(
        "WITH done AS (
          SELECT workflow,count(*) AS writes,max(id) AS last_run FROM runs
          WHERE created BETWEEN ?1 AND ?2 AND (?3 IS NULL OR workflow=?3)
           AND source='api' AND json_extract(data,'$.status')='succeeded'
           AND json_extract(data,'$.approval.decision')=1
           AND json_extract(data,'$.approval.write_receipt.http_status') BETWEEN 200 AND 299
           AND json_extract(data,'$.approval.write_receipt.http_status')!=202 GROUP BY workflow),
         flows AS (SELECT id FROM workflows WHERE ?3 IS NULL OR id=?3 UNION SELECT workflow FROM done)
         SELECT f.id,coalesce(json_extract(r.data,'$.flow.name'),json_extract(w.flow,'$.name')),
            w.id IS NOT NULL,coalesce(d.writes,0),coalesce(b.revision,0),b.manual_minutes,
            b.remaining_minutes,b.hourly_cost_cents,b.updated
          FROM flows f LEFT JOIN workflows w ON w.id=f.id LEFT JOIN done d ON d.workflow=f.id
          LEFT JOIN runs r ON r.id=d.last_run LEFT JOIN business_baselines b ON b.workflow=f.id
          ORDER BY d.writes DESC,f.id"
    )?;
    let mut rows = stmt.query(params![start, now, workflow])?;
    let mut items = vec![];
    let (mut writes, mut covered, mut minutes, mut cents) = (0_i64, 0_i64, 0_i64, 0_i64);
    while let Some(row) = rows.next()? {
        let count: i64 = row.get(3)?;
        let mut item = json!({"workflow":row.get::<_,i64>(0)?,"name":row.get::<_,String>(1)?,
            "editable":row.get::<_,bool>(2)?,"writes":count,"revision":row.get::<_,i64>(4)?,
            "updated":row.get::<_,Option<i64>>(8)?});
        writes += count;
        if let Some(manual_minutes) = row.get::<_, Option<i64>>(5)? {
            let b = Baseline {
                manual_minutes,
                remaining_minutes: row.get(6)?,
                hourly_cost_cents: row.get(7)?,
            };
            let saved = (manual_minutes - b.remaining_minutes) * count;
            // Round once per workflow to whole cents, then sum those rows.
            let raw = i128::from(saved) * i128::from(b.hourly_cost_cents);
            let amount = i64::try_from((raw + raw.signum() * 30) / 60)?;
            covered += count;
            minutes += saved;
            cents = cents
                .checked_add(amount)
                .ok_or_else(|| anyhow::anyhow!("估算金额过大"))?;
            item["baseline"] = json!(b);
            item["minutes_saved"] = json!(saved);
            item["cost_saved_cents"] = json!(amount);
        }
        items.push(item);
    }
    Ok(json!({"rows":items,"writes":writes,"covered":covered,
        "minutes_saved":minutes,"cost_saved_cents":cents}))
}

// Count a joint review once after its last signature. Durations start at
// the previous stage's last vote or the latest reopening, not a partial vote.
pub(super) fn bottlenecks(
    db: &Connection,
    owner: Option<&str>,
    workflow: Option<i64>,
    start: i64,
    now: i64,
) -> Result<Vec<Value>> {
    let mut stmt=db.prepare(
        "WITH reviewed AS (
            SELECT id,workflow,version,created,json_extract(data,'$.flow.name') AS name,
              json_extract(data,'$.approval') AS a, json_extract(data,'$.status')='waiting' AS waiting
              FROM runs WHERE (?1 IS NULL OR owner=?1) AND (?2 IS NULL OR workflow=?2)
              AND (created BETWEEN ?3 AND ?4 OR json_extract(data,'$.status')='waiting')
              AND json_type(data,'$.approval')='object'),
         votes AS (
            SELECT r.id,json_extract(v.value,'$.stage_index') AS idx,max(json_extract(v.value,'$.decided_at')) AS ended
            FROM reviewed r, json_each(r.a,'$.decisions') v
            WHERE json_extract(v.value,'$.attempt')=coalesce(json_extract(r.a,'$.attempt'),1)
            GROUP BY r.id,idx),
         stages AS (
            SELECT r.id,v.idx,v.ended FROM reviewed r JOIN votes v ON r.id=v.id WHERE r.created>=?3
              AND (r.waiting=0 OR v.idx<coalesce(json_extract(r.a,'$.stage_index'),0))
            UNION ALL SELECT id,coalesce(json_extract(a,'$.stage_index'),0),NULL FROM reviewed WHERE waiting=1),
         durations AS (
            SELECT r.workflow,r.version,r.name,s.id,s.idx,s.ended,
             json_extract(r.a,'$.stages['||s.idx||'].label') AS stage,
             max(0,coalesce(s.ended,?4)-coalesce(p.ended,json_extract(r.a,'$.recoveries[#-1].decided_at'),r.created)) AS seconds
            FROM stages s JOIN reviewed r ON s.id=r.id LEFT JOIN votes p ON p.id=s.id AND p.idx=s.idx-1)
         SELECT workflow,version,name,stage,idx,count(ended),avg(CASE WHEN ended IS NOT NULL THEN seconds END),
                sum(ended IS NULL),max(CASE WHEN ended IS NULL THEN seconds END) AS age
           FROM durations GROUP BY workflow,version,name,stage,idx
           ORDER BY age DESC,7 DESC,workflow,version,idx LIMIT 3"
    )?;
    let groups = stmt.query_map(params![owner,workflow,start,now], |r| Ok(json!({
        "workflow":r.get::<_,i64>(0)?,"version":r.get::<_,i64>(1)?,"name":r.get::<_,String>(2)?,
        "stage":r.get::<_,Option<String>>(3)?,"index":r.get::<_,i64>(4)?,
        "finished":r.get::<_,i64>(5)?,"mean_seconds":r.get::<_,Option<f64>>(6)?,
        "waiting":r.get::<_,i64>(7)?,"longest_wait":r.get::<_,Option<i64>>(8)?
    })))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(groups)
}
