//! A run owns its delivery journal. Every transition takes a short SQLite
//! write transaction. No transaction is open while calling an external system.
use super::*;
use crate::{approvals, directory, tools::WriteReceipt};
use rusqlite::{TransactionBehavior, params};

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(super) enum Status {
    Pending,
    Skipped,
    Scheduled,
    Running,
    Check,
    Confirm,
    Done,
}

#[derive(Serialize, Deserialize)]
pub(super) struct Entry {
    #[serde(flatten)]
    pub(super) task: Step,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) branch: Option<rules::Branch>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) start_at: Option<i64>,
    pub(super) name: String,
    pub(super) url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) sent_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) received_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) due_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) completed_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) ticket_until: Option<i64>,
    pub(super) key: String,
    pub(super) attempt: u32,
    pub(super) status: Status,
    pub(super) http_status: Option<u16>,
    pub(super) reason: Option<String>,
    pub(super) reference: Option<String>,
    pub(super) history: Vec<Value>,
    pub(super) can_retry: bool,
}
impl Entry {
    pub(super) fn hold(&mut self, reason: &str, can_retry: bool) {
        self.status = Status::Check;
        self.reason = Some(reason.into());
        self.can_retry = can_retry
            && self.attempt < 4
            && self
                .http_status
                .is_none_or(|code| !(200..300).contains(&code));
    }

    pub(super) fn received(&mut self, reference: String) {
        let time = now();
        self.reason = None;
        self.reference = Some(reference);
        self.can_retry = false;
        self.received_at = Some(time);
        if self.task.confirm {
            self.status = Status::Confirm;
            self.due_at = self.task.timeout_minutes.map(|m| time + i64::from(m) * 60);
        } else {
            self.done(time);
        }
    }

    pub(super) fn done(&mut self, time: i64) {
        self.status = Status::Done;
        self.completed_at = Some(time);
        self.ticket_until = None;
    }

    pub(super) fn overdue(&self, time: i64) -> bool {
        self.status == Status::Confirm && self.due_at.is_some_and(|due| due <= time)
    }

    fn ready(&self, time: i64) -> bool {
        self.status == Status::Pending
            || (self.status == Status::Scheduled && self.start_at.is_some_and(|when| when <= time))
    }

    fn target(&self) -> Value {
        self.task
            .target(&self.name, &self.url, self.branch.as_ref())
    }
}

#[derive(Serialize, Deserialize)]
pub(super) struct Job {
    pub(super) run: i64,
    #[serde(default)]
    pub(super) sandbox: bool,
    pub(super) name: String,
    pub(super) source_id: String,
    pub(super) record_id: String,
    pub(super) updated_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) wake_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) due_at: Option<i64>,
    pub(super) status: Status,
    pub(super) steps: Vec<Entry>,
}

pub(super) fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

// An accepted request, malformed success, or business-level rejection must
// never be interpreted as permission to proceed. No output field is guessed.
fn confirmed(receipt: &Value) -> Option<String> {
    if !matches!(receipt["http_status"].as_u64(), Some(200 | 201)) || receipt["truncated"] != false
    {
        return None;
    }
    let body: Value = serde_json::from_str(receipt["output"].as_str()?).ok()?;
    if tools::rejected_envelope(&body)
        || body.get("status").is_some_and(|v| {
            !matches!(
                v.as_str(),
                Some(
                    "open"
                        | "created"
                        | "success"
                        | "succeeded"
                        | "completed"
                        | "done"
                        | "assigned"
                        | "ok"
                )
            )
        })
    {
        return None;
    }
    id_text(&body["id"]).map(str::to_owned)
}

