//! Callback authority is independent of workspace login. A secret is returned
//! once to an administrator. Neither the journal nor the target POST carries it.
use super::{
    journal::{Snapshot, Status, now},
    *,
};
use crate::{Error, approvals, auth};
use axum::http::{HeaderMap, StatusCode, header};
use rusqlite::{TransactionBehavior, params};
use sha2::{Digest, Sha256};

pub(super) fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS delivery_tickets(
            run INTEGER NOT NULL, step INTEGER NOT NULL,
            digest BLOB NOT NULL UNIQUE, binding BLOB NOT NULL, expiry INTEGER NOT NULL,
            PRIMARY KEY(run,step));
         CREATE TABLE IF NOT EXISTS delivery_sandbox_grants(
            digest BLOB PRIMARY KEY, label TEXT NOT NULL);
         CREATE TRIGGER IF NOT EXISTS delivery_remove_tickets AFTER DELETE ON runs
         BEGIN DELETE FROM delivery_tickets WHERE run=OLD.id; END;",
    )?;
    Ok(())
}

fn random() -> Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| anyhow::anyhow!("无法生成凭据，请稍后重试"))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

// The two local services keep 256-bit random keys across restarts. Only
// opaque labels enter approvals. Never fingerprint enterprise credentials.
pub(super) fn sandbox_grant(
    db: &Connection,
    flow: &Flow,
    keys: &Keyring,
    create: bool,
) -> Result<String> {
    let graph = flow.graph.as_ref().context("请先配置演练流程")?;
    let mut digest = Sha256::new();
    let ids = graph
        .bindings()
        .map(|(id, _)| id)
        .chain(flow.delivery.iter().flatten().map(|s| s.tool_id.as_str()));
    for id in ids {
        let key = keys.get(id).context("请恢复本机演练授权")?;
        ensure!(
            key.len() == 64 && key.bytes().all(|b| b.is_ascii_hexdigit()),
            "请核对演练服务授权"
        );
        digest.update(id.as_bytes());
        digest.update(key.as_bytes());
    }
    let hash = digest.finalize().to_vec();
    if create {
        db.execute(
            "INSERT OR IGNORE INTO delivery_sandbox_grants(digest,label) VALUES(?,?)",
            params![hash, random()?],
        )?;
    }
    db.query_row(
        "SELECT label FROM delivery_sandbox_grants WHERE digest=?",
        [hash],
        |r| r.get(0),
    )
    .context("演练系统授权已变更，请先核对原单")
}

