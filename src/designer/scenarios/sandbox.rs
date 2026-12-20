//! Optional loopback-only department service. Nothing is installed in an
//! ordinary workspace unless the operator explicitly supplies its key file.
use super::*;
use axum::extract::Path;
use rusqlite::OptionalExtension;
use std::{env, fs, time::Duration};

pub(crate) struct Sandbox {
    operations: std::collections::HashMap<String, &'static str>,
    origin: String,
    key: String,
    client: reqwest::Client,
}
impl Operation {
    fn registration(&self, origin: &str) -> Value {
        let mut v = json!({"name":format!("演练 · {}",self.name),"description":format!("本机独立业务演练 · {}",self.name),
            "requires_token":true,"output_fields":self.outputs.iter().map(|x|format!("/{x}")).collect::<Vec<_>>()});
        if self.inputs.len() == 1 {
            v["method"] = json!("GET");
            v["url"] = json!(format!("{origin}/{}/{{{}}}", self.route, self.inputs[0]));
            v["path_param"] = json!(true);
            v["input_field"] = json!(self.inputs[0]);
        } else {
            v["method"] = json!("POST");
            v["url"] = json!(format!("{origin}/{}", self.route));
            let mut props = json!({});
            for &field in self.inputs {
                props[field] = match field {
                    "amount" => json!({"type":"integer","minimum":1}),
                    "mentor" => json!({"type":"string","minLength":1,"maxLength":64}),
                    "start_date" => json!({"type":"string","minLength":10,"maxLength":10}),
                    _ => json!({"type":"string","minLength":1,"maxLength":500}),
                };
            }
            v["request_schema"] =
                json!({"body":{"type":"object","properties":props,"required":self.inputs}});
        }
        v
    }
}

fn private_key(file: std::ffi::OsString) -> Result<String> {
    let meta = fs::symlink_metadata(&file)?;
    ensure!(meta.is_file() && meta.len() <= 66, "请检查演练密钥文件");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        ensure!(
            meta.permissions().mode() & 0o077 == 0,
            "请限制演练密钥文件为仅本人可读"
        );
    }
    let key = fs::read_to_string(file)?.trim().to_owned();
    ensure!(
        key.len() == 64 && key.bytes().all(|b| b.is_ascii_hexdigit()),
        "演练密钥格式不正确"
    );
    Ok(key)
}

// The second process and database own work assignments. They never receive
// a copy of the department credential or any unselected application fields.
fn destinations(
    tx: &rusqlite::Transaction<'_>,
    keys: &mut tools::Keyring,
    department: &str,
) -> Result<()> {
    let Some(file) = env::var_os("FORGEMIND_OPERATIONS_KEY_FILE") else {
        return Ok(());
    };
    let key = private_key(file)?;
    let port: u16 = env::var("OPERATIONS_PORT")
        .unwrap_or_else(|_| "18908".into())
        .parse()?;
    let origin = format!("http://127.0.0.1:{port}");
    ensure!(
        port >= 1024 && origin != department,
        "任务系统需使用独立端口"
    );
    for (scenario, route, label) in [
        ("service", "dispatch", "创建服务派工任务"),
        ("service", "callback", "安排客户回访"),
        ("expense", "posting", "创建财务入账任务"),
        ("expense", "archive", "创建票据归档任务"),
        ("onboarding", "account", "创建账号准备任务"),
        ("onboarding", "equipment", "创建设备交付任务"),
        ("onboarding", "training", "添加培训安排"),
    ] {
        let url = format!("{origin}/assignments/{route}");
        let schema = json!({"body":{
            "type":"object",
            "properties":{
                "record_id":{"type":"string","minLength":1,"maxLength":96},
                "source_id":{"type":"string","minLength":1,"maxLength":96},
                "instruction":{"type":"string","minLength":1,"maxLength":300}
            },
            "required":["record_id","source_id","instruction"]
        }});
        let name = format!("演练 · {label}");
        let id: Option<String> = tx.query_row(
            "SELECT tool FROM department_destinations WHERE origin=? AND route=? AND scenario=?",
            params![origin,route,scenario], |r| r.get(0)
        ).optional()?;
        let id = if let Some(id) = id {
            let t = tools::lookup(tx, &id)?;
            ensure!(
                t.url == url
                    && t.name == name
                    && t.method == "POST"
                    && t.requires_token
                    && t.mcp_tool.is_empty()
                    && t.preset.is_empty()
                    && t.body_template.is_empty()
                    && t.result_pointer.is_empty()
                    && t.output_fields == ["/id"]
                    && t.request_schema == Some(schema),
                "演练任务接口定义已变化，请核对连接"
            );
            id
        } else {
            let tool = tools::register(
                tx,
                serde_json::from_value(json!({
                    "name":name, "url":url, "method":"POST", "output_fields":["/id"],
                    "description":"独立演练任务中心，仅创建本机任务。", "request_schema":schema, "requires_token":true
                }))?,
            )?;
            tx.execute(
                "INSERT INTO department_destinations(tool,scenario,origin,route) VALUES(?,?,?,?)",
                params![tool.id, scenario, origin, route],
            )?;
            tool.id
        };
        keys.insert(id, key.clone());
    }
    tx.execute(
        "INSERT OR IGNORE INTO tool_systems(origin,name) VALUES(?,'演练任务中心')",
        [&origin],
    )?;
    Ok(())
}

