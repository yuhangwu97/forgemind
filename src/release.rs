//! A request refers to one saved revision and one prior publication. Only
//! the existing admin publication transaction may mark it as released.
use crate::{App, Flow, Reply, auth, drafts};
use anyhow::{Context, Result, ensure};
use axum::{
    Json, Router,
    extract::{Path, State},
    routing::post,
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};

pub fn init(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS release_reviews(
      id INTEGER PRIMARY KEY AUTOINCREMENT, workflow INTEGER NOT NULL, version INTEGER NOT NULL,
      previous TEXT NOT NULL, author TEXT NOT NULL, note TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', requested INTEGER NOT NULL DEFAULT (unixepoch()),
      reviewer TEXT, decision TEXT, closed INTEGER);
      CREATE INDEX IF NOT EXISTS trial_by_workflow ON runs(workflow,version,source,id);
      CREATE UNIQUE INDEX IF NOT EXISTS one_release_review ON release_reviews(workflow) WHERE status='pending';
      CREATE TRIGGER IF NOT EXISTS invalidate_review AFTER UPDATE OF version,published ON workflows
      WHEN OLD.version<>NEW.version OR OLD.published IS NOT NEW.published BEGIN
        UPDATE release_reviews SET status='superseded',closed=unixepoch()
        WHERE workflow=NEW.id AND status='pending';
      END;
      CREATE TRIGGER IF NOT EXISTS remove_review AFTER DELETE ON workflows BEGIN
        DELETE FROM release_reviews WHERE workflow=OLD.id;
      END;")?;
    Ok(())
}
pub fn routes() -> Router<App> {
    Router::new()
        .route("/api/flows/{id}/release-review", post(request))
        .route("/api/flows/{id}/return-release", post(send_back))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    version: i64,
    previous: String,
    note: String,
}
fn note(s: &str) -> Result<&str> {
    let v = s.trim();
    ensure!(
        (1..=400).contains(&v.chars().count()) && !v.contains('\0'),
        "请填写 1 至 400 字的说明 / Enter a note (1–400 characters)"
    );
    Ok(v)
}
async fn request(State(app): State<App>, Path(id): Path<i64>, Json(input): Json<Request>) -> Reply {
    let user = auth::current();
    if user.role != "editor" || !user.team {
        return Err(anyhow::anyhow!("请由团队编辑提交发布申请").into());
    }
    let number=app.db(move |db|{
        let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let raw:String=tx.query_row("SELECT flow FROM workflows WHERE id=? AND version=?
            AND coalesce(json_extract(published,'$.release'),'')=?",
            params![id,input.version,input.previous],|r|r.get(0)).optional()?.context("草稿或发布已变化，请刷新")?;
        let flow:Flow=serde_json::from_str(&raw)?;
        drafts::check_bindings(&tx,&flow)?;
        ensure!(tx.execute("INSERT OR IGNORE INTO release_reviews(workflow,version,previous,author,note) VALUES (?,?,?,?,?)",
            params![id,input.version,input.previous,user.name,note(&input.note)?])?==1,"这份草稿已经在等待发布审核");
        let number=tx.last_insert_rowid();
        tx.commit()?;
        Ok(number)
    }).await?;
    Ok(Json(json!({"id":number})))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Return {
    review: i64,
    note: String,
}
async fn send_back(
    State(app): State<App>,
    Path(id): Path<i64>,
    Json(input): Json<Return>,
) -> Reply {
    let reviewer = auth::principal();
    app.db(move|db|{
        ensure!(db.execute("UPDATE release_reviews SET status='returned',reviewer=?,decision=?,closed=unixepoch()
            WHERE id=? AND workflow=? AND status='pending'",params![reviewer,note(&input.note)?,input.review,id])?==1,
            "发布申请已变化，请刷新");
        Ok(())
    }).await?;
    Ok(Json(json!({"returned":true})))
}
pub fn pending_work(db: &Connection, id: i64) -> Result<(i64, i64)> {
    Ok(db.query_row("SELECT count(*),coalesce(max(r.id),0) FROM runs r JOIN workflows w ON w.id=r.workflow
      WHERE r.workflow=? AND r.source='api' AND json_extract(r.data,'$.release')=json_extract(w.published,'$.release')
      AND (json_extract(r.data,'$.status') IN ('waiting','processing')
         OR json_extract(r.data,'$.delivery.status') IN ('pending','running','check','confirm','overdue'))",[id],|r|Ok((r.get(0)?,r.get(1)?)))?)
}

pub fn approve(db: &Connection, id: i64, review: Option<i64>, reviewer: &str) -> Result<()> {
    let waiting: Option<i64> = db
        .query_row(
            "SELECT id FROM release_reviews WHERE workflow=? AND status='pending'",
            [id],
            |r| r.get(0),
        )
        .optional()?;
    ensure!(
        waiting == review,
        "发布申请已变更，请刷新后核对 / Review the latest publication request"
    );
    if let Some(n) = review {
        ensure!(db.execute("UPDATE release_reviews SET status='published',reviewer=?,closed=unixepoch()
          WHERE id=? AND workflow=? AND status='pending' AND author<>?
            AND EXISTS (SELECT 1 FROM members m WHERE m.name=release_reviews.author AND m.role='editor' AND m.digest IS NOT NULL)
            AND EXISTS (SELECT 1 FROM workflows w WHERE w.id=release_reviews.workflow AND w.version=release_reviews.version
               AND coalesce(json_extract(w.published,'$.release'),'')=release_reviews.previous)",
            params![reviewer,n,id,reviewer])?==1,"申请人或版本已变化，请退回重提");
    }
    Ok(())
}

pub fn describe(db: &Connection, id: i64, version: i64, admin: bool, who: &str) -> Result<Value> {
    let mut stmt = db.prepare(
        "SELECT id,version,author,note,status,requested,reviewer,decision,closed
        FROM release_reviews WHERE workflow=? ORDER BY id DESC LIMIT 6",
    )?;
    let history=stmt.query_map([id],|r|Ok(json!({"id":r.get::<_,i64>(0)?,"version":r.get::<_,i64>(1)?,
        "author":r.get::<_,String>(2)?,"note":r.get::<_,String>(3)?,"status":r.get::<_,String>(4)?,
        "requested":r.get::<_,i64>(5)?,"reviewer":r.get::<_,Option<String>>(6)?,"decision":r.get::<_,Option<String>>(7)?,
        "closed":r.get::<_,Option<i64>>(8)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;
    let mut info = json!({"history":history});
    let trial = db
        .query_row(
            &format!(
                "SELECT CASE {delivery}
           WHEN 'confirm' THEN 'confirm' WHEN 'overdue' THEN 'overdue'
           WHEN 'check' THEN 'check' WHEN 'pending' THEN 'processing' WHEN 'running' THEN 'processing'
           ELSE {} END FROM runs WHERE workflow=? AND version=? AND source='studio'
        AND (? OR owner=?) ORDER BY id DESC LIMIT 1",
                crate::history::STATUS_SQL, delivery=crate::delivery::STATUS_SQL
            ),
            params![id, version, admin, who],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    info["trial"] = json!(trial);
    if admin {
        info["publications"] = json!(crate::applications::timeline(db, id)?);
        let (active, last) = pending_work(db, id)?;
        info["pending_version"] = json!([active, last]);
        let (links,automations)=db.query_row("SELECT
          (SELECT count(*) FROM workflows other WHERE json_extract(other.published,'$.handoff.target')=w.id
           AND json_extract(other.published,'$.handoff.revision')=json_extract(w.published,'$.release')),
          (SELECT count(*) FROM automations a WHERE a.workflow=w.id AND a.release=json_extract(w.published,'$.release'))
          FROM workflows w WHERE w.id=?",[id],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,i64>(1)?)))?;
        info["in_flight"] = json!(active);
        info["linked"] = json!(links);
        info["automations"] = json!(automations);
    }
    Ok(info)
}
