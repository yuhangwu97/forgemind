//! Authenticated inbound events and durable schedule claims. A claim is
//! committed before calling any tool. Interrupted calls are never replayed.
use crate::{App, Error, Flow, Reply, approvals, conflict, missing, runtime};
use anyhow::{Context, Result, anyhow, ensure};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post, put},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use reqwest::{Client, Url, redirect::Policy};
use ring::hmac;
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    env,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

pub fn routes() -> Router<App> {
    Router::new()
        .route("/api/automations", get(list).post(create))
        .route("/api/automations/{id}", put(toggle).delete(remove))
        .route("/api/automations/{id}/rotate", post(rotate))
        .route(
            "/hooks/{id}",
            post(hook).layer(DefaultBodyLimit::max(32 * 1024)),
        )
}

pub fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS automations(
            id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,workflow INTEGER NOT NULL,
            version INTEGER NOT NULL,release TEXT NOT NULL,kind TEXT NOT NULL,
            enabled INTEGER NOT NULL DEFAULT 1,secret_hash BLOB,question TEXT NOT NULL,
            minutes INTEGER NOT NULL,next_at INTEGER,bot TEXT NOT NULL,
            failures_only INTEGER NOT NULL,include_result INTEGER NOT NULL
         );
         CREATE INDEX IF NOT EXISTS automation_timers ON automations(enabled,next_at);
         CREATE TABLE IF NOT EXISTS automation_events(
            id INTEGER PRIMARY KEY AUTOINCREMENT,trigger_id INTEGER NOT NULL,
            event_key BLOB NOT NULL,payload_hash BLOB NOT NULL,created INTEGER NOT NULL DEFAULT(unixepoch()),
            run_id INTEGER,error TEXT,delivery TEXT NOT NULL,delivery_error TEXT,
            UNIQUE(trigger_id,event_key)
         );
         CREATE INDEX IF NOT EXISTS automation_outbox ON automation_events(delivery,id);
         CREATE INDEX IF NOT EXISTS automation_recent ON automation_events(trigger_id,id);"
    )?;
    Ok(())
}

// Called only while holding the exclusive workspace lock. Do not disturb
// active calls when another local Studio process shares this workspace.
pub fn recover(db: &Connection) -> Result<()> {
    db.execute_batch(
        "UPDATE automation_events SET error='执行中断，结果未知。请核对外部系统。'
           WHERE run_id IS NULL AND error IS NULL;
         UPDATE automation_events SET delivery='failed',delivery_error='通知中断，送达状态未知。'
           WHERE delivery='sending';",
    )?;
    Ok(())
}

