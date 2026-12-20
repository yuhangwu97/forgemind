//! An administrator can reconcile one stopped destination at a time. Neither
//! action sends the main request again or alters an earlier successful step.
use super::{
    journal::{Job, Snapshot, Status},
    *,
};
use crate::{Error, approvals, auth};
use axum::http::StatusCode;
use rusqlite::TransactionBehavior;

pub(super) fn can_manage(viewer: &auth::Identity, owner: &str) -> bool {
    viewer.role == "admin" && (!viewer.team || viewer.name != owner)
}

fn item(
    job: &Job,
    workflow: i64,
    version: i64,
    owner: &str,
    viewer: &auth::Identity,
    current: bool,
) -> Value {
    let mut row = json!(job);
    row["workflow"] = json!(workflow);
    row["version"] = json!(version);
    let time = super::journal::now();
    let manage = can_manage(viewer, owner);
    row["status"] = super::journal::displayed(&row, time);
    row["current"] = json!(current);
    for (i, step) in job.steps.iter().enumerate() {
        if step.status == Status::Confirm
            && step
                .due_at
                .is_some_and(|due| due > time && due <= time + 86400)
        {
            row["steps"][i]["due_soon"] = json!(true);
            row["due_soon"] = json!(true);
        }
    }
    let mut resolve = false;
    let mut lookup = false;
    for index in job.group() {
        let step = &job.steps[index];
        let view = &mut row["steps"][index];
        view["status"] = super::journal::displayed(view, time);
        let can = manage && matches!(step.status, Status::Check | Status::Confirm);
        let search = can && job.sandbox && step.status == Status::Check;
        view["can_resolve"] = json!(can);
        view["can_lookup"] = json!(search);
        view["can_ticket"] =
            json!(can && current && step.status == Status::Confirm && !step.overdue(time));
        if !can {
            view["ticket_until"] = Value::Null;
        }
        if !current && step.status == Status::Check {
            view["can_retry"] = json!(false);
        }
        resolve |= can;
        lookup |= search;
    }
    row["can_resolve"] = json!(resolve);
    row["can_lookup"] = json!(lookup);
    row
}

#[derive(Default, Deserialize)]
#[serde(default)]
pub(super) struct Filter {
    workflow: Option<i64>,
    q: String,
    status: String,
    offset: u32,
}

