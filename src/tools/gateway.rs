//! A reviewed installation binds only the selected operations of the bundled
//! business gateway contract. The manifest alone never creates or grants tools.
use super::{Keyring, Registration, Tool, catalog, endpoint, register, validate_token};
use crate::{App, Reply, openapi};
use anyhow::{Context, Result, anyhow, ensure};
use axum::{Json, extract::State};
use rusqlite::{Connection, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    env, fs,
    path::PathBuf,
};

const CONTRACT: &str = include_str!("../../examples/department-gateway.yaml");
const ACTIONS: &[(&str, [&str; 3])] = &[
    (
        "service",
        ["/orders/{order_id}", "/plans/{plan_id}", "/tickets"],
    ),
    (
        "expense",
        [
            "/invoices/{invoice_id}",
            "/budgets/{cost_center}",
            "/claims",
        ],
    ),
    (
        "onboarding",
        [
            "/offers/{offer_id}",
            "/positions/{position_id}",
            "/onboardings",
        ],
    ),
];

pub(super) fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS tool_gateway_bindings(
            tool TEXT PRIMARY KEY NOT NULL,
            base_url TEXT NOT NULL,
            scenario TEXT NOT NULL,
            managed INTEGER NOT NULL
         );
         CREATE TRIGGER IF NOT EXISTS remove_gateway_binding AFTER DELETE ON http_tools
         BEGIN DELETE FROM tool_gateway_bindings WHERE tool=OLD.id; END;",
    )?;
    Ok(())
}

pub(super) fn bindings(db: &Connection) -> Result<HashMap<String, Value>> {
    let mut stmt =
        db.prepare("SELECT tool, base_url, scenario, managed FROM tool_gateway_bindings")?;
    let rows = stmt.query_map([], |r| {
        Ok((
            r.get(0)?,
            json!({
                "base_url": r.get::<_, String>(1)?, "scenario": r.get::<_, String>(2)?,
                "managed": r.get::<_, bool>(3)?,
            }),
        ))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

// Clearing a grant revokes its startup binding too. Never silently replace an
// operator-managed credential, including via bulk updates or OAuth.
pub(super) fn manual(db: &Connection, id: &str, clear: bool) -> Result<()> {
    if clear {
        db.execute(
            "UPDATE tool_gateway_bindings SET managed=0 WHERE tool=?",
            [id],
        )?;
    } else {
        let managed: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM tool_gateway_bindings WHERE tool=? AND managed=1)",
            [id],
            |r| r.get(0),
        )?;
        ensure!(
            !managed,
            "操作由服务器托管授权。请先解除托管，再更换授权方式。"
        );
    }
    Ok(())
}

fn canonical(raw: &str) -> Result<String> {
    let url = endpoint(raw.trim())?;
    ensure!(
        !raw.contains(['{', '}']) && !url.path().contains("//"),
        "请填写确定的服务前缀，不要包含变量或重复斜杠"
    );
    Ok(url.as_str().trim_end_matches('/').to_owned())
}

fn selection(ids: &[String]) -> Result<()> {
    ensure!(
        (1..=ACTIONS.len()).contains(&ids.len())
            && ids.iter().collect::<HashSet<_>>().len() == ids.len()
            && ids
                .iter()
                .all(|id| ACTIONS.iter().any(|(key, _)| key == id)),
        "请选择客户服务、费用报销或员工入职"
    );
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Source {
    base_url: String,
    scenarios: Vec<String>,
    pub(super) token: String,
}

pub(super) type Sources = HashMap<String, Source>;

// Only the process operator can specify this path. No file access is exposed
// through the wizard, and no raw manifest errors containing values are logged.
fn sources() -> Result<Sources> {
    let mut sources = Sources::new();
    let Some(raw) = env::var_os("FORGEMIND_GATEWAY_FILE") else {
        return Ok(sources);
    };
    let file = PathBuf::from(raw);
    ensure!(file.is_absolute(), "FORGEMIND_GATEWAY_FILE 需要绝对路径");
    let meta = fs::symlink_metadata(&file).context("无法读取业务网关授权配置")?;
    ensure!(
        meta.is_file() && meta.len() <= 65536,
        "请检查业务网关授权文件类型和大小"
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        ensure!(
            meta.mode() & 0o077 == 0 && meta.nlink() == 1,
            "业务网关授权文件需仅本人可读，且不能使用链接"
        );
    }
    let entries: Vec<Source> =
        serde_json::from_slice(&fs::read(file).context("无法打开业务网关授权文件")?)
            .map_err(|_| anyhow!("请检查业务网关授权文件的 JSON 数组和字段"))?;
    ensure!(entries.len() <= 32, "一次最多配置 32 个网关");
    for entry in entries {
        let base = canonical(&entry.base_url)?;
        selection(&entry.scenarios)?;
        validate_token(&entry.token)?;
        ensure!(
            entry.token.len() >= 8 && !base.contains(&entry.token),
            "请检查业务网关授权，令牌不得出现在地址中"
        );
        ensure!(
            sources.insert(base, entry).is_none(),
            "网关授权文件包含重复的服务前缀"
        );
    }
    Ok(sources)
}

fn separate(db: &Connection, base: &str) -> Result<()> {
    let origin = endpoint(base)?.origin().ascii_serialization();
    let reserved: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM department_operations WHERE origin=?1
         UNION ALL SELECT 1 FROM department_destinations WHERE origin=?1)",
        [origin],
        |r| r.get(0),
    )?;
    ensure!(!reserved, "这个地址属于演练服务，请使用独立的企业网关地址");
    Ok(())
}

