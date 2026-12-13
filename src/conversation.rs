//! Conversations link to existing runs instead of copying full answers,
//! citations, tool traces or credentials. Both drafts and releases are scoped
//! to the authenticated owner, the workflow, its exact revision and model.
use crate::{App, Error, Reply, approvals, auth, missing, runtime::Provider};
use anyhow::{Result, ensure};
use axum::{
    Extension, Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::get,
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::Arc;

const MAX_CHATS: usize = 50;
const MAX_TURNS: usize = 40;
const HISTORY_PAIRS: usize = 8;
const HISTORY_CHARS: usize = 6000;

pub fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS conversations(
          id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))),
          owner TEXT NOT NULL, workflow INTEGER NOT NULL, source TEXT NOT NULL,
          version INTEGER NOT NULL, release TEXT NOT NULL,
          provider TEXT, reservation TEXT,
          updated INTEGER NOT NULL DEFAULT(unixepoch()));
         CREATE INDEX IF NOT EXISTS conversations_scope ON conversations(owner,workflow,source,version,release);
         CREATE TABLE IF NOT EXISTS conversation_turns(
          run_id INTEGER PRIMARY KEY, conversation TEXT NOT NULL);
         CREATE INDEX IF NOT EXISTS turns_chronological ON conversation_turns(conversation,run_id);
         CREATE TRIGGER IF NOT EXISTS remove_conversation_run AFTER DELETE ON runs
          BEGIN DELETE FROM conversation_turns WHERE run_id=OLD.id; END;
         CREATE TRIGGER IF NOT EXISTS remove_conversation AFTER DELETE ON conversations
          BEGIN DELETE FROM conversation_turns WHERE conversation=OLD.id; END;"
    )?;
    Ok(())
}

pub fn router() -> Router<App> {
    let mut routes = Router::new();
    for (path, source) in [("flows", "studio"), ("published", "api")] {
        let prefix = format!("/api/{path}/{{id}}/conversations");
        routes = routes
            .route(&prefix, get(list).post(create).layer(Extension(source)))
            .route(
                &format!("{prefix}/{{cid}}"),
                get(detail).delete(remove).layer(Extension(source)),
            );
    }
    routes
}

fn conflict(message: &str) -> Error {
    Error(StatusCode::CONFLICT, message.to_owned())
}

// Include the publication nonce, so publishing the exact same version again
// cannot bring back a previous application's conversations.
struct Scope {
    owner: String,
    workflow: i64,
    source: &'static str,
    version: i64,
    release: String,
}
impl Scope {
    fn current(
        db: &Connection,
        owner: String,
        workflow: i64,
        source: &'static str,
    ) -> Result<Option<Self>> {
        let sql = if source == "api" {
            "SELECT json_extract(published,'$.version'),coalesce(json_extract(published,'$.release'),'')
             FROM workflows WHERE id=? AND published IS NOT NULL"
        } else {
            "SELECT version,'' FROM workflows WHERE id=?"
        };
        Ok(db
            .query_row(sql, [workflow], |r| {
                Ok(Self {
                    owner,
                    workflow,
                    source,
                    version: r.get(0)?,
                    release: r.get(1)?,
                })
            })
            .optional()?)
    }

    fn summaries(&self, db: &Connection, cid: Option<&str>) -> Result<Vec<Value>> {
        let mut stmt = db.prepare(
            "SELECT c.id,c.updated,
               (SELECT substr(json_extract(r.data,'$.question'),1,48)
                FROM conversation_turns t JOIN runs r ON r.id=t.run_id
                WHERE t.conversation=c.id ORDER BY t.run_id LIMIT 1),
               (SELECT count(*) FROM conversation_turns t WHERE t.conversation=c.id),
               CASE WHEN c.reservation IS NOT NULL THEN 'running'
                ELSE coalesce(json_extract(r.data,'$.status'),'empty') END,r.id
             FROM conversations c LEFT JOIN runs r ON r.id=(
               SELECT max(t.run_id) FROM conversation_turns t WHERE t.conversation=c.id)
             WHERE c.owner=? AND c.workflow=? AND c.source=? AND c.version=? AND c.release=?
               AND (?6 IS NULL OR c.id=?6)
             ORDER BY c.updated DESC,c.rowid DESC",
        )?;
        let items=stmt.query_map(params![self.owner,self.workflow,self.source,self.version,self.release,cid],|r|Ok(json!({
            "id":r.get::<_,String>(0)?, "version":self.version, "updated":r.get::<_,i64>(1)?,
            "title":r.get::<_,Option<String>>(2)?.unwrap_or_else(||"新会话".into()),
            "count":r.get::<_,usize>(3)?, "status":r.get::<_,String>(4)?, "last_run_id":r.get::<_,Option<i64>>(5)?
        })))?;
        Ok(items.collect::<rusqlite::Result<Vec<_>>>()?)
    }
}