fn secret() -> Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|_| anyhow!("生成密钥失败"))?;
    Ok(STANDARD.encode(bytes))
}
fn hash(value: &str) -> Vec<u8> {
    Sha256::digest(value.as_bytes()).to_vec()
}
fn valid_question(text: &str) -> bool {
    !text.is_empty() && text.chars().count() <= 4000
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Definition {
    name: String,
    workflow: i64,
    release: String,
    kind: String,
    #[serde(default)]
    question: String,
    // Interval length in minutes or minute of the day in UTC+08:00.
    #[serde(default)]
    minutes: i64,
    #[serde(default)]
    bot: String,
    #[serde(default)]
    failures_only: bool,
    #[serde(default)]
    include_result: bool,
}
fn next(kind: &str, minutes: i64, now: i64) -> Result<Option<i64>> {
    match kind {
        "webhook" if minutes == 0 => Ok(None),
        "interval" if (1..=10080).contains(&minutes) => Ok(Some(now + minutes * 60)),
        "daily" if (0..1440).contains(&minutes) => {
            let adjusted = now + 8 * 3600;
            let at = now - adjusted.rem_euclid(86400) + minutes * 60;
            Ok(Some(if at <= now { at + 86400 } else { at }))
        }
        _ => Err(anyhow!(
            "间隔应为 1 至 10080 分钟，每日时间应为 00:00 至 23:59。"
        )),
    }
}
async fn create(State(app): State<App>, Json(mut def): Json<Definition>) -> Reply {
    def.name = def.name.trim().to_owned();
    def.question = def.question.trim().to_owned();
    if def.name.is_empty()
        || def.name.chars().count() > 64
        || def.name.chars().any(char::is_control)
    {
        return Err(anyhow!("名称应为 1 到 64 字。").into());
    }
    if def.kind == "webhook" {
        def.question.clear();
    } else if !valid_question(&def.question) {
        return Err(anyhow!("定时输入应为 1 到 4000 字。").into());
    }
    if !def.bot.is_empty() {
        robot_url(&def.bot)?;
    }
    let token = (def.kind == "webhook").then(secret).transpose()?;
    let digest = token.as_deref().map(hash);
    let id=app.db(move|db|{
        let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let now=tx.query_row("SELECT unixepoch()",[],|r|r.get(0))?;
        let at=next(&def.kind,def.minutes,now)?;
        let count=tx.execute(
            "INSERT INTO automations(name,workflow,version,release,kind,question,minutes,next_at,
                secret_hash,bot,failures_only,include_result)
             SELECT ?1,id,json_extract(published,'$.version'),?3,?4,?5,?6,?7,?8,?9,?10,?11
               FROM workflows WHERE id=?2 AND published IS NOT NULL AND json_extract(published,'$.handoff_only') IS NOT 1 AND json_extract(published,'$.release')=?3",
            params![def.name,def.workflow,def.release,def.kind,def.question,def.minutes,at,digest,def.bot,def.failures_only,def.include_result])?;
        ensure!(count==1,"发布版本已变化，请刷新并选择已发布的工作流。");
        let id=tx.last_insert_rowid();
        tx.commit()?;
        Ok(id)
    }).await?;
    Ok(Json(json!({"id":id,"secret":token})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Toggle {
    enabled: bool,
}
async fn toggle(State(app): State<App>, Path(id): Path<i64>, Json(input): Json<Toggle>) -> Reply {
    let changed=app.db(move|db|{
        let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let Some((kind,minutes,now))=tx.query_row(
            "SELECT kind,minutes,unixepoch() FROM automations a WHERE a.id=?1 AND enabled<>?2 AND
             (NOT ?2 OR EXISTS(SELECT 1 FROM workflows w WHERE w.id=a.workflow AND json_extract(w.published,'$.release')=a.release))",
            params![id,input.enabled],|r|Ok((r.get::<_,String>(0)?,r.get(1)?,r.get(2)?))).optional()? else {return Ok(false)};
        let at=next(&kind,minutes,now)?;
        tx.execute("UPDATE automations SET enabled=?,next_at=? WHERE id=?",params![input.enabled,at,id])?;
        tx.commit()?;
        Ok(true)
    }).await?;
    if !changed {
        return Err(conflict());
    }
    Ok(Json(json!({"enabled":input.enabled})))
}
async fn rotate(State(app): State<App>, Path(id): Path<i64>) -> Reply {
    let token = secret()?;
    let digest = hash(&token);
    let changed = app
        .db(move |db| {
            Ok(db.execute(
                "UPDATE automations SET secret_hash=? WHERE id=? AND kind='webhook'",
                params![digest, id],
            )?)
        })
        .await?;
    if changed == 0 {
        return Err(missing());
    }
    Ok(Json(json!({"id":id,"secret":token})))
}
async fn remove(State(app): State<App>, Path(id): Path<i64>) -> Reply {
    let changed = app
        .db(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let n = tx.execute("DELETE FROM automations WHERE id=?", [id])?;
            tx.execute("DELETE FROM automation_events WHERE trigger_id=?", [id])?;
            tx.commit()?;
            Ok(n)
        })
        .await?;
    if changed == 0 {
        return Err(missing());
    }
    Ok(Json(json!({"removed":true})))
}

async fn list(State(app): State<App>) -> Reply {
    let (triggers,events)=app.db(|db|{
        let tx=db.transaction()?;
        let mut triggers=vec![];
        let mut events=vec![];
        {
            let mut stmt=tx.prepare(
                "SELECT a.id,a.name,a.workflow,a.version,a.kind,a.enabled,a.question,a.minutes,a.next_at,
                 a.bot,a.failures_only,a.include_result,coalesce(json_extract(w.published,'$.release')=a.release,0)
                 FROM automations a LEFT JOIN workflows w ON w.id=a.workflow ORDER BY a.id DESC")?;
            let mut rows=stmt.query([])?;
            while let Some(r)=rows.next()? {
                triggers.push(json!({
                    "id":r.get::<_,i64>(0)?,"name":r.get::<_,String>(1)?,"workflow":r.get::<_,i64>(2)?,
                    "version":r.get::<_,i64>(3)?,"kind":r.get::<_,String>(4)?,"enabled":r.get::<_,bool>(5)?,
                    "question":r.get::<_,String>(6)?,"minutes":r.get::<_,i64>(7)?,"next_at":r.get::<_,Option<i64>>(8)?,
                    "bot":r.get::<_,String>(9)?,"failures_only":r.get::<_,bool>(10)?,
                    "include_result":r.get::<_,bool>(11)?,"current":r.get::<_,bool>(12)?
                }));
            }
        }
        {
            let mut stmt=tx.prepare(
                "SELECT e.id,e.trigger_id,e.created,e.run_id,e.error,e.delivery,e.delivery_error,
                  coalesce(json_extract(r.data,'$.status'),CASE WHEN e.error IS NOT NULL THEN 'failed'
                    WHEN e.run_id IS NULL THEN 'processing' ELSE 'removed' END)
                 FROM automation_events e LEFT JOIN runs r ON r.id=e.run_id ORDER BY e.id DESC LIMIT 100")?;
            let mut rows=stmt.query([])?;
            while let Some(r)=rows.next()? {
                events.push(json!({
                    "id":r.get::<_,i64>(0)?,"trigger_id":r.get::<_,i64>(1)?,"created":r.get::<_,i64>(2)?,
                    "run_id":r.get::<_,Option<i64>>(3)?,"error":r.get::<_,Option<String>>(4)?,
                    "delivery":r.get::<_,String>(5)?,"delivery_error":r.get::<_,Option<String>>(6)?,"status":r.get::<_,String>(7)?
                }));
            }
        }
        tx.commit()?;
        Ok((triggers,events))
    }).await?;
    let bots = BOT_NAMES.map(|name| json!({"name":name,"available":robot_url(name).is_ok()}));
    Ok(Json(
        json!({"automations":triggers,"events":events,"bots":bots}),
    ))
}

struct Job {
    id: i64,
    workflow: i64,
    release: String,
    version: i64,
    question: String,
}
fn claim(db: &Connection, id: i64, key: &str, question: String) -> Result<Job> {
    db.execute("INSERT INTO automation_events(trigger_id,event_key,payload_hash,delivery)
                SELECT id,?,?,CASE WHEN bot='' THEN 'off' ELSE 'pending' END FROM automations WHERE id=?",
               params![hash(key),hash(&question),id])?;
    let event = db.last_insert_rowid();
    Ok(db.query_row(
        "SELECT workflow,release,version FROM automations WHERE id=?",
        [id],
        |r| {
            Ok(Job {
                id: event,
                workflow: r.get(0)?,
                release: r.get(1)?,
                version: r.get(2)?,
                question,
            })
        },
    )?)
}

// The run and its receipt are persisted together. Approval processing uses the
// existing published-run path, including release and tool credential checks.
async fn execute(app: &App, job: &Job) -> Result<()> {
    let default = app.provider.read().await.clone();
    let keys = app.tool_keys.clone().read_owned().await;
    let (workflow, version, release, event) =
        (job.workflow, job.version, job.release.clone(), job.id);
    let (flow, selected) = app
        .db(move |db| {
            let tx = db.transaction()?;
            let raw:String=tx.query_row(
          "SELECT published FROM workflows WHERE id=? AND json_extract(published,'$.release')=?",
          params![workflow,release],|r|r.get(0)).optional()?.context("发布版本已失效。")?;
            let published: Value = serde_json::from_str(&raw)?;
            ensure!(
                published["handoff_only"] != 1,
                "此应用只能从已完成的申请继续办理"
            );
            let flow: Flow = serde_json::from_value(published["flow"].clone())?;
            flow.validate()?;
            let selected = crate::providers::resolve(
                &tx,
                published["provider_route"].as_i64(),
                default,
                &keys,
                flow.uses_model(),
            )?;
            ensure!(
                !flow.uses_model() || published["provider"] == json!(selected.provider),
                "模型配置已改变，请核对并重新发布。"
            );
            Ok((flow, selected))
        })
        .await?;
    let mut run = runtime::run(
        app,
        flow,
        job.question.clone(),
        selected.provider.clone(),
        &selected.key,
    )
    .await;
    selected.record(&mut run);
    let publication = Some(job.release.clone());
    app.db(move |db| {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        if let Some(a) = &mut run.approval {
            a.review.bind(&tx, "automation")?;
        }
        let raw = approvals::stored(&run, &publication);
        tx.execute(
            "INSERT INTO runs(workflow,version,source,data,owner) VALUES(?,?,'api',?,'automation')",
            params![workflow, version, raw],
        )?;
        tx.execute(
            "UPDATE automation_events SET run_id=? WHERE id=?",
            params![tx.last_insert_rowid(), event],
        )?;
        tx.commit()?;
        Ok(())
    })
    .await
}
async fn process(app: &App, job: Job) -> Result<()> {
    if let Err(error) = execute(app, &job).await {
        let reason = error.to_string();
        app.db(move |db| {
            Ok(db.execute(
                "UPDATE automation_events SET error=? WHERE id=?",
                params![reason, job.id],
            )?)
        })
        .await?;
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Payload {
    question: String,
}
enum Decision {
    Fresh(Job, tokio::sync::OwnedSemaphorePermit),
    Duplicate(i64),
    Unauthorized,
    Conflict,
    Busy,
}
async fn hook(
    State(app): State<App>,
    Path(id): Path<i64>,
    headers: HeaderMap,
    Json(input): Json<Payload>,
) -> Reply {
    let unauthorized = || Error(StatusCode::UNAUTHORIZED, "Webhook 密钥无效。".into());
    let token = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .filter(|s| s.len() == 44)
        .ok_or_else(unauthorized)?;
    let digest = hash(token);
    let event_key = headers
        .get("idempotency-key")
        .and_then(|v| v.to_str().ok())
        .filter(|s| (1..=128).contains(&s.len()) && s.bytes().all(|c| c.is_ascii_graphic()))
        .context("请提供 1 到 128 字节的 Idempotency-Key。")?
        .to_owned();
    let question = input.question.trim().to_owned();
    if !valid_question(&question) {
        return Err(anyhow!("问题应为 1 到 4000 字。").into());
    }
    let slots = app.slots.clone();
    // Disconnecting a caller cannot cancel an already-claimed event.
    tokio::spawn(async move{
        let result=app.db(move|db|{
            let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let current=tx.query_row(
                "SELECT a.enabled AND coalesce(json_extract(w.published,'$.release')=a.release,0)
                FROM automations a LEFT JOIN workflows w ON a.workflow=w.id
                WHERE a.id=? AND a.kind='webhook' AND secret_hash=?",
                params![id,digest],|r|r.get::<_,bool>(0)).optional()?;
            match current {
                None=>return Ok(Decision::Unauthorized),
                Some(false)=>return Ok(Decision::Conflict),
                _=>{}
            }
            if let Some((event,payload))=tx.query_row(
                "SELECT id,payload_hash FROM automation_events WHERE trigger_id=? AND event_key=?",
                params![id,hash(&event_key)],|r|Ok((r.get(0)?,r.get::<_,Vec<u8>>(1)?))).optional()? {
                return Ok(if payload==hash(&question){Decision::Duplicate(event)}else{Decision::Conflict})
            }
            let Ok(slot)=slots.try_acquire_owned() else {return Ok(Decision::Busy)};
            let job=claim(&tx,id,&event_key,question)?;
            tx.commit()?;
            Ok(Decision::Fresh(job,slot))
        }).await?;
        let (event,duplicate)=match result {
            Decision::Unauthorized=>return Err(unauthorized()),
            Decision::Conflict=>return Err(Error(StatusCode::CONFLICT,"触发器已暂停、发布失效或相同事件编号的输入不同。".into())),
            Decision::Busy=>return Err(Error(StatusCode::TOO_MANY_REQUESTS,"运行时繁忙，请稍后用同一编号重试。".into())),
            Decision::Duplicate(event)=>(event,true),
            Decision::Fresh(job,_slot)=>{
                let id=job.id;
                process(&app,job).await?;
                (id,false)
            }
        };
        let receipt=app.db(move|db|{
            let (rid,raw,error):(Option<i64>,Option<String>,Option<String>)=db.query_row(
                "SELECT e.run_id,r.data,e.error FROM automation_events e LEFT JOIN runs r ON r.id=e.run_id WHERE e.id=?",
                [event],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
            let data=raw.map(|v|serde_json::from_str::<Value>(&v)).transpose()?.unwrap_or(Value::Null);
            let status=data["status"].as_str().unwrap_or(if error.is_some(){"failed"}else if rid.is_some(){"removed"}else{"processing"});
            let mut result=json!({"event_id":event,"id":rid,"status":status,"duplicate":duplicate});
            if status=="succeeded" {
                result["answer"]=data["answer"].clone();
                if data["structured_output"].is_object(){result["structured_output"]=data["structured_output"].clone();}
            }
            Ok(result)
        }).await?;
        Ok(Json(receipt))
    }).await.context("事件中断，请用相同事件编号查询。")?
}

async fn run_timer(app: &App) -> Result<()> {
    let slots = app.slots.clone();
    let job=app.db(move|db|{
        // Coalesce missed ticks. Never queue a second scheduled run while
        // approval is pending for this schedule or another worker is active.
        let Some((id,at))=db.query_row(
            "SELECT a.id,a.next_at FROM automations a JOIN workflows w ON w.id=a.workflow
              WHERE a.enabled=1 AND a.next_at<=unixepoch()
                AND json_extract(w.published,'$.release')=a.release
                AND NOT EXISTS (SELECT 1 FROM automation_events e LEFT JOIN runs r ON r.id=e.run_id
                 WHERE e.trigger_id=a.id AND (e.run_id IS NULL AND e.error IS NULL OR
                    json_extract(r.data,'$.status') IN ('waiting','processing')))
              ORDER BY a.next_at,a.id LIMIT 1",
            [],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,i64>(1)?))).optional()? else {return Ok(None)};
        let Ok(slot)=slots.try_acquire_owned() else {return Ok(None)};
        let tx=db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let Some((kind,minutes,question,now))=tx.query_row(
            "SELECT kind,minutes,question,unixepoch() FROM automations WHERE id=? AND enabled=1
               AND next_at=? AND next_at<=unixepoch()",
            params![id,at], |r|Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?,r.get::<_,String>(2)?,r.get::<_,i64>(3)?))).optional()? else {return Ok(None)};
        let period=if kind=="daily"{86400}else{minutes*60};
        ensure!(period>0,"定时间隔无效。");
        let due=now-(now-at)%period;
        let job=claim(&tx,id,&format!("timer-{due}"),question)?;
        tx.execute("UPDATE automations SET next_at=? WHERE id=?",params![due+period,id])?;
        tx.commit()?;
        Ok(Some((job,slot)))
    }).await?;
    if let Some((job, slot)) = job {
        let app = app.clone();
        tokio::spawn(async move {
            let _slot = slot;
            if process(&app, job).await.is_err() {
                eprintln!("自动化任务未能保存，请核对本机数据库与外部系统。");
            }
        });
    }
    Ok(())
}

const BOT_NAMES: [&str; 3] = ["feishu", "dingtalk", "wecom"];
pub(crate) fn supported_bot(bot: &str) -> bool {
    BOT_NAMES.contains(&bot)
}

pub(crate) fn bot_ready(bot: &str) -> bool {
    robot_url(bot).is_ok()
}

// A restarted Studio may be configured for a different group. Only bind to
// the destination that was configured when this approval was requested.
pub(crate) fn bot_binding(bot: &str) -> Option<String> {
    let url = robot_url(bot).ok()?;
    Some(STANDARD.encode(hash(url.as_str())))
}

pub(crate) async fn approval_notice(bot: &str, id: i64) -> bool {
    // Never include a question, result, workflow name or reviewer's note.
    send(bot, format!("ForgeMind · 运行 #{id} · 审批已通过"))
        .await
        .is_ok()
}

fn bot_setting(bot: &str, key: &str) -> Option<String> {
    env::var(format!("FORGEMIND_{}_{key}", bot.to_ascii_uppercase()))
        .ok()
        .filter(|s| !s.is_empty())
}
fn robot_url(bot: &str) -> Result<Url> {
    ensure!(BOT_NAMES.contains(&bot), "请选择支持的通知渠道。");
    let raw = bot_setting(bot, "WEBHOOK").context("尚未配置该机器人的环境变量。")?;
    let url = Url::parse(&raw).map_err(|_| anyhow!("机器人地址格式错误。"))?;
    ensure!(
        url.username().is_empty() && url.password().is_none() && url.fragment().is_none(),
        "机器人地址不能携带账户或片段。"
    );
    // Loopback fixtures require an explicit local opt-in. Only the process
    // operator may supply URLs, never the webhook caller or the web UI.
    let local = url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && env::var("FORGEMIND_ALLOW_LOCAL_BOTS").as_deref() == Ok("1");
    let host = match bot {
        "feishu" => "open.feishu.cn",
        "dingtalk" => "oapi.dingtalk.com",
        _ => "qyapi.weixin.qq.com",
    };
    ensure!(
        local || (url.scheme() == "https" && url.host_str() == Some(host) && url.port().is_none()),
        "请检查机器人 HTTPS 域名。"
    );
    let contains = |key: &str| url.query_pairs().any(|(k, v)| k == key && !v.is_empty());
    let valid = match bot {
        "feishu" => url
            .path()
            .strip_prefix("/open-apis/bot/v2/hook/")
            .is_some_and(|s| !s.is_empty() && !s.contains('/')),
        "dingtalk" => url.path() == "/robot/send" && contains("access_token"),
        _ => url.path() == "/cgi-bin/webhook/send" && contains("key"),
    };
    ensure!(valid, "机器人路径或密钥缺失，请核对环境变量。");
    Ok(url)
}
fn sign(secret: &str, text: &str) -> String {
    let key = hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes());
    STANDARD.encode(hmac::sign(&key, text.as_bytes()).as_ref())
}
async fn send(bot: &str, text: String) -> Result<()> {
    let mut url = robot_url(bot)?;
    let mut body = if bot == "feishu" {
        json!({"msg_type":"text","content":{"text":text}})
    } else {
        json!({"msgtype":"text","text":{"content":text}})
    };
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?;
    if let Some(secret) = bot_setting(bot, "SECRET") {
        match bot {
            "feishu" => {
                let ts = now.as_secs().to_string();
                body["sign"] = json!(sign(&format!("{ts}\n{secret}"), ""));
                body["timestamp"] = json!(ts);
            }
            "dingtalk" => {
                let ts = now.as_millis().to_string();
                let signature = sign(&secret, &format!("{ts}\n{secret}"));
                url.query_pairs_mut()
                    .append_pair("timestamp", &ts)
                    .append_pair("sign", &signature);
            }
            _ => {}
        }
    }
    // Never propagate HTTP errors or response text containing the private URL.
    let client = Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .retry(reqwest::retry::never())
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|_| anyhow!("通知客户端初始化失败。"))?;
    let mut response = client
        .post(url)
        .json(&body)
        .send()
        .await
        .map_err(|_| anyhow!("通知请求未确认，请核实群内消息。"))?;
    ensure!(
        response.status().is_success(),
        "通知 HTTP 状态码 {}。",
        response.status().as_u16()
    );
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| anyhow!("读取通知结果失败。"))?
    {
        ensure!(bytes.len() + chunk.len() <= 65536, "通知响应过大。");
        bytes.extend_from_slice(&chunk);
    }
    let data: Value = serde_json::from_slice(&bytes).map_err(|_| anyhow!("通知响应不是 JSON。"))?;
    let code = if bot == "feishu" {
        data.get("code").or_else(|| data.get("StatusCode"))
    } else {
        data.get("errcode")
    };
    let code = code
        .and_then(Value::as_i64)
        .context("通知响应缺少状态码。")?;
    ensure!(
        code == 0,
        "机器人返回错误码 {code}，请检查签名、关键词或限流。"
    );
    Ok(())
}