struct Action {
    scenario: &'static str,
    path: &'static str,
    reg: Registration,
}

fn definitions(base: &str, selected: &[String]) -> Result<Vec<Action>> {
    let spec = openapi::bundled_operations(CONTRACT, base)?;
    let ops = spec["operations"].as_array().context("网关契约缺少接口")?;
    let mut actions = vec![];
    for &(scenario, paths) in ACTIONS {
        if !selected.iter().any(|s| s == scenario) {
            continue;
        }
        for (i, path) in paths.into_iter().enumerate() {
            let method = if i < 2 { "GET" } else { "POST" };
            let entry = ops
                .iter()
                .find(|op| op["path"] == path && op["method"] == method)
                .context("网关契约缺少预期操作")?;
            let reg: Registration = serde_json::from_value(entry["registration"].clone())?;
            ensure!(
                reg.requires_token && reg.url == format!("{base}{path}") && reg.method == method,
                "请核对网关前缀和接口定义"
            );
            actions.push(Action {
                scenario,
                path,
                reg,
            });
        }
    }
    Ok(actions)
}

fn compatible(t: &Tool, r: &Registration) -> bool {
    t.url == r.url
        && t.method == r.method
        && t.requires_token
        && t.preset.is_empty()
        && t.mcp_tool.is_empty()
        && t.result_pointer.is_empty()
        && t.body_template == r.body_template
        && t.input_field == r.input_field
        && t.path_param == r.path_param
        && t.request_schema == r.request_schema
        && t.output_fields == r.output_fields
}