// Attach *before* the primary write result is persisted. A crash sees either
// the unresolved primary claim or a journal, never a successful run with a
// lost work list. Never use the final template output as a primary receipt.
pub(crate) fn attach(id: i64, run: &Run, raw: &mut String) -> Result<bool> {
    if run.flow.delivery.is_none() || run.status != "succeeded" {
        return Ok(false);
    }
    let Some(a) = run
        .approval
        .as_ref()
        .filter(|a| a.decision == Some(true) && a.review.approved())
    else {
        return Ok(false);
    };
    let (Some(plan), Some(receipt)) = (&a.delivery, &a.write_receipt) else {
        return Ok(false);
    };
    let Some(record_id) = confirmed(&json!(receipt)) else {
        // 202 is an accepted primary request, handled by the existing
        // approval reconciliation. Never invite a retry of a 2xx response.
        if receipt.http_status != Some(202) {
            let mut data: Value = serde_json::from_str(raw)?;
            data["status"] = json!("failed");
            data["error"] = json!(
                "主系统未返回可确认的成功单号，未发送后续操作。请先按请求号核对主单，勿重复提交。"
            );
            *raw = data.to_string();
        }
        return Ok(false);
    };
    let mut steps = vec![];
    let frozen = plan["steps"].as_array().context("缺少审批后的操作清单")?;
    let tasks = run.flow.delivery.as_ref().context("未设置后续操作")?;
    ensure!(frozen.len() == tasks.len(), "审批后的操作清单已变更");
    for (item, task) in frozen.iter().zip(tasks) {
        let tool_id = item["tool_id"].as_str().context("缺少后续操作标识")?;
        let branch: Option<rules::Branch> = serde_json::from_value(item["branch"].clone())?;
        ensure!(
            task.when.is_some() == branch.is_some(),
            "未找到审批时的条件判定结果"
        );
        let skipped = branch.as_ref().is_some_and(|b| !b.matched);
        steps.push(Entry {
            branch,
            start_at: None,
            name: item["name"].as_str().context("缺少后续操作名称")?.into(),
            task: task.clone(),
            url: item["url"].as_str().context("缺少后续操作地址")?.into(),
            sent_at: None,
            received_at: None,
            due_at: None,
            completed_at: None,
            ticket_until: None,
            key: format!("forgemind-{id}-{tool_id}"),
            attempt: 1,
            status: if skipped {
                Status::Skipped
            } else {
                Status::Pending
            },
            http_status: None,
            reason: None,
            reference: None,
            history: vec![],
            can_retry: false,
        });
    }
    let mut data: Value = serde_json::from_str(raw)?;
    let mut job = Job {
        wake_at: None,
        run: id,
        sandbox: plan["sandbox"] == true,
        name: run.flow.name.clone(),
        source_id: plan["source_id"].as_str().context("缺少原单编号")?.into(),
        steps,
        record_id,
        updated_at: now(),
        due_at: None,
        status: Status::Pending,
    };
    job.advance();
    data["delivery"] = json!(job);
    *raw = data.to_string();
    Ok(true)
}

// Deadlines are durable timestamps. Time passing alone may change a read
// projection, never issue a write or consume worker capacity.
pub(super) fn displayed(value: &Value, time: i64) -> Value {
    if value["status"] == "confirm" && value["due_at"].as_i64().is_some_and(|due| due <= time) {
        json!("overdue")
    } else {
        value["status"].clone()
    }
}

pub(crate) fn public_progress(data: &Value) -> Option<Value> {
    let journal = &data["delivery"];
    let time = now();
    let steps: Vec<_> = journal["steps"]
        .as_array()?
        .iter()
        .map(|item| {
            json!({
                "name": item["name"],
                "status": displayed(item,time),
                "reference": item["reference"],
                "parallel": item["parallel"]==true,
                "confirm": item["confirm"]==true,
                "due_at": item["due_at"],
                "start_at":item["start_at"],
                "completed_at": item["completed_at"]
            })
        })
        .collect();
    Some(json!({"status":displayed(journal,time),"steps":steps}))
}