async fn list(
    State(app): State<App>,
    Extension(source): Extension<&'static str>,
    Path(id): Path<i64>,
) -> Reply {
    let owner = auth::principal();
    app.db(move |db| {
        let tx = db.transaction()?;
        let Some(scope) = Scope::current(&tx, owner, id, source)? else {
            return Ok(Err(missing()));
        };
        Ok(Ok(Json(Value::Array(scope.summaries(&tx, None)?))))
    })
    .await?
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct New {
    version: i64,
}

async fn create(
    State(app): State<App>,
    Extension(source): Extension<&'static str>,
    Path(id): Path<i64>,
    Json(input): Json<New>,
) -> Reply {
    let owner = auth::principal();
    app.db(move|db|{
        let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let Some(scope)=Scope::current(&tx,owner,id,source)? else {return Ok(Err(missing()))};
        if scope.version!=input.version {return Ok(Err(crate::conflict()))}
        ensure!(scope.summaries(&tx,None)?.len()<MAX_CHATS,"当前版本已有 {MAX_CHATS} 个会话，请先清理旧会话");
        let cid:String=tx.query_row("INSERT INTO conversations(owner,workflow,source,version,release) VALUES(?,?,?,?,?) RETURNING id",
            params![scope.owner,id,source,scope.version,scope.release],|r|r.get(0))?;
        let result=scope.summaries(&tx,Some(&cid))?.pop().expect("just inserted");
        tx.commit()?;
        Ok(Ok(Json(result)))
    }).await?
}

async fn detail(
    State(app): State<App>,
    Extension(source): Extension<&'static str>,
    Path((id, cid)): Path<(i64, String)>,
) -> Reply {
    let owner = auth::principal();
    app.db(move |db| {
        let tx = db.transaction()?;
        let Some(scope) = Scope::current(&tx, owner, id, source)? else {
            return Ok(Err(missing()));
        };
        let Some(mut summary) = scope.summaries(&tx, Some(&cid))?.pop() else {
            return Ok(Err(missing()));
        };
        let mut stmt = tx.prepare(
            "SELECT r.id,r.data FROM conversation_turns t JOIN runs r ON r.id=t.run_id
             WHERE t.conversation=? AND r.owner=? ORDER BY t.run_id",
        )?;
        let mut rows = stmt.query(params![cid, scope.owner])?;
        let mut messages = vec![];
        while let Some(row) = rows.next()? {
            let mut raw: Value = serde_json::from_str(&row.get::<_, String>(1)?)?;
            raw["id"] = json!(row.get::<_, i64>(0)?);
            raw["version"] = json!(scope.version);
            let mut msg = approvals::receipt(&raw);
            msg["question"] = raw["question"].take();
            messages.push(msg);
        }
        summary["messages"] = Value::Array(messages);
        Ok(Ok(Json(summary)))
    })
    .await?
}

fn blocked(status: &Value) -> Option<Error> {
    match status.as_str() {
        Some("running") => Some(conflict("会话正在执行，请稍后刷新")),
        Some("waiting" | "processing") => {
            Some(conflict("请先处理当前会话的审批并确认结果，勿重复提交"))
        }
        _ => None,
    }
}

async fn remove(
    State(app): State<App>,
    Extension(source): Extension<&'static str>,
    Path((id, cid)): Path<(i64, String)>,
) -> Reply {
    let owner = auth::principal();
    app.db(move |db| {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let Some(scope) = Scope::current(&tx, owner, id, source)? else {
            return Ok(Err(missing()));
        };
        let Some(summary) = scope.summaries(&tx, Some(&cid))?.pop() else {
            return Ok(Err(missing()));
        };
        if let Some(error) = blocked(&summary["status"]) {
            return Ok(Err(error));
        }
        tx.execute("DELETE FROM conversations WHERE id=?", [cid])?;
        tx.commit()?;
        Ok(Ok(Json(json!({"deleted":true}))))
    })
    .await?
}

// Messages only come from completed question/answer pairs. Tool calls,
// unfinished approvals, errors and reviewer notes never become instructions.
fn history(db: &Connection, cid: &str, before: i64) -> Result<Vec<Value>> {
    let mut stmt = db.prepare(
        "SELECT json_extract(r.data,'$.question'),json_extract(r.data,'$.answer')
         FROM conversation_turns t JOIN runs r ON r.id=t.run_id
         JOIN conversations c ON c.id=t.conversation AND c.owner=r.owner
         WHERE t.conversation=? AND t.run_id<? AND json_extract(r.data,'$.status')='succeeded'
         ORDER BY t.run_id DESC LIMIT ?",
    )?;
    let mut rows = stmt.query(params![cid, before, HISTORY_PAIRS])?;
    let mut remaining = HISTORY_CHARS;
    let mut messages = vec![];
    while let Some(row) = rows.next()? {
        let question = row.get::<_, String>(0)?;
        let answer = row.get::<_, String>(1)?;
        let pair = question.chars().count() + answer.chars().count();
        if pair > remaining && !messages.is_empty() {
            break;
        }
        let q = question.chars().take(remaining / 2).collect::<String>();
        let a = answer
            .chars()
            .take(remaining - q.chars().count())
            .collect::<String>();
        remaining -= q.chars().count() + a.chars().count();
        messages.push(json!({"role":"assistant","content":a}));
        messages.push(json!({"role":"user","content":q}));
    }
    messages.reverse();
    Ok(messages)
}

// A reviewer can be a different person. Use the original run association,
// and never include the current request itself when resuming a checkpoint.
pub fn for_resume(db: &Connection, rid: i64) -> Result<Vec<Value>> {
    let cid = db
        .query_row(
            "SELECT conversation FROM conversation_turns WHERE run_id=?",
            [rid],
            |r| r.get::<_, String>(0),
        )
        .optional()?;
    match cid {
        Some(id) => history(db, &id, rid),
        None => Ok(vec![]),
    }
}

pub struct Turn {
    reservation: Option<Reservation>,
    history: Vec<Value>,
}

struct Reservation {
    path: Arc<PathBuf>,
    id: String,
    token: String,
}

impl Drop for Reservation {
    fn drop(&mut self) {
        if self.token.is_empty() {
            return;
        }
        // Release a cancelled request without holding a database transaction
        // during network calls. An exclusive workspace restart clears orphans.
        let path = self.path.clone();
        let id = self.id.clone();
        let token = self.token.clone();
        if let Ok(runtime) = tokio::runtime::Handle::try_current() {
            runtime.spawn_blocking(move || {
                if let Ok(db) = Connection::open(path.as_path()) {
                    let _ = db.execute(
                        "UPDATE conversations SET reservation=NULL WHERE id=? AND reservation=?",
                        params![id, token],
                    );
                }
            });
        }
    }
}

impl Turn {
    pub fn history(&self) -> &[Value] {
        &self.history
    }

    pub fn finish(mut self, db: &Connection, rid: i64) -> Result<()> {
        if let Some(ref mut slot) = self.reservation {
            ensure!(
                db.execute(
                    "UPDATE conversations SET reservation=NULL,updated=unixepoch()
                 WHERE id=? AND reservation=? AND EXISTS (
                   SELECT 1 FROM runs r WHERE r.id=? AND r.owner=conversations.owner
                   AND r.workflow=conversations.workflow AND r.version=conversations.version
                   AND r.source=conversations.source)",
                    params![slot.id, slot.token, rid]
                )? == 1,
                "会话状态已变更，请刷新"
            );
            db.execute(
                "INSERT INTO conversation_turns(run_id,conversation) VALUES(?,?)",
                params![rid, slot.id],
            )?;
            slot.token.clear();
        }
        Ok(())
    }
}

pub async fn begin(
    app: &App,
    cid: Option<String>,
    workflow: i64,
    version: i64,
    source: &'static str,
    release: Option<&str>,
    provider: &Provider,
) -> std::result::Result<Turn, Error> {
    let Some(id) = cid else {
        return Ok(Turn {
            reservation: None,
            history: vec![],
        });
    };
    let owner = auth::principal();
    let provider = serde_json::to_string(provider).map_err(anyhow::Error::from)?;
    let release = release.unwrap_or_default().to_string();
    let path = app.path.clone();
    app.db(move|db|{
        let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let Some(scope)=Scope::current(&tx,owner,workflow,source)? else {return Ok(Err(missing()))};
        if scope.version!=version||scope.release!=release{return Ok(Err(crate::conflict()))}
        let Some(summary)=scope.summaries(&tx,Some(&id))?.pop() else {return Ok(Err(missing()))};
        if let Some(error)=blocked(&summary["status"]) {return Ok(Err(error))}
        if summary["count"].as_u64().unwrap_or_default()>=MAX_TURNS as u64 {
            return Ok(Err(conflict("当前会话已满 40 轮，请新建会话")));
        }
        let token=tx.query_row(
            "UPDATE conversations SET reservation=lower(hex(randomblob(16))),provider=?
             WHERE id=? AND (provider IS NULL OR provider=?) AND reservation IS NULL RETURNING reservation",
            params![provider,id,provider], |r|r.get::<_,String>(0)).optional()?;
        let Some(token)=token else {return Ok(Err(conflict("模型配置已更改，请新建会话")))};
        let history=history(&tx,&id,i64::MAX)?;
        tx.commit()?;
        Ok(Ok(Turn{reservation:Some(Reservation{path,id,token}),history}))
    }).await?
}
