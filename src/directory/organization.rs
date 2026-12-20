//! Administration of existing identities only. Preview and commit run the
//! same policy checks. No member tokens or form data are read into reports.
use super::{Profile, label, write_profile};
use crate::{App, Reply, auth};
use anyhow::{Result, ensure};
use axum::{
    Json, Router,
    extract::{Path, State},
    routing::{get, post},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as BASE64};
use rusqlite::{Connection, TransactionBehavior};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

pub(super) fn routes() -> Router<App> {
    Router::new()
        .route("/api/directory/profiles", post(preview).put(apply))
        .route("/api/directory/impact/{name}", get(impact))
        .route("/api/directory/audit", get(audit))
}

// All three writes are admin-only. Keep changes with their transactions,
// including single edits, account creation and the existing revoke endpoint.
pub(super) fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS directory_changes(
           id INTEGER PRIMARY KEY, created INTEGER NOT NULL DEFAULT(unixepoch()),
           name TEXT NOT NULL, action TEXT NOT NULL, previous TEXT, current TEXT);
         CREATE TRIGGER IF NOT EXISTS profile_added AFTER INSERT ON member_profiles BEGIN
           INSERT INTO directory_changes(name,action,current) VALUES(NEW.name,'set',
             json_object('department',NEW.department,'position',NEW.position,'manager',NEW.manager));
         END;
         CREATE TRIGGER IF NOT EXISTS profile_changed AFTER UPDATE ON member_profiles
          WHEN OLD.department IS NOT NEW.department OR OLD.position IS NOT NEW.position
               OR OLD.manager IS NOT NEW.manager BEGIN
           INSERT INTO directory_changes(name,action,previous,current) VALUES(NEW.name,'edit',
             json_object('department',OLD.department,'position',OLD.position,'manager',OLD.manager),
             json_object('department',NEW.department,'position',NEW.position,'manager',NEW.manager));
         END;
         CREATE TRIGGER IF NOT EXISTS member_revoked AFTER UPDATE OF digest ON members
          WHEN OLD.digest IS NOT NULL AND NEW.digest IS NULL BEGIN
           INSERT INTO directory_changes(name,action) VALUES(NEW.name,'revoke');
         END;"
    )?;
    Ok(())
}

