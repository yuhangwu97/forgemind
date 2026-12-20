//! Reviewed connector contracts. The browser selects action IDs, never an
//! arbitrary URL, HTTP verb, token transport or response mapping.
use super::{
    Registration, Request, Tool, bitable,
    connection::{Application, Grant},
    decode, endpoint, register, validate_token, wecom,
};
use crate::{App, Reply, openapi};
use anyhow::{Context, Result, bail, ensure};
use axum::{Json, extract::State};
use rusqlite::{TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;

const FEISHU: &str = "https://open.feishu.cn";
const DINGTALK: &str = "https://api.dingtalk.com";

#[derive(Serialize)]
struct Action {
    id: &'static str,
    system: &'static str,
    method: &'static str,
    path: &'static str,
    name: &'static str,
    description: &'static str,
}

const ACTIONS: &[Action] = &[
    Action {
        id: bitable::GET,
        system: "feishu",
        method: "GET",
        path: "/open-apis/bitable/v1/apps/{app_token}/tables/{table_id}/records/batch_get",
        name: "查询飞书多维表格记录",
        description: "用记录编号查指定数据表，按勾选的列返回内容。需要读取记录权限和目标表的访问权。",
    },
    Action {
        id: bitable::CREATE,
        system: "feishu",
        method: "POST",
        path: "/open-apis/bitable/v1/apps/{app_token}/tables/{table_id}/records",
        name: "新增飞书多维表格记录",
        description: "审批后向指定数据表新增一行，只写入勾选的列，返回新记录编号。需要新增记录权限和目标表的编辑权。",
    },
    Action {
        id: "feishu_department",
        system: "feishu",
        method: "GET",
        path: "/open-apis/contact/v3/departments/{open_department_id}",
        name: "查询飞书部门",
        description: "按授权的 od- 部门编号核对部门名称。应用需有通讯录基础信息和部门名称读取权限，且该部门在可见范围内。",
    },
    Action {
        id: "approval",
        system: "feishu",
        method: "GET",
        path: "/open-apis/approval/v4/instances/{instance_id}",
        name: "查询飞书审批",
        description: "按审批实例编号查审批名称和状态。需要审批读取权限及相应审批定义的访问权限。",
    },
    Action {
        id: "task",
        system: "feishu",
        method: "GET",
        path: "/open-apis/task/v2/tasks/{task_guid}",
        name: "查询飞书任务",
        description: "用任务 GUID 查询任务标题和编号。应用需有权读取这条任务。",
    },
    Action {
        id: "create_task",
        system: "feishu",
        method: "POST",
        path: "/open-apis/task/v2/tasks",
        name: "创建飞书任务",
        description: "审批后将标题和说明发送给飞书，指派给预设负责人，返回任务 GUID。需要任务写入权限。",
    },
    Action {
        id: "instance",
        system: "dingtalk",
        method: "GET",
        path: "/v1.0/workflow/processInstances",
        name: "查询钉钉审批",
        description: "按审批实例编号查询标题、流程状态和审批结论。需要审批实例读取权限。",
    },
    Action {
        id: "request",
        system: "register",
        method: "GET",
        path: "/requests/{request_id}",
        name: "查询客户需求",
        description: "按需求编号查所属项目和标题。需先启动客户需求台账服务。",
    },
    Action {
        id: "department",
        system: "wecom",
        method: "GET",
        path: wecom::PATH,
        name: "查询企业微信部门",
        description: "按授权编号获取单个部门的名称和上级部门编号。需要部门及名称可见权限，不返回人员信息。",
    },
    Action {
        id: "wecom_member",
        system: "wecom",
        method: "GET",
        path: wecom::MEMBER_PATH,
        name: "核对企业微信成员状态",
        description: "输入成员账号与获准的主部门编号。仅返回匹配成员的编号、主部门和激活状态。企业自建应用需能查看成员及其主部门。",
    },
    Action {
        id: "knowledge",
        system: "loopforge",
        method: "GET",
        path: "/api/v1/knowledge/{id}",
        name: "查询项目知识",
        description: "按知识条目编号查询项目和标题。需先启动 LoopForge。",
    },
    Action {
        id: "delivery",
        system: "loopforge",
        method: "POST",
        path: "/api/v1/deliveries",
        name: "创建交付单",
        description: "审批后根据项目、标题、目标和验收条件创建交付单，返回单据编号。",
    },
    Action {
        id: "contact",
        system: "followup",
        method: "POST",
        path: "/followups",
        name: "登记客户回访",
        description: "根据交付单号和回访计划登记待办。不会向客户发送消息。",
    },
];

pub async fn presets() -> Reply {
    Ok(Json(json!({
        "systems":[
            {"id":"feishu","origin":FEISHU,"fixed":true},
            {"id":"dingtalk","origin":DINGTALK,"fixed":true},
            {"id":"wecom","origin":wecom::ORIGIN,"fixed":true},
            {"id":"register","origin":"http://127.0.0.1:18873","fixed":false},
            {"id":"loopforge","origin":"http://127.0.0.1:8848","fixed":false},
            {"id":"followup","origin":"http://127.0.0.1:18886","fixed":false}
        ],
        "actions":ACTIONS
    })))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Install {
    system: String,
    actions: Vec<String>,
    #[serde(default)]
    origin: String,
    #[serde(default)]
    assignee: String,
    #[serde(default)]
    department_ids: Vec<String>,
    #[serde(default)]
    token: String,
    #[serde(default)]
    application: Option<Application>,
    #[serde(default)]
    bitable: Option<bitable::Table>,
}

fn origin(system: &str, input: &str) -> Result<String> {
    let fixed = match system {
        "feishu" => Some(FEISHU),
        "dingtalk" => Some(DINGTALK),
        "wecom" => Some(wecom::ORIGIN),
        "register" | "loopforge" | "followup" => None,
        _ => bail!("请选择已支持的系统"),
    };
    if let Some(target) = fixed {
        ensure!(input.is_empty() || input == target, "不能替换官方服务地址");
        return Ok(target.into());
    }
    let host = endpoint(input)?.origin().ascii_serialization();
    ensure!(
        input == host || input == format!("{host}/"),
        "请只填写协议、主机名和端口，使用标准地址，不含路径"
    );
    Ok(host)
}

fn definition(action: &Action, host: &str, install: &Install) -> Result<Registration> {
    if let Some(table) = install.bitable.as_ref().and_then(|t| t.scope(action.id)) {
        return table.registration(action.id);
    }
    let reg = match action.system {
        "register" => openapi::bundled_action(
            include_str!("../../examples/request-register.yaml"),
            host.into(),
            action.method,
            action.path,
        )?,
        "followup" => openapi::bundled_action(
            include_str!("../../examples/customer-followup.yaml"),
            host.into(),
            action.method,
            action.path,
        )?,
        "loopforge" => openapi::bundled_action(
            include_str!("../../examples/project-delivery.yaml"),
            format!("{host}/api/v1"),
            action.method,
            action.path.trim_start_matches("/api/v1"),
        )?,
        _ => {
            let (input, fields): (&str, &[&str]) = match action.id {
                "approval" => ("instance_id", &["/title", "/status"]),
                "task" => ("task_guid", &["/id", "/title"]),
                "instance" => ("processInstanceId", &["/title", "/status", "/decision"]),
                "department" => ("", &["/id", "/name", "/parentId"]),
                "feishu_department" => ("", &["/id", "/name"]),
                "wecom_member" => ("", &["/id", "/department_id", "/status"]),
                "create_task" => ("", &["/id", "/title"]),
                _ => bail!("预置操作不存在"),
            };
            let schema = match action.id {
                "feishu_department" => Some(json!({"path":{
                    "type":"object","required":["open_department_id"],
                    "properties":{"open_department_id":{"type":"string","enum":install.department_ids}}
                }})),
                "wecom_member" => Some(json!({"query":{
                    "type":"object","required":["userid","department_id"],
                    "properties":{
                        "userid":{"type":"string","minLength":1,"maxLength":64},
                        "department_id":{"type":"string","enum":install.department_ids}
                    }
                }})),
                "department" => Some(json!({"query":{
                    "type":"object","required":["department_id"],
                    "properties":{"department_id":{"type":"string","enum":install.department_ids}}
                }})),
                "create_task" => Some(json!({"body":{
                    "type":"object", "required":["title","description"], "properties":{
                        "title":{"type":"string","minLength":1,"maxLength":200},
                        "description":{"type":"string","minLength":1,"maxLength":2000},
                        "assignee":{"type":"string","const":install.assignee}
                    }
                }})),
                _ => None,
            };
            Registration {
                name: action.name.into(),
                description: action.description.into(),
                method: action.method.into(),
                url: format!("{host}{}", action.path),
                input_field: input.into(),
                body_template: String::new(),
                path_param: schema.is_none() && action.path.contains('{'),
                mcp_tool: String::new(),
                result_pointer: None,
                request_schema: schema,
                requires_token: true,
                token: None,
                output_fields: fields.iter().map(|s| s.to_string()).collect(),
            }
        }
    };
    ensure!(
        reg.requires_token
            && reg.method == action.method
            && reg.url == format!("{host}{}", action.path),
        "预置接口与服务契约不一致"
    );
    Ok(reg)
}

fn select(input: &Install) -> Result<Vec<(&'static Action, Registration)>> {
    validate_token(&input.token)?;
    let host = origin(&input.system, input.origin.trim())?;
    let read = input.actions.iter().any(|a| a == bitable::GET);
    let write = input.actions.iter().any(|a| a == bitable::CREATE);
    ensure!(
        input.bitable.is_some() == (read || write),
        "请选择多维表格操作，并核对数据表和字段"
    );
    if let Some(table) = &input.bitable {
        table.validate(read, write)?;
        ensure!(
            input.token.is_empty() || !super::echoes(&json!(table), &input.token),
            "表格配置不能包含访问令牌"
        );
    }
    if input.system == "wecom" {
        wecom::validate_grant(&input.department_ids, &input.token)?;
    } else if input.system == "feishu" && input.actions.iter().any(|a| a == "feishu_department") {
        let ids = &input.department_ids;
        ensure!(
            (1..=64).contains(&ids.len())
                && ids.iter().collect::<HashSet<_>>().len() == ids.len()
                && ids.iter().all(|id| {
                    id.strip_prefix("od-").is_some_and(|s| {
                        (1..=61).contains(&s.len())
                            && s.bytes()
                                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
                    }) && (input.token.is_empty() || !id.contains(&input.token))
                }),
            "请设置 1 至 64 个不同的飞书部门编号，使用 od- 开头的开放部门 ID"
        );
    } else {
        ensure!(
            input.department_ids.is_empty(),
            "请先勾选通讯录查询再设置部门范围"
        );
    }
    ensure!(
        !input.actions.is_empty() && input.actions.len() <= ACTIONS.len(),
        "请选择业务操作"
    );
    if input.actions.iter().any(|v| v == "create_task") {
        ensure!(
            input.assignee.starts_with("ou_")
                && (10..=80).contains(&input.assignee.len())
                && input
                    .assignee
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-'),
            "请填写当前飞书应用内负责人的 Open ID（以 ou_ 开头）"
        );
    } else {
        ensure!(input.assignee.is_empty(), "此操作无需指定任务负责人");
    }
    ensure!(
        input.token.is_empty()
            || !(host.contains(&input.token) || input.assignee.contains(&input.token)),
        "服务地址和负责人不能包含令牌"
    );
    let mut seen = HashSet::new();
    input
        .actions
        .iter()
        .map(|id| {
            ensure!(seen.insert(id), "请勿重复选择操作");
            let action = ACTIONS
                .iter()
                .find(|a| a.system == input.system && a.id == id)
                .context("请选择同一系统的预置操作")?;
            Ok((action, definition(action, &host, input)?))
        })
        .collect()
}

pub async fn install_preset(State(app): State<App>, Json(mut input): Json<Install>) -> Reply {
    let selected = select(&input)?;
    let grant = if let Some(application) = input.application.take() {
        if !input.token.is_empty() {
            return Err(anyhow::anyhow!("只能选择一种授权方式").into());
        }
        let host = origin(&input.system, input.origin.trim())?;
        application.check_public(&host)?;
        application.check_public(&input.assignee)?;
        if let Some(table) = &input.bitable {
            application.check_public(&json!(table).to_string())?;
        }
        for id in &input.department_ids {
            application.check_public(id)?;
        }
        Some(Grant::new(&input.system, application, &host).await?)
    } else {
        None
    };
    let mut keys = app.tool_keys.write().await;
    let bitable = input.bitable.take();
    if let Some(table) = &bitable {
        ensure_public_table(&keys, table)?;
    }
    let mut installed = app
        .db(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let mut installed = Vec::new();
            for (action, reg) in selected {
                let exists: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM http_tools WHERE url=? AND method=? AND mcp_tool='')",
                    params![reg.url, reg.method],
                    |r| r.get(0),
                )?;
                ensure!(
                    !exists,
                    "「{}」已存在，请从已接入操作中选择或更新令牌",
                    action.name
                );
                let mut tool = register(&tx, reg)?;
                tool.bitable=bitable.as_ref().and_then(|t| t.scope(action.id));
                tx.execute(
                    "UPDATE http_tools SET preset=?,bitable=? WHERE id=?",
                    params![action.id, json!(tool.bitable).to_string(),tool.id],
                )?;
                tool.preset = action.id.into();
                installed.push(tool);
            }
            tx.commit()?;
            Ok(installed)
        })
        .await?;
    if let Some(grant) = grant {
        for tool in &mut installed {
            keys.bind(&tool.id, grant.clone());
            tool.has_token = true;
        }
    } else if !input.token.is_empty() {
        for tool in &mut installed {
            keys.insert(tool.id.clone(), input.token.clone());
            tool.has_token = true;
        }
    }
    Ok(Json(json!({"tools":installed})))
}

