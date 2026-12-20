//! Publication audience, personal app shelf and explicit hand-off between
//! two separately reviewed requests. Never dispatch a write from a receipt.
use crate::{
    App, Flow, Reply,
    auth::{self, Identity},
};
use anyhow::{Context, Result, ensure};
use axum::{
    Json, Router,
    extract::{Path, State},
    routing::{get, put},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

mod organization;

pub fn init(db: &Connection) -> Result<()> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS member_profiles(
      name TEXT PRIMARY KEY, department TEXT NOT NULL, position TEXT NOT NULL, manager TEXT);
      CREATE TABLE IF NOT EXISTS app_policy(workflow INTEGER PRIMARY KEY,
      department TEXT NOT NULL, position TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS favorites(owner TEXT NOT NULL, workflow INTEGER NOT NULL,
      PRIMARY KEY(owner, workflow));
      CREATE TABLE IF NOT EXISTS request_links(previous INTEGER PRIMARY KEY, child INTEGER UNIQUE NOT NULL);
      CREATE INDEX IF NOT EXISTS runs_by_app_user ON runs(owner,workflow,id DESC) WHERE source='api';")?;
    organization::init(db)
}

pub fn routes() -> Router<App> {
    Router::new()
        .merge(organization::routes())
        .route("/api/apps", get(apps))
        .route("/api/members/{name}/profile", put(set_profile))
        .route("/api/published/{id}/favorite", put(star))
        .route("/api/published/{id}/handoff/{run}", get(next_step))
}

#[derive(Deserialize, Serialize, Default, Clone, PartialEq)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct Profile {
    department: String,
    position: String,
    manager: Option<String>,
}
fn label(value: &str) -> Result<&str> {
    let s = value.trim();
    ensure!(
        s.chars().count() <= 48 && !s.chars().any(char::is_control),
        "部门和岗位最多 48 字"
    );
    Ok(s)
}
pub fn save_profile(db: &Connection, name: &str, p: &Profile) -> Result<()> {
    let manager = p.manager.as_deref().filter(|m| !m.is_empty());
    if let Some(m) = manager {
        ensure!(m!=name && (m=="admin" || db.query_row(
            "SELECT EXISTS(SELECT 1 FROM members WHERE name=? AND role='reviewer' AND digest IS NOT NULL)",[m],|r|r.get::<_,bool>(0))?),
            "主管必须是另一位在用审批人");
        let cycle:bool=db.query_row("WITH RECURSIVE line(person) AS (VALUES(?)
                UNION SELECT manager FROM member_profiles JOIN line ON name=person WHERE manager IS NOT NULL)
                SELECT EXISTS(SELECT 1 FROM line WHERE person=?)", [m,name],|r|r.get(0))?;
        ensure!(!cycle, "汇报关系不能形成循环");
    }
    write_profile(db, name, p)
}

fn write_profile(db: &Connection, name: &str, p: &Profile) -> Result<()> {
    db.execute("INSERT INTO member_profiles(name,department,position,manager) VALUES(?,?,?,?)
          ON CONFLICT(name) DO UPDATE SET department=excluded.department,position=excluded.position,manager=excluded.manager",
          params![name,label(&p.department)?,label(&p.position)?,p.manager.as_deref().filter(|s|!s.is_empty())])?;
    Ok(())
}
async fn set_profile(
    State(app): State<App>,
    Path(name): Path<String>,
    Json(profile): Json<Profile>,
) -> Reply {
    if !auth::current().team {
        return Err(anyhow::anyhow!("请先启用团队模式").into());
    }
    app.db(move |db| {
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        ensure!(
            tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM members WHERE name=? AND digest IS NOT NULL)",
                [&name],
                |r| r.get::<_, bool>(0)
            )?,
            "成员已停用或不存在"
        );
        save_profile(&tx, &name, &profile)?;
        tx.commit()?;
        Ok(())
    })
    .await?;
    Ok(Json(json!({"updated":true})))
}