fn admin() -> Result<()> {
    let user = auth::current();
    ensure!(user.team && user.role == "admin", "仅团队管理员可管理组织");
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Row {
    name: String,
    department: String,
    position: String,
    manager: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Batch {
    rows: Vec<Row>,
    confirmation: Option<String>,
}

async fn preview(State(app): State<App>, Json(batch): Json<Batch>) -> Reply {
    admin()?;
    if batch.confirmation.is_some() {
        return Err(anyhow::anyhow!("请重新预览").into());
    }
    process(app, batch).await
}

async fn apply(State(app): State<App>, Json(batch): Json<Batch>) -> Reply {
    admin()?;
    if batch.confirmation.is_none() {
        return Err(anyhow::anyhow!("请先预览本次调整").into());
    }
    process(app, batch).await
}

async fn process(app: App, batch: Batch) -> Reply {
    if !(1..=200).contains(&batch.rows.len()) {
        return Err(anyhow::anyhow!("请每次提交 1 至 200 行").into());
    }
    let result = app
        .db(move |db| {
            let behavior = if batch.confirmation.is_some() {
                TransactionBehavior::Immediate
            } else {
                TransactionBehavior::Deferred
            };
            let tx = db.transaction_with_behavior(behavior)?;
            let result = prepare(&tx, batch)?;
            tx.commit()?;
            Ok(result)
        })
        .await?;
    Ok(Json(result))
}

struct Published {
    id: i64,
    name: String,
    department: String,
    position: String,
}
impl Published {
    fn matches(&self, p: &Profile) -> bool {
        (self.department.is_empty() || self.department == p.department)
            && (self.position.is_empty() || self.position == p.position)
    }
}

fn prepare(db: &Connection, batch: Batch) -> Result<Value> {
    let members = db
        .prepare(
            "SELECT m.name,m.role,coalesce(p.department,''),coalesce(p.position,''),p.manager
         FROM members m LEFT JOIN member_profiles p ON m.name=p.name WHERE m.digest IS NOT NULL",
        )?
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                (
                    r.get::<_, String>(1)?,
                    Profile {
                        department: r.get(2)?,
                        position: r.get(3)?,
                        manager: r.get(4)?,
                    },
                ),
            ))
        })?
        .collect::<rusqlite::Result<HashMap<_, _>>>()?;
    let apps = db
        .prepare(
            "SELECT w.id,json_extract(w.published,'$.flow.name'),a.department,a.position
         FROM workflows w JOIN app_policy a ON w.id=a.workflow
         WHERE w.published IS NOT NULL AND (a.department!='' OR a.position!='') ORDER BY w.id",
        )?
        .query_map([], |r| {
            Ok(Published {
                id: r.get(0)?,
                name: r.get(1)?,
                department: r.get(2)?,
                position: r.get(3)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let mut graph: HashMap<_, _> = members
        .iter()
        .map(|(name, (_, p))| (name.clone(), p.manager.clone()))
        .collect();
    let mut seen = HashSet::new();
    let mut changes = Vec::new();
    let mut errors = Vec::new();
    let mut updates = Vec::new();
    for (i, row) in batch.rows.into_iter().enumerate() {
        let name = row.name.trim().to_ascii_lowercase();
        let manager = row.manager.trim().to_ascii_lowercase();
        let mut problem = |msg: &str| errors.push(json!({"row":i+1,"name":name,"reason":msg}));
        if !seen.insert(name.clone()) {
            problem("同一成员出现多次");
            continue;
        }
        let Some((role, old)) = members.get(&name) else {
            problem("请先添加成员，或检查账号是否已停用");
            continue;
        };
        if !manager.is_empty()
            && manager != "admin"
            && members
                .get(&manager)
                .is_none_or(|(role, _)| role != "reviewer")
        {
            problem("直属主管须为在用的审批人或管理员");
            continue;
        }
        let (Ok(department), Ok(position)) = (label(&row.department), label(&row.position)) else {
            problem("部门和岗位各限 48 字，不能包含控制字符");
            continue;
        };
        let next = Profile {
            department: department.to_owned(),
            position: position.to_owned(),
            manager: (!manager.is_empty()).then_some(manager),
        };
        graph.insert(name.clone(), next.manager.clone());
        if old == &next {
            continue;
        }
        let mut gained = vec![];
        let mut lost = vec![];
        if role != "reviewer" {
            for app in &apps {
                let target = match (app.matches(old), app.matches(&next)) {
                    (true, false) => &mut lost,
                    (false, true) => &mut gained,
                    _ => continue,
                };
                target.push(format!("#{} {}", app.id, app.name));
            }
        }
        changes.push(
            json!({"name":name,"role":role,"before":old,"after":next,"gained":gained,"lost":lost}),
        );
        updates.push((i + 1, name, next));
    }
    // Validate the final graph, not intermediate rows. Swapping the order
    // of two reporting lines must produce the same result.
    for (row, name, _) in &updates {
        let mut chain = HashSet::new();
        let mut current = name;
        while let Some(Some(manager)) = graph.get(current) {
            if !chain.insert(current) {
                errors.push(json!({"row":row,"name":name,"reason":"汇报关系形成循环，请核对主管"}));
                break;
            }
            current = manager;
        }
    }
    let proof = BASE64.encode(Sha256::digest(serde_json::to_vec(&changes)?));
    if let Some(expected) = batch.confirmation {
        ensure!(
            errors.is_empty() && !updates.is_empty() && proof == expected,
            "名单、主管或应用权限已变化，请重新预览"
        );
        for (_, name, p) in &updates {
            write_profile(db, name, p)?;
        }
        return Ok(json!({"updated":updates.len()}));
    }
    let valid = errors.is_empty() && !updates.is_empty();
    Ok(json!({"errors":errors,"changes":changes,"confirmation":valid.then_some(proof)}))
}

async fn impact(State(app): State<App>, Path(name): Path<String>) -> Reply {
    admin()?;
    let summary = app.db(move |db| {
        let tx = db.transaction()?;
        ensure!(tx.query_row("SELECT EXISTS(SELECT 1 FROM members WHERE name=? AND digest IS NOT NULL)",
            [&name], |r|r.get::<_,bool>(0))?, "成员不可用，请刷新");
        let reports = tx.prepare("SELECT m.name FROM members m JOIN member_profiles p ON p.name=m.name
            WHERE p.manager=? AND m.digest IS NOT NULL ORDER BY m.name")?
            .query_map([&name], |r|r.get::<_,String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        let apps = tx.prepare("SELECT w.id,json_extract(w.published,'$.flow.name')
            FROM workflows w WHERE published IS NOT NULL AND EXISTS(
              SELECT 1 FROM json_each(w.published,'$.flow.graph.nodes') n,
               json_each(n.value,'$.stages') s WHERE json_extract(n.value,'$.kind')='approval'
               AND (json_extract(s.value,'$.reviewer')=?1 OR EXISTS(
                  SELECT 1 FROM json_each(s.value,'$.reviewers') p WHERE p.value=?1)))
            ORDER BY w.id")?.query_map([&name], |r|Ok(format!("#{} {}",r.get::<_,i64>(0)?,r.get::<_,String>(1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let pending = tx.prepare("SELECT id FROM runs WHERE json_extract(data,'$.status') IN ('waiting','processing')
              AND (owner=?1 OR json_extract(data,'$.approval.manager')=?1
                OR EXISTS(SELECT 1 FROM json_each(data,'$.approval.stages') s
                  WHERE json_extract(s.value,'$.reviewer')=?1 OR EXISTS(
                    SELECT 1 FROM json_each(s.value,'$.reviewers') p WHERE p.value=?1))
                OR EXISTS(SELECT 1 FROM json_each(data,'$.approval.handoffs') h
                  WHERE json_extract(h.value,'$.to')=?1 AND json_extract(h.value,'$.attempt')=json_extract(data,'$.approval.attempt')))
              ORDER BY id")?.query_map([&name],|r|r.get::<_,i64>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(json!({"reports":reports,"apps":apps,"pending":pending}))
    }).await?;
    Ok(Json(summary))
}

async fn audit(State(app): State<App>) -> Reply {
    admin()?;
    let rows = app
        .db(|db| {
            let mut stmt = db.prepare(
                "SELECT created,name,action,previous,current
            FROM directory_changes ORDER BY id DESC LIMIT 100",
            )?;
            let mut result = vec![];
            let mut rows = stmt.query([])?;
            while let Some(r) = rows.next()? {
                let parse = |i: usize| -> Result<Value> {
                    Ok(serde_json::from_str(
                        r.get::<_, Option<String>>(i)?.as_deref().unwrap_or("null"),
                    )?)
                };
                result.push(
                    json!({"created":r.get::<_,i64>(0)?,"name":r.get::<_,String>(1)?,
                "action":r.get::<_,String>(2)?,"before":parse(3)?,"after":parse(4)?}),
                );
            }
            Ok(result)
        })
        .await?;
    Ok(Json(json!(rows)))
}