fn ensure_public_table(keys: &super::connection::Keyring, table: &bitable::Table) -> Result<()> {
    ensure!(
        !keys.contains_secret(&json!(table).to_string()),
        "表格配置不能包含已保存的授权资料"
    );
    Ok(())
}

pub(super) fn check_public_scope(tool: &Tool, token: &str) -> Result<()> {
    if let Some(table) = &tool.bitable {
        ensure!(
            token.is_empty() || !super::echoes(&json!(table), token),
            "表格配置不能包含访问令牌"
        );
    }
    Ok(())
}

pub(super) fn check_grant(tool: &Tool, system: &str) -> Result<()> {
    let action = ACTIONS
        .iter()
        .find(|a| a.id == tool.preset && a.system == system)
        .context("请选择同一个企业系统的预置操作")?;
    if matches!(action.id, bitable::GET | bitable::CREATE) {
        bitable::checked(tool)?;
        return Ok(());
    }
    let host = origin(system, "")?;
    ensure!(
        tool.method == action.method && tool.url == format!("{host}{}", action.path),
        "预置操作已变更，请重新接入"
    );
    Ok(())
}

pub(super) fn check_target(tool: &Tool, request: &Request) -> Result<()> {
    let action = ACTIONS
        .iter()
        .find(|a| a.id == tool.preset)
        .context("预置操作不可用")?;
    let target = request.url.origin().ascii_serialization();
    if matches!(action.id, bitable::GET | bitable::CREATE) {
        bitable::checked(tool)?;
        ensure!(
            target == FEISHU && action.method == request.method.as_str(),
            "多维表格请求目标异常"
        );
        return Ok(());
    }
    ensure!(
        origin(action.system, &target)? == target
            && tool.url == format!("{target}{}", action.path)
            && action.method == request.method.as_str()
            && tool.requires_token
            && tool.mcp_tool.is_empty(),
        "操作与预置契约不一致，请重新接入"
    );
    Ok(())
}