pub(super) fn remove(db: &Connection, id: i64, index: usize) -> Result<()> {
    db.execute(
        "DELETE FROM delivery_tickets WHERE run=? AND step=?",
        params![id, index],
    )?;
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Ticket {
    index: usize,
    attempt: u32,
    reference: String,
    credential: Option<String>,
    #[serde(default)]
    revoke: bool,
}

fn binding(snapshot: &Snapshot, index: usize) -> Vec<u8> {
    let step = &snapshot.job.steps[index];
    let scope = json!([
        snapshot.job.run,
        snapshot.workflow,
        snapshot.version,
        snapshot.job.record_id,
        snapshot.job.source_id,
        index,
        step.key,
        step.task.tool_id,
        step.attempt,
        step.reference
    ]);
    Sha256::digest(scope.to_string().as_bytes()).to_vec()
}

pub(super) async fn issue(
    State(app): State<App>,
    Path(id): Path<i64>,
    Json(input): Json<Ticket>,
) -> Reply {
    let viewer = auth::current();
    if viewer.role != "admin" {
        return Err(Error(
            StatusCode::FORBIDDEN,
            "仅管理员可管理办结凭据".into(),
        ));
    }
    approvals::authorize(input.credential.as_deref())?;
    let keys = app.tool_keys.clone().read_owned().await;
    let reply = app
        .db(move |db| update_ticket(db, id, &viewer, &keys, input))
        .await?;
    Ok(Json(reply))
}

fn update_ticket(
    db: &mut Connection,
    id: i64,
    viewer: &auth::Identity,
    keys: &Keyring,
    input: Ticket,
) -> Result<Value> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut snapshot = Snapshot::load(&tx, id)?.context("未找到执行记录")?;
    let time = now();
    let i = input.index;
    ensure!(
        recovery::can_manage(viewer, &snapshot.owner),
        "申请人不能给自己签发办结凭据"
    );
    ensure!(
        snapshot.job.group().contains(&i),
        "该任务当前不需要办结确认"
    );
    let step = &snapshot.job.steps[i];
    ensure!(
        step.status == Status::Confirm
            && step.attempt == input.attempt
            && step.reference.as_deref() == Some(input.reference.as_str()),
        "回执已变化，请刷新后核对"
    );
    let response = if input.revoke {
        ensure!(step.ticket_until.is_some(), "没有可撤销的凭据");
        remove(&tx, id, i)?;
        snapshot.job.steps[i].ticket_until = None;
        json!({"revoked":true})
    } else {
        snapshot.verified(&tx, keys)?;
        ensure!(!step.overdue(time), "超期后请由管理员核实实际办理结果");
        ensure!(
            step.ticket_until.is_none_or(|t| t <= time),
            "已有有效凭据，请先撤销旧凭据"
        );
        let secret = random()?;
        let digest = Sha256::digest(secret.as_bytes()).to_vec();
        let expiry = step.due_at.unwrap_or(i64::MAX).min(time + 86400);
        remove(&tx, id, i)?;
        tx.execute(
            "INSERT INTO delivery_tickets(run,step,digest,binding,expiry) VALUES(?,?,?,?,?)",
            params![id, i, digest, binding(&snapshot, i), expiry],
        )?;
        snapshot.job.steps[i].ticket_until = Some(expiry);
        json!({"token":secret,"expires_at":expiry,"path":format!("/api/delivery/{id}/complete")})
    };
    let step = &mut snapshot.job.steps[i];
    step.history
        .push(json!({"action":if input.revoke {"revoke"} else {"issue"},
        "time":time,"actor":viewer.name,"attempt":step.attempt,"expires_at":step.ticket_until}));
    snapshot.job.persist(&tx)?;
    tx.commit()?;
    Ok(response)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Completion {
    index: usize,
    attempt: u32,
    reference: String,
    note: String,
}

fn denied() -> Error {
    Error(
        StatusCode::FORBIDDEN,
        "凭据无效、已使用或该步骤已变化。请联系管理员核实。".into(),
    )
}

// Intentionally no auth::current(): a browser session or workspace token
// must never qualify as a one-step capability, even in local mode.
pub(super) async fn complete(
    State(app): State<App>,
    Path(id): Path<i64>,
    headers: HeaderMap,
    Json(input): Json<Completion>,
) -> Reply {
    let mut values = headers.get_all(header::AUTHORIZATION).iter();
    let secret = values
        .next()
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .filter(|v| v.len() == 64 && v.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or_else(denied)?;
    let note = input.note.trim();
    if values.next().is_some()
        || !(1..=400).contains(&note.chars().count())
        || note.contains(secret)
        || input.index >= 6
    {
        return Err(denied());
    }
    let digest = Sha256::digest(secret.as_bytes()).to_vec();
    tokio::spawn(async move {
        let keys = app.tool_keys.clone().read_owned().await;
        let slots = app.slots.clone();
        let (_slot, proceed) = app
            .db(move |db| consume(db, id, &digest, &input, &slots, &keys))
            .await??;
        if proceed {
            // The callback has already been consumed. Do not return any
            // downstream receipt, operator identity or workflow data here.
            super::execute(&app, id).await.map_err(|_| {
                Error(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "办结已登记，后续任务需由管理员核对".into(),
                )
            })?;
        }
        Ok(Json(json!({"completed":true})))
    })
    .await
    .context("回执处理暂时中断，请先核对结果")?
}

fn consume(
    db: &mut Connection,
    id: i64,
    digest: &[u8],
    input: &Completion,
    slots: &std::sync::Arc<tokio::sync::Semaphore>,
    keys: &Keyring,
) -> Result<Result<(tokio::sync::OwnedSemaphorePermit, bool), Error>> {
    let i = input.index;
    let ticket = |conn: &Connection, time| -> Result<Option<(Vec<u8>, i64)>> {
        Ok(conn.query_row(
            "SELECT binding,expiry FROM delivery_tickets WHERE run=? AND step=? AND digest=? AND expiry>?",
            params![id,i,digest,time], |r|Ok((r.get(0)?,r.get(1)?))
        ).optional()?)
    };
    // Invalid callers must not acquire SQLite's write lock. Recheck under
    // that lock so a concurrent completion, revocation or reissue wins once.
    if ticket(db, now())?.is_none() {
        return Ok(Err(denied()));
    }
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let time = now();
    let Some((scope, expiry)) = ticket(&tx, time)? else {
        return Ok(Err(denied()));
    };
    let Some(mut snapshot) = Snapshot::load(&tx, id)? else {
        return Ok(Err(denied()));
    };
    let note = input.note.trim();
    if !snapshot.job.group().contains(&i)
        || snapshot.verified(&tx, keys).is_err()
        || binding(&snapshot, i) != scope
        || keys.contains_secret(note)
    {
        return Ok(Err(denied()));
    }
    let step = &mut snapshot.job.steps[i];
    if step.status != Status::Confirm
        || step.attempt != input.attempt
        || step.ticket_until != Some(expiry)
        || step.overdue(time)
        || step.reference.as_deref() != Some(input.reference.as_str())
    {
        return Ok(Err(denied()));
    }
    let Ok(permit) = slots.clone().try_acquire_owned() else {
        return Ok(Err(Error(
            StatusCode::TOO_MANY_REQUESTS,
            "正在处理其他任务，请稍后再试".into(),
        )));
    };
    remove(&tx, id, i)?;
    step.history
        .push(json!({"action":"callback","actor":"callback","time":time,
        "note":note,"reference":step.reference,"attempt":step.attempt}));
    step.done(time);
    snapshot.job.persist(&tx)?;
    tx.commit()?;
    Ok(Ok((permit, snapshot.job.runnable())))
}
