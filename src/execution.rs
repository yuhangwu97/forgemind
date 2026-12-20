//! Draft and published invocations share execution and receipt persistence.
use crate::{
    App, Error, Flow, Provider, Reply, approvals, auth, conflict, conversation, missing, runtime,
};
use anyhow::{Context, anyhow};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::post,
};
use rusqlite::{OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};

pub fn routes() -> Router<App> {
    Router::new()
        .route("/api/runs/{id}/recovery", post(approvals::resolve))
        .route("/api/flows/{id}/run", post(draft))
        .route("/api/published/{id}/run", post(live))
}

#[derive(Deserialize)]
struct Question {
    conversation_id: Option<String>,
    revision_of: Option<i64>,
    previous_run: Option<i64>,
    expected_provider: Option<Provider>,
    question: String,
    version: Option<i64>,
}
async fn draft(State(app): State<App>, Path(id): Path<i64>, Json(q): Json<Question>) -> Reply {
    execute(app, id, q, false).await
}
async fn live(State(app): State<App>, Path(id): Path<i64>, Json(q): Json<Question>) -> Reply {
    execute(app, id, q, true).await
}
// Different notes, users or app copies can refer to the same source document.
// Compare the prepared business write under the same lock as the run insert.
// The target service remains authoritative for completed business records.
fn guard_source(db: &rusqlite::Connection, workflow: i64, raw: &str) -> anyhow::Result<()> {
    let scenario = db
        .query_row(
            "SELECT scenario FROM scenario_apps WHERE workflow=?",
            [workflow],
            |r| r.get::<_, String>(0),
        )
        .optional()?;
    let field = match scenario.as_deref() {
        Some("service") => "$.order_id",
        Some("expense") => "$.invoice_id",
        Some("onboarding") => "$.offer_id",
        _ => return Ok(()),
    };
    let duplicate: bool = db.query_row(&format!(
        "SELECT EXISTS(SELECT 1 FROM runs
         WHERE source='api' AND json_extract(data,'$.approval.tool.id')=json_extract(?1,'$.approval.tool.id')
         AND (json_extract(data,'$.status')='processing'
              OR (json_extract(data,'$.status')='waiting' AND {})
              OR json_extract(data,'$.delivery.status') IN ('pending','running','check','confirm','overdue')
              OR (json_extract(data,'$.approval.external_reference') IS NULL AND
                (json_extract(data,'$.approval.write_receipt.http_status')=202 OR
                 (json_extract(data,'$.status')='failed' AND json_type(data,'$.approval.write_receipt')='object'))))
         AND json_extract(CASE WHEN json_valid(json_extract(data,'$.approval.text'))
                          THEN json_extract(data,'$.approval.text') END,?2)
             = json_extract(CASE WHEN json_valid(json_extract(?1,'$.approval.text'))
                           THEN json_extract(?1,'$.approval.text') END,?2))",
        approvals::CURRENT),params![raw,field],|r|r.get(0))?;
    anyhow::ensure!(
        !duplicate,
        "该原单已有申请正在办理或等待核对。请先查看「我的申请」或联系主管核对原单。"
    );
    Ok(())
}

