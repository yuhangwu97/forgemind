//! Explicitly installed practice tools. The reserved .invalid origin is
//! intercepted inside the tool adapter, including for published workflows.
//! No network I/O or separate service is involved.
use crate::{
    App, Reply,
    tools::{self, Registration, Tool},
};
use anyhow::{Context, Result, ensure};
use axum::{Json, extract::State};
use rusqlite::{OptionalExtension, TransactionBehavior};
use serde_json::json;

const PREFIX: &str = "https://practice.forgemind.invalid/";
pub fn is_demo(tool: &Tool) -> bool {
    tool.url.starts_with(PREFIX)
}

fn register_examples(db: &mut rusqlite::Connection) -> Result<Vec<Tool>> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut saved = vec![];
    let specs = [
        (
            "orders",
            "GET",
            "订单查询",
            "order",
            "按订单号查询订单、物流状态和商品编号。Look up an order and its SKU.",
            vec!["/data/found", "/data/status", "/data/sku"],
        ),
        (
            "inventory",
            "GET",
            "库存查询",
            "sku",
            "使用商品编号查可用库存。Check available stock by SKU.",
            vec!["/sku", "/available"],
        ),
        (
            "tickets",
            "POST",
            "创建客服工单",
            "text",
            "创建售后工单，返回工单编号。Create a support ticket.",
            vec!["/data/id"],
        ),
    ];
    for (route, method, label, field, description, output) in specs {
        let url = format!("{PREFIX}{route}");
        let name = format!("练习 · {label}");
        let existing: Option<String> = tx
            .query_row(
                "SELECT id FROM http_tools
             WHERE url=? AND name=? AND method=? AND input_field=?
               AND requires_token=0 AND mcp_tool='' AND result_pointer='' AND body_template=''
             LIMIT 1",
                rusqlite::params![url, name, method, field],
                |r| r.get(0),
            )
            .optional()?;
        let tool = if let Some(id) = existing {
            tools::lookup(&tx, &id)?
        } else {
            let reg: Registration = serde_json::from_value(json!({
                "name":name,"url":url,"method":method,"description":description,
                "input_field":field,"output_fields":output
            }))?;
            tools::register(&tx, reg)?
        };
        saved.push(tool);
    }
    tx.commit()?;
    Ok(saved)
}

pub async fn install(State(app): State<App>) -> Reply {
    let saved = app.db(register_examples).await?;
    Ok(Json(json!(saved)))
}

pub fn invoke(tool: &Tool, input: &str, run_id: Option<i64>) -> Option<Result<String>> {
    let path = tool.url.strip_prefix(PREFIX)?;
    Some((|| {
        ensure!(
            !tool.requires_token
                && tool.mcp_tool.is_empty()
                && tool.body_template.is_empty()
                && tool.request_schema.is_none()
                && tool.result_pointer.is_empty(),
            "练习工具仅支持内置请求格式"
        );
        tools::preview(tool, input)?;
        let value = match (tool.method.as_str(), path) {
            ("GET", "orders") => {
                let sku = match input.trim().to_ascii_uppercase().as_str() {
                    "FM1024" => Some("SKU-7"),
                    "FM2048" => Some("SKU-2"),
                    "FM4096" => Some("SKU-8"),
                    _ => None,
                };
                json!({"data":{"found":sku.is_some(),"status":if sku.is_some(){"confirmed"}else{"not_found"},"sku":sku}})
            }
            ("GET", "inventory") => {
                json!({"sku":input,"available":match input.trim(){"SKU-7"=>12,"SKU-2"=>2,"SKU-8"=>8,_=>anyhow::bail!("练习库存中没有这个商品 / Unknown practice SKU")}})
            }
            ("POST", "tickets") => {
                let rid = run_id.context("练习工单也需要先审批")?;
                json!({"data":{"id":format!("DEMO-{rid}"),"simulation":true}})
            }
            _ => anyhow::bail!("未知的练习工具 / Unknown practice tool"),
        };
        Ok(value.to_string())
    })())
}
