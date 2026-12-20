//! Approval is a durable pause in a run. Claim it under a write transaction,
//! then resume outside SQLite. A lost client connection must not cancel a write.
mod recovery;
mod stages;
use crate::{
    App, Error, Flow, Reply, automation, graph::Action, missing, retrieval, runtime::Run, tools,
};
use anyhow::{Context, Result, anyhow, ensure};
use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
pub(crate) use recovery::{Reconciliation, resolve};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};
pub(crate) use stages::{Review, Roster, check_reviewers};

// Each live Studio instance holds a shared lock on this workspace. Only
// when no other instance is active can an unfinished claim be classified
// as interrupted. Never replay it, even when the outcome is unknown.
pub fn recover(app: &App, exclusive: bool) -> Result<std::fs::File> {
    let guard = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(app.path.with_extension("lock"))?;
    match guard.try_lock() {
        Ok(()) => {
            let mut db = Connection::open(app.path.as_path())?;
            db.execute(
                "UPDATE conversations SET reservation=NULL WHERE reservation IS NOT NULL",
                [],
            )?;
            db.execute(
                "UPDATE runs SET data=json_set(data,'$.status','failed','$.error',?)
                 WHERE json_extract(data,'$.status')='processing'",
                ["审批通过后运行中断，执行结果未知。请核对外部系统，勿重复提交。"],
            )?;
            db.execute(
                "UPDATE runs SET data=json_set(data,'$.approval.notification_status','unknown')
                 WHERE json_extract(data,'$.approval.notification_status')='sending'",
                [],
            )?;
            crate::automation::recover(&db)?;
            crate::delivery::recover(&mut db)?;
            // Hold the lock for the lifetime of a team server. In particular,
            // never enable team mode alongside an unauthenticated process.
            if exclusive {
                return Ok(guard);
            }
            guard.unlock()?;
        }
        Err(std::fs::TryLockError::WouldBlock) => {
            ensure!(!exclusive, "启用团队模式前请先关闭此工作区的其他实例")
        }
        Err(std::fs::TryLockError::Error(error)) => return Err(error.into()),
    }
    guard
        .try_lock_shared()
        .map_err(|_| anyhow!("工作区正在启动或已启用团队模式"))?;
    Ok(guard)
}

pub async fn waiting(State(app): State<App>) -> Reply {
    let user = crate::auth::current();
    let summary = app
        .db(move |db| {
            Ok(db.query_row(
                &format!("SELECT count(*),max(id), coalesce(sum(
                  coalesce(json_extract(data,'$.approval.stage_index'),0) +
                  5*(coalesce(json_extract(data,'$.approval.attempt'),1)-1) +
                  coalesce(json_array_length(data,'$.approval.decisions'),0) +
                  coalesce(json_array_length(data,'$.approval.handoffs'),0)),0)
                 FROM runs WHERE json_extract(data,'$.status')='waiting' AND (?1 IS NULL OR owner=?1) AND {}", crate::history::REVIEW_SCOPE),
                params![(user.role=="editor").then_some(&user.name),(user.role=="reviewer").then_some(&user.name)],
                |r| Ok(json!({"count":r.get::<_,i64>(0)?,"latest":r.get::<_,Option<i64>>(1)?,"progress":r.get::<_,i64>(2)?})),
            )?)
        })
        .await?;
    Ok(Json(summary))
}

pub fn protected() -> bool {
    std::env::var_os("FORGEMIND_APPROVER_TOKEN").is_some()
}

pub fn check_bindings(db: &Connection, flow: &Flow) -> Result<()> {
    if let Some(graph) = &flow.graph {
        for node in &graph.nodes {
            if let Action::Approval { prompt, .. } = &node.action {
                check_reviewers(db, &prompt.stages, None)?;
            }
        }
        for (id, method) in graph.bindings() {
            let tool = tools::lookup(db, id)?;
            ensure!(
                tool.method == method,
                "工具「{}」与请求方法不匹配，请重新绑定",
                tool.name
            );
        }
    }
    crate::delivery::check_bindings(db, flow)
}