pub fn restore_gateways(db: &Connection, keys: &mut Keyring) -> Result<()> {
    keys.gateway_sources = sources()?;
    if keys.gateway_sources.is_empty() {
        return Ok(());
    }
    let tools = catalog(db)?;
    let links = bindings(db)?;
    let mut restored = vec![];
    for (base, grant) in &keys.gateway_sources {
        if separate(db, base).is_err() {
            continue;
        }
        let allowed = definitions(base, &grant.scenarios)?;
        for t in &tools {
            let Some(link) = links.get(&t.id) else {
                continue;
            };
            if link["managed"] == true
                && link["base_url"] == *base
                && allowed
                    .iter()
                    .any(|a| link["scenario"] == a.scenario && compatible(t, &a.reg))
                && !keys.contains_key(&t.id)
            {
                restored.push((t.id.clone(), grant.token.clone()));
            }
        }
    }
    for (id, token) in restored {
        keys.insert(id, token);
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    base_url: String,
    scenarios: Vec<String>,
    #[serde(default)]
    token: String,
    #[serde(default)]
    managed: bool,
    #[serde(default)]
    confirm: bool,
    revision: Option<String>,
}

struct Snapshot {
    authorized: HashSet<String>,
    generation: u64,
    scopes: Vec<String>,
}

struct Plan {
    view: Value,
    grant_ids: Vec<String>,
}

fn install(db: &mut Connection, req: Request, state: Snapshot, has_token: bool) -> Result<Plan> {
    let base = &req.base_url;
    let actions = definitions(base, &req.scenarios)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    separate(&tx, base)?;
    let tools = catalog(&tx)?;
    let links = bindings(&tx)?;
    let mut operations = vec![];
    let mut pending = 0;
    let mut managed_available = true;
    let mut managed_missing = false;
    for a in &actions {
        let r = &a.reg;
        let mut matches = tools
            .iter()
            .filter(|t| t.url == r.url && t.method == r.method);
        let existing = matches.next();
        ensure!(
            matches.next().is_none(),
            "「{}」存在多个相同地址的操作，请核对后再接入",
            r.name
        );
        if let Some(tool) = existing {
            ensure!(
                compatible(tool, r),
                "「{}」与已有接口的字段或授权方式不一致，请先核对原操作",
                r.name
            );
        }
        let id = existing.map(|t| &t.id);
        let authorized = id.is_some_and(|id| state.authorized.contains(id));
        let managed = id
            .and_then(|i| links.get(i))
            .is_some_and(|v| v["managed"] == true);
        if !authorized {
            pending += 1;
            managed_available &= state.scopes.iter().any(|s| s == a.scenario);
            managed_missing |= managed;
        }
        let fields = r
            .request_schema
            .as_ref()
            .map_or_else(|| json!([r.input_field]), |s| s["body"]["required"].clone());
        operations.push(json!({
            "scenario": a.scenario, "method": r.method, "name": r.name,
            "path": a.path, "id": id, "authorized": authorized, "managed": managed,
            "inputs": fields, "outputs": r.output_fields, "linked": id.is_some_and(|i| links.contains_key(i)),
        }));
    }
    let mut view = json!({
        "base_url": base, "operations": operations, "pending": pending,
        "managed_available": pending > 0 && managed_available, "managed_missing": managed_missing,
    });
    // The confirmation covers the targets, current immutable IDs, which ones
    // need a key, and the observed credential generation. Never hash a secret.
    let revision = format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&(&view, state.generation))?)
    );
    view["revision"] = json!(revision);
    let mut grant_ids = vec![];
    if req.confirm {
        ensure!(
            req.revision.as_deref() == Some(revision.as_str()),
            "操作或授权已变化，请返回上一步重新检查"
        );
        if pending > 0 {
            ensure!(
                req.managed || !managed_missing,
                "存在待恢复的托管授权，请先由管理员恢复或解除托管"
            );
            ensure!(
                if req.managed {
                    managed_available && !has_token
                } else {
                    has_token
                },
                "请提供有效的授权，或检查服务器是否覆盖选中的操作"
            );
        } else {
            ensure!(
                !has_token && !req.managed,
                "这些操作已经有授权，请在连接器中心管理原授权"
            );
        }
        for (i, a) in actions.into_iter().enumerate() {
            let op = &mut view["operations"][i];
            let id = match op["id"].as_str() {
                Some(old) => old.to_owned(),
                None => register(&tx, a.reg)?.id,
            };
            if op["authorized"] != true {
                grant_ids.push(id.clone());
                op["managed"] = json!(req.managed);
            }
            tx.execute(
                "INSERT INTO tool_gateway_bindings(tool, base_url, scenario, managed)
                 VALUES(?,?,?,?) ON CONFLICT(tool) DO UPDATE SET managed=excluded.managed",
                params![id, base, a.scenario, op["managed"] == true],
            )?;
            op["id"] = json!(id);
            op["authorized"] = json!(true);
        }
        tx.commit()?;
        view["pending"] = json!(0);
        view["managed_missing"] = json!(false);
        view["managed_available"] = json!(false);
        view["installed"] = json!(true);
        view["updated"] = json!(grant_ids.len());
    }
    Ok(Plan { view, grant_ids })
}

