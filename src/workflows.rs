//! Template preview, working drafts and immutable published snapshots.
use crate::{
    App, Error, Flow, Provider, Reply, conflict,
    drafts::{self, Definition},
    missing,
};
use anyhow::{Context, Result, ensure};
use axum::{
    Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::{get, post, put},
};
use rusqlite::{OptionalExtension, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};

pub fn routes() -> Router<App> {
    Router::new()
        .route("/api/templates", get(templates))
        .route("/api/templates/preview", post(preview))
        .route("/api/flows", post(create))
        .route("/api/flows/{id}", put(save).delete(remove_flow))
        .route("/api/flows/{id}/publish", put(publish))
        .route("/api/published", get(published))
        .route("/api/published/{id}", get(published_app))
        .route("/api/published/{id}/requests", get(my_requests))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    version: Option<i64>,
    flow: Option<Value>,
    yaml: Option<String>,
}
impl Change {
    fn parse(self) -> Result<Definition> {
        let value = match (self.flow, self.yaml) {
            (Some(f), None) => f,
            (None, Some(y)) => {
                ensure!(y.len() <= drafts::MAX_BYTES, "配置文件超过 256 KiB");
                serde_yaml_ng::from_str(&y)?
            }
            _ => anyhow::bail!("只接受一种工作流定义"),
        };
        Definition::parse(value)
    }
}

async fn templates() -> Reply {
    let examples = [
        (
            "工单按关键词交给财务或客服，共用一个摘要。无需模型和文档。",
            include_str!("../examples/ticket-router.yaml"),
            "",
        ),
        (
            "命中资料时调用模型，未命中时提示补充信息。",
            include_str!("../examples/knowledge-router.yaml"),
            "",
        ),
        (
            "汇总带来源的原文，查无结果时给出提示。无需生成模型。",
            include_str!("../examples/source-lookup.yaml"),
            "",
        ),
        (
            "Agent 选择是否查物流，人工核对后创建工单。需绑定 GET、POST 两个工具。",
            include_str!("../examples/order-approval.yaml"),
            "",
        ),
        (
            "把嵌套客户资料转换为标准字段。无需模型或工具，保留数字与数组。",
            include_str!("../examples/normalize-lead.yaml"),
            r#"{"account":{"name":"云杉工作室","tags":["试用","设计"],"seats":12},"channel":"官网"}"#,
        ),
        (
            "根据订单号查商品，再使用商品编号查库存。按顺序绑定订单、库存两个只读工具，均保留完整 JSON。",
            include_str!("../examples/order-inventory.yaml"),
            "FM1024",
        ),
        (
            "将客户与席位数整理成工单，审批后写入，返回结构化回执。绑定创建客服工单，保留完整 JSON。",
            include_str!("../examples/sales-intake.yaml"),
            r#"{"company":"云杉工作室","seats":12}"#,
        ),
        (
            "按商品编号生成库存报告。绑定库存 GET 或只读 MCP stock_lookup，保留完整 JSON。",
            include_str!("../examples/stock-report.yaml"),
            "SKU-7",
        ),
        (
            "模型决定调用顺序，最多查询三次。依次绑定订单查询与库存查询。",
            include_str!("../examples/business-agent.yaml"),
            "先用订单号 FM1024 查订单，再用订单返回的 sku 查询库存",
        ),
    ];
    let mut result = Vec::new();
    for (description, yaml, sample) in examples {
        let flow: Flow = serde_yaml_ng::from_str(yaml).context("内置模板读取失败")?;
        flow.validate()?;
        result.push(json!({"description":description,"flow":flow,"sample":sample}));
    }
    Ok(Json(json!(result)))
}

async fn preview(Json(change): Json<Change>) -> Reply {
    // A template can come from another workspace. Its document IDs are not
    // looked up here. The editor maps them to local documents before creating.
    Ok(Json(json!(change.parse()?.flow)))
}

async fn create(State(app): State<App>, Json(change): Json<Change>) -> Reply {
    let f = change.parse()?.flow;
    let id = app
        .db(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let id = drafts::insert(&tx, &f)?;
            tx.commit()?;
            Ok(id)
        })
        .await?;
    Ok(Json(json!({"id":id})))
}