pub(super) struct Snapshot {
    pub(super) job: Job,
    pub(super) owner: String,
    pub(super) workflow: i64,
    pub(super) version: i64,
    pub(super) current: bool,
    pub(super) run: Run,
}
impl Snapshot {
    pub(super) fn load(db: &Connection, id: i64) -> Result<Option<Self>> {
        let row = db
            .query_row(
                &format!(
                    "SELECT data,owner,workflow,version,{},source='api' FROM runs
                       WHERE id=? AND json_extract(data,'$.status')='succeeded'
                       AND json_type(data,'$.delivery')='object'",
                    approvals::CURRENT
                ),
                [id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, bool>(4)?,
                        r.get::<_, bool>(5)?,
                    ))
                },
            )
            .optional()?;
        let Some((raw, owner, workflow, version, current, live)) = row else {
            return Ok(None);
        };
        let mut data: Value = serde_json::from_str(&raw)?;
        let job: Job = serde_json::from_value(data["delivery"].take())?;
        ensure!(job.run == id, "后续执行记录与申请不匹配");
        let current = current
            && (!live
                || owner == "automation"
                || directory::can_continue(db, workflow, id, &owner)?);
        Ok(Some(Self {
            job,
            owner,
            workflow,
            version,
            current,
            run: serde_json::from_value(data)?,
        }))
    }

    pub(super) fn verified(&self, db: &Connection, keys: &Keyring) -> Result<()> {
        ensure!(self.current, "应用版本或申请权限已改变，已停止后续操作");
        verify(db, &self.run, keys)?;
        let a = self.run.approval.as_ref().context("找不到原审批")?;
        let plan = a.delivery.as_ref().context("没有确认后续操作")?;
        let steps = plan["steps"].as_array().context("缺少后续操作")?;
        let receipt = a.write_receipt.as_ref().context("缺少主单回执")?;
        let job = &self.job;
        ensure!(
            a.decision == Some(true)
                && a.review.approved()
                && a.review.external_reference.is_none()
                && confirmed(&json!(receipt)).as_ref() == Some(&job.record_id)
                && (plan["sandbox"] == true) == job.sandbox
                && plan["source_id"] == job.source_id
                && steps.len() == job.steps.len()
                && job
                    .steps
                    .iter()
                    .zip(steps)
                    .all(|(s, frozen)| s.target() == *frozen
                        && (s.status == Status::Skipped)
                            == s.branch.as_ref().is_some_and(|b| !b.matched)),
            "审批记录与执行清单不一致，请核对原申请"
        );
        Ok(())
    }

    fn prepare(&self, db: &Connection, keys: &Keyring, index: usize) -> Result<Dispatch> {
        let job = &self.job;
        let step = &job.steps[index];
        let tool = tools::lookup(db, &step.task.tool_id)?;
        let input = json!({
            "record_id": job.record_id,
            "source_id": job.source_id,
            "instruction": step.task.instruction
        })
        .to_string();
        ensure!(!keys.contains_secret(&input), "办理字段中不能包含连接凭据");
        tools::preview(&tool, &input).context("后续操作字段与已授权接口不匹配")?;
        let receipt = WriteReceipt::pending(&tool, job.run).context("操作不支持写入回执")?;
        ensure!(
            json!(&receipt)["idempotency_key"] == step.key,
            "请求号与审批记录不匹配"
        );
        Ok(Dispatch {
            index,
            attempt: step.attempt,
            revision: Some(
                keys.revision(&step.task.tool_id)
                    .context("目标授权已失效")?,
            ),
            tool_id: step.task.tool_id.clone(),
            input,
            receipt,
        })
    }
}

impl Job {
    // The first unfinished group owns the barrier. A sibling that succeeded
    // early never unlocks a later group or makes another sibling unreachable.
    pub(super) fn group(&self) -> std::ops::Range<usize> {
        let Some(i) = self
            .steps
            .iter()
            .position(|s| !matches!(s.status, Status::Done | Status::Skipped))
        else {
            return 0..0;
        };
        let start = (0..=i)
            .rev()
            .find(|&n| !self.steps[n].task.parallel)
            .unwrap_or(0);
        let end = (i + 1..self.steps.len())
            .find(|&n| !self.steps[n].task.parallel)
            .unwrap_or(self.steps.len());
        start..end
    }

    pub(super) fn runnable(&self) -> bool {
        let time = now();
        self.group().any(|i| self.steps[i].ready(time))
    }

