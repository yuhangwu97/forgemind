//! A business application uses the same versioned definition, approvals and
//! publication scope as any workflow. Record access is projected on the server.
use crate::{App, Flow, Reply, auth, designer, directory, graph::Action, missing, tools};
use anyhow::{Context, Result, ensure};
use axum::{
    Json, Router,
    extract::{Path, Query, State},
    routing::{get, post},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;

mod pages;
mod planner;

pub(crate) fn init(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS application_scope(
        run INTEGER PRIMARY KEY,department TEXT NOT NULL);
        CREATE TRIGGER IF NOT EXISTS forget_application_scope AFTER DELETE ON runs
        BEGIN DELETE FROM application_scope WHERE run=OLD.id; END;
        CREATE TABLE IF NOT EXISTS publication_log(
          id INTEGER PRIMARY KEY, workflow INTEGER NOT NULL, version INTEGER NOT NULL,
          enabled INTEGER NOT NULL, actor TEXT NOT NULL, audience TEXT NOT NULL,
          shared TEXT NOT NULL, created INTEGER NOT NULL DEFAULT(unixepoch()));
        CREATE INDEX IF NOT EXISTS releases_per_app ON publication_log(workflow,id DESC);
        CREATE INDEX IF NOT EXISTS app_records ON runs(workflow,json_extract(data,'$.release'),id DESC) WHERE source='api';")?;
    Ok(())
}
pub(crate) fn routes() -> Router<App> {
    Router::new()
        .route("/api/applications/plan", post(planner::plan))
        .route("/api/published/{id}/records", get(records))
}
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct Layout {
    pub internal: bool,
    columns: Vec<String>,
    details: Vec<String>,
    shared: Vec<String>,
    oldest_first: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pages: Vec<pages::Page>,
}
impl Layout {
    pub(crate) fn department_shared(&self, name: &str) -> bool {
        self.shared.iter().any(|key| key == name)
    }
    pub(crate) fn shares(&self) -> bool {
        !self.shared.is_empty()
    }
}

pub(crate) fn check(db: &Connection, flow: &Flow) -> Result<()> {
    let Some(view) = &flow.workspace else {
        return Ok(());
    };
    let graph = flow.graph.as_ref().context("业务台账需要审批流程")?;
    ensure!(
        graph
            .nodes
            .iter()
            .any(|n| matches!(n.action, Action::Approval { .. })),
        "请设置审批环节后再使用业务台账"
    );
    if view.internal {
        ensure!(
            flow.form.is_some()
                && graph.nodes.len() == 2
                && graph.nodes.iter().all(|n| matches!(
                    n.action,
                    Action::Approval { notify: None, .. } | Action::Template { .. }
                ))
                && graph
                    .nodes
                    .iter()
                    .any(|n| n.id == graph.start && matches!(n.action, Action::Approval { .. })),
            "内部申请只支持表单、人工审批和文字回执。如需写入企业系统，请从业务场景搭建。"
        );
    }
    let form = designer::published_form(flow, &tools::catalog(db)?).context("请先核对业务表单")?;
    let fields = form["input_fields"]
        .as_array()
        .context("没有可展示的字段")?;
    ensure!(
        !fields.is_empty()
            && view.columns.len() <= 8
            && view.details.len() <= 40
            && view.shared.len() <= 40,
        "列表最多 8 列，详情最多 40 项"
    );
    for list in [&view.columns, &view.details, &view.shared] {
        let mut seen = HashSet::new();
        for key in list {
            ensure!(
                seen.insert(key) && fields.iter().any(|f| f["name"] == *key),
                "台账含重复或已删除的字段，请重新选择"
            );
        }
    }
    view.check_pages(fields)?;
    for key in &view.shared {
        let field = fields
            .iter()
            .find(|f| f["name"] == *key)
            .context("未找到该共享字段")?;
        ensure!(
            field["display"]["control"] != "attachment"
                && field["display"]["control"] != "items"
                && (view.details.is_empty()
                    || view.details.contains(key)
                    || view.columns.contains(key)),
            "明细和附件仅限本人及获权经办人员查看。其他共享字段必须在列表或详情中展示。"
        );
    }
    Ok(())
}

// A later transfer must not expose earlier submissions to a new department.
pub(crate) fn capture(db: &Connection, view: &Layout, run: i64, owner: &str) -> Result<()> {
    if view.shares() {
        db.execute(
            "INSERT INTO application_scope(run,department) SELECT ?,department
            FROM member_profiles WHERE name=? AND department<>''",
            params![run, owner],
        )?;
    }
    Ok(())
}

pub(crate) fn log_release(db: &Connection, id: i64, enabled: bool, actor: &str) -> Result<()> {
    db.execute("INSERT INTO publication_log(workflow,version,enabled,actor,audience,shared)
       SELECT id,json_extract(published,'$.version'),?2,?3,?4,coalesce(json_extract(published,'$.flow.workspace.shared'),'[]') FROM workflows WHERE id=?1 AND published IS NOT NULL",
       params![id,enabled,actor,directory::settings(db,id)?.to_string()])?;
    Ok(())
}

pub(crate) fn timeline(db: &Connection, id: i64) -> Result<Vec<Value>> {
    let mut stmt=db.prepare("SELECT version,enabled,actor,audience,created,shared FROM publication_log WHERE workflow=? ORDER BY id DESC LIMIT 8")?;
    let rows=stmt.query_map([id],|r|Ok(json!({"version":r.get::<_,i64>(0)?,"enabled":r.get::<_,bool>(1)?,
        "actor":r.get::<_,String>(2)?,"audience":r.get::<_,String>(3)?,"created":r.get::<_,i64>(4)?,"shared":r.get::<_,String>(5)?})))?;
    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Filter {
    offset: u32,
    q: String,
    status: String,
    mine: bool,
    run: Option<i64>,
    page: String,
}

fn project(form: &[Value], fields: &[String], values: &Value, detail: bool) -> Value {
    let mut row = serde_json::Map::new();
    for key in fields {
        if let Some(v) = values.get(key) {
            let field = form.iter().find(|f| f["name"] == *key);
            let label = field
                .filter(|_| !detail)
                .and_then(|f| crate::forms::review_value(&f["display"], v));
            row.insert(
                key.clone(),
                label.map(Value::String).unwrap_or_else(|| v.clone()),
            );
        }
    }
    Value::Object(row)
}

async fn records(
    State(app): State<App>,
    Path(id): Path<i64>,
    Query(filter): Query<Filter>,
) -> Reply {
    let viewer = auth::current();
    let out=app.db(move|db| {
        let tx=db.transaction()?;
        if !directory::can_use(&tx,id,&viewer)? {return Ok(None);}
        let Some(raw)=tx.query_row("SELECT published FROM workflows WHERE id=? AND published IS NOT NULL",[id],|r|r.get::<_,String>(0)).optional()? else {return Ok(None)};
        let published:Value=serde_json::from_str(&raw)?;
        let flow:Flow=serde_json::from_value(published["flow"].clone())?;
        let Some(view)=&flow.workspace else{return Ok(None)};
        let form=designer::published_form(&flow,&tools::catalog(&tx)?).context("应用字段已变更，请联系管理员")?;
        let fields=form["input_fields"].as_array().context("无业务字段")?;
        let all:Vec<String>=fields.iter().filter_map(|f|f["name"].as_str().map(String::from)).collect();
        let admin=viewer.role=="admin";
        let pages=view.navigation(admin);
        let Some(page)=pages.iter().find(|p|filter.page.is_empty()||filter.page==p.id) else {return Ok(None)};
        let mine=filter.mine||page.scope=="mine";
        let columns=if !page.columns.is_empty() {
            page.columns.clone()
        }else if view.columns.is_empty(){
            all.iter().take(4).cloned().collect()
        }else{view.columns.clone()};
        let group_label=fields.iter().find(|f|f["name"]==page.group_by)
           .map(|f|f["display"]["label"].as_str().unwrap_or(&page.group_by)).unwrap_or("");
        let details=if view.details.is_empty(){all}else{view.details.clone()};
        let mut visible:HashSet<_>=columns.iter().chain(&details).collect();
        if !page.group_by.is_empty() {visible.insert(&page.group_by);}
        let meta=fields.iter().filter(|f|f["name"].as_str().is_some_and(|name|visible.iter().any(|k|k.as_str()==name)))
          .map(|f|json!({"name":f["name"],"label":f["display"]["label"],"section":f["display"]["section"],"control":f["display"]["control"],"priced":f["display"]["priced"],"attachment_host":f["display"]["attachment_host"]})).collect::<Vec<_>>();
        let mut shared=view.shared.clone();
        shared.retain(|key|visible.contains(key));
        ensure!(filter.q.chars().count()<=100,"请输入 100 字以内的关键词");
        let profile=tx.query_row("SELECT department FROM member_profiles WHERE name=?",[&viewer.name],|r|r.get::<_,String>(0)).optional()?.unwrap_or_default();
        let allow_department=!shared.is_empty() && !profile.is_empty() && !mine;
        let bucket=pages::condition(&page.filter);
        // Filter before paging. Never match a term against another employee's
        // hidden field, raw approval, system response or unshared identifier.
        let order=if view.oldest_first{"ASC"}else{"DESC"};
        let sql=format!("WITH eligible AS (
            SELECT id,created,owner,owner=?3 OR ?4 AS full_access,
              json_extract(data,'$.question') AS question,
              json_extract(data,'$.approval.stage_index') AS stage,
              coalesce({delivery},CASE
                WHEN json_extract(data,'$.approval.return_note') IS NOT NULL AND json_extract(data,'$.approval.revision_id') IS NULL THEN 'returned'
                WHEN json_extract(data,'$.approval.write_receipt.http_status')=202 AND json_extract(data,'$.approval.external_reference') IS NULL THEN 'accepted'
                WHEN json_extract(data,'$.status')='succeeded' THEN 'done'
                ELSE json_extract(data,'$.status') END) AS status
            FROM runs WHERE workflow=?1 AND source='api' AND json_extract(data,'$.release')=?2
              AND json_type(data,'$.approval')='object' AND (?5 IS NULL OR id=?5)
              AND (owner=?3 OR (?6=0 AND (?4 OR (?7 AND EXISTS(
               SELECT 1 FROM application_scope sc JOIN member_profiles p ON p.name=runs.owner JOIN members m ON m.name=p.name
               WHERE sc.run=runs.id AND sc.department=?8 AND p.department=?8 AND m.digest IS NOT NULL)))))),
          filtered AS (SELECT * FROM eligible WHERE {bucket} AND (?9='' OR status=?9)
          AND (?10='' OR instr('#'||id,?10)>0 OR EXISTS(SELECT 1 FROM json_each(CASE WHEN json_valid(question) THEN question ELSE '{{}}' END) v
            WHERE v.key IN (SELECT value FROM json_each(CASE WHEN full_access THEN ?11 ELSE ?12 END))
            AND instr(lower(CAST(v.value AS TEXT)),?10)>0)))",delivery=crate::delivery::STATUS_SQL);
        let q=filter.q.trim().to_ascii_lowercase();
        let permitted=json!(visible).to_string();
        let public=json!(shared).to_string();
        let release=published["release"].as_str();
        let metrics=tx.query_row(&format!("{sql}{}",pages::METRICS),params![id,release,viewer.name,admin,filter.run,mine,
            allow_department,profile,filter.status,q,permitted,public,page.group_by], |r|Ok((r.get::<_,String>(0)?, r.get::<_,String>(1)?, r.get::<_,String>(2)?)))?;
        let counts:std::collections::BTreeMap<String,i64>=serde_json::from_str(&metrics.0)?;
        let total:i64=counts.values().sum();
        let trend:Value=serde_json::from_str(&metrics.1)?;
        let buckets:Value=serde_json::from_str(&metrics.2)?;
        let mut stmt=tx.prepare(&format!("{sql} SELECT id,created,owner,full_access,question,stage,status
            FROM filtered ORDER BY id {order} LIMIT 25 OFFSET ?13"))?;
        let mut rows=stmt.query(params![id,release,viewer.name,admin,filter.run,mine,allow_department,profile,filter.status,q,permitted,public,filter.offset])?;
        let mut result=vec![];
        while let Some(r)=rows.next()? {
            let full=r.get::<_,bool>(3)?;
            let values:Value=serde_json::from_str(&r.get::<_,String>(4)?).unwrap_or(Value::Null);
            let rid=r.get::<_,i64>(0)?;
            let requested=if filter.run.is_some(){&details}else{&columns};
            let permitted=requested.iter().filter(|key|full || shared.contains(key)).cloned().collect::<Vec<_>>();
            let mut row=json!({"id":rid,"created":r.get::<_,i64>(1)?,"status":r.get::<_,String>(6)?,
                "stage":r.get::<_,Option<i64>>(5)?,"values":project(fields,&permitted,&values,filter.run.is_some() && full),"shared":!full,
                "mine":r.get::<_,String>(2)?==viewer.name});
            if full {
                row["owner"]=json!(r.get::<_,String>(2)?);
                if filter.run.is_some(){
                    let data=tx.query_row("SELECT data FROM runs WHERE id=?",[rid],|r|r.get::<_,String>(0))?;
                    let record:Value=serde_json::from_str(&data)?;
                    row["delivery"]=json!(crate::delivery::public_progress(&record));
                    row["record_id"]=record["delivery"]["record_id"].clone();
                    row["completed"]=json!(record["approval"]["decisions"].as_array().map(|d|d.len()));
                }
            }
            result.push(row);

        }
        let stages=flow.graph.as_ref().and_then(|g|g.nodes.iter().find_map(|n|match &n.action {
            Action::Approval{prompt,..}=>Some(prompt.stages.iter().map(|s|s.label.clone()).collect::<Vec<_>>()),_=>None
        })).unwrap_or_default();
        Ok(Some(json!({"name":flow.name,"version":published["version"],"items":result,"total":total,"columns":columns,
         "pages":pages,"page":page.id,"counts":counts,"trend":trend,"group_counts":buckets,"group_label":group_label,
         "details":details,"fields":meta,"stages":stages,"sharing":!shared.is_empty() && !profile.is_empty(),"admin":admin,
         "handoff_only":published["handoff_only"]==true || published["handoff_only"]==1})))
    }).await?.ok_or_else(missing)?;
    Ok(Json(out))
}

// Historical receipts retain only status. In particular old form answers,
// tool responses, return instructions and hand-off links are never revived.
pub(crate) fn archive(data: &Value, id: i64, version: i64, created: i64) -> Value {
    let mut row = json!({"id":id,"version":version,"created":created,"archived":true,
        "status":data["status"],"stage_label":data["approval"]["stages"].as_array().and_then(|s|
            s.get(data["approval"]["stage_index"].as_u64().unwrap_or(0) as usize)).map(|s|&s["label"]),
        "accepted":data["status"]=="succeeded" && data["approval"]["external_reference"].is_null() && data["approval"]["write_receipt"]["http_status"]==202});
    if let Some(p) = crate::delivery::public_progress(data) {
        row["delivery"] = json!({"status":p["status"]});
    }
    row
}