// A publication has its own identity, even after re-publishing the same version.
// Keep this key internal. Old, pre-approval run records need no migration.
pub fn stored(run: &Run, release: &Option<String>) -> String {
    let binding = run
        .approval
        .as_ref()
        .filter(|a| run.status == "waiting" && a.review.attempt == 1)
        .and_then(|a| a.notify.as_deref())
        .and_then(automation::bot_binding);
    store_with_binding(run, release, binding.as_deref())
}

// Never silently retarget the notification when the next stage opens.
fn store_with_binding(run: &Run, release: &Option<String>, binding: Option<&str>) -> String {
    let mut data = json!(run);
    if release.is_some() {
        data["release"] = json!(release);
    }
    if run.status == "waiting"
        && let Some(target) = binding
    {
        // Internal only. record() strips this field and published receipts
        // never expose the workflow, pending approval or delivery metadata.
        data["notify_binding"] = json!(target);
    }
    data.to_string()
}

// The reviewer should see the current, effective delivery status before
// approving. The transaction still checks the actual stored binding.
pub(crate) fn hide_binding(record: &mut serde_json::Map<String, Value>) {
    let binding = record.remove("notify_binding");
    if let Some(approval) = record.get_mut("approval")
        && approval["notification_status"] == "waiting"
        && let Some(bot) = approval["notify"].as_str()
        && binding
            .as_ref()
            .and_then(Value::as_str)
            .is_none_or(|target| automation::bot_binding(bot).as_deref() != Some(target))
    {
        approval["notification_status"] = json!("changed");
    }
}

pub fn receipt(result: &Value) -> Value {
    let complete = result["status"] == "succeeded";
    let mut public = json!({"id":result["id"],"version":result["version"],"status":result["status"],
        "answer":result["answer"],"error":result["error"],"ms":result["ms"],
        "hits":if complete { result["hits"].clone() } else { json!([]) }});
    if complete && result["structured_output"].is_object() {
        public["structured_output"] = result["structured_output"].clone();
    }
    if let Some(progress) = crate::delivery::public_progress(result) {
        public["delivery"] = progress;
    }
    if let Ok(review) = Review::deserialize(&result["approval"]) {
        review.progress(&mut public);
        if complete
            && review.external_reference.is_none()
            && result["approval"]["write_receipt"]["http_status"] == 202
        {
            public["accepted"] = json!(true);
        }
    }
    public
}

pub async fn status(State(app): State<App>, Path((flow, id)): Path<(i64, i64)>) -> Reply {
    let viewer = crate::auth::current();
    let (raw, version, linked, upstream, archived) = app
        .db(move |db| {
            let tx = db.transaction()?;
            if !crate::directory::can_use(&tx,flow,&viewer)? {return Ok(None);}
            let Some((raw, version, previous, created, current)) = tx
                .query_row(
                    "SELECT r.data,r.version,l.previous,r.created,json_extract(w.published,'$.release')=json_extract(r.data,'$.release')
             FROM runs r JOIN workflows w ON r.workflow=w.id LEFT JOIN request_links l ON l.child=r.id
             WHERE w.id=? AND r.id=? AND r.source='api' AND r.owner=?
             AND w.published IS NOT NULL AND (json_extract(w.published,'$.release')=json_extract(r.data,'$.release') OR json_type(r.data,'$.approval')='object')",
                    params![flow, id, viewer.name],
                    |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?, row.get::<_, Option<i64>>(2)?,row.get::<_,i64>(3)?,row.get::<_,Option<bool>>(4)?.unwrap_or(false))),
                )
                .optional()? else { return Ok(None) };
            if !current {return Ok(Some((raw,version,false,None,Some(created))));}
            let upstream = match previous {
                Some(run) => crate::directory::handoff(&tx, &viewer, None, run)?
                    .filter(|h| h["target"] == flow && h["child"] == id),
                None => None,
            };
            Ok(Some((raw, version, previous.is_some(), upstream,None)))
        })
        .await?
        .ok_or_else(missing)?;
    let mut result: Value = serde_json::from_str(&raw).context("无法读取运行结果")?;
    if let Some(created) = archived {
        return Ok(Json(crate::applications::archive(
            &result, id, version, created,
        )));
    }
    result["id"] = json!(id);
    result["version"] = json!(version);
    let mut view = receipt(&result);
    if let Some(desk) = app.departments.as_deref() {
        desk.progress(&result, &mut view).await;
    }
    if let Some(h) = &upstream {
        view["upstream"] = json!({"app": h["source"], "run": h["previous"]});
    }
    if view["return_note"].is_string() {
        view["original_input"] = result["question"].clone();
        if linked {
            view["locked_input"] = json!(upstream.as_ref().map(|h| &h["input"]));
        }
    }
    Ok(Json(view))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Decision {
    approve: bool,
    #[serde(default)]
    confirm_delivery: bool,
    stage_index: Option<usize>,
    attempt: Option<u32>,
    #[serde(default)]
    note: String,
    credential: Option<String>,
    #[serde(default)]
    handoff_count: usize,
    #[serde(default)]
    return_for_changes: bool,
    transfer_to: Option<String>,
}