async fn save(State(app): State<App>, Path(id): Path<i64>, Json(change): Json<Change>) -> Reply {
    let version = change.version;
    let draft = change.parse()?;
    draft.save(&app, id, version.ok_or_else(conflict)?).await?;
    Ok(Json(json!({"id":id})))
}

#[derive(Deserialize)]
struct Removal {
    version: i64,
}

async fn remove_flow(State(app): State<App>, Path(id): Path<i64>, Json(r): Json<Removal>) -> Reply {
    let changed = app
        .db(move |db| {
            Ok(db.execute(
                "DELETE FROM workflows WHERE id=? AND version=?
           AND published IS NULL AND (SELECT count(*) FROM workflows)>1",
                params![id, r.version],
            )?)
        })
        .await?;
    if changed == 0 {
        return Err(Error(
            StatusCode::CONFLICT,
            "只能删除未发布的最新草稿，并需保留至少一个工作流。".into(),
        ));
    }
    Ok(Json(json!({"deleted":true})))
}

#[derive(Deserialize)]
struct Publish {
    review_id: Option<i64>,
    #[serde(default)]
    confirm_sharing: bool,
    expected_pending: Option<(i64, i64)>,
    audience: Option<crate::directory::Audience>,
    handoff_only: Option<bool>,
    handoff: Option<crate::directory::Handoff>,
    expected_provider: Option<Provider>,
    // 0 means unpublished. Legacy clients do not send this precondition.
    expected_published: Option<i64>,
    expected_revision: Option<String>,
    version: i64,
    enabled: bool,
}

// A successful preview never substitutes for a read from the intended system.
// Legacy imports remain usable. The gateway wizard requires evidence for each
// read on the current grant, even when approval uses the raw publish API.
fn check_gateway_release(
    db: &rusqlite::Connection,
    flow: &Flow,
    keys: &crate::tools::Keyring,
) -> Result<()> {
    let Some(graph) = &flow.graph else {
        return Ok(());
    };
    let mut gateway =
        db.prepare("SELECT EXISTS(SELECT 1 FROM tool_gateway_bindings WHERE tool=?)")?;
    for node in &graph.nodes {
        let crate::graph::Action::Tool { tool_id, method } = &node.action else {
            continue;
        };
        if !gateway.query_row([tool_id], |r| r.get::<_, bool>(0))? {
            continue;
        }
        let tool = crate::tools::lookup(db, tool_id)?;
        ensure!(
            keys.contains_key(tool_id),
            "请先为「{}」恢复企业授权",
            tool.name
        );
        if method == "GET" {
            ensure!(
                keys.last_probe(tool_id).is_some_and(|probe| {
                    probe["ok"] == true
                        && probe["kind"] == "passed"
                        && probe["declared_fields"].as_u64().is_some_and(|n| n > 0)
                        && probe["matched_fields"] == probe["declared_fields"]
                }),
                "请先到连接器中心验证「{}」的查询结果，再发布应用。",
                tool.name
            );
        }
    }
    Ok(())
}

