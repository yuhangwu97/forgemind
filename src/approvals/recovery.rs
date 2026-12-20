//! Recovery never invokes a system. A reconciliation closes the incident
//! with a human reference or reopens the original approval checkpoint.
use super::{authorize, check_bindings, check_reviewers, load, stages, stored};
use crate::{App, Error, Reply, auth, history, tools};
use anyhow::{Context, ensure};
use axum::{
    Json,
    extract::{Path, State},
    http::StatusCode,
};
use rusqlite::{TransactionBehavior, params};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Action {
    Reopen,
    Record,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Resolution {
    action: Action,
    attempt: u32,
    note: String,
    reference: Option<String>,
    #[serde(default)]
    confirmed_not_written: bool,
    credential: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub(crate) struct Reconciliation {
    action: Action,
    attempt: u32,
    note: String,
    reference: Option<String>,
    reviewer: String,
    decided_at: i64,
    error: Option<String>,
    write_receipt: Option<tools::WriteReceipt>,
}

pub(crate) async fn resolve(
    State(app): State<App>,
    Path(id): Path<i64>,
    Json(input): Json<Resolution>,
) -> Reply {
    authorize(input.credential.as_deref())?;
    let user = auth::current();
    let note = input.note.trim().to_owned();
    let reference = input.reference.as_deref().unwrap_or_default().trim();
    let reopen = input.action == Action::Reopen;
    if !(1..=2000).contains(&note.chars().count()) {
        return Err(Error(
            StatusCode::BAD_REQUEST,
            "请填写 1 到 2000 字的核对依据".into(),
        ));
    }
    if reopen {
        if !input.confirmed_not_written || !reference.is_empty() {
            return Err(Error(
                StatusCode::BAD_REQUEST,
                "只有核实原系统未写入且没有在途请求后，才能重新审批".into(),
            ));
        }
    } else if input.confirmed_not_written
        || !(1..=64).contains(&reference.chars().count())
        || reference.chars().any(char::is_control)
    {
        return Err(Error(
            StatusCode::BAD_REQUEST,
            "请填写 1 到 64 字的原系统单号".into(),
        ));
    }
    let reference = (!reopen).then(|| reference.to_owned());
    app.db(move |db| {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let conflict = || Error(StatusCode::CONFLICT, "此申请不再待核对，请刷新并查看原单".into());
        let Some(mut record) = load(&tx, id)? else { return Ok(Err(conflict())) };
        let run = &mut record.run;
        let Some(a) = &mut run.approval else { return Ok(Err(conflict())) };
        let Some(receipt) = &a.write_receipt else { return Ok(Err(conflict())) };
        if a.decision != Some(true) || input.attempt != a.review.attempt || a.review.external_reference.is_some() {
            return Ok(Err(conflict()));
        }
        if !a.review.can_recover(&user, &record.owner, record.reviewer.as_deref(), &run.status, receipt.http_status)
           || user.team && !stages::active(&tx, &user.name)? {
            return Ok(Err(Error(StatusCode::FORBIDDEN, "仅末级审批人或管理员可核对，申请人不能参与".into())));
        }
        if reopen {
            if !a.review.can_reopen(record.valid, receipt.http_status) {
                return Ok(Err(Error(StatusCode::CONFLICT, "接口已受理、流程版本已变更或已重开三次，不能重复写入".into())));
            }
            // A conversation may have advanced since this request failed.
            // Reopening an earlier turn would bypass its pending-turn guard.
            let busy: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM conversation_turns t JOIN conversations c
                 ON c.id=t.conversation WHERE t.run_id=?1 AND (c.reservation IS NOT NULL OR EXISTS(
                 SELECT 1 FROM conversation_turns later WHERE later.conversation=c.id AND later.run_id>?1)))",
                [id], |r|r.get(0)
            )?;
            ensure!(!busy, "该会话已有其他请求，不能重开早先的审批");
            check_bindings(&tx, &run.flow)?;
            check_reviewers(&tx, &a.review.stages, Some(&record.owner))?;
            ensure!(a.tool.as_ref().and_then(|tool| tools::WriteReceipt::pending(tool, id)).is_some(),
                "此写入没有可复用的请求幂等键");
        }
        a.recoveries.push(Reconciliation {
            action: input.action, attempt: input.attempt, note, reference: reference.clone(),
            reviewer: user.name, decided_at: stages::now()?, error: run.error.clone(),
            write_receipt: if reopen { a.write_receipt.take() } else { None },
        });
        if reopen {
            a.review.preserve_legacy(
                record.reviewer.as_deref().context("缺少原审批人")?,
                &a.note, a.decided_at.context("缺少原审批时间")?
            );
            run.reopen()?;
            record.reviewer = None;
        } else {
            // Preserve both the machine status and original receipt, including
            // partial success, instead of fabricating an API response.
            a.review.external_reference = reference;
        }
        tx.execute("UPDATE runs SET data=?, reviewer=? WHERE id=?",
            params![stored(run, &record.release), record.reviewer, id])?;
        tx.commit()?;
        Ok(Ok(()))
    }).await??;
    history::record(State(app), Path(id)).await
}