// Check keys on the mandatory continuation before issuing any write.
// At a branch only the executed edge will need its keys, so stop here.
fn ready(
    db: &Connection,
    run: &Run,
    keys: &std::collections::HashMap<String, String>,
) -> Result<()> {
    let graph = run.flow.graph.as_ref().context("缺少审批流程")?;
    let mut next = &run.approval.as_ref().context("缺少审批记录")?.next;
    while let Some(node) = graph.nodes.iter().find(|n| &n.id == next) {
        if matches!(node.action, Action::Branch { .. }) {
            break;
        }
        for (tool_id, _) in node.action.bindings() {
            let tool = tools::lookup(db, tool_id)?;
            ensure!(
                !tool.requires_token || keys.contains_key(tool_id),
                "请先在业务工具中补充「{}」的令牌，再处理此申请",
                tool.name
            );
        }
        next = &node.next;
    }
    Ok(())
}

// The decision and the single delivery claim are persisted together. Missing
// configuration never blocks the approved workflow or falls back to a new bot.
fn claim_notice(run: &mut Run, binding: Option<&str>) -> Result<Option<String>> {
    let approval = run.approval.as_mut().context("缺少审批记录")?;
    if approval.review.attempt > 1 {
        // Recovery preserves the original delivery result, even when unknown.
        return Ok(None);
    }
    let Some(bot) = &approval.notify else {
        return Ok(None);
    };
    let step = run
        .flow
        .graph
        .as_ref()
        .and_then(|graph| graph.nodes.iter().find(|n| n.id == approval.node_id));
    ensure!(
        matches!(step.map(|s|&s.action),Some(Action::Approval{notify:Some(channel),..}) if channel == bot),
        "通知渠道与审批快照不一致"
    );
    let status = if approval.decision != Some(true) {
        "skipped"
    } else if binding.is_none() || approval.notification_status.as_deref() != Some("waiting") {
        "unconfigured"
    } else if automation::bot_binding(bot).as_deref() != binding {
        "changed"
    } else {
        "sending"
    };
    approval.notification_status = Some(status.into());
    Ok((status == "sending").then(|| bot.clone()))
}

// Keep the applicability rule identical for queue hints and actual claims.
pub(crate) const CURRENT: &str = "EXISTS(SELECT 1 FROM workflows w WHERE w.id=runs.workflow
    AND CASE WHEN runs.source='api'
        THEN json_extract(w.published,'$.release')=json_extract(runs.data,'$.release')
        ELSE w.version=runs.version AND (
          NOT EXISTS(SELECT 1 FROM workspace_policy)
          OR runs.owner='admin'
          OR EXISTS(SELECT 1 FROM members m WHERE m.name=runs.owner AND m.role='editor' AND m.digest IS NOT NULL)
        ) END)";

struct Snapshot {
    run: Run,
    release: Option<String>,
    binding: Option<String>,
    valid: bool,
    owner: String,
    reviewer: Option<String>,
}