pub(crate) fn init(db: &mut Connection, keys: &mut tools::Keyring) -> Result<Option<Sandbox>> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS department_operations(tool TEXT PRIMARY KEY, origin TEXT NOT NULL, route TEXT NOT NULL, UNIQUE(origin,route));
        CREATE TRIGGER IF NOT EXISTS remove_department_tool AFTER DELETE ON http_tools BEGIN DELETE FROM department_operations WHERE tool=OLD.id; END;
        CREATE TABLE IF NOT EXISTS department_destinations(tool TEXT PRIMARY KEY, scenario TEXT NOT NULL, origin TEXT NOT NULL, route TEXT NOT NULL, UNIQUE(origin,route));
        CREATE TRIGGER IF NOT EXISTS remove_destination AFTER DELETE ON http_tools BEGIN DELETE FROM department_destinations WHERE tool=OLD.id; END;
        CREATE TABLE IF NOT EXISTS scenario_apps(workflow INTEGER PRIMARY KEY,scenario TEXT NOT NULL,sandbox INTEGER NOT NULL);
        CREATE TRIGGER IF NOT EXISTS remove_scenario AFTER DELETE ON workflows BEGIN DELETE FROM scenario_apps WHERE workflow=OLD.id; END;")?;
    let Some(file) = env::var_os("FORGEMIND_DEPARTMENT_KEY_FILE") else {
        return Ok(None);
    };
    ensure!(
        env::var("FORGEMIND_BIND").unwrap_or_else(|_| "127.0.0.1".into()) == "127.0.0.1",
        "三场景演练仅允许本机访问"
    );
    let key = private_key(file)?;
    let port: u16 = env::var("DEPARTMENT_PORT")
        .unwrap_or_else(|_| "18904".into())
        .parse()?;
    ensure!(port >= 1024, "请使用有效的演练端口");
    let origin = format!("http://127.0.0.1:{port}");
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut operations = std::collections::HashMap::new();
    for scenario in CATALOG {
        for spec in &scenario.ops {
            let registration = spec.registration(&origin);
            let id: Option<String> = tx
                .query_row(
                    "SELECT tool FROM department_operations WHERE origin=? AND route=?",
                    params![origin, spec.route],
                    |r| r.get(0),
                )
                .optional()?;
            let tool = if let Some(id) = id {
                let existing = tools::lookup(&tx, &id)?;
                let expected = registration.clone();
                let actual = serde_json::to_value(&existing)?;
                ensure!(
                    expected
                        .as_object()
                        .unwrap()
                        .iter()
                        .all(|(k, v)| actual.get(k) == Some(v))
                        && existing.mcp_tool.is_empty()
                        && existing.preset.is_empty()
                        && existing.body_template.is_empty()
                        && existing.result_pointer.is_empty()
                        && actual.get("request_schema") == expected.get("request_schema"),
                    "演练接口定义已变，请核对服务及连接器"
                );
                existing
            } else {
                let t = tools::register(&tx, serde_json::from_value(registration)?)?;
                tx.execute(
                    "INSERT INTO department_operations VALUES(?,?,?)",
                    params![t.id, origin, spec.route],
                )?;
                t
            };
            operations.insert(tool.id.clone(), spec.route);
            keys.insert(tool.id, key.clone());
        }
    }
    tx.execute(
        "INSERT OR IGNORE INTO tool_systems(origin,name) VALUES(?,'三场景演练')",
        [&origin],
    )?;
    destinations(&tx, keys, &origin)?;
    tx.commit()?;
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .timeout(Duration::from_secs(5))
        .build()?;
    Ok(Some(Sandbox {
        operations,
        origin,
        key,
        client,
    }))
}

impl Sandbox {
    async fn call(&self, path: &str, payload: Option<Value>) -> Reply {
        let url = format!("{}/records{path}", self.origin);
        let req = match payload {
            Some(data) => self.client.post(url).json(&data),
            None => self.client.get(url),
        };
        let mut r = req
            .bearer_auth(&self.key)
            .send()
            .await
            .context("无法连接演练服务，请检查服务后刷新核对。")?;
        match r.status().as_u16() {
            200 => {}
            409 => {
                return Err(crate::Error(
                    axum::http::StatusCode::CONFLICT,
                    "记录已变化，请刷新后核对待办。".into(),
                ));
            }
            404 => return Err(crate::missing()),
            _ => return Err(anyhow::anyhow!("登记未确认，请刷新后核对处理进度和备注。").into()),
        }
        let data = async {
            let mut data = vec![];
            while let Some(chunk) = r.chunk().await? {
                ensure!(data.len() + chunk.len() <= 1024 * 1024, "返回数据过大");
                data.extend_from_slice(&chunk);
            }
            Ok::<Value, anyhow::Error>(serde_json::from_slice(&data)?)
        }
        .await
        .context("读取业务回执失败，请刷新后核对")?;
        Ok(Json(data))
    }
}
fn manager(app: &App) -> Result<&Sandbox> {
    ensure!(
        auth::current().role == "admin",
        "请由演练管理员核对办理进度"
    );
    app.departments
        .as_deref()
        .context("请先使用三场景演练启动器")
}
pub(super) async fn records(State(app): State<App>) -> Reply {
    manager(&app)?.call("?limit=100", None).await
}

