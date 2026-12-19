//! Document upload, index maintenance and retrieval endpoints.
use crate::{App, Reply, missing, rag, retrieval};
use anyhow::{Context, anyhow};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Multipart, Path, State},
    routing::{get, post},
};
use serde::Deserialize;
use serde_json::json;

pub fn routes() -> Router<App> {
    Router::new()
        .route(
            "/api/docs",
            post(upload).layer(DefaultBodyLimit::max(11 * 1024 * 1024)),
        )
        .route("/api/docs/{id}", get(doc).delete(remove_doc))
        .route("/api/index", post(index))
        .route("/api/search", post(search))
}

async fn upload(State(app): State<App>, mut data: Multipart) -> Reply {
    let field = data
        .next_field()
        .await
        .map_err(|_| anyhow!("无法解析上传内容"))?
        .context("请选择文件")?;
    let name = field.file_name().context("缺少文件名")?.to_owned();
    let bytes = field
        .bytes()
        .await
        .map_err(|_| anyhow!("文件读取失败，每份不能超过 10 MiB"))?;
    let d = app.db(move |db| rag::import(db, &name, &bytes)).await?;
    if app.embedder.is_some() {
        app.index.notify()
    }
    Ok(Json(json!(d)))
}
async fn doc(State(app): State<App>, Path(id): Path<i64>) -> Reply {
    let (doc, body) = app
        .db(move |db| rag::get(db, id))
        .await?
        .ok_or_else(missing)?;
    Ok(Json(json!({"doc":doc,"body":body})))
}
async fn remove_doc(State(app): State<App>, Path(id): Path<i64>) -> Reply {
    if !app.db(move |db| rag::delete(db, id)).await? {
        return Err(missing());
    }
    Ok(Json(json!({"deleted":true})))
}
#[derive(Deserialize)]
struct Search {
    query: String,
    k: usize,
    #[serde(default)]
    retrieval: retrieval::Mode,
    #[serde(default)]
    document_ids: Vec<i64>,
}
async fn index(State(app): State<App>) -> Reply {
    let n = app.index.fill(&app).await?;
    Ok(Json(json!({"indexed":n})))
}
async fn search(State(app): State<App>, Json(input): Json<Search>) -> Reply {
    if !(1..=8).contains(&input.k) || input.query.trim().is_empty() || input.query.len() > 16384 {
        return Err(anyhow!("请检查关键词或 Top K").into());
    }
    let hits = retrieval::search(
        &app,
        input.query,
        input.k,
        input.retrieval,
        input.document_ids,
    )
    .await?;
    Ok(Json(json!(hits)))
}