// Preview and execution share this conversion. The caller cannot override
// the fixed assignee; the only addition during send is the run's request ID.
pub(super) fn task_body(body: Option<&str>) -> Result<String> {
    let args: Value = serde_json::from_str(body.context("缺少任务参数")?)?;
    Ok(json!({
        "summary":args["title"], "description":args["description"],
        "members":[{"id":args["assignee"],"type":"user","role":"assignee"}]
    })
    .to_string())
}

// Check both the vendor envelope and the typed business receipt. Keep only
// safe fields: full approval records may contain forms, files and comments.
pub(super) fn project(
    tool: &Tool,
    data: &[u8],
    token: Option<&str>,
    url: &reqwest::Url,
) -> Result<Value> {
    let body: Value = serde_json::from_str(&decode(data, "", token)?).context("接口应返回 JSON")?;
    ensure!(
        body["ok"] != false && body["success"] != false,
        "业务系统报告操作失败"
    );
    let result = match tool.preset.as_str() {
        "task"
        | "create_task"
        | "approval"
        | "feishu_department"
        | bitable::GET
        | bitable::CREATE => {
            if body["code"] == 99991663 {
                return Err(anyhow::anyhow!(super::AccessRejected(
                    "飞书访问令牌失效，请核对应用授权".into()
                )));
            }
            ensure!(
                body["code"].as_i64() == Some(0),
                "飞书未确认成功，请核对令牌、应用权限与数据范围"
            );
            let data = &body["data"];
            if matches!(tool.preset.as_str(), bitable::GET | bitable::CREATE) {
                return bitable::project(tool, data, url);
            }
            if tool.preset == "feishu_department" {
                let dept = &data["department"];
                let id = url
                    .path_segments()
                    .and_then(|mut parts| parts.next_back())
                    .filter(|id| id.starts_with("od-"))
                    .context("缺少飞书部门编号")?;
                ensure!(
                    dept["open_department_id"] == id
                        && dept["name"].as_str().is_some_and(|s| !s.trim().is_empty()
                            && s.chars().count() <= 256
                            && !s.chars().any(char::is_control)),
                    "飞书部门编号不匹配或名称不可见，请核对权限和通讯录范围"
                );
                json!({"id":id, "name":dept["name"]})
            } else if tool.preset == "approval" {
                json!({"title":data["approval_name"],"status":data["status"]})
            } else {
                json!({"id":data["task"]["guid"],"title":data["task"]["summary"]})
            }
        }
        "instance" => {
            let record = &body["result"];
            ensure!(
                body["success"] == true || body["success"] == "true",
                "钉钉未确认成功，请核对应用令牌与审批权限"
            );
            json!({"title":record["title"],"status":record["status"],
                   "decision":record["result"].as_str().filter(|s| !s.is_empty()).unwrap_or("UNKNOWN")})
        }
        "request" | "knowledge" => json!({"project_id":body["project_id"],"title":body["title"]}),
        "contact" => json!({"id":body["id"], "delivery_id":body["delivery_id"]}),
        "delivery" => {
            json!({"id":body["id"],"project_id":body["project_id"],"title":body["title"]})
        }
        _ => bail!("预置操作不可用"),
    };
    ensure!(
        tool.output_fields.iter().all(|field| result
            .pointer(field)
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty())),
        "返回内容缺少业务字段或编号"
    );
    Ok(result)
}
