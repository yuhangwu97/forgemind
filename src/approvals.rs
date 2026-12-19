//! Approval is a durable pause in a run. Claim it under a write transaction,
//! then resume outside SQLite. A lost client connection must not cancel a write.
use crate::{
    App, Error, Flow, Reply, automation, graph::Action, missing, retrieval, runtime::Run, tools,
};
use anyhow::{Context, Result, anyhow, ensure};
use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};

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
            let db = Connection::open(app.path.as_path())?;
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
                "SELECT count(*),max(id) FROM runs WHERE json_extract(data,'$.status')='waiting' AND (?1 IS NULL OR owner=?1)",
                [(user.role=="editor").then_some(user.name)],
                |r| Ok(json!({"count":r.get::<_,i64>(0)?,"latest":r.get::<_,Option<i64>>(1)?})),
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
        for (id, method) in graph.bindings() {
            let tool = tools::lookup(db, id)?;
            ensure!(
                tool.method == method,
                "工具「{}」与请求方法不匹配，请重新绑定",
                tool.name
            );
        }
    }
    Ok(())
}

// A publication has its own identity, even after re-publishing the same version.
// Keep this key internal. Old, pre-approval run records need no migration.
pub fn stored(run: &Run, release: &Option<String>) -> String {
    let mut data = json!(run);
    if run.approval.is_some() && release.is_some() {
        data["release"] = json!(release);
    }
    if run.status == "waiting"
        && let Some(bot) = run.approval.as_ref().and_then(|a| a.notify.as_deref())
    {
        // Internal only. record() strips this field and published receipts
        // never expose the workflow, pending approval or delivery metadata.
        data["notify_binding"] = json!(automation::bot_binding(bot));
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
    public
}

pub async fn status(State(app): State<App>, Path((flow, id)): Path<(i64, i64)>) -> Reply {
    let owner = crate::auth::principal();
    let (raw, version) = app
        .db(move |db| {
            Ok(db
                .query_row(
                    "SELECT r.data,r.version FROM runs r JOIN workflows w ON r.workflow=w.id
             WHERE w.id=? AND r.id=? AND r.source='api' AND r.owner=?
             AND json_extract(w.published,'$.release')=json_extract(r.data,'$.release')",
                    params![flow, id, owner],
                    |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
                )
                .optional()?)
        })
        .await?
        .ok_or_else(missing)?;
    let mut result: Value = serde_json::from_str(&raw).context("无法读取运行结果")?;
    result["id"] = json!(id);
    result["version"] = json!(version);
    Ok(Json(receipt(&result)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Decision {
    approve: bool,
    #[serde(default)]
    note: String,
    credential: Option<String>,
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

pub async fn decision(
    State(app): State<App>,
    Path(id): Path<i64>,
    Json(input): Json<Decision>,
) -> Reply {
    // Local single-user by default. Never persist the optional reviewer token.
    if protected()
        && !std::env::var("FORGEMIND_APPROVER_TOKEN")
            .is_ok_and(|secret| !secret.is_empty() && input.credential.as_ref() == Some(&secret))
    {
        return Err(Error(StatusCode::FORBIDDEN, "请输入正确的审批口令".into()));
    }
    let note = input.note.trim().to_string();
    if note.chars().count() > 2000 {
        return Err(anyhow!("审批备注不能超过 2000 字").into());
    }
    let approve = input.approve;
    let slot = if approve {
        Some(app.slots.clone().try_acquire_owned().map_err(|_| {
            Error(
                StatusCode::TOO_MANY_REQUESTS,
                "同时最多运行 3 个任务".into(),
            )
        })?)
    } else {
        None
    };
    // Once the transaction commits, finish even if a browser tab is closed.
    let reviewer = crate::auth::principal();
    let account_app = app.clone();
    tokio::spawn(async move {
        let _slot = slot;
        let default = app.provider.read().await.clone();
        let keys = app.tool_keys.clone().read_owned().await;
        let claimed = app.db(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let Some((raw,valid)) = tx.query_row(
                "SELECT r.data,coalesce(CASE WHEN r.source='api'
                   THEN json_extract(w.published,'$.release')=json_extract(r.data,'$.release')
                   ELSE w.version=r.version END,0)
                 FROM runs r LEFT JOIN workflows w ON w.id=r.workflow
                 WHERE r.id=? AND json_extract(r.data,'$.status')='waiting'",
                [id], |r| Ok((r.get::<_,String>(0)?, r.get::<_,bool>(1)?))
            ).optional()? else { return Ok(None) };
            let mut data:Value = serde_json::from_str(&raw)?;
            let release = data.as_object_mut().and_then(|d|d.remove("release")).and_then(|v| v.as_str().map(String::from));
            let binding=data.as_object_mut().and_then(|d|d.remove("notify_binding"));
            let mut run:Run = serde_json::from_value(data)?;
            let mut key = String::new();
            if approve {
                ensure!(valid, "工作流已修改、撤回或重新发布。请拒绝旧申请并重新提交");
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
            let notice=claim_notice(&mut run,binding.as_ref().and_then(Value::as_str))?;
            tx.execute("UPDATE runs SET data=?,reviewer=? WHERE id=?",params![stored(&run,&release),reviewer,id])?;
            tx.commit()?;
            Ok(Some((run,release,notice,key)))
        }).await?;
        let Some((mut run,release,notice,key)) = claimed else {
            return Err(Error(StatusCode::CONFLICT,"这条申请已处理或不存在，请刷新列表".into()))
        };
        if approve {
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
            let raw = stored(&run,&release);
            app.db(move |db| {
                ensure!(db.execute("UPDATE runs SET data=? WHERE id=? AND json_extract(data,'$.status')='processing'", params![raw,id])? == 1,
                        "结果保存失败，请核实外部系统，勿重复提交");
                Ok(())
            }).await?;
        }
        Ok(())
    }).await.context("审批任务中断，请核实外部系统，勿重复提交")??;
    // The caller's task-local identity is available on this task.
    crate::history::record(State(account_app), Path(id)).await
}
