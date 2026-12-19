//! Installable internal workflows. Only definitions from this catalog can
//! be installed. Never silently replace a team's edited copy or publish it.
use crate::{App, Flow, Reply, drafts, missing};
use anyhow::Result;
use axum::{
    Json, Router,
    extract::{Path, State},
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior};
use serde_json::json;

struct Template {
    id: &'static str,
    name: &'static str,
    category: &'static str,
    description: &'static str,
    fields: &'static [(&'static str, &'static str, &'static str)],
}
const CATALOG: &[Template] = &[
    Template {
        id: "stock",
        name: "智能补货",
        category: "库存",
        description: "查库存、核对调拨或采购建议，逐笔提交审批。",
        fields: &[],
    },
    Template {
        id: "purchase",
        name: "采购申请",
        category: "采购",
        description: "登记物料和预算，交由审批人核对采购必要性。",
        fields: &[
            ("物料及规格", "如 27 英寸显示器", "text"),
            ("采购数量", "件", "number"),
            ("预算总额（元）", "含税金额", "number"),
            ("用途", "项目和使用部门", "text"),
        ],
    },
    Template {
        id: "expense",
        name: "费用报销",
        category: "财务",
        description: "核对费用归属、日期和报销金额，留下审核记录。",
        fields: &[
            ("费用项目", "如 差旅交通", "text"),
            ("发生日期", "", "date"),
            ("金额（元）", "凭证合计", "number"),
            ("说明", "事由和凭证编号", "text"),
        ],
    },
    Template {
        id: "leave",
        name: "请假申请",
        category: "人事",
        description: "登记假期起止日期和交接安排，提交内部审批。",
        fields: &[
            ("假期类型", "如 年假", "text"),
            ("开始日期", "", "date"),
            ("结束日期", "", "date"),
            ("工作交接", "交接人和安排", "text"),
        ],
    },
    Template {
        id: "discount",
        name: "销售折扣",
        category: "销售",
        description: "提交客户编号、报价与折扣原因，核对优惠方案。",
        fields: &[
            ("客户编号", "客户系统中的编号", "text"),
            ("原价（元）", "原始报价", "number"),
            ("优惠价（元）", "本次报价", "number"),
            ("折扣原因", "适用条件和期限", "text"),
        ],
    },
    Template {
        id: "ticket",
        name: "售后处理",
        category: "客服",
        description: "整理客户问题和拟处理方案，审核后再办理。",
        fields: &[
            ("订单号", "关联销售订单", "text"),
            ("客户问题", "问题描述", "text"),
            ("处理方案", "需审核的具体措施", "text"),
        ],
    },
];

pub fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS installed_templates(
        template TEXT PRIMARY KEY, workflow INTEGER NOT NULL UNIQUE);
        CREATE TRIGGER IF NOT EXISTS remove_install AFTER DELETE ON workflows
        BEGIN DELETE FROM installed_templates WHERE workflow=OLD.id; END;",
    )?;
    Ok(())
}
pub fn routes() -> Router<App> {
    Router::new()
        .route("/api/market", get(catalog))
        .route("/api/market/{id}", post(install))
}

async fn catalog(State(app): State<App>) -> Reply {
    let items = app
        .db(|db| {
            let mut installed = db.prepare(
                "SELECT w.id, w.version FROM installed_templates t
             JOIN workflows w ON t.workflow=w.id WHERE t.template=?",
            )?;
            let mut result = Vec::with_capacity(CATALOG.len());
            for t in CATALOG {
                let fields: Vec<_> = t.fields.iter().map(|(label, placeholder, kind)| {
                json!({"label":label, "placeholder":placeholder, "type":kind})
            }).collect();
                let mut item = json!({
                    "id": t.id, "name": t.name, "category": t.category,
                    "description": t.description, "fields": fields
                });
                let row = installed
                    .query_row([t.id], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))
                    .optional()?;
                if let Some((id, version)) = row {
                    item["workflowId"] = json!(id);
                    item["version"] = json!(version);
                    item["modified"] = json!(version != 1);
                }
                result.push(item);
            }
            Ok(result)
        })
        .await?;
    Ok(Json(json!({"items":items})))
}

fn approval_flow(t: &Template) -> Result<Flow> {
    let mut flow = Flow::new(t.name, false);
    flow.steps.clear();
    flow.prompt.clear();
    let prompt = format!(
        "{} · {} 此流程只记录审核结果，不会向外部系统写入。",
        t.name, t.description
    );
    let receipt = format!(
        "{}已通过内部审核。实际业务办理请在对应系统核对。\n{{{{question}}}}",
        t.name
    );
    flow.graph = Some(serde_json::from_value(json!({
        "start": "review",
        "nodes": [
            {"id":"review", "kind":"approval", "prompt":prompt, "next":"receipt"},
            {"id":"receipt", "kind":"template", "text":receipt, "next":"output"}
        ]
    }))?);
    flow.validate()?;
    Ok(flow)
}

async fn install(State(app): State<App>, Path(id): Path<String>) -> Reply {
    let t = CATALOG
        .iter()
        .find(|t| t.id == id && !t.fields.is_empty())
        .ok_or_else(missing)?;
    let workflow = app
        .db(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let existing = tx
                .query_row(
                    "SELECT workflow FROM installed_templates WHERE template=?",
                    [t.id],
                    |r| r.get::<_, i64>(0),
                )
                .optional()?;
            if let Some(id) = existing {
                return Ok(id);
            }
            let id = drafts::insert(&tx, &approval_flow(t)?)?;
            tx.execute(
                "INSERT INTO installed_templates VALUES(?,?)",
                rusqlite::params![t.id, id],
            )?;
            tx.commit()?;
            Ok(id)
        })
        .await?;
    Ok(Json(json!({"workflowId":workflow})))
}
