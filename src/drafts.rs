//! Validation and transactional writes shared by the canvas, imports, version
//! history and server-generated edits. No HTTP extractors or response bodies.
use crate::{App, Error, Flow, approvals, conflict, retrieval};
use anyhow::{Result, ensure};
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use serde_json::Value;

pub const MAX_BYTES: usize = 256 * 1024;

// Defaults make old definitions readable, but must not silently widen a
// restricted draft's scope when an older client saves it.
pub struct Definition {
    pub flow: Flow,
    pub has_scope: bool,
    pub has_mode: bool,
    has_form: bool,
    has_workspace: bool,
    has_delivery: bool,
}

impl Definition {
    pub fn parse(value: Value) -> Result<Self> {
        let has_scope = value.get("document_ids").is_some();
        let has_mode = value.get("retrieval").is_some();
        let has_workspace = value.get("workspace").is_some();
        let has_form = value.get("form").is_some();
        let has_delivery = value.get("delivery").is_some();
        let flow = serde_json::from_value(value)?;
        validate(&flow)?;
        Ok(Self {
            flow,
            has_scope,
            has_mode,
            has_form,
            has_workspace,
            has_delivery,
        })
    }

    pub async fn save(self, app: &App, id: i64, version: i64) -> Result<(), Error> {
        let saved = app
            .db(move |db| {
                let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
                if !self.has_scope
                    || !self.has_mode
                    || !self.has_workspace
                    || !self.has_form
                    || !self.has_delivery
                    || self.flow.graph.is_none()
                {
                    let raw = tx
                        .query_row(
                            "SELECT flow FROM workflows WHERE id=? AND version=?",
                            [id, version],
                            |row| row.get::<_, String>(0),
                        )
                        .optional()?;
                    let Some(raw) = raw else { return Ok(false) };
                    self.check_previous(&serde_json::from_str(&raw)?)?;
                }
                let changed = update(&tx, id, version, &self.flow)?;
                tx.commit()?;
                Ok(changed)
            })
            .await?;
        if !saved {
            return Err(conflict());
        }
        Ok(())
    }

    fn check_previous(&self, old: &Flow) -> Result<()> {
        ensure!(
            old.graph.is_none() || self.flow.graph.is_some(),
            "不能省略已保存的节点图。如需使用固定流程，请新建工作流。"
        );
        ensure!(
            self.has_scope || old.document_ids.is_empty(),
            "此流程已指定文档，请保留 document_ids。如需改为全部文档，请明确填写 document_ids: []。"
        );
        ensure!(
            self.has_mode || old.retrieval == retrieval::Mode::Keyword,
            "请保留 retrieval 字段并明确指定检索方式。"
        );
        ensure!(
            self.has_form || old.form.is_none(),
            "此流程包含自定义表单，请保留 form。确认恢复默认表单时请传 form: null。"
        );
        ensure!(
            self.has_workspace || old.workspace.is_none(),
            "此流程包含业务台账，请保留台账设置或明确移除。"
        );
        ensure!(
            self.has_delivery || old.delivery.is_none(),
            "此流程含审批后的自动执行，请保留 delivery。确认移除时请传 delivery: null。"
        );
        Ok(())
    }
}

pub fn validate(flow: &Flow) -> Result<()> {
    flow.validate()?;
    ensure!(
        serde_yaml_ng::to_string(flow)?.len() <= MAX_BYTES,
        "工作流配置超过 256 KiB"
    );
    Ok(())
}

// A confirmed edit is a complete definition rebuilt by the server.
pub async fn save_generated(app: &App, id: i64, version: i64, flow: Flow) -> Result<(), Error> {
    validate(&flow)?;
    Definition {
        has_scope: true,
        has_mode: true,
        has_workspace: flow.workspace.is_some(),
        has_form: flow.form.is_some(),
        has_delivery: flow.delivery.is_some(),
        flow,
    }
    .save(app, id, version)
    .await
}

pub fn check_bindings(db: &Connection, flow: &Flow) -> Result<()> {
    retrieval::check_scope(db, &flow.document_ids)?;
    crate::forms::check_bindings(db, flow)?;
    crate::applications::check(db, flow)?;
    approvals::check_bindings(db, flow)
}

// Validate mutable references under the same write lock as the snapshot trigger.
pub fn insert(tx: &Transaction<'_>, flow: &Flow) -> Result<i64> {
    check_bindings(tx, flow)?;
    tx.execute(
        "INSERT INTO workflows(flow) VALUES (?)",
        [serde_json::to_string(flow)?],
    )?;
    Ok(tx.last_insert_rowid())
}

pub fn update(tx: &Transaction<'_>, id: i64, version: i64, flow: &Flow) -> Result<bool> {
    check_bindings(tx, flow)?;
    let n = tx.execute(
        "UPDATE workflows SET flow=?,version=version+1 WHERE id=? AND version=?",
        params![serde_json::to_string(flow)?, id, version],
    )?;
    Ok(n == 1)
}

pub fn pending(db: &Connection, id: i64, version: i64, owner: Option<&str>) -> Result<i64> {
    Ok(db.query_row(
        "SELECT count(*) FROM runs WHERE workflow=?1 AND version=?2 AND source!='api'
         AND json_extract(data,'$.status')='waiting' AND (?3 IS NULL OR owner=?3)",
        params![id, version, owner],
        |r| r.get(0),
    )?)
}