async fn publish(State(app): State<App>, Path(id): Path<i64>, Json(input): Json<Publish>) -> Reply {
    let reviewer = crate::auth::principal();
    let default = app.provider.read().await.clone();
    let keys = app.tool_keys.clone().read_owned().await;
    let n = app
        .db(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if let Some(seen)=input.expected_pending {
                ensure!(seen==crate::release::pending_work(&tx,id)?, "在途申请已变化，请刷新后核对再发布 / Open requests changed. Refresh before publishing.");
            }
            let provider = if input.enabled {
                let Some((raw,route)) = tx.query_row(
                    "SELECT flow,provider_route FROM workflows WHERE id=? AND version=?",
                    [id, input.version],
                    |r| Ok((r.get::<_,String>(0)?,r.get::<_,Option<i64>>(1)?)),
                ).optional()? else { return Ok(0) };
                let flow: Flow = serde_json::from_str(&raw)?;
                flow.validate()?;
                drafts::check_bindings(&tx, &flow)?;
                crate::delivery::authorized(&tx, &flow, &keys)?;
                check_gateway_release(&tx, &flow, &keys)?;
                ensure!(!flow.workspace.as_ref().is_some_and(|v| v.shares()) || input.confirm_sharing, "请明确核准本次发布的同部门共享字段");
                let prior_gate:bool=tx.query_row("SELECT json_extract(published,'$.handoff_only') IS 1 FROM workflows WHERE id=?",[id],|r|r.get(0))?;
                if input.handoff_only.unwrap_or(prior_gate) {
                    ensure!(flow.graph.as_ref().is_some_and(|g|g.nodes.iter().any(|n|matches!(n.action,crate::graph::Action::Approval{..})))
                        && crate::designer::published_form(&flow,&crate::tools::catalog(&tx)?).is_some(),"仅接续应用需要审批和表单");
                }
                if let Some(h)=&input.handoff {
                    crate::directory::check_handoff(&tx,id,&flow,h)?;
                }
                let selected = crate::providers::resolve(&tx, route, default, &keys, flow.uses_model())?;
                if input.expected_provider.is_some_and(|current| current != selected.provider) {
                    return Ok(0);
                }
                crate::release::approve(&tx,id,input.review_id,&reviewer)?;
                Some(selected.provider)
            } else {
                crate::applications::log_release(&tx,id,false,&reviewer)?;
                None
            };
            let sql = "UPDATE workflows SET published = CASE WHEN ?1
            THEN json_object('release',lower(hex(randomblob(16))),'version',version,'flow',json(flow),
                'provider',json(?2),'provider_route',provider_route,
                'handoff_only',coalesce(?7,json_extract(published,'$.handoff_only'),0))
            END WHERE id=?3 AND version=?4
            AND (?5 IS NULL OR coalesce(json_extract(published,'$.version'),0)=?5)
            AND (?6 IS NULL OR coalesce(json_extract(published,'$.release'),'')=?6)";
            let n = tx.execute(
                sql,
                params![
                    input.enabled,
                    json!(provider).to_string(),
                    id,
                    input.version,
                    input.expected_published,
                    input.expected_revision,input.handoff_only
                ],
            )?;
            if n==0 {return Ok(0)}
            if input.enabled {
                if let Some(p)=&input.audience {crate::directory::save_audience(&tx,id,p)?;}
                if let Some(h)=input.handoff {
                    tx.execute("UPDATE workflows SET published=json_set(published,'$.handoff',json(?)) WHERE id=?", params![serde_json::to_string(&h)?,id])?;
                }
                crate::applications::log_release(&tx,id,true,&reviewer)?;
            }
            tx.commit()?;
            Ok(n)
        })
        .await?;
    if n == 0 {
        return Err(conflict());
    }
    Ok(Json(json!({"enabled":input.enabled})))
}

async fn published(State(app): State<App>) -> Reply {
    let viewer = crate::auth::current();
    let list = app
        .db(move |db| crate::directory::list(&*db.transaction()?, &viewer, false))
        .await?;
    Ok(Json(json!(list)))
}

// A user's applications can be reopened after leaving the form. Match the
// applicant and current access. Old releases only expose progress.
async fn my_requests(State(app): State<App>, Path(id): Path<i64>) -> Reply {
    let viewer = crate::auth::current();
    let requests = app.db(move |db| {
        let tx=db.transaction()?;
        if !crate::directory::can_use(&tx,id,&viewer)? {return Ok(None);}
        let owner=viewer.name;
        let mut query = tx.prepare(
            "SELECT r.id,r.created,r.data,r.version,json_extract(w.published,'$.release')=json_extract(r.data,'$.release') FROM runs r JOIN workflows w ON w.id=r.workflow
             WHERE w.id=? AND r.source='api' AND r.owner=?
             AND json_type(r.data,'$.approval')='object'
             AND w.published IS NOT NULL
             ORDER BY r.id DESC LIMIT 30",
        )?;
        let mut rows = query.query(params![id, owner])?;
        let mut requests = Vec::new();
        while let Some(row) = rows.next()? {
            let run: Value = serde_json::from_str(&row.get::<_, String>(2)?)?;
            if !row.get::<_,Option<bool>>(4)?.unwrap_or(false) {
                requests.push(crate::applications::archive(&run,row.get(0)?,row.get(3)?,row.get(1)?));
                continue;
            }
            let public = crate::approvals::receipt(&run);
            requests.push(json!({
                "id": row.get::<_,i64>(0)?, "created": row.get::<_,i64>(1)?,
                "version":row.get::<_,i64>(3)?, "question": run["question"], "status": public["status"],
                "stage_label": public["stage_label"], "external_reference": public["external_reference"],
                "delivery": public["delivery"], "accepted": public["accepted"], "return_note":public["return_note"],"revision_id":public["revision_id"],
                "required_count":public["required_count"],"signed_count":public["signed_count"],
            }));
        }
        Ok(Some(requests))
    }).await?.ok_or_else(missing)?;
    Ok(Json(json!(requests)))
}