    // Record timers in the same transaction that opens a group. A later
    // hand-off, sibling completion or restart never resets the clock.
    fn advance(&mut self) {
        let time = now();
        self.wake_at = None;
        for i in self.group() {
            let step = &mut self.steps[i];
            if step.status == Status::Pending
                && step.attempt == 1
                && step.start_at.is_none()
                && let Some(minutes) = step.task.delay_minutes
            {
                step.start_at = Some(time + i64::from(minutes) * 60);
                step.status = Status::Scheduled;
            }
            if step.status == Status::Scheduled
                && let Some(at) = step.start_at
            {
                self.wake_at = Some(self.wake_at.map_or(at, |old| old.min(at)));
            }
        }
        self.status = [
            Status::Check,
            Status::Running,
            Status::Pending,
            Status::Confirm,
        ]
        .into_iter()
        .find(|&state| self.group().any(|i| self.steps[i].status == state))
        .unwrap_or(if self.wake_at.is_some() {
            Status::Pending
        } else {
            Status::Done
        });
        self.due_at = self
            .steps
            .iter()
            .filter(|s| s.status == Status::Confirm)
            .filter_map(|s| s.due_at)
            .min();
        self.updated_at = time;
    }

    pub(super) fn persist(&mut self, db: &Connection) -> Result<()> {
        self.advance();
        let changed = db.execute(
            "UPDATE runs SET data=json_set(data,'$.delivery',json(?))
             WHERE id=? AND json_extract(data,'$.status')='succeeded'",
            params![serde_json::to_string(self)?, self.run],
        )?;
        ensure!(changed == 1, "后续任务回执未保存，请先核对目标系统");
        Ok(())
    }
}

struct Dispatch {
    index: usize,
    attempt: u32,
    revision: Option<u64>,
    tool_id: String,
    input: String,
    receipt: WriteReceipt,
}

// Claim *all* ready siblings under one lock. Concurrent confirmations or
// retries can only observe claims already marked running. Hold failed steps
// independently so successful siblings keep their own durable receipts.
fn claim(db: &mut Connection, id: i64, keys: &Keyring) -> Result<Vec<Dispatch>> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut snapshot = Snapshot::load(&tx, id)?.context("未找到后续执行记录")?;
    let mut work = vec![];
    let group = snapshot.job.group();
    ensure!(group.len() <= 3, "同一组最多同时办理三项");
    if !snapshot.job.runnable() {
        return Ok(work);
    }
    let verified = snapshot.verified(&tx, keys);
    for index in group {
        if !snapshot.job.steps[index].ready(now()) {
            continue;
        }
        if let Err(error) = &verified {
            snapshot.job.steps[index].hold(&error.to_string(), snapshot.current);
            continue;
        }
        match snapshot.prepare(&tx, keys, index) {
            Ok(dispatch) => {
                let step = &mut snapshot.job.steps[index];
                step.status = Status::Running;
                step.sent_at = Some(now());
                work.push(dispatch);
            }
            Err(error) => {
                snapshot.job.steps[index].hold(&error.to_string(), false);
            }
        }
    }
    snapshot.job.persist(&tx)?;
    tx.commit()?;
    Ok(work)
}

fn finish(db: &mut Connection, id: i64, dispatch: Dispatch, success: bool) -> Result<()> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut job = Snapshot::load(&tx, id)?.context("后续执行记录已变更")?.job;
    ensure!(
        job.group().contains(&dispatch.index),
        "后续步骤已变化，请核对回执"
    );
    let step = &mut job.steps[dispatch.index];
    ensure!(
        step.status == Status::Running
            && step.attempt == dispatch.attempt
            && step.task.tool_id == dispatch.tool_id,
        "后续任务已变化，请核对原单"
    );
    step.http_status = dispatch.receipt.http_status;
    if success && let Some(reference) = confirmed(&json!(dispatch.receipt)) {
        step.received(reference);
    } else {
        let reason = match step.http_status {
            Some(202) => "目标系统已受理，等待确认实际单号。请勿重发。".into(),
            Some(code @ 200..=299) => {
                format!("目标系统返回 HTTP {code}，未取得明确的成功单号。请勿重发。")
            }
            Some(code) => format!("目标系统返回 HTTP {code}，请按请求号核对是否已办。"),
            None => "未收到明确回执，请到目标系统核对请求号，勿直接重发。".into(),
        };
        step.hold(&reason, true);
    }
    job.persist(&tx)?;
    tx.commit()?;
    Ok(())
}