pub(super) async fn list(
    State(app): State<App>,
    axum::extract::Query(filter): axum::extract::Query<Filter>,
) -> Reply {
    let viewer = auth::current();
    let scope = crate::history::run_owner(viewer.clone())?;
    let keys = app.tool_keys.clone().read_owned().await;
    let (items, total, checks, due_soon) = app
        .db(move |db| {
            ensure!(filter.q.chars().count() <= 128, "查询内容最多 128 字");
            ensure!(matches!(filter.status.as_str(), ""|"all"|"active"|"soon"|"scheduled"|"check"|"done"|"confirm"|"overdue"), "请选择正确的执行状态");
            let tx = db.transaction()?;
            // A parallel sibling may already be overdue or awaiting review.
            // Check each remaining deadline, not just the group's earliest.
            let soon = "json_extract(data,'$.delivery.due_at')<=unixepoch()+86400 AND EXISTS(
                    SELECT 1 FROM json_each(data,'$.delivery.steps') t
                    WHERE json_extract(t.value,'$.status')='confirm'
                      AND json_extract(t.value,'$.due_at') BETWEEN unixepoch()+1 AND unixepoch()+86400)";
            let mut stmt = tx.prepare(&format!(
                "SELECT json_extract(data,'$.delivery'),workflow,version,owner,{},
              count(*) OVER (), count(*) FILTER (WHERE ({STATUS_SQL})='check') OVER (),
              count(*) FILTER (WHERE {soon}) OVER ()
             FROM runs WHERE json_type(data,'$.delivery')='object' AND (?1 IS NULL OR owner=?1)
               AND (?2 IS NULL OR workflow=?2)
               AND (?3 IN ('','all') OR ({STATUS_SQL})=?3 OR
                    (?3='active' AND ({STATUS_SQL}) IN ('pending','running')) OR
                    (?3='soon' AND {soon}) OR
                    (?3='scheduled' AND json_extract(data,'$.delivery.wake_at') IS NOT NULL))
               AND (?4='' OR instr(lower('#'||id||' '||json_extract(data,'$.delivery.name')||' '||
                    json_extract(data,'$.delivery.source_id')||' '||json_extract(data,'$.delivery.record_id')),?4)>0 OR
                    EXISTS(SELECT 1 FROM json_each(data,'$.delivery.steps') s WHERE
                      instr(lower(json_extract(s.value,'$.name')||' '||json_extract(s.value,'$.key')||' '||
                         coalesce(json_extract(s.value,'$.reference'),'')),?4)>0))
             ORDER BY CASE ({STATUS_SQL})
                WHEN 'check' THEN 0 WHEN 'overdue' THEN 1 WHEN 'confirm' THEN 2 WHEN 'done' THEN 4 ELSE 3 END,
                CASE WHEN ?3='scheduled' THEN json_extract(data,'$.delivery.wake_at')
                     ELSE json_extract(data,'$.delivery.due_at') END ASC NULLS LAST,
                json_extract(data,'$.delivery.updated_at') DESC, id DESC LIMIT 100 OFFSET ?5",
                approvals::CURRENT
            ))?;
            let mut rows = stmt.query(rusqlite::params![scope, filter.workflow, filter.status,
                filter.q.trim().to_ascii_lowercase(), filter.offset])?;
            let (mut total, mut checks, mut due_soon) = (0i64, 0i64,0i64);
            let mut items = vec![];
            while let Some(r) = rows.next()? {
                total = r.get(5)?;
                checks = r.get(6)?;
                due_soon=r.get(7)?;
                let job: Job = serde_json::from_str(&r.get::<_, String>(0)?)?;
                let mut current = r.get::<_, bool>(4)?;
                if current
                    && job.status != Status::Done
                    && let Some(record) = Snapshot::load(&tx, job.run)?
                {
                    current = record.verified(&tx, &keys).is_ok();
                }
                items.push(item(
                    &job,
                    r.get(1)?,
                    r.get(2)?,
                    &r.get::<_, String>(3)?,
                    &viewer,
                    current,
                ));
            }
            Ok((items, total, checks,due_soon))
        })
        .await?;
    Ok(Json(
        json!({"items":items,"total":total,"checks":checks,"due_soon":due_soon,"approver_protected":approvals::protected()}),
    ))
}

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
enum Action {
    Retry,
    Record,
    Complete,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Resolution {
    index: usize,
    attempt: u32,
    action: Action,
    note: String,
    reference: Option<String>,
    #[serde(default)]
    confirmed_not_written: bool,
    credential: Option<String>,
}

fn reconcile(
    db: &mut Connection,
    id: i64,
    input: Resolution,
    viewer: &auth::Identity,
    keys: &Keyring,
) -> Result<Result<bool, Error>> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let stale = || {
        Error(
            StatusCode::CONFLICT,
            "此步骤已变化或不再待核对，请刷新原单。".into(),
        )
    };
    let Some(mut snapshot) = Snapshot::load(&tx, id)? else {
        return Ok(Err(stale()));
    };
    if !can_manage(viewer, &snapshot.owner) {
        return Ok(Err(Error(
            StatusCode::FORBIDDEN,
            "请由非申请人的管理员核对原单。".into(),
        )));
    }
    let job = &mut snapshot.job;
    if !job.group().contains(&input.index) {
        return Ok(Err(stale()));
    }
    let step = &mut job.steps[input.index];
    let expected = if input.action == Action::Complete {
        Status::Confirm
    } else {
        Status::Check
    };
    if step.status != expected || input.attempt != step.attempt {
        return Ok(Err(stale()));
    }
    let note = input.note.trim();
    let reference = input.reference.as_deref().unwrap_or_default().trim();
    ensure!(
        (1..=400).contains(&note.chars().count()),
        "请用 1 至 400 字说明如何核对原系统"
    );
    ensure!(
        !keys.contains_secret(note) && !keys.contains_secret(reference),
        "核对依据与单号不能包含连接凭据"
    );
    let retry = input.action == Action::Retry;
    let time = super::journal::now();
    if input.action == Action::Complete {
        ensure!(
            !input.confirmed_not_written && step.reference.as_deref() == Some(reference),
            "当前回执不匹配，请核对实际任务和办结依据"
        );
        super::tickets::remove(&tx, id, input.index)?;
    } else if retry {
        ensure!(
            snapshot.current
                && step.can_retry
                && step.attempt < 4
                && step
                    .http_status
                    .is_none_or(|code| !(200..300).contains(&code)),
            "应用版本已变、目标已受理或重试次数已达上限，请核对实际单号"
        );
        ensure!(
            input.confirmed_not_written && reference.is_empty(),
            "请确认目标系统未写入且没有仍在处理的请求，才能按原请求号重发"
        );
        super::verify(&tx, &snapshot.run, keys)?;
    } else {
        ensure!(
            !input.confirmed_not_written && id_text(&json!(reference)).is_some(),
            "请填写 1 至 128 字的实际单号"
        );
    }
    step.history.push(
        json!({"action":input.action,"note":note,"actor":viewer.name,
        "reference":reference,"attempt":step.attempt,"http_status":step.http_status,
        "reason":step.reason,"sent_at":step.sent_at,"time":time,"overdue":step.overdue(time)}),
    );
    if retry {
        step.attempt += 1;
        step.sent_at = None;
        step.status = Status::Pending;
        step.reason = None;
        step.http_status = None;
        step.can_retry = false;
    } else if input.action == Action::Complete {
        step.done(time);
    } else {
        step.received(reference.to_owned());
    }
    job.persist(&tx)?;
    tx.commit()?;
    Ok(Ok(job.runnable()))
}