async fn published_app(State(app): State<App>, Path(id): Path<i64>) -> Reply {
    let desk = app.departments.clone();
    let viewer = crate::auth::current();
    let personal = !viewer.team;
    let info = app
        .db(move |db| {
            let tx=db.transaction()?;
            let db=&*tx;
            if !crate::directory::can_use(db,id,&viewer)? {return Ok(None);}
            let sql = "SELECT json_extract(published,'$.flow.name'),
                              json_extract(published,'$.version'),
                              EXISTS (SELECT 1 FROM json_each(published,'$.flow.graph.nodes') n
                                      WHERE json_extract(n.value,'$.kind') IN ('tool','agent_tool','agent')),
                              EXISTS (SELECT 1 FROM json_each(published,'$.flow.graph.nodes') n
                                      WHERE json_extract(n.value,'$.kind')='approval'),
                              json_extract(published,'$.flow'),
                              EXISTS (SELECT 1 FROM scenario_apps a WHERE a.workflow=workflows.id)
                       FROM workflows WHERE id=? AND published IS NOT NULL";
            let Some((mut info, raw)) = db.query_row(sql, [id], |r| {
                let mut info = json!({
                    "id": id, "name": r.get::<_, String>(0)?, "version": r.get::<_, i64>(1)?
                });
                let mut notice = String::new();
                if r.get::<_, bool>(2)? {
                    notice.push_str("输入可能发送给业务接口。");
                }
                if r.get::<_, bool>(3)? {
                    info["has_review"] = json!(true);
                    notice.push_str("等待审批时请勿重复提交。");
                }
                if !notice.is_empty() {
                    info["notice"] = json!(notice);
                }
                if r.get::<_, bool>(5)? && r.get::<_, bool>(3)? {
                    info["business_scenario"] = json!(true);
                }
                Ok((info, r.get::<_, String>(4)?))
            }).optional()? else { return Ok(None) };
            // Use the published snapshot, even while someone edits a draft.
            let flow: Flow = serde_json::from_str(&raw)?;
            info["has_workspace"]=json!(flow.workspace.is_some());
            info["has_pages"]=json!(flow.workspace.as_ref().is_some_and(|v|v.multipage()));
            if let Some(mut guide) = desk.as_deref().and_then(|d| d.guide(&flow)) {
                guide["can_pick_sample"] = json!(personal);
                info["sandbox_guide"] = guide;
            }
            if let Some(stages) = flow.graph.as_ref().and_then(|graph| {
                graph.nodes.iter().find_map(|node| match &node.action {
                    crate::graph::Action::Approval { prompt, .. } => Some(&prompt.stages),
                    _ => None,
                })
            }) {
                info["handoff_only"]=json!(db.query_row("SELECT json_extract(published,'$.handoff_only') IS 1 FROM workflows WHERE id=?",[id],|r|r.get::<_,bool>(0))?);
                info["has_handoff"]=json!(db.query_row("SELECT json_type(published,'$.handoff') IS 'object' FROM workflows WHERE id=?",[id],|r|r.get::<_,bool>(0))?);
                info["review_steps"] = json!(stages.iter().map(|s| &s.label).collect::<Vec<_>>());
            }
            if flow.graph.is_some()
                && let Some(form) = crate::designer::published_form(&flow, &crate::tools::catalog(db)?)
            {
                info["input_form"] = form;
            }
            Ok(Some(info))
        })
        .await?
        .ok_or_else(missing)?;
    Ok(Json(info))
}
