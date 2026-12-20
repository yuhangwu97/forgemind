//! An administrator can reconcile one stopped destination at a time. Neither
//! action sends the main request again or alters an earlier successful step.
use super::{
    journal::{Job, Snapshot, Status},
    *,
};
use crate::{Error, approvals, auth};
use axum::http::StatusCode;
use rusqlite::TransactionBehavior;

fn can_manage(viewer: &auth::Identity, owner: &str) -> bool {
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
    row["can_resolve"] = json!(job.status == Status::Check && can_manage(viewer, owner));
    row["can_lookup"] = json!(job.sandbox && row["can_resolve"] == true);
    row["current"] = json!(current);
    if !current
        && job.status == Status::Check
        && let Some(index) = job.active()
    {
        row["steps"][index]["can_retry"] = json!(false);
        row["steps"][index]["reason"] = json!(format!(
            "{} 当前版本、权限或连接已变化，不能按原审批再次发送。",
            job.steps[index].reason.as_deref().unwrap_or_default()
        ));
    }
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
    let (items, total, checks) = app
        .db(move |db| {
            ensure!(filter.q.chars().count() <= 128, "查询内容最多 128 字");
            ensure!(matches!(filter.status.as_str(), ""|"all"|"active"|"check"|"done"), "请选择正确的执行状态");
            let tx = db.transaction()?;
            let mut stmt = tx.prepare(&format!(
                "SELECT json_extract(data,'$.delivery'),workflow,version,owner,{},
              count(*) OVER (), count(*) FILTER (WHERE json_extract(data,'$.delivery.status')='check') OVER ()
             FROM runs WHERE json_type(data,'$.delivery')='object' AND (?1 IS NULL OR owner=?1)
               AND (?2 IS NULL OR workflow=?2)
               AND (?3 IN ('','all') OR json_extract(data,'$.delivery.status')=?3 OR
                    (?3='active' AND json_extract(data,'$.delivery.status') IN ('pending','running')))
               AND (?4='' OR instr(lower('#'||id||' '||json_extract(data,'$.delivery.name')||' '||
                    json_extract(data,'$.delivery.source_id')||' '||json_extract(data,'$.delivery.record_id')),?4)>0 OR
                    EXISTS(SELECT 1 FROM json_each(data,'$.delivery.steps') s WHERE
                      instr(lower(json_extract(s.value,'$.name')||' '||json_extract(s.value,'$.key')||' '||
                         coalesce(json_extract(s.value,'$.reference'),'')),?4)>0))
             ORDER BY CASE json_extract(data,'$.delivery.status')
                WHEN 'check' THEN 0 WHEN 'done' THEN 2 ELSE 1 END,
                json_extract(data,'$.delivery.updated_at') DESC, id DESC LIMIT 100 OFFSET ?5",
                approvals::CURRENT
            ))?;
            let mut rows = stmt.query(rusqlite::params![scope, filter.workflow, filter.status,
                filter.q.trim().to_ascii_lowercase(), filter.offset])?;
            let (mut total, mut checks) = (0i64, 0i64);
            let mut items = vec![];
            while let Some(r) = rows.next()? {
                total = r.get(5)?;
                checks = r.get(6)?;
                let job: Job = serde_json::from_str(&r.get::<_, String>(0)?)?;
                let mut current = r.get::<_, bool>(4)?;
                if current
                    && job.status == Status::Check
                    && let Some(record) = Snapshot::load(&tx, job.run)?
                {
                    current = record.current && super::verify(&tx, &record.run, &keys).is_ok();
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
            Ok((items, total, checks))
        })
        .await?;
    Ok(Json(
        json!({"items":items,"total":total,"checks":checks,"approver_protected":approvals::protected()}),
    ))
}

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
enum Action {
    Retry,
    Record,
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
    if job.active() != Some(input.index) || job.status != Status::Check {
        return Ok(Err(stale()));
    }
    let step = &mut job.steps[input.index];
    if step.status != Status::Check || input.attempt != step.attempt {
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
    if retry {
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
        "reference":input.reference,"attempt":step.attempt,"http_status":step.http_status,
        "reason":step.reason,"time":super::journal::now()}),
    );
    if retry {
        step.attempt += 1;
        step.status = Status::Pending;
        step.reason = None;
        step.http_status = None;
        step.can_retry = false;
    } else {
        step.complete(reference.to_owned());
    }
    job.persist(&tx)?;
    tx.commit()?;
    Ok(Ok(job.status == Status::Pending))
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
                    entry.current,
                ))
            })
            .await?;
        Ok(Json(latest))
    })
    .await
    .context("核对任务中断，请先查原单，勿重复提交")?
}

// Only the bundled queue publishes this read-by-record contract. Never build
// a URL from operator input, or assume an enterprise POST has a sibling GET.
pub(super) async fn lookup(State(app): State<App>, Path(id): Path<i64>) -> Reply {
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
            let index = job.active().context("此申请已处理")?;
            let step = &job.steps[index];
            let (origin, route): (String, String) = tx.query_row(
                "SELECT origin,route FROM department_destinations WHERE tool=?",
                [&step.tool_id],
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
                    && tools::lookup(&tx, &step.tool_id)?.url == step.url
                    && record.len() == 14
                    && matches!(record.as_bytes()[0], b'C' | b'T' | b'N')
                    && record.as_bytes()[1] == b'-'
                    && record.as_bytes()[2..].iter().all(u8::is_ascii_hexdigit),
                "请核对演练服务、操作和业务单号"
            );
            let token = keys
                .get(&step.tool_id)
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