fn load(db: &Connection, id: i64) -> Result<Option<Snapshot>> {
    let Some((raw,valid,owner,reviewer,workflow,live)) = db.query_row(
        &format!("SELECT data,{CURRENT},owner,reviewer,workflow,source='api' FROM runs WHERE id=? AND json_type(data,'$.approval')='object'"),
        [id], |r| Ok((r.get::<_,String>(0)?, r.get::<_,bool>(1)?, r.get::<_,String>(2)?,r.get(3)?,r.get(4)?,r.get::<_,bool>(5)?))
    ).optional()? else {return Ok(None)};
    let valid = valid
        && (!live
            || owner == "automation"
            || crate::directory::can_continue(db, workflow, id, &owner)?);
    let data: Value = serde_json::from_str(&raw)?;
    Ok(Some(Snapshot {
        release: data["release"].as_str().map(str::to_owned),
        binding: data["notify_binding"].as_str().map(str::to_owned),
        run: serde_json::from_value(data)?,
        valid,
        owner,
        reviewer,
    }))
}

pub(crate) fn authorize(credential: Option<&str>) -> Result<(), Error> {
    // Local single-user by default. Never persist the optional reviewer token.
    if protected()
        && !std::env::var("FORGEMIND_APPROVER_TOKEN")
            .is_ok_and(|secret| !secret.is_empty() && credential == Some(secret.as_str()))
    {
        return Err(Error(StatusCode::FORBIDDEN, "请输入正确的审批口令".into()));
    }
    Ok(())
}