pub async fn gateway(State(app): State<App>, Json(value): Json<Value>) -> Reply {
    let mut req: Request =
        serde_json::from_value(value).map_err(|_| anyhow!("请核对网关、场景与授权方式"))?;
    req.base_url = canonical(&req.base_url)?;
    selection(&req.scenarios)?;
    validate_token(&req.token)?;
    if !req.token.is_empty()
        && (!req.confirm || req.managed || req.token.len() < 8 || req.base_url.contains(&req.token))
    {
        return Err(anyhow!("仅在确认时提供独立的令牌，至少 8 位，且不能写在地址中").into());
    }
    let mut keys = app.tool_keys.write().await;
    if keys.contains_secret(&req.base_url) {
        return Err(anyhow!("请勿在网关地址中填写凭据").into());
    }
    let grant = keys.gateway_sources.get(&req.base_url);
    let token = if req.managed {
        grant.map(|g| g.token.clone()).unwrap_or_default()
    } else {
        std::mem::take(&mut req.token)
    };
    let snapshot = Snapshot {
        generation: keys.generation,
        authorized: keys.keys().cloned().collect(),
        scopes: grant.map(|g| g.scenarios.clone()).unwrap_or_default(),
    };
    let manual = !req.managed && !token.is_empty();
    let installed = app.db(move |db| install(db, req, snapshot, manual)).await?;
    if installed.view["installed"] == true {
        // A probe performed as a generic HTTP tool did not verify the gateway
        // record identity. Require a new check after adopting that contract.
        for op in installed.view["operations"]
            .as_array()
            .into_iter()
            .flatten()
        {
            if op["linked"] == false
                && let Some(id) = op["id"].as_str()
            {
                keys.checks.remove(id);
                keys.generation = keys.generation.wrapping_add(1);
            }
        }
    }
    for id in installed.grant_ids {
        keys.insert(id, token.clone());
    }
    Ok(Json(installed.view))
}

// An otherwise valid reply for another source record is not a successful
// lookup. Apply exactly the same check to connection probes and live runs.
pub(super) fn valid_read(tool: &Tool, input: &str, data: &Value) -> bool {
    if data[&tool.input_field] != input
        || super::rejected_envelope(data)
        || super::has_credentials(data)
    {
        return false;
    }
    tool.output_fields.iter().all(|pointer| {
        let Some(value) = data.pointer(pointer) else {
            return false;
        };
        match pointer.as_str() {
            "/remaining" | "/vacancies" | "/available" => value.is_u64(),
            "/amount" => value.as_u64().is_some_and(|n| n > 0),
            _ => value.as_str().is_some_and(|s| !s.trim().is_empty()),
        }
    })
}

// Only fields from the bundled contract may enter a workflow or receipt.
pub(super) fn project(tool: &Tool, input: &str, status: u16, body: &str) -> Result<String> {
    let data: Value = serde_json::from_str(body).context("网关未返回约定的 JSON 对象")?;
    if tool.method == "GET" {
        ensure!(
            status == 200 && valid_read(tool, input, &data),
            "网关返回的编号或字段与约定不一致，已停止办理，请核对数据"
        );
        let mut out = json!({});
        for path in &tool.output_fields {
            if let Some(field) = path.strip_prefix('/') {
                out[field] = data[field].clone();
            }
        }
        Ok(out.to_string())
    } else {
        ensure!(
            status == 201
                && !super::rejected_envelope(&data)
                && data["status"] == "open"
                && data["id"].as_str().is_some_and(|s| !s.trim().is_empty()
                    && s.trim() == s
                    && s.chars().count() <= 128
                    && !s.chars().any(char::is_control)),
            "网关尚未确认成功登记"
        );
        Ok(json!({"id":data["id"],"status":"open"}).to_string())
    }
}