async fn execute(app: App, id: i64, q: Question, live: bool) -> Reply {
    let _slot = app.slots.try_acquire().map_err(|_| {
        Error(
            StatusCode::TOO_MANY_REQUESTS,
            "同时最多运行 3 个任务".into(),
        )
    })?;
    let question = q.question.trim().to_owned();
    if question.is_empty() || question.chars().count() > 4000 {
        return Err(anyhow!("问题应为 1 到 4000 字").into());
    }
    let default = app.provider.read().await.clone();
    let keys = app.tool_keys.clone().read_owned().await;
    let viewer = auth::current();
    let reader = viewer.clone();
    let original_input = question.clone();
    let (version, flow, expected, release, selected) = app
        .db(move |db| {
            let tx = db.transaction()?;
            if live && !crate::directory::can_use(&tx, id, &reader)? {
                return Ok(None);
            }
            let sql = if live {
                "SELECT json_extract(published,'$.version'),json_extract(published,'$.flow'),
                    json_extract(published,'$.provider'),json_extract(published,'$.release'),
                    json_extract(published,'$.provider_route')
               FROM workflows WHERE id=? AND published IS NOT NULL"
            } else {
                "SELECT version,flow,NULL,NULL,provider_route FROM workflows WHERE id=?"
            };
            let Some((version, raw, expected, release, route)) = tx
                .query_row(sql, [id], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, Option<String>>(2)?,
                        r.get::<_, Option<String>>(3)?,
                        r.get::<_, Option<i64>>(4)?,
                    ))
                })
                .optional()?
            else {
                return Ok(None);
            };
            if live {
                crate::directory::check_source(
                    &tx,
                    id,
                    &reader,
                    q.previous_run,
                    q.revision_of,
                    &original_input,
                )?;
            }
            let flow: Flow = serde_json::from_str(&raw).context("工作流读取失败")?;
            flow.validate()?;
            if flow.form.is_some() {
                // Reject an invalid submission before opening a conversation or
                // persisting any run. The runtime also enforces this for jobs.
                crate::forms::project(&tx, &flow, &original_input)?;
            }
            let selected =
                crate::providers::resolve(&tx, route, default, &keys, flow.uses_model())?;
            Ok(Some((version, flow, expected, release, selected)))
        })
        .await?
        .ok_or_else(missing)?;
    let provider = selected.provider.clone();
    if !live && flow.uses_model() && q.expected_provider.is_some_and(|p| p != provider) {
        return Err(conflict());
    }
    if q.version.is_some_and(|v| v != version) {
        return Err(conflict());
    }
    if let Some(snapshot) = expected
        && flow.uses_model()
        && json!(provider)
            != serde_json::from_str::<Value>(&snapshot).context("模型快照读取失败")?
    {
        return Err(Error(
            StatusCode::CONFLICT,
            "模型配置已更改，请核对后重新发布".into(),
        ));
    }
    let source = if live { "api" } else { "studio" };
    let owner = auth::principal();
    let turn = conversation::begin(
        &app,
        q.conversation_id,
        id,
        version,
        source,
        release.as_deref(),
        &provider,
    )
    .await?;
    let mut run = runtime::run_with_history(
        &app,
        flow,
        question,
        provider,
        &selected.key,
        turn.history(),
    )
    .await;
    selected.record(&mut run);
    let market_request = !live && version == 1 && run.status == "waiting";
    let (rid, run) = app
        .db(move |db| {
            let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            if live {
                anyhow::ensure!(crate::directory::can_use(&tx, id, &viewer)?, "此应用已不可用");
                anyhow::ensure!(tx.query_row("SELECT EXISTS(SELECT 1 FROM workflows WHERE id=? AND json_extract(published,'$.release')=?)",
                    params![id,release],|r|r.get::<_,bool>(0))?,"应用已重新发布，请刷新后办理");
            }
            if let Some(original) = q.revision_of {
                anyhow::ensure!(live && q.previous_run.is_none() && run.status == "waiting",
                    "修改后的申请须重新进入审批流程");
                let matches: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM runs r JOIN workflows w ON w.id=r.workflow
                     WHERE r.id=? AND r.owner=? AND r.workflow=? AND r.source='api'
                     AND json_extract(r.data,'$.release')=?
                     AND json_extract(w.published,'$.release')=json_extract(r.data,'$.release')
                     AND json_extract(r.data,'$.status')='rejected'
                     AND json_extract(r.data,'$.approval.return_note') IS NOT NULL
                     AND json_extract(r.data,'$.approval.revision_id') IS NULL)",
                    params![original, owner, id, release],|row| row.get(0))?;
                anyhow::ensure!(matches, "原申请不在待修改状态，请查看最新进度");
                run.approval.as_mut().context("缺少审批请求")?.review.revision_of = Some(original);
            }
            let mut staged = false;
            if let Some(a) = &mut run.approval {
                let review = a.review.bind(&tx, &owner);
                if live {
                    // A published applicant should not receive internal account names.
                    review.context("审批人员配置不可用，请联系管理员。申请人不能参与本次审批")?;
                    staged = !a.review.stages.is_empty() || q.revision_of.is_some();
                } else {
                    review?;
                }
            }
            let raw = approvals::stored(&run, &release);
            if staged {
                // A second tab or a lost response must not create another
                // pending approval for this exact submission.
                let pending: Option<i64> = tx.query_row(
                    "SELECT id FROM runs WHERE workflow=? AND owner=? AND source='api'
                     AND json_extract(data,'$.release')=?
                     AND json_extract(data,'$.status') IN ('waiting','processing')
                     AND json_extract(data,'$.question')=json_extract(?,'$.question')
                     ORDER BY id DESC LIMIT 1",
                    params![id, owner, release, raw], |row| row.get(0),
                ).optional()?;
                if let Some(existing) = pending {
                    anyhow::bail!("相同申请 #{existing} 正在处理，请在「我的申请」查看原单");
                }
            }
            if live && run.status == "waiting" && run.approval.is_some() {
                guard_source(&tx, id, &raw)?;
            }
            if market_request {
                // Two tabs submitting the same internal form must not open two approvals.
                let duplicate = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM installed_templates t JOIN runs r ON t.workflow=r.workflow
                     WHERE r.workflow=? AND r.version=? AND r.owner=? AND r.source='studio'
                     AND json_extract(r.data,'$.status')='waiting'
                     AND json_extract(r.data,'$.question')=json_extract(?,'$.question'))",
                    params![id,version,owner,raw],|r|r.get::<_,bool>(0)
                )?;
                anyhow::ensure!(!duplicate, "相同申请已在审批中心，请核对原单。");
            }
            tx.execute(
                "INSERT INTO runs(workflow,version,source,data,owner) VALUES(?,?,?,?,?)",
                params![id, version, source, raw, owner],
            )?;
            let rid = tx.last_insert_rowid();
            if live && let Some(view) = &run.flow.workspace {
                crate::applications::capture(&tx, view, rid, &owner)?;
            }
            if let Some(original) = q.revision_of {
                tx.execute("UPDATE runs SET data=json_set(data,'$.approval.revision_id',?) WHERE id=?",
                    params![rid, original])?;
                crate::directory::carry_link(&tx, original, id, rid, &viewer)?;
            }
            if let Some(previous) = q.previous_run {
                anyhow::ensure!(live && q.revision_of.is_none(), "只能从已完成的申请继续办理");
                crate::directory::link_run(&tx, previous, id, rid, &viewer)?;
            }
            turn.finish(&tx, rid)?;
            tx.commit()?;
            Ok((rid, run))
        })
        .await?;
    let mut result = json!(run);
    result["id"] = json!(rid);
    result["version"] = json!(version);
    if live && let Some(error) = run.error {
        return Err(Error(StatusCode::BAD_GATEWAY, error));
    }
    if live && (run.approval.is_some() || auth::current().role == "runner") {
        return Ok(Json(approvals::receipt(&result)));
    }
    if let Some(a) = &run.approval {
        let user = auth::current();
        if user.team {
            result["owner"] = json!(user.name);
        }
        a.review.decorate(&mut result, &user, None, true, false);
        result["source"] = json!(source);
        result["workflow"] = json!(id);
    }
    Ok(Json(result))
}