pub async fn decision(
    State(app): State<App>,
    Path(id): Path<i64>,
    Json(input): Json<Decision>,
) -> Reply {
    authorize(input.credential.as_deref())?;
    let note = input.note.trim().to_string();
    if note.chars().count() > 2000 {
        return Err(anyhow!("审批备注不能超过 2000 字").into());
    }
    let approve = input.approve;
    if input.transfer_to.is_some() || input.return_for_changes {
        if approve || input.transfer_to.is_some() && input.return_for_changes {
            return Err(anyhow!("请只提交一个审批决定").into());
        }
        if note.is_empty() {
            return Err(anyhow!("请写明转交理由或需补充的内容").into());
        }
    }
    let slots = app.slots.clone();
    // Once the transaction commits, finish even if a browser tab is closed.
    let user = crate::auth::current();
    let account_app = app.clone();
    tokio::spawn(async move {
        let default = app.provider.read().await.clone();
        let keys = app.tool_keys.clone().read_owned().await;
        let claimed = app.db(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let Some(Snapshot { mut run, release, binding, valid, owner, .. }) = load(&tx,id)?
                .filter(|record| record.run.status == "waiting")
                else { return Ok(Err(Error(StatusCode::CONFLICT,"这条申请已处理或不存在，请刷新列表".into()))) };
            let a = run.approval.as_mut().context("缺少审批记录")?;
            let review = &mut a.review;
            if input.stage_index.map_or(review.stages.len()>1, |n| n != review.stage_index)
                || input.attempt.unwrap_or(1) != review.attempt
                || input.handoff_count != review.handoff_count() {
                return Ok(Err(Error(StatusCode::CONFLICT, "审批人、级别或处理轮次已变化，请刷新后重新核对".into())));
            }
            let cancel = (!valid && user.role=="admin") || review.can_cancel(Roster::for_admin(&tx, &user)?.as_ref(), &owner);
            if cancel {
                ensure!(!approve && !note.is_empty() && !input.return_for_changes && input.transfer_to.is_none(),
                    "申请权限、流程或审批人配置已失效，管理员仅可填写原因并拒绝申请");
            } else if !review.can_decide(&user,&owner) || user.team && !stages::active(&tx, &user.name)? {
                return Ok(Err(Error(StatusCode::FORBIDDEN, "请由本级审批人员处理，申请人和同轮已审批人员不能参与".into())));
            }
            let mut key = String::new();
            if approve || input.transfer_to.is_some() || input.return_for_changes {
                ensure!(valid, "流程或申请权限已变更，请拒绝旧申请并重新提交");
                review.validate(&tx, &owner)?;
            }
            if let Some(to) = input.transfer_to {
                ensure!(user.team, "仅团队成员可以转交审批");
                review.transfer(&tx, &owner, &user.name, to, note)?;
                let raw = store_with_binding(&run,&release,binding.as_deref());
                tx.execute("UPDATE runs SET data=? WHERE id=?",params![raw,id])?;
                tx.commit()?;
                return Ok(Ok(None));
            }
            if input.return_for_changes {
                ensure!(review.attempt == 1 && owner != "automation" && release.is_some()
                    && tx.query_row("SELECT source='api' FROM runs WHERE id=?", [id], |row|row.get::<_,bool>(0))?,
                    "仅发布应用中尚未执行的申请可退回补充");
                review.return_note = Some(note.clone());
            }
            if approve {
                ensure!(run.flow.delivery.is_none() || input.confirm_delivery,
                    "请先核对并明确同意审批后的自动执行清单");
                crate::delivery::verify_decision(&tx,&run.flow,&a.text,&run.question,a.delivery.as_ref(),a.grants.as_ref(),&keys)?;
            }
            review.vote(user.name.clone(), approve, note.clone(), stages::now()?);
            if approve && (!review.stage_complete() || !review.last()) {
                if review.stage_complete() { review.stage_index += 1; }
                let raw = store_with_binding(&run,&release,binding.as_deref());
                tx.execute("UPDATE runs SET data=?,reviewer=? WHERE id=?",params![raw,user.name,id])?;
                tx.commit()?;
                return Ok(Ok(None));
            }
            // Intermediate votes never consume an execution permit. Only the
            // transaction completing the last seat can claim the continuation.
            let slot = if approve {
                let Ok(permit) = slots.try_acquire_owned() else {
                    return Ok(Err(Error(StatusCode::TOO_MANY_REQUESTS, "同时最多运行 3 个任务，请稍后确认终审".into())));
                };
                Some(permit)
            } else { None };
            if approve {
                ensure!(review.approved(), "审批记录与流程级别不匹配，无法执行");
                if let Some(provider) = &run.provider {
                    let selected = crate::providers::resolve(&tx, run.provider_route, default, &keys, true)?;
                    ensure!(provider == &selected.provider, "模型配置已变更，无法继续执行");
                    key = selected.key;
                }
                run.flow.validate()?;
                check_bindings(&tx,&run.flow)?;
                retrieval::check_scope(&tx,&run.flow.document_ids)?;
                ready(&tx,&run,&keys)?;
                run.history=crate::conversation::for_resume(&tx,id)?;
            }
            run.decide(approve,note)?;
            if approve && let Some(approval) = &mut run.approval {
                approval.write_receipt = approval.tool.as_ref()
                    .and_then(|tool| tools::WriteReceipt::pending(tool, id));
            }
            let notice=claim_notice(&mut run,binding.as_deref())?;
            tx.execute("UPDATE runs SET data=?,reviewer=? WHERE id=?",params![stored(&run,&release),user.name,id])?;
            tx.commit()?;
            Ok(Ok(slot.map(|permit| (run,release,notice,key,permit))))
        }).await??;
        if let Some((mut run,release,notice,key,_permit)) = claimed {
            // Notify about approval, not business success. The two requests
            // can proceed independently. The robot never gets business data.
            if let Some(bot)=notice {
                let (resumed,sent)=tokio::join!(
                    crate::runtime::resume(&app,run,&key,id),
                    automation::approval_notice(&bot,id)
                );
                run=resumed;
                if let Some(approval)=&mut run.approval{
                    approval.notification_status=Some(if sent{"sent"}else{"failed"}.into());
                }
            } else {
                run=crate::runtime::resume(&app,run,&key,id).await;
            }
            let mut raw = stored(&run,&release);
            let queued = crate::delivery::attach(id, &run, &mut raw)?;
            app.db(move |db| {
                ensure!(db.execute("UPDATE runs SET data=? WHERE id=? AND json_extract(data,'$.status')='processing'", params![raw,id])? == 1,
                        "结果保存失败，请核实外部系统，勿重复提交");
                Ok(())
            }).await?;
            if queued {
                crate::delivery::execute(&app, id).await?;
            }
        }
        Ok::<(),Error>(())
    }).await.context("审批任务中断，请核实外部系统，勿重复提交")??;
    // The caller's task-local identity is available on this task.
    crate::history::record(State(account_app), Path(id)).await
}