#[derive(Deserialize, Serialize, Default)]
#[serde(default, deny_unknown_fields)]
pub struct Audience {
    department: String,
    position: String,
}
pub fn save_audience(db: &Connection, id: i64, p: &Audience) -> Result<()> {
    let department = label(&p.department)?;
    let position = label(&p.position)?;
    ensure!(
        department.is_empty() && position.is_empty()
            || db.query_row(
                "SELECT EXISTS(SELECT 1 FROM members m JOIN member_profiles p ON m.name=p.name
          WHERE m.digest IS NOT NULL AND m.role!='reviewer' AND (?1='' OR p.department=?1)
          AND (?2='' OR p.position=?2))",
                [department, position],
                |r| r.get::<_, bool>(0)
            )?,
        "此部门和岗位没有可使用应用的成员，请检查分发范围"
    );
    db.execute(
        "INSERT OR REPLACE INTO app_policy VALUES(?,?,?)",
        params![id, department, position],
    )?;
    Ok(())
}
pub fn can_use(db: &Connection, id: i64, viewer: &Identity) -> Result<bool> {
    if viewer.role == "admin" {
        return Ok(true);
    }
    Ok(db.query_row("SELECT EXISTS(
        SELECT 1 FROM members m LEFT JOIN member_profiles p ON p.name=m.name
        LEFT JOIN app_policy a ON a.workflow=?1 WHERE m.name=?2 AND m.digest IS NOT NULL AND m.role!='reviewer'
        AND (coalesce(a.department,'')='' OR a.department=p.department)
        AND (coalesce(a.position,'')='' OR a.position=p.position))",
        params![id,viewer.name],|r|r.get(0))?)
}
pub fn settings(db: &Connection, id: i64) -> Result<Value> {
    let result = db
        .query_row(
            "SELECT department,position FROM app_policy WHERE workflow=?",
            [id],
            |r| {
                Ok(Audience {
                    department: r.get(0)?,
                    position: r.get(1)?,
                })
            },
        )
        .optional()?
        .unwrap_or_default();
    Ok(json!(result))
}
pub fn groups(db: &Connection) -> Result<Vec<Value>> {
    let mut stmt=db.prepare("SELECT DISTINCT p.department,p.position FROM member_profiles p JOIN members m ON p.name=m.name
        WHERE m.digest IS NOT NULL AND m.role!='reviewer' ORDER BY 1,2")?;
    Ok(stmt
        .query_map([], |r| {
            Ok(json!({"department":r.get::<_,String>(0)?,"position":r.get::<_,String>(1)?}))
        })?
        .collect::<rusqlite::Result<_>>()?)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Star {
    favorite: bool,
}
async fn star(State(app): State<App>, Path(id): Path<i64>, Json(input): Json<Star>) -> Reply {
    let viewer = auth::current();
    app.db(move |db| {
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        ensure!(
            can_use(&tx, id, &viewer)?
                && tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM workflows WHERE id=? AND published IS NOT NULL)",
                    [id],
                    |r| r.get::<_, bool>(0)
                )?,
            "应用不可用"
        );
        tx.execute(
            if input.favorite {
                "INSERT OR IGNORE INTO favorites VALUES(?,?)"
            } else {
                "DELETE FROM favorites WHERE owner=? AND workflow=?"
            },
            params![viewer.name, id],
        )?;
        tx.commit()?;
        Ok(())
    })
    .await?;
    Ok(Json(json!({"favorite":input.favorite})))
}