async fn send(app: &App, id: i64, work: Option<Dispatch>) -> Result<()> {
    let Some(mut work) = work else {
        return Ok(());
    };
    let accepted = tools::invoke_approved(
        app,
        &work.tool_id,
        "POST",
        &work.input,
        Some(id),
        Some(&mut work.receipt),
        work.revision,
    )
    .await
    .is_ok();
    app.db(move |db| finish(db, id, work, accepted)).await
}

pub(crate) async fn execute(app: &App, id: i64) -> Result<()> {
    loop {
        let keys = app.tool_keys.clone().read_owned().await;
        let work = app.db(move |db| claim(db, id, &keys)).await?;
        if work.is_empty() {
            return Ok(());
        }
        let mut work = work.into_iter();
        // Observe every result, even if another sibling failed. Each send
        // commits its own outcome before the slowest member has to finish.
        let (a, b, c) = tokio::join!(
            Box::pin(send(app, id, work.next())),
            Box::pin(send(app, id, work.next())),
            Box::pin(send(app, id, work.next()))
        );
        a?;
        b?;
        c?;
    }
}

// Called only under the workspace startup lock. A process restart is never
// interpreted as proof that an in-flight request was not received.
pub(crate) fn recover(db: &mut Connection) -> Result<()> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    super::tickets::init(&tx)?;
    tx.execute_batch("CREATE INDEX IF NOT EXISTS delivery_wake_at ON runs(json_extract(data,'$.delivery.wake_at'))
        WHERE json_extract(data,'$.delivery.wake_at') IS NOT NULL;")?;
    // Only this exclusive cold start can invalidate outstanding callbacks.
    // Clear the matching journal flags in the same transaction.
    tx.execute("DELETE FROM delivery_tickets", [])?;
    let mut stmt = tx.prepare(
        "SELECT json_extract(data,'$.delivery') FROM runs
        WHERE json_extract(data,'$.delivery.status') IN ('pending','running','confirm','check')",
    )?;
    let jobs = stmt
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    drop(stmt);
    for raw in jobs {
        let mut job: Job = serde_json::from_str(&raw)?;
        let mut changed = false;
        for step in &mut job.steps {
            if let Some(expiry) = step.ticket_until.take() {
                step.history.push(json!({"action":"restart","time":now(),
                    "attempt":step.attempt,"expires_at":expiry}));
                changed = true;
            }
        }
        // Later groups are still waiting at a barrier. A restart must not
        // turn those never-sent steps into failed or retried requests.
        for i in job.group() {
            let step = &mut job.steps[i];
            match step.status {
                Status::Running => {
                    step.hold("写入中断，结果未知。请按请求号核对，勿重复办理。", true)
                }
                Status::Pending => step.hold("工作区在发送前停止。请核对目标系统后再继续。", true),
                _ => continue,
            }
            changed = true;
        }
        if changed {
            job.persist(&tx)?;
        }
    }
    tx.commit()?;
    Ok(())
}

// Only pick up never-sent, explicitly scheduled work. The same transaction
// and authorization path as an immediate dispatch claims the ready siblings.
// A restart holding an uncertain write never makes it eligible for a timer.
async fn wake(app: &App) -> Result<()> {
    let ids = app
        .db(|db| {
            let mut s = db.prepare(
                "SELECT id FROM runs
           WHERE json_extract(data,'$.delivery.wake_at') IS NOT NULL
           AND json_extract(data,'$.delivery.wake_at')<=unixepoch()
           ORDER BY json_extract(data,'$.delivery.wake_at'), id LIMIT 16",
            )?;
            Ok(s.query_map([], |r| r.get::<_, i64>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?)
        })
        .await?;
    for id in ids {
        let Ok(_permit) = app.slots.clone().try_acquire_owned() else {
            break;
        };
        if execute(app, id).await.is_err() {
            eprintln!("延时任务 #{id} 未能完成，请核对执行记录。");
        }
    }
    Ok(())
}

pub(crate) async fn worker(app: App) {
    loop {
        if wake(&app).await.is_err() {
            eprintln!("延时任务调度异常，请检查工作区。");
        }
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
    }
}
