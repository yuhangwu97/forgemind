//! Named model endpoints are immutable. A draft selects one by id, a release
//! pins it, and a run remembers its own tariff through any approval pause.
use crate::{App, Provider, Reply, conflict, missing, model, runtime::Run, tools};
use anyhow::{Context, Result, ensure};
use axum::{
    Json, Router,
    extract::{Path, State},
    routing::{delete, get, post, put},
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;

pub fn init(db: &Connection) -> Result<()> {
    let tx = rusqlite::Transaction::new_unchecked(db, TransactionBehavior::Immediate)?;
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS provider_routes(
          id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE,
          provider TEXT NOT NULL, requires_key INTEGER NOT NULL, rates TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS default_rates(provider TEXT PRIMARY KEY, rates TEXT NOT NULL);",
    )?;
    if !tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('workflows') WHERE name='provider_route')",
        [],
        |r| r.get::<_, bool>(0),
    )? {
        tx.execute_batch("ALTER TABLE workflows ADD COLUMN provider_route INTEGER")?;
    }
    tx.commit()?;
    Ok(())
}

// All management endpoints are admin-only under auth::permitted.
pub fn routes() -> Router<App> {
    Router::new()
        .route("/api/providers", get(list).post(create))
        .route("/api/providers/default", put(default_price))
        .route("/api/providers/{id}", delete(remove))
        .route("/api/providers/{id}/rates", put(price))
        .route("/api/providers/{id}/key", put(key))
        .route("/api/providers/{id}/test", post(test_model))
        .route("/api/providers/workflows/{id}", put(assign))
}

