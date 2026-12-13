//! Changes are scoped to a saved draft. The browser carries a signed,
//! short-lived proposal between turns. Preview never mutates the workspace.
mod bindings;
mod directive;
mod fields;
mod intent;
mod topology;

use crate::{
    App, Change, Error, Flow, Provider, Reply, approvals, auth, automation, conflict, missing,
    model::{self, Edit},
    retrieval,
    tools::{self, Tool},
};
use anyhow::{Context, Result, anyhow, ensure};
use axum::{
    Extension, Json, Router,
    extract::{Path, State},
    http::StatusCode,
    routing::post,
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as BASE64};
use ring::{hmac, rand::SystemRandom};
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::time::{SystemTime, UNIX_EPOCH};

pub fn routes() -> Router<App> {
    // Different processes must never accept one another's proposals.
    let key =
        hmac::Key::generate(hmac::HMAC_SHA256, &SystemRandom::new()).expect("edit signing key");
    Router::new()
        .route("/api/flows/{id}/edits/preview", post(preview))
        .route("/api/flows/{id}/edits/confirm", post(confirm))
        .layer(Extension(key))
}

#[derive(Deserialize, Default, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Mode {
    #[default]
    Ai,
    Local,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Turn {
    version: i64,
    instruction: String,
    proposal: Option<String>,
    #[serde(default)]
    mode: Mode,
    expected_provider: Option<Provider>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Confirm {
    version: i64,
    proposal: String,
    confirm: bool,
}

#[derive(Serialize, Deserialize)]
enum Revision {
    Settings(Vec<Edit>),
    Structure(Vec<topology::Operation>),
}

impl Revision {
    fn apply(&self, flow: &Flow, tools: &[Tool]) -> Result<Flow> {
        match self {
            Self::Settings(edits) => fields::Surface::new(flow).apply(flow, edits),
            Self::Structure(changes) => topology::apply(flow, changes, tools),
        }
    }
}

// Reversing all structural changes should also restore the original fixed
// representation, even if the user saves an unrelated field afterwards.
fn restore_linear(base: &Flow, flow: &mut Flow) -> Result<()> {
    if base.graph.is_none()
        && let Some(graph) = &flow.graph
        && serde_json::to_value(graph)? == serde_json::to_value(topology::graph_of(base)?)?
    {
        flow.graph = None;
        flow.steps.clone_from(&base.steps);
    }
    Ok(())
}

fn fingerprint(flow: &Flow) -> Result<String> {
    Ok(BASE64.encode(Sha256::digest(serde_json::to_vec(flow)?)))
}

#[derive(Serialize, Deserialize)]
struct Proposal {
    id: i64,
    version: i64,
    owner: String,
    expires: u64,
    revisions: Vec<Revision>,
    expected: String,
    focus: Option<String>,
}

fn now() -> Result<u64> {
    Ok(SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs())
}
impl Proposal {
    fn new(id: i64, version: i64) -> Self {
        Self {
            id,
            version,
            owner: auth::principal(),
            expires: 0,
            revisions: vec![],
            expected: String::new(),
            focus: None,
        }
    }

    fn seal(&mut self, key: &hmac::Key) -> Result<String> {
        self.expires = now()? + 1800;
        let bytes = serde_json::to_vec(self)?;
        ensure!(
            bytes.len() <= 96 * 1024 - 64,
            "变更过多，请分批确认 / Review these edits in smaller batches"
        );
        let sig = hmac::sign(key, &bytes);
        Ok(format!(
            "{}.{}",
            BASE64.encode(&bytes),
            BASE64.encode(sig.as_ref())
        ))
    }
    fn open(token: &str, key: &hmac::Key, id: i64, version: i64) -> Result<Self> {
        const INVALID: &str = "预览已失效，请重新生成 / Invalid preview. Generate a new preview.";
        ensure!(token.len() <= 128 * 1024, INVALID);
        let (encoded, tag) = token.split_once('.').context(INVALID)?;
        let data = BASE64.decode(encoded).context(INVALID)?;
        hmac::verify(key, &data, &BASE64.decode(tag).context(INVALID)?)
            .map_err(|_| anyhow!(INVALID))?;
        let p: Self = serde_json::from_slice(&data)?;
        ensure!(
            p.id == id
                && p.version == version
                && p.owner == auth::principal()
                && p.expires > now()?,
            INVALID
        );
        Ok(p)
    }
    // Node insertion/deletion can change scalar aliases. Replay turns in order,
    // resolving the aliases against the very same graph the user saw.
    fn replay(&self, base: &Flow, tools: &[Tool]) -> Result<Flow> {
        let mut current = base.clone();
        for revision in &self.revisions {
            current = revision.apply(&current, tools)?;
            restore_linear(base, &mut current)?;
        }
        ensure!(
            self.revisions.is_empty() || fingerprint(&current)? == self.expected,
            "预览内容已变化，请重新预览 / Preview changed, please regenerate"
        );
        Ok(current)
    }
    fn history(&self) -> Vec<Edit> {
        let mut result = vec![];
        for revision in &self.revisions {
            match revision {
                Revision::Settings(edits) => result.extend(edits.iter().cloned()),
                Revision::Structure(_) => result.clear(),
            }
        }
        result
    }
    async fn tools(&self, app: &App, structural: bool) -> Result<Vec<Tool>, Error> {
        if structural
            || self
                .revisions
                .iter()
                .any(|v| matches!(v, Revision::Structure(_)))
        {
            Ok(app.db(|db| tools::catalog(db)).await?)
        } else {
            Ok(vec![])
        }
    }
}

async fn snapshot(app: &App, id: i64, version: i64) -> std::result::Result<Flow, Error> {
    let (saved, data) = app
        .db(move |db| {
            Ok(db
                .query_row(
                    "SELECT version,flow FROM workflows WHERE id=?",
                    [id],
                    |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
                )
                .optional()?)
        })
        .await?
        .ok_or_else(missing)?;
    if saved != version {
        return Err(conflict());
    }
    let flow: Flow = serde_json::from_str(&data).context("无法读取工作流")?;
    flow.validate()?;
    Ok(flow)
}

async fn preview(
    State(app): State<App>,
    Extension(key): Extension<hmac::Key>,
    Path(id): Path<i64>,
    Json(input): Json<Turn>,
) -> Reply {
    let instruction = input.instruction.trim();
    if !(1..=1000).contains(&instruction.chars().count()) {
        return Err(anyhow!("请输入 1 到 1000 字的修改要求 / Enter 1–1000 characters").into());
    }
    let version = input.version;
    let mut proposal = match &input.proposal {
        Some(token) => Proposal::open(token, &key, id, version)?,
        None => Proposal::new(id, version),
    };
    if proposal.revisions.len() >= 20 {
        return Err(anyhow!("一次预览最多 20 轮 / Review or restart after 20 edits").into());
    }
    let base = snapshot(&app, id, version).await?;
    let request = directive::Request::detect(instruction);
    let tools = proposal.tools(&app, request.is_some()).await?;
    let current = proposal.replay(&base, &tools)?;
    let ai = if input.mode == Mode::Ai {
        let (p, secret) = app.provider.read().await.clone();
        if input.expected_provider.as_ref().is_some_and(|v| *v != p) {
            return Err(conflict());
        }
        p.validate()?;
        let slot = app.slots.try_acquire().map_err(|_| {
            Error(
                StatusCode::TOO_MANY_REQUESTS,
                "模型繁忙，请稍后再试 / Model busy".into(),
            )
        })?;
        Some((p, secret, slot))
    } else {
        None
    };
    let (revision, tokens) = if let Some(req) = request {
        let graph = topology::graph_of(&current)?;
        let focus = proposal.focus.as_deref();
        let (suggestion, tokens) = if let Some((p, secret, _slot)) = ai {
            let kinds = graph
                .nodes
                .iter()
                .map(|n| n.action.step())
                .collect::<Vec<_>>();
            let (action, tokens) = model::structure(
                &p.base,
                &secret,
                &p.model,
                instruction,
                &kinds,
                req.candidate(),
            )
            .await?;
            (Some(action), tokens)
        } else {
            (None, None)
        };
        (
            Revision::Structure(req.plan(&graph, &tools, focus, suggestion.as_deref())?),
            tokens,
        )
    } else {
        let surface = fields::Surface::new(&current);
        let context = intent::Context::parse(instruction, &surface, &proposal.history())?;
        let (edits, tokens) = if let Some((p, secret, _slot)) = ai {
            let (edits, tokens) = model::edit(
                &p.base,
                &secret,
                &p.model,
                &context.prompt,
                &surface.catalog,
            )
            .await?;
            (Some(edits), tokens)
        } else {
            (None, None)
        };
        (Revision::Settings(context.resolve(edits)?), tokens)
    };
    let mut next = revision.apply(&current, &tools)?;
    let last_changes = fields::diff(&current, &next);
    restore_linear(&base, &mut next)?;
    if last_changes.is_empty() {
        return Err(anyhow!("此设置与当前预览相同 / This change has no effect").into());
    }
    let changes = fields::diff(&base, &next);
    if let Revision::Structure(ops) = &revision {
        if let Some(kind) = ops.last().and_then(topology::Operation::inserted_kind) {
            proposal.focus = last_changes
                .iter()
                .rev()
                .find(|d| d["op"] == "add_node" && d["field"] == kind)
                .and_then(|d| d["node_id"].as_str())
                .map(str::to_owned);
        } else if !next.graph.as_ref().is_some_and(|g| {
            g.nodes
                .iter()
                .any(|n| Some(&n.id) == proposal.focus.as_ref())
        }) {
            proposal.focus = None;
        }
    }
    proposal.revisions.push(revision);
    proposal.expected = fingerprint(&next)?;
    let token = proposal.seal(&key)?;
    let channel = fields::channel(&next);
    let notification = channel.map(|bot| json!({"channel":bot,"ready":automation::bot_ready(bot)}));
    // Model inference may take some time. Reject stale turns before returning
    // a preview and repeat the optimistic lock in the normal save transaction.
    let viewer = auth::current();
    let checked = app
        .db(move |db| {
            let tx = db.unchecked_transaction()?;
            let current: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM workflows WHERE id=? AND version=?)",
                [id, version],
                |row| row.get(0),
            )?;
            if !current {
                return Ok(None);
            }
            retrieval::check_scope(&tx, &next.document_ids)?;
            approvals::check_bindings(&tx, &next)?;
            let waiting = tx.query_row(
                "SELECT count(*) FROM runs
                 WHERE workflow=? AND version=? AND source!='api'
                   AND json_extract(data,'$.status')='waiting' AND (?3 IS NULL OR owner=?3)",
                rusqlite::params![
                    id,
                    version,
                    (viewer.role == "editor").then_some(viewer.name)
                ],
                |row| row.get::<_, usize>(0),
            )?;
            Ok(Some((next, waiting)))
        })
        .await?
        .ok_or_else(conflict)?;
    Ok(Json(json!({
        "version":version,"flow":checked.0,"pending_approvals":checked.1,"notification":notification,
        "proposal":token,"turn":proposal.revisions.len(),"changes":changes,"last_changes":last_changes,
        "source":if input.mode==Mode::Ai{"ai"}else{"local"},"tokens":tokens
    })))
}

async fn confirm(
    State(app): State<App>,
    Extension(key): Extension<hmac::Key>,
    Path(id): Path<i64>,
    Json(input): Json<Confirm>,
) -> Reply {
    if !input.confirm {
        return Err(anyhow!("需要确认变更 / Confirmation required").into());
    }
    let p = Proposal::open(&input.proposal, &key, id, input.version)?;
    let base = snapshot(&app, id, p.version).await?;
    let tools = p.tools(&app, false).await?;
    let next = p.replay(&base, &tools)?;
    if fields::diff(&base, &next).is_empty() {
        return Err(anyhow!("没有待保存变更 / No changes to save").into());
    }
    // Recreate only the signed operations. Do not accept a flow from the
    // client, re-run the model, or touch the published snapshot here.
    let _ = crate::save(
        State(app),
        Path(id),
        Json(Change {
            version: Some(p.version),
            flow: Some(json!(next)),
            yaml: None,
        }),
    )
    .await?;
    Ok(Json(json!({"id":id,"version":p.version+1})))
}