pub(super) async fn resolve(
    State(app): State<App>,
    Path(id): Path<i64>,
    Json(input): Json<Resolution>,
) -> Reply {
    let viewer = auth::current();
    if viewer.role != "admin" {
        return Err(Error(StatusCode::FORBIDDEN, "请由管理员核对原单".into()));
    }
    approvals::authorize(input.credential.as_deref())?;
    let permit = app.slots.clone().try_acquire_owned().map_err(|_| {
        Error(
            StatusCode::TOO_MANY_REQUESTS,
            "当前正在办理其他业务，请稍后核对。".into(),
        )
    })?;
    tokio::spawn(async move {
        let _permit = permit;
        let actor = viewer.clone();
        let keys = app.tool_keys.clone().read_owned().await;
        let proceed = app
            .db(move |db| reconcile(db, id, input, &actor, &keys))
            .await??;
        if proceed {
            super::execute(&app, id).await?;
        }
        let keys = app.tool_keys.clone().read_owned().await;
        let latest = app
            .db(move |db| {
                let tx = db.transaction()?;
                let entry = Snapshot::load(&tx, id)?.context("未找到执行记录")?;
                Ok(item(
                    &entry.job,
                    entry.workflow,
                    entry.version,
                    &entry.owner,
                    &viewer,
                    entry.verified(&tx, &keys).is_ok(),
                ))
            })
            .await?;
        Ok(Json(latest))
    })
    .await
    .context("核对任务中断，请先查原单，勿重复提交")?
}

#[derive(Deserialize)]
pub(super) struct Search {
    index: Option<usize>,
}

// Only the bundled queue publishes this read-by-record contract. Never build
// a URL from operator input, or assume an enterprise POST has a sibling GET.
pub(super) async fn lookup(
    State(app): State<App>,
    Path(id): Path<i64>,
    axum::extract::Query(search): axum::extract::Query<Search>,
) -> Reply {
    let viewer = auth::current();
    if viewer.role != "admin" || app.departments.is_none() {
        return Err(crate::missing());
    }
    let keys = app.tool_keys.clone().read_owned().await;
    let (index, attempt, url, token) = app
        .db(move |db| {
            let tx = db.transaction()?;
            let entry = Snapshot::load(&tx, id)?.context("找不到待核对的记录")?;
            let job = &entry.job;
            ensure!(
                job.sandbox && job.status == Status::Check && can_manage(&viewer, &entry.owner),
                "仅可核对有权限的演练记录"
            );
            let index = search
                .index
                .or_else(|| job.group().find(|&i| job.steps[i].status == Status::Check))
                .context("此申请已处理")?;
            ensure!(
                job.group().contains(&index) && job.steps[index].status == Status::Check,
                "此步骤不再待核对"
            );
            let step = &job.steps[index];
            let (origin, route): (String, String) = tx.query_row(
                "SELECT origin,route FROM department_destinations WHERE tool=?",
                [&step.task.tool_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            let endpoint = tools::endpoint(&origin)?;
            let record = &job.record_id;
            ensure!(
                endpoint.scheme() == "http"
                    && endpoint.host_str() == Some("127.0.0.1")
                    && endpoint.port().is_some_and(|port| port >= 1024)
                    && endpoint.origin().ascii_serialization() == origin
                    && route.bytes().all(|c| c.is_ascii_lowercase())
                    && !route.is_empty()
                    && step.url == format!("{origin}/assignments/{route}")
                    && tools::lookup(&tx, &step.task.tool_id)?.url == step.url
                    && record.len() == 14
                    && matches!(record.as_bytes()[0], b'C' | b'T' | b'N')
                    && record.as_bytes()[1] == b'-'
                    && record.as_bytes()[2..].iter().all(u8::is_ascii_hexdigit),
                "请核对演练服务、操作和业务单号"
            );
            let token = keys
                .get(&step.task.tool_id)
                .context("请恢复演练服务授权后再查原单")?;
            ensure!(
                token.len() == 64 && token.bytes().all(|b| b.is_ascii_hexdigit()),
                "演练连接授权已变化"
            );
            Ok((
                index,
                step.attempt,
                format!("{}/{record}", step.url),
                token.clone(),
            ))
        })
        .await?;
    let lookup = async {
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .timeout(std::time::Duration::from_secs(5))
            .build()?;
        let mut response = client.get(url).bearer_auth(&token).send().await?;
        if response.status().as_u16() == 404 {
            return Ok::<_, anyhow::Error>(None);
        }
        ensure!(response.status().as_u16() == 200, "演练服务未返回结果");
        let mut bytes = vec![];
        while let Some(chunk) = response.chunk().await? {
            ensure!(bytes.len() + chunk.len() <= 4096, "响应过长");
            bytes.extend_from_slice(&chunk);
        }
        let data: Value = serde_json::from_slice(&bytes)?;
        let reference = id_text(&data["id"]).context("未查到有效单号")?;
        ensure!(!reference.contains(&token), "回执格式异常");
        Ok(Some(reference.to_owned()))
    }
    .await
    .context("无法核实演练任务，请稍后再查，勿重复提交")?;
    Ok(Json(
        json!({"index":index,"attempt":attempt,"found":lookup.is_some(),"reference":lookup}),
    ))
}