fn safe_text(s: &str) -> String {
    s.replace('<', "＜").replace('>', "＞").replace('@', "＠")
}
async fn deliver(app: &App) -> Result<()> {
    let notification=app.db(|db|{
        let Some((event,run,name,bot,fail_only,include,status,answer))=db.query_row(
            "SELECT e.id,e.run_id,a.name,a.bot,a.failures_only,a.include_result,
                coalesce(json_extract(r.data,'$.status'),CASE WHEN e.error IS NOT NULL THEN 'failed'
                    ELSE 'removed' END),json_extract(r.data,'$.answer')
             FROM automation_events e JOIN automations a ON a.id=e.trigger_id LEFT JOIN runs r ON r.id=e.run_id
             WHERE e.delivery='pending' AND (e.error IS NOT NULL OR (e.run_id IS NOT NULL AND
              (r.id IS NULL OR json_extract(r.data,'$.status') IN ('failed','rejected','succeeded'))))
             ORDER BY e.id LIMIT 1",
            [],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,Option<i64>>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?,
                  r.get::<_,bool>(4)?,r.get::<_,bool>(5)?,r.get::<_,String>(6)?,r.get::<_,Option<String>>(7)?))).optional()? else{return Ok(None)};
        let skip=status=="removed" || fail_only&&status=="succeeded";
        // Claim before sending, even if several instances monitor the same DB.
        let changed=db.execute("UPDATE automation_events SET delivery=? WHERE id=? AND delivery='pending'",
            params![if skip{"skipped"}else{"sending"},event])?;
        if skip||changed==0{return Ok(None)}
        let label=match status.as_str(){"succeeded"=>"运行成功","rejected"=>"审批已拒绝",_=>"执行失败，请核对运行记录"};
        let reference=run.map_or_else(||format!("事件 #{event}"),|id|format!("运行 #{id}"));
        let mut text=format!("ForgeMind · {}\n{reference} · {label}",safe_text(&name));
        if include && status=="succeeded" && let Some(answer)=answer {
            text.push('\n');
            text.push_str(&safe_text(&answer));
        }
        if text.len()>2000 {
            let mut boundary=1997;
            while !text.is_char_boundary(boundary) {boundary-=1;}
            text.truncate(boundary);
            text.push('…');
        }
        Ok(Some((event,bot,text)))
    }).await?;
    if let Some((event, bot, text)) = notification {
        let error = send(&bot, text).await.err().map(|e| e.to_string());
        app.db(move |db| {
            Ok(db.execute(
                "UPDATE automation_events SET delivery=?,delivery_error=? WHERE id=?",
                params![
                    if error.is_some() { "failed" } else { "sent" },
                    error,
                    event
                ],
            )?)
        })
        .await?;
    }
    Ok(())
}
pub async fn worker(app: App) {
    let outbox = app.clone();
    tokio::spawn(async move {
        loop {
            if deliver(&outbox).await.is_err() {
                eprintln!("自动化通知处理异常，请检查工作区。");
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    });
    loop {
        if run_timer(&app).await.is_err() {
            eprintln!("定时任务处理异常，请检查工作区。");
        }
        tokio::time::sleep(Duration::from_secs(1)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn deadlines() {
        assert_eq!(next("interval", 5, 50).unwrap(), Some(350));
        assert!(next("interval", 0, 50).is_err());
        assert_eq!(next("daily", 8 * 60, 0).unwrap(), Some(86400));
        assert_eq!(next("daily", 0, 0).unwrap(), Some(16 * 3600));
        assert_eq!(next("daily", 8 * 60 + 1, 59).unwrap(), Some(60));
        assert!(next("daily", 1440, 0).is_err());
    }
    #[test]
    fn recovery_is_not_replay() {
        let db = Connection::open_in_memory().unwrap();
        init(&db).unwrap();
        db.execute("INSERT INTO automation_events(trigger_id,event_key,payload_hash,delivery) VALUES(1,x'ca',x'af','sending')",[]).unwrap();
        recover(&db).unwrap();
        let row = db
            .query_row("SELECT error,delivery FROM automation_events", [], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
            })
            .unwrap();
        assert!(row.0.contains("中断"));
        assert_eq!(row.1, "failed");
    }
}