// Only personal practice forms can look for another sample. Team members
// should never receive an index of other applicants' orders or invoices.
pub(super) async fn used_samples(State(app): State<App>) -> Reply {
    if auth::current().team {
        return Err(crate::missing());
    }
    // The three ledgers have 20 source IDs each, fewer than the page limit.
    let Json(board) = records(State(app)).await?;
    let rows = board["records"]
        .as_array()
        .context("暂时无法核对演练编号")?;
    let used: Vec<_> = rows
        .iter()
        .filter_map(|row| row["source"].as_str())
        .collect();
    Ok(Json(json!({ "used": used })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Completion {
    key: String,
    revision: i64,
    note: String,
}
pub(super) async fn complete(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(item): Json<Completion>,
) -> Reply {
    let service = manager(&app)?;
    if id.len() != 14
        || !matches!(id.as_bytes()[0], b'C' | b'T' | b'N')
        || id.as_bytes()[1] != b'-'
        || !id.as_bytes()[2..].iter().all(u8::is_ascii_hexdigit)
    {
        return Err(crate::missing());
    }
    let note = item.note.trim();
    if item.revision <= 0 || !(1..=400).contains(&note.chars().count()) || item.key.len() > 32 {
        return Err(anyhow::anyhow!("请填写 1 至 400 字的实际办理结果").into());
    }
    service
        .call(
            &format!("/{id}/complete"),
            Some(json!({"key":item.key,"revision":item.revision,
        "note":format!("{} · {note}",auth::principal())})),
        )
        .await
}

// Only registrations provisioned for this process, with their matching
// credentials, may appear as one-click practice tools.
pub(super) fn connected(app: &App, keys: &tools::Keyring) -> HashSet<String> {
    let Some(desk) = &app.departments else {
        return HashSet::new();
    };
    desk.operations
        .keys()
        .filter(|id| keys.get(*id) == Some(&desk.key))
        .cloned()
        .collect()
}

impl Sandbox {
    // Never attach a practice form to a modified graph that writes elsewhere.
    pub(crate) fn guide(&self, flow: &Flow) -> Option<Value> {
        let mut routes = vec![];
        for n in &flow.graph.as_ref()?.nodes {
            match &n.action {
                Action::Tool { tool_id, .. } => routes.push(*self.operations.get(tool_id)?),
                Action::AgentTool { .. }
                | Action::Agent { .. }
                | Action::Generate {}
                | Action::Retrieve {} => return None,
                Action::Approval {
                    notify: Some(_), ..
                } => return None,
                _ => {}
            }
        }
        let s = CATALOG
            .iter()
            .find(|s| routes.iter().copied().eq(s.ops.iter().map(|op| op.route)))?;
        Some(
            json!({"id":s.id,"samples":s.samples(&s.guards(s.default)).ok()?.iter().map(|row|json!({
            "label":row["label"],"question":row["question"]})).collect::<Vec<_>>() }),
        )
    }

    // Called only on the owner-scoped receipt for a matching publication.
    // Use the confirmed POST receipt, never an ID supplied by a caller or a
    // rearranged final workflow output. Internal task notes stay private.
    pub(crate) async fn progress(&self, result: &Value, public: &mut Value) {
        let approval = &result["approval"];
        let receipt = &approval["write_receipt"];
        if result["status"] != "succeeded" || receipt["http_status"] != 201 {
            return;
        }
        let Some(tool) = approval["tool"]["id"]
            .as_str()
            .and_then(|id| self.operations.get(id))
        else {
            return;
        };
        let prefix = match *tool {
            "tickets" => "T-",
            "claims" => "C-",
            "onboardings" => "N-",
            _ => return,
        };
        let Some(record) = receipt["output"]
            .as_str()
            .and_then(|body| serde_json::from_str::<Value>(body).ok())
        else {
            return;
        };
        let Some(id) = record["id"].as_str().filter(|v| {
            v.starts_with(prefix)
                && v.len() == 14
                && v.as_bytes()[2..].iter().all(u8::is_ascii_hexdigit)
        }) else {
            return;
        };
        public["fulfillment"] = json!({"status":"unknown","id":id});
        if let Ok(Json(fresh)) = self.call(&format!("/{id}"), None).await
            && fresh["id"] == id
            && let Some(tasks) = fresh["tasks"].as_array()
            && !tasks.is_empty()
        {
            let steps: Vec<_> = tasks
                .iter()
                .map(|task| json!({"label":task["label"],"done":task["done"]==true}))
                .collect();
            public["fulfillment"] = json!({"id":id,"status":fresh["status"],"tasks":steps});
        }
    }
}
