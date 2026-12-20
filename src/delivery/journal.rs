//! A run owns its delivery journal. Every transition takes a short SQLite
//! write transaction. No transaction is open while calling an external system.
use super::*;
use crate::{approvals, directory, tools::WriteReceipt};
use rusqlite::{TransactionBehavior, params};

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(super) enum Status {
    Pending,
    Running,
    Check,
    Done,
}

#[derive(Serialize, Deserialize)]
pub(super) struct Entry {
    pub(super) tool_id: String,
    pub(super) name: String,
    pub(super) url: String,
    pub(super) instruction: String,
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

    pub(super) fn complete(&mut self, reference: String) {
        self.status = Status::Done;
        self.reason = None;
        self.reference = Some(reference);
        self.can_retry = false;
    }

    fn target(&self) -> Value {
        json!({"tool_id":self.tool_id,"name":self.name,"url":self.url,"instruction":self.instruction})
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
    for item in plan["steps"].as_array().context("缺少审批后的操作清单")? {
        let tool_id = item["tool_id"].as_str().context("缺少后续操作标识")?;
        steps.push(Entry {
            name: item["name"].as_str().context("缺少后续操作名称")?.into(),
            tool_id: tool_id.into(),
            url: item["url"].as_str().context("缺少后续操作地址")?.into(),
            instruction: item["instruction"].as_str().context("缺少办理说明")?.into(),
            key: format!("forgemind-{id}-{tool_id}"),
            attempt: 1,
            status: Status::Pending,
            http_status: None,
            reason: None,
            reference: None,
            history: vec![],
            can_retry: false,
        });
    }
    let mut data: Value = serde_json::from_str(raw)?;
    data["delivery"] = json!(Job {
        run: id,
        sandbox: plan["sandbox"] == true,
        name: run.flow.name.clone(),
        source_id: plan["source_id"].as_str().context("缺少原单编号")?.into(),
        steps,
        record_id,
        updated_at: now(),
        status: Status::Pending,
    });
    *raw = data.to_string();
    Ok(true)
}

pub(crate) fn public_progress(data: &Value) -> Option<Value> {
    let journal = &data["delivery"];
    let steps: Vec<_> = journal["steps"]
        .as_array()?
        .iter()
        .map(|item| {
            json!({
                "name": item["name"],
                "status": item["status"],
                "reference": item["reference"]
            })
        })
        .collect();
    Some(json!({"status":journal["status"],"steps":steps}))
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

    fn prepare(&self, db: &Connection, keys: &Keyring, index: usize) -> Result<Dispatch> {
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
                && plan["source_id"] == job.source_id
                && steps.len() == job.steps.len()
                && job
                    .steps
                    .iter()
                    .zip(steps)
                    .all(|(s, frozen)| s.target() == *frozen),
            "审批记录与执行清单不一致，请核对原申请"
        );
        let step = &job.steps[index];
        let tool = tools::lookup(db, &step.tool_id)?;
        let input = json!({
            "record_id": job.record_id,
            "source_id": job.source_id,
            "instruction": step.instruction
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
            revision: a.grants.as_ref().and_then(|g| g.revision(&step.tool_id)),
            tool_id: step.tool_id.clone(),
            input,
            receipt,
        })
    }
}

impl Job {
    pub(super) fn active(&self) -> Option<usize> {
        self.steps.iter().position(|s| s.status != Status::Done)
    }

    pub(super) fn persist(&mut self, db: &Connection) -> Result<()> {
        self.status = self.active().map_or(Status::Done, |i| self.steps[i].status);
        self.updated_at = now();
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

fn claim(db: &mut Connection, id: i64, keys: &Keyring) -> Result<Option<Dispatch>> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut snapshot = Snapshot::load(&tx, id)?.context("未找到后续执行记录")?;
    let Some(index) = snapshot.job.active() else {
        return Ok(None);
    };
    if snapshot.job.steps[index].status != Status::Pending {
        return Ok(None);
    }
    let work = match snapshot.prepare(&tx, keys, index) {
        Ok(dispatch) => {
            snapshot.job.steps[index].status = Status::Running;
            Some(dispatch)
        }
        Err(error) => {
            snapshot.job.steps[index].hold(&error.to_string(), snapshot.current);
            None
        }
    };
    snapshot.job.persist(&tx)?;
    tx.commit()?;
    Ok(work)
}

fn finish(db: &mut Connection, id: i64, dispatch: Dispatch, success: bool) -> Result<bool> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut job = Snapshot::load(&tx, id)?.context("后续执行记录已变更")?.job;
    ensure!(
        job.active() == Some(dispatch.index),
        "后续步骤已变化，请核对回执"
    );
    let step = &mut job.steps[dispatch.index];
    ensure!(
        step.status == Status::Running
            && step.attempt == dispatch.attempt
            && step.tool_id == dispatch.tool_id,
        "后续任务已变化，请核对原单"
    );
    step.http_status = dispatch.receipt.http_status;
    if success && let Some(reference) = confirmed(&json!(dispatch.receipt)) {
        step.complete(reference);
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
    Ok(job.status == Status::Pending)
}

pub(crate) async fn execute(app: &App, id: i64) -> Result<()> {
    loop {
        let keys = app.tool_keys.clone().read_owned().await;
        let Some(mut work) = app.db(move |db| claim(db, id, &keys)).await? else {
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
        if !app.db(move |db| finish(db, id, work, accepted)).await? {
            break;
        }
    }
    Ok(())
}

// Called only under the workspace startup lock. A process restart is never
// interpreted as proof that an in-flight request was not received.
pub(crate) fn recover(db: &mut Connection) -> Result<()> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut stmt = tx.prepare(
        "SELECT json_extract(data,'$.delivery') FROM runs
        WHERE json_extract(data,'$.delivery.status') IN ('pending','running')",
    )?;
    let jobs = stmt
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    drop(stmt);
    for raw in jobs {
        let mut job: Job = serde_json::from_str(&raw)?;
        if let Some(i) = job.active() {
            let reason = if job.steps[i].status == Status::Running {
                "写入中断，结果未知。请按请求号核对，勿重复办理。"
            } else {
                "工作区在发送前停止。请核对目标系统后再继续。"
            };
            job.steps[i].hold(reason, true);
            job.persist(&tx)?;
        }
    }
    tx.commit()?;
    Ok(())
}