// Reuse the process-only credential store. Tool IDs are random hex strings.
// A route id is never reused, even after an endpoint is retired.
fn slot(id: i64) -> String {
    format!("provider:{id}")
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Rates {
    input: Option<f64>,
    output: Option<f64>,
    combined: Option<f64>,
}

impl Rates {
    fn encode(&self) -> Result<String> {
        ensure!(
            self.input.is_some() == self.output.is_some(),
            "输入和输出单价请一起填写"
        );
        for v in [self.input, self.output, self.combined]
            .into_iter()
            .flatten()
        {
            ensure!(
                (0.0..=1_000_000.0).contains(&v),
                "每百万 Token 单价应为 0 至 1000000 元"
            );
        }
        Ok(serde_json::to_string(self)?)
    }
}

// A run may call the same model repeatedly for planning, tools and generation.
// Capture usage before parsing the content, even if a response is truncated.
// A missing usage block on any call leaves the total unknown for this run.
#[derive(Clone, Copy, Default, Serialize, Deserialize)]
pub struct TokenSplit {
    pub input: u64,
    pub output: u64,
}

#[derive(Clone, Copy)]
pub struct Usage {
    total: u64,
    split: Option<TokenSplit>,
}

tokio::task_local! {
    static METER: std::cell::Cell<Option<Usage>>;
}

pub async fn metered(
    total: Option<u64>,
    split: Option<TokenSplit>,
    future: impl std::future::Future<Output = Run>,
) -> Run {
    let original = total.map(|total| Usage { total, split });
    METER
        .scope(std::cell::Cell::new(original), async move {
            let mut run = future.await;
            if run.provider.is_some() {
                let usage = METER.with(|cell| cell.get());
                run.tokens = usage.map(|u| u.total);
                run.token_split = usage.and_then(|u| u.split);
            }
            run
        })
        .await
}

pub fn start_call() -> Option<Usage> {
    METER.try_with(|cell| cell.take()).ok().flatten()
}

pub fn record_call(previous: Option<Usage>, count: Option<u64>, usage: &Value) {
    let Some((previous, count)) = previous.zip(count) else {
        return;
    };
    let Some(total) = previous
        .total
        .checked_add(count)
        .filter(|v| *v <= i64::MAX as u64)
    else {
        return;
    };
    let split = previous.split.and_then(|parts| {
        let input = usage["prompt_tokens"].as_u64()?;
        let output = usage["completion_tokens"].as_u64()?;
        if input.checked_add(output)? != count {
            return None;
        }
        Some(TokenSplit {
            input: parts.input.checked_add(input)?,
            output: parts.output.checked_add(output)?,
        })
    });
    let _ = METER.try_with(|cell| cell.set(Some(Usage { total, split })));
}

// No imputation for missing usage or tariffs. Keep the provider's total as
// the authority if a gateway reports an inconsistent prompt/completion split.
pub fn estimate(run: &mut Run) {
    run.estimated_cny = (|| {
        let rates = run.rates.as_ref()?;
        let total = run.tokens?;
        let amount = match (&run.token_split, rates.input, rates.output) {
            (Some(parts), Some(input), Some(output))
                if parts.input.checked_add(parts.output) == Some(total) =>
            {
                parts.input as f64 * input + parts.output as f64 * output
            }
            _ => total as f64 * rates.combined?,
        };
        Some(amount / 1_000_000.0)
    })();
}

struct Route {
    provider: Provider,
    needs_key: bool,
    rates: Rates,
}

fn lookup(db: &Connection, id: i64) -> Result<Route> {
    let (raw, needs_key, rates): (String, bool, String) = db
        .query_row(
            "SELECT provider,requires_key,rates FROM provider_routes WHERE id=?",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?
        .context("指定模型不存在，请重新选择")?;
    Ok(Route {
        provider: serde_json::from_str(&raw)?,
        needs_key,
        rates: serde_json::from_str(&rates)?,
    })
}

fn default_rates(db: &Connection, provider: &Provider) -> Result<Rates> {
    let raw: Option<String> = db
        .query_row(
            "SELECT rates FROM default_rates WHERE provider=?",
            [serde_json::to_string(provider)?],
            |r| r.get(0),
        )
        .optional()?;
    Ok(raw
        .map(|s| serde_json::from_str(&s))
        .transpose()?
        .unwrap_or_default())
}

pub struct Selection {
    pub provider: Provider,
    pub key: String,
    route: Option<i64>,
    rates: Rates,
}

impl Selection {
    pub fn record(self, run: &mut Run) {
        if run.provider.is_some() {
            run.provider_route = self.route;
            run.rates = Some(self.rates);
            estimate(run);
        }
    }
}

pub fn resolve(
    db: &Connection,
    route: Option<i64>,
    default: (Provider, String),
    keys: &HashMap<String, String>,
    uses_model: bool,
) -> Result<Selection> {
    let (provider, key, rates) = if let Some(id) = route {
        let named = lookup(db, id)?;
        let key = keys.get(&slot(id)).cloned().unwrap_or_default();
        ensure!(
            !uses_model || !named.needs_key || !key.is_empty(),
            "指定模型缺少密钥，请联系管理员在模型服务中补充"
        );
        (named.provider, key, named.rates)
    } else {
        let rates = default_rates(db, &default.0)?;
        (default.0, default.1, rates)
    };
    Ok(Selection {
        provider,
        key,
        route,
        rates,
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NewRoute {
    name: String,
    provider: Provider,
    key: Option<String>,
    #[serde(default)]
    rates: Rates,
}

fn check_key(key: &str, name: &str, p: &Provider) -> Result<()> {
    tools::validate_token(key)?;
    ensure!(
        key.is_empty() || !(p.base.contains(key) || p.model.contains(key) || name.contains(key)),
        "模型名称、标识和服务地址中不能填写密钥"
    );
    Ok(())
}

async fn create(State(app): State<App>, Json(input): Json<NewRoute>) -> Reply {
    let name = input.name.trim().to_string();
    ensure_name(&name)?;
    input.provider.validate()?;
    let key = input.key.unwrap_or_default();
    check_key(&key, &name, &input.provider)?;
    let needs_key = !key.is_empty();
    let provider = json!(input.provider).to_string();
    let rates = input.rates.encode()?;
    let mut keys = app.tool_keys.write().await;
    let id = app.db(move |db| {
        let n = db.execute(
            "INSERT OR IGNORE INTO provider_routes(name, provider, requires_key, rates) VALUES(?,?,?,?)",
            params![name, provider, needs_key, rates],
        )?;
        ensure!(n == 1, "该模型别名已存在，请更换");
        Ok(db.last_insert_rowid())
    }).await?;
    if needs_key {
        keys.insert(slot(id), key);
    }
    Ok(Json(json!({"id":id})))
}

fn ensure_name(name: &str) -> Result<()> {
    ensure!(
        !name.is_empty() && name.chars().count() <= 64 && !name.chars().any(char::is_control),
        "模型别名应为 1 到 64 字"
    );
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Credential {
    key: String,
}

async fn key(State(app): State<App>, Path(id): Path<i64>, Json(input): Json<Credential>) -> Reply {
    let mut keys = app.tool_keys.write().await;
    let secret = input.key;
    let remove = secret.is_empty();
    let secret = app
        .db(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let route = lookup(&tx, id)?;
            let name: String =
                tx.query_row("SELECT name FROM provider_routes WHERE id=?", [id], |r| {
                    r.get(0)
                })?;
            check_key(&secret, &name, &route.provider)?;
            if !remove {
                tx.execute("UPDATE provider_routes SET requires_key=1 WHERE id=?", [id])?;
            }
            tx.commit()?;
            Ok(secret)
        })
        .await?;
    if remove {
        keys.remove(&slot(id));
    } else {
        keys.insert(slot(id), secret);
    }
    Ok(Json(json!({"has_key":!remove})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DefaultPrice {
    provider: Provider,
    rates: Rates,
}

async fn default_price(State(app): State<App>, Json(input): Json<DefaultPrice>) -> Reply {
    let default = app.provider.read().await;
    if default.0 != input.provider {
        return Err(conflict());
    }
    let rates = input.rates.encode()?;
    app.db(move |db| {
        db.execute(
            "INSERT OR REPLACE INTO default_rates(provider,rates) VALUES(?,?)",
            params![serde_json::to_string(&input.provider)?, rates],
        )?;
        Ok(())
    })
    .await?;
    Ok(Json(json!({"saved":true})))
}

async fn price(State(app): State<App>, Path(id): Path<i64>, Json(input): Json<Rates>) -> Reply {
    let rates = input.encode()?;
    let n = app
        .db(move |db| {
            Ok(db.execute(
                "UPDATE provider_routes SET rates=? WHERE id=?",
                params![rates, id],
            )?)
        })
        .await?;
    if n == 0 {
        return Err(missing());
    }
    Ok(Json(json!({"saved":true})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Assignment {
    version: i64,
    provider_route: Value,
}

async fn assign(
    State(app): State<App>,
    Path(id): Path<i64>,
    Json(input): Json<Assignment>,
) -> Reply {
    let route = match input.provider_route {
        Value::Null => None,
        v => Some(v.as_i64().context("请选择模型或继承默认服务")?),
    };
    let version = app
        .db(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if let Some(route) = route {
                lookup(&tx, route)?;
            }
            let sql = "UPDATE workflows SET version=version+(provider_route IS NOT ?1),
                            provider_route=?1 WHERE id=?2 AND version=?3 RETURNING version";
            let v = tx
                .query_row(sql, params![route, id, input.version], |r| {
                    r.get::<_, i64>(0)
                })
                .optional()?;
            tx.commit()?;
            Ok(v)
        })
        .await?
        .ok_or_else(conflict)?;
    Ok(Json(
        json!({"id":id,"version":version,"provider_route":route}),
    ))
}

async fn remove(State(app): State<App>, Path(id): Path<i64>) -> Reply {
    let mut keys = app.tool_keys.write().await;
    let changed = app.db(move |db| {
        Ok(db.execute(
            "DELETE FROM provider_routes WHERE id=?1 AND NOT EXISTS (
              SELECT 1 FROM workflows WHERE provider_route=?1 OR json_extract(published,'$.provider_route')=?1
            )", [id])?)
    }).await?;
    if changed == 0 {
        return Err(crate::Error(
            axum::http::StatusCode::CONFLICT,
            "模型仍被草稿或发布版本引用，或已删除。请切换并重新发布或撤回后再删除".into(),
        ));
    }
    keys.remove(&slot(id));
    Ok(Json(json!({"deleted":true})))
}

async fn test_model(State(app): State<App>, Path(id): Path<i64>) -> Reply {
    let default = app.provider.read().await.clone();
    let keys = app.tool_keys.clone().read_owned().await;
    let model = app
        .db(move |db| resolve(db, Some(id), default, &keys, true))
        .await?;
    let _slot = app
        .slots
        .try_acquire()
        .map_err(|_| anyhow::anyhow!("模型繁忙，请稍后再试"))?;
    let reply = model::complete(
        &model.provider.base,
        &model.key,
        &model.provider.model,
        "请简短回答。",
        "只回复 OK",
        0.,
    )
    .await?;
    Ok(Json(json!({"tokens":reply.tokens,"ok":true})))
}

async fn list(State(app): State<App>) -> Reply {
    let default = app.provider.read().await.0.clone();
    let keys = app.tool_keys.clone().read_owned().await;
    let data = app
        .db(move |db| {
            let tx = db.transaction()?;
            let mut rows = tx.prepare(
                "SELECT id, name, provider, requires_key, rates FROM provider_routes ORDER BY id",
            )?;
            let mut entries = Vec::new();
            let mut routes = rows.query([])?;
            while let Some(row) = routes.next()? {
                let id: i64 = row.get(0)?;
                entries.push(json!({
                    "id":id,"name":row.get::<_,String>(1)?,
                    "provider":serde_json::from_str::<Provider>(&row.get::<_,String>(2)?)?,
                    "requires_key":row.get::<_,bool>(3)?, "has_key":keys.contains_key(&slot(id)),
                    "rates":serde_json::from_str::<Rates>(&row.get::<_,String>(4)?)?
                }));
            }
            drop(keys);
            let usage = usage_summary(&tx)?;
            Ok(json!({"routes":entries,"default_rates":default_rates(&tx,&default)?,"usage":usage}))
        })
        .await?;
    Ok(Json(data))
}

fn usage_summary(db: &Connection) -> Result<Vec<Value>> {
    // Aggregate retained runs only. A paused run updates in-place on resume.
    let mut statement = db.prepare(
            "SELECT json_extract(data,'$.provider_route'),json_extract(data,'$.provider.base'),
              json_extract(data,'$.provider.model'),count(*),sum(json_extract(data,'$.tokens')),
              sum(json_extract(data,'$.token_split.input')),sum(json_extract(data,'$.token_split.output')),
              sum(json_extract(data,'$.estimated_cny')),count(json_extract(data,'$.estimated_cny')),
              count(json_extract(data,'$.tokens')), count(json_extract(data,'$.token_split.input'))
             FROM runs WHERE created>=unixepoch()-2592000 AND json_type(data,'$.provider')='object'
             GROUP BY 1,2,3 ORDER BY 4 DESC,3")?;
    let rows = statement.query_map([], |r| Ok(json!({
            "id":r.get::<_, Option<i64>>(0)?,"base":r.get::<_, String>(1)?,"model":r.get::<_, String>(2)?,
            "runs":r.get::<_, i64>(3)?,"tokens":r.get::<_, Option<i64>>(4)?,
            "input":r.get::<_, Option<i64>>(5)?,"output":r.get::<_, Option<i64>>(6)?,
            "estimated_cny":r.get::<_, Option<f64>>(7)?,"priced":r.get::<_, i64>(8)?,
            "reported":r.get::<_, i64>(9)?, "split":r.get::<_, i64>(10)?
        })))?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}