pub(crate) fn list(db: &Connection, viewer: &Identity, detailed: bool) -> Result<Vec<Value>> {
    let mut stmt=db.prepare("SELECT w.id,json_extract(w.published,'$.flow.name'),json_extract(w.published,'$.version'),
      f.owner IS NOT NULL, r.created,r.id,json_extract(r.data,'$.status'),
      json_extract(r.data,'$.approval.return_note'),json_extract(r.data,'$.approval.revision_id'),
      json_extract(r.data,'$.approval.external_reference'),json_extract(r.data,'$.approval.write_receipt.http_status'),
      json_extract(w.published,'$.handoff_only') IS 1, json_type(r.data,'$.approval') IS 'object',
      json_type(w.published,'$.flow.workspace') IS 'object',
      CASE WHEN json_extract(r.data,'$.delivery.status')='confirm' AND json_extract(r.data,'$.delivery.due_at')<=unixepoch()
        THEN 'overdue' ELSE json_extract(r.data,'$.delivery.status') END,
      coalesce(json_array_length(w.published,'$.flow.workspace.pages'),0)>0
      FROM workflows w LEFT JOIN favorites f ON f.workflow=w.id AND f.owner=?1
      LEFT JOIN runs r ON r.id=(SELECT id FROM runs WHERE owner=?1 AND source='api' AND workflow=w.id
        AND (json_extract(data,'$.release')=json_extract(w.published,'$.release')) ORDER BY id DESC LIMIT 1)
      WHERE w.published IS NOT NULL ORDER BY w.id")?;
    let mut rows = stmt.query([&viewer.name])?;
    let mut result = Vec::new();
    while let Some(r) = rows.next()? {
        let id = r.get(0)?;
        if !can_use(db, id, viewer)? {
            continue;
        }
        let mut item = json!({"id":id,"name":r.get::<_,String>(1)?});
        if detailed {
            item["version"] = json!(r.get::<_, i64>(2)?);
            item["favorite"] = json!(r.get::<_, bool>(3)?);
            item["recent"] = json!(r.get::<_, Option<i64>>(4)?);
            item["handoff_only"] = json!(r.get::<_, bool>(11)?);
            if r.get::<_, bool>(12)? {
                item["run"] = json!(r.get::<_, Option<i64>>(5)?);
            }
            item["has_workspace"] = json!(r.get::<_, bool>(13)?);
            item["has_pages"] = json!(r.get::<_, bool>(15)?);
            let status = if let Some(phase) = r.get::<_, Option<String>>(14)? {
                Some(phase)
            } else if r.get::<_, Option<String>>(9)?.is_some() {
                Some("reconciled".to_owned())
            } else if r.get::<_, Option<i64>>(10)? == Some(202) {
                Some("accepted".to_owned())
            } else if r.get::<_, Option<String>>(7)?.is_some()
                && r.get::<_, Option<i64>>(8)?.is_none()
            {
                Some("returned".to_owned())
            } else {
                r.get::<_, Option<String>>(6)?
            };
            item["status"] = json!(status);
        }
        result.push(item);
    }
    Ok(result)
}
async fn apps(State(app): State<App>) -> Reply {
    let viewer = auth::current();
    let result = app
        .db(move |db| list(&*db.transaction()?, &viewer, true))
        .await?;
    Ok(Json(json!(result)))
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Handoff {
    target: i64,
    output: String,
    input: String,
    revision: String,
}
pub fn check_handoff(db: &Connection, source: i64, flow: &Flow, h: &Handoff) -> Result<()> {
    ensure!(source != h.target, "请选择另一个已发布的应用");
    let raw: String=db.query_row("SELECT json_extract(published,'$.flow') FROM workflows WHERE id=? AND json_extract(published,'$.release')=?",
      params![h.target,h.revision],|r|r.get(0)).optional()?.context("下一应用已变更，请重新选择")?;
    let target: Flow = serde_json::from_str(&raw)?;
    let form = crate::designer::published_form(&target, &crate::tools::catalog(db)?)
        .context("下一步必须有可填写的业务表单")?;
    ensure!(
        form["input_fields"].as_array().is_some_and(|fields| fields
            .iter()
            .any(|v| v["name"] == h.input
                && v["type"] == "string"
                && v["display"]["extra"] != true)),
        "请指定接收回执的文本字段"
    );
    let nodes = |f: &Flow| {
        json!(f)["graph"]["nodes"]
            .as_array()
            .cloned()
            .unwrap_or_default()
    };
    ensure!(
        [flow, &target]
            .iter()
            .all(|f| nodes(f).iter().any(|v| v["kind"] == "approval")),
        "接续办理的两步都需要人工审批"
    );
    ensure!(
        nodes(flow).iter().any(|n| n["kind"] == "json"
            && n["next"] == "output"
            && n["fields"]
                .as_array()
                .is_some_and(|fs| fs.iter().any(|v| v["name"] == h.output))),
        "请从本次最终结果中选择要传递的字段"
    );
    Ok(())
}

// Only the owner may carry a public result into a second, separately
// authorized form. No approval comments, tokens or tool payloads leave here.
pub(crate) fn handoff(
    db: &Connection,
    viewer: &Identity,
    source: Option<i64>,
    previous: i64,
) -> Result<Option<Value>> {
    let row=db.query_row("SELECT r.workflow,json_extract(w.published,'$.handoff'),json_extract(r.data,'$.structured_output'),l.child
        FROM runs r JOIN workflows w ON w.id=r.workflow LEFT JOIN request_links l ON l.previous=r.id
        WHERE r.id=? AND r.owner=? AND r.source='api' AND json_extract(r.data,'$.status')='succeeded'
        AND coalesce(json_extract(r.data,'$.delivery.status'),'done')='done'
        AND json_extract(r.data,'$.approval.decision')=1 AND json_extract(r.data,'$.approval.write_receipt.http_status') IS NOT 202
        AND json_extract(w.published,'$.release')=json_extract(r.data,'$.release')",
        params![previous,viewer.name],|r| Ok((r.get::<_,i64>(0)?,r.get::<_,Option<String>>(1)?,r.get::<_,Option<String>>(2)?,r.get::<_,Option<i64>>(3)?))).optional()?;
    let Some((id, Some(config), Some(result), child)) = row else {
        return Ok(None);
    };
    let h: Handoff = serde_json::from_str(&config)?;
    if source.is_some_and(|s| s != id)
        || !can_use(db, id, viewer)?
        || !can_use(db, h.target, viewer)?
    {
        return Ok(None);
    }
    let name:Option<String>=db.query_row("SELECT json_extract(published,'$.flow.name') FROM workflows WHERE id=? AND json_extract(published,'$.release')=?",
        params![h.target,h.revision],|r|r.get(0)).optional()?;
    let Some(name) = name else { return Ok(None) };
    let result: Value = serde_json::from_str(&result)?;
    let value = match &result[&h.output] {
        Value::String(s) if !s.trim().is_empty() => s.to_owned(),
        Value::Number(n) => n.to_string(),
        _ => return Ok(None),
    };
    Ok(Some(
        json!({"source":id,"target":h.target,"name":name,"input":h.input,"value":value,"child":child,"previous":previous}),
    ))
}
async fn next_step(State(app): State<App>, Path((source, previous)): Path<(i64, i64)>) -> Reply {
    let viewer = auth::current();
    let info = app
        .db(move |db| handoff(&*db.transaction()?, &viewer, Some(source), previous))
        .await?;
    Ok(Json(json!(info)))
}
pub fn link_run(
    db: &Connection,
    previous: i64,
    target: i64,
    child: i64,
    viewer: &Identity,
) -> Result<()> {
    ensure!(
        db.query_row(
            "SELECT json_extract(data,'$.status')='waiting' FROM runs WHERE id=?",
            [child],
            |r| r.get::<_, bool>(0)
        )?,
        "接续办理未进入审批，请检查申请条件"
    );
    let h = handoff(db, viewer, None, previous)?.context("上一步的申请或应用已失效")?;
    ensure!(h["child"].is_null(), "已发起后续申请，请从原单查看进度");
    check_child(db, &h, target, child, viewer)?;
    db.execute("INSERT INTO request_links VALUES(?,?)", [previous, child])?;
    Ok(())
}
pub fn carry_link(
    db: &Connection,
    original: i64,
    target: i64,
    child: i64,
    viewer: &Identity,
) -> Result<()> {
    if let Some(previous) = db
        .query_row(
            "SELECT previous FROM request_links WHERE child=?",
            [original],
            |row| row.get::<_, i64>(0),
        )
        .optional()?
    {
        let h = handoff(db, viewer, None, previous)?.context("原单或应用已失效")?;
        check_child(db, &h, target, child, viewer)?;
        db.execute(
            "UPDATE request_links SET child=? WHERE previous=?",
            [child, previous],
        )?;
    }
    Ok(())
}
fn check_child(
    db: &Connection,
    h: &Value,
    target: i64,
    child: i64,
    viewer: &Identity,
) -> Result<()> {
    ensure!(h["target"] == target, "下一应用已变更");
    let question:String=db.query_row("SELECT json_extract(data,'$.question') FROM runs WHERE id=? AND source='api' AND owner=? AND workflow=?",
       params![child,viewer.name,target], |row|row.get(0)).optional()?.context("接续办理未进入审批，请检查申请条件")?;
    let form: Value = serde_json::from_str(&question)?;
    ensure!(
        form[h["input"].as_str().context("未指定接续字段")?] == h["value"],
        "原单带入的字段不可更改"
    );

    Ok(())
}

pub fn check_source(
    db: &Connection,
    target: i64,
    viewer: &Identity,
    previous: Option<i64>,
    revision: Option<i64>,
    question: &str,
) -> Result<()> {
    let restricted = db.query_row(
        "SELECT json_extract(published,'$.handoff_only') IS 1 FROM workflows WHERE id=?",
        [target],
        |r| r.get::<_, bool>(0),
    )?;
    let upstream = if let Some(original) = revision {
        ensure!(previous.is_none(), "不能同时修改旧单和发起下一步");
        db.query_row(
            "SELECT previous FROM request_links WHERE child=?",
            [original],
            |row| row.get::<_, i64>(0),
        )
        .optional()?
    } else {
        previous
    };
    if let Some(parent) = upstream {
        let h = handoff(db, viewer, None, parent)?.context("请从有效的原申请继续办理")?;
        ensure!(
            h["target"] == target && h["child"].as_i64() == revision,
            "已发起后续申请或应用已变更，请从原单查看进度"
        );
        let values: Value = serde_json::from_str(question)?;
        ensure!(
            values[h["input"].as_str().context("未指定接续字段")?] == h["value"],
            "原单带入的字段不可更改"
        );
    } else {
        ensure!(!restricted, "请从上一张已完成的申请中继续办理");
    }
    Ok(())
}

// Verify the upstream receipt again at every decision. The application
// may have been withdrawn, or an employee may have switched departments.
pub fn can_continue(db: &Connection, id: i64, run: i64, owner: &str) -> Result<bool> {
    let team = db.query_row("SELECT EXISTS(SELECT 1 FROM workspace_policy)", [], |r| {
        r.get::<_, bool>(0)
    })?;
    let role = if !team || owner == "admin" {
        "admin".to_owned()
    } else {
        let role = db
            .query_row(
                "SELECT role FROM members WHERE name=? AND digest IS NOT NULL",
                [owner],
                |r| r.get::<_, String>(0),
            )
            .optional()?;
        let Some(role) = role else { return Ok(false) };
        role
    };
    let viewer = Identity {
        name: owner.to_owned(),
        role,
        team,
    };
    if !can_use(db, id, &viewer)? {
        return Ok(false);
    }
    let previous = db
        .query_row(
            "SELECT previous FROM request_links WHERE child=?",
            [run],
            |row| row.get::<_, i64>(0),
        )
        .optional()?;
    if let Some(previous) = previous {
        let Some(h) = handoff(db, &viewer, None, previous)? else {
            return Ok(false);
        };
        return Ok(check_child(db, &h, id, run, &viewer).is_ok());
    }
    Ok(true)
}
