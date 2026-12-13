//! Changes are scoped to a saved draft. The browser carries a signed,
//! short-lived proposal between turns. Preview never mutates the workspace.
mod fields;
mod intent;

use crate::{
    App, Change, Error, Flow, Provider, Reply, approvals, auth, automation, conflict, missing,
    model::{self, Edit},
    retrieval,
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
struct Proposal {
    id: i64,
    version: i64,
    owner: String,
    expires: u64,
    turn: usize,
    edits: Vec<Edit>,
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
            turn: 0,
            edits: vec![],
        }
    }

    fn seal(&mut self, key: &hmac::Key) -> Result<String> {
        self.expires = now()? + 1800;
        let bytes = serde_json::to_vec(self)?;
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
    fn merge(&mut self, edits: Vec<Edit>) {
        self.turn += 1;
        for e in edits {
            self.edits.retain(|v| v.op != e.op || v.target != e.target);
            self.edits.push(e);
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
    if proposal.turn >= 20 {
        return Err(anyhow!("一次预览最多 20 轮 / Review or restart after 20 edits").into());
    }
    let base = snapshot(&app, id, version).await?;
    let original = fields::Surface::new(&base);
    let current = original.apply(&base, &proposal.edits)?;
    let surface = fields::Surface::new(&current);
    let context = intent::Context::parse(instruction, &surface, &proposal.edits)?;
    let (actions, tokens) = if input.mode == Mode::Ai {
        let (p, secret) = app.provider.read().await.clone();
        if input.expected_provider.as_ref().is_some_and(|v| *v != p) {
            return Err(conflict());
        }
        p.validate()?;
        let _slot = app.slots.try_acquire().map_err(|_| {
            Error(
                StatusCode::TOO_MANY_REQUESTS,
                "模型繁忙，请稍后再试 / Model busy".into(),
            )
        })?;
        let (edits, tokens) = model::edit(
            &p.base,
            &secret,
            &p.model,
            &context.prompt,
            &surface.catalog,
        )
        .await?;
        (context.resolve(Some(edits))?, tokens)
    } else {
        (context.resolve(None)?, None)
    };
    let next = surface.apply(&current, &actions)?;
    let last_changes = surface.diff(&current, &next);
    if last_changes.is_empty() {
        return Err(anyhow!("此设置与当前预览相同 / This change has no effect").into());
    }
    let changes = original.diff(&base, &next);
    proposal.merge(actions);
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
        "proposal":token,"turn":proposal.turn,"changes":changes,"last_changes":last_changes,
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
    let surface = fields::Surface::new(&base);
    let next = surface.apply(&base, &p.edits)?;
    if surface.diff(&base, &next).is_empty() {
        return Err(anyhow!("没有待保存变更 / No changes to save").into());
    }
    // Recreate only the signed field changes. Do not accept a flow from the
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
