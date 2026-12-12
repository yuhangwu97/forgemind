//! Local Qwen3 embedding gateway. No alternate provider or remote fallback.
use std::time::Duration;

use anyhow::{Result, anyhow, ensure};
use reqwest::{Client, RequestBuilder, redirect::Policy};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};

/// Invalidate stored vectors when the model, dimensions or preprocessing change.
pub const MODEL_ID: &str = "qwen3-embedding-0.6b-q8-v1";
pub const DIM: usize = 1024;
const ALIAS: &str = "forge-embed";
const BATCH: usize = 4;
const TASK: &str = "Given a question, retrieve relevant passages that answer the question";

#[derive(Clone)]
pub struct Embedder {
    base: String,
    client: Option<Client>,
}

impl Embedder {
    pub fn new(port: u16) -> Self {
        Self {
            base: format!("http://127.0.0.1:{port}/v1"),
            client: Client::builder()
                .no_proxy()
                .redirect(Policy::none())
                .connect_timeout(Duration::from_secs(1))
                .timeout(Duration::from_secs(30))
                .build()
                .ok(),
        }
    }

    // Check the advertised alias before sending any document or query text.
    async fn checked_client(&self) -> Result<&Client> {
        let client = self
            .client
            .as_ref()
            .ok_or_else(|| anyhow!("无法初始化本地向量服务客户端"))?;
        let req = client
            .get(format!("{}/models", self.base))
            .timeout(Duration::from_millis(1500));
        let models: Value = read_json(req, 64 * 1024).await?;
        ensure!(
            models["data"]
                .as_array()
                .is_some_and(|entries| entries.iter().any(|model| {
                    let dim = &model["meta"]["n_embd"];
                    model["id"] == ALIAS && (dim.is_null() || dim == DIM)
                })),
            "本机端口没有提供 1024 维 forge-embed 模型"
        );
        Ok(client)
    }

    pub async fn available(&self) -> bool {
        self.checked_client().await.is_ok()
    }

    pub async fn documents(&self, texts: &[String]) -> Result<Vec<Vec<f32>>> {
        let mut vectors = Vec::with_capacity(texts.len());
        for batch in texts.chunks(BATCH) {
            let req = self
                .checked_client()
                .await?
                .post(format!("{}/embeddings", self.base))
                .json(&json!({
                    "model": ALIAS,
                    "input": batch,
                    "encoding_format": "float"
                }));
            let result: Embeddings = read_json(req, 256 * 1024).await?;
            vectors.extend(result.ordered(batch.len())?);
        }
        Ok(vectors)
    }

    pub async fn query(&self, text: &str) -> Result<Vec<f32>> {
        let input = format!("Instruct: {TASK}\nQuery: {text}");
        self.documents(&[input])
            .await?
            .pop()
            .ok_or_else(|| anyhow!("未返回查询向量"))
    }
}

// Transport, HTTP and deserialization errors must not retain any part of the
// provider response, since error bodies can echo the original input.
async fn read_json<T: DeserializeOwned>(request: RequestBuilder, limit: usize) -> Result<T> {
    let mut response = request.send().await.map_err(|e| {
        if e.is_timeout() {
            anyhow!("本地向量服务超时")
        } else {
            anyhow!("无法连接本地向量服务")
        }
    })?;
    ensure!(
        response.status().is_success(),
        "本地向量服务 HTTP {}",
        response.status().as_u16()
    );
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| anyhow!("读取向量响应失败"))?
    {
        ensure!(bytes.len() + chunk.len() <= limit, "向量响应超过大小限制");
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| anyhow!("本地向量服务返回格式错误"))
}

#[derive(Deserialize)]
struct Embeddings {
    data: Vec<Embedding>,
}

#[derive(Deserialize)]
struct Embedding {
    index: usize,
    embedding: Vec<f32>,
}

impl Embeddings {
    fn ordered(mut self, expected: usize) -> Result<Vec<Vec<f32>>> {
        ensure!(self.data.len() == expected, "本地向量返回数量错误");
        self.data.sort_unstable_by_key(|v| v.index);
        self.data
            .into_iter()
            .enumerate()
            .map(|(position, item)| {
                ensure!(item.index == position, "本地向量返回序号错误");
                let mut values = item.embedding;
                ensure!(values.len() == DIM, "本地向量维度应为 {DIM}");
                // Accumulate in f64 to avoid overflow and underflow for finite f32 inputs.
                let norm = values
                    .iter()
                    .map(|v| f64::from(*v).powi(2))
                    .sum::<f64>()
                    .sqrt();
                ensure!(
                    norm.is_finite() && norm > 0.0,
                    "本地向量包含非有限值或零向量"
                );
                for value in &mut values {
                    *value = (f64::from(*value) / norm) as f32;
                }
                Ok(values)
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        Json, Router,
        response::Redirect,
        routing::{get, post},
    };
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };
    use tokio::net::TcpListener;

    async fn serve(app: Router) -> Embedder {
        let socket = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = socket.local_addr().unwrap().port();
        tokio::spawn(async move { axum::serve(socket, app).await.unwrap() });
        Embedder::new(port)
    }

    #[tokio::test]
    async fn documents_and_instructed_query() {
        let calls = Arc::new(AtomicUsize::new(0));
        let seen = calls.clone();
        let app = Router::new()
            .route(
                "/v1/models",
                get(|| async { Json(json!({"data":[{"id":"forge-embed"}]})) }),
            )
            .route(
                "/v1/embeddings",
                post(move |Json(body): Json<Value>| {
                    let round = seen.fetch_add(1, Ordering::SeqCst);
                    async move {
                        assert_eq!(body["model"], "forge-embed");
                        let input = body["input"].as_array().unwrap();
                        assert_eq!(input.len(), [4, 2, 1][round]);
                        let data: Vec<_> = input
                            .iter()
                            .enumerate()
                            .rev()
                            .map(|(i, s)| {
                                if round == 2 {
                                    assert_eq!(s, &format!("Instruct: {TASK}\nQuery: 团队成员"));
                                } else {
                                    assert_eq!(s, &format!("原文{}", round * 4 + i));
                                }
                                let mut raw = vec![0.0; DIM];
                                raw[i] = 3.0;
                                raw[DIM - 1] = 4.0;
                                json!({"index":i,"embedding":raw})
                            })
                            .collect();
                        Json(json!({"data":data}))
                    }
                }),
            );
        let server = serve(app).await;
        assert!(server.available().await);
        assert!(server.documents(&[]).await.unwrap().is_empty());
        let texts: Vec<_> = (0..6).map(|i| format!("原文{i}")).collect();
        let vectors = server.documents(&texts).await.unwrap();
        assert_eq!(vectors.len(), 6);
        for (i, v) in vectors.iter().enumerate() {
            assert_eq!(v[i % 4], 0.6);
            assert_eq!(v[DIM - 1], 0.8);
        }
        assert_eq!(server.query("团队成员").await.unwrap(), vectors[0]);
        assert_eq!(calls.load(Ordering::SeqCst), 3);
    }

    #[test]
    fn rejects_invalid_vectors_and_mismatched_batches() {
        for raw in [
            vec![1.0; DIM - 1],
            vec![f32::INFINITY; DIM],
            vec![f32::NAN; DIM],
            vec![0.0; DIM],
        ] {
            let bad = Embedding {
                index: 0,
                embedding: raw,
            };
            assert!(Embeddings { data: vec![bad] }.ordered(1).is_err());
        }
        for indices in [vec![0], vec![0, 0], vec![0, 2]] {
            let data = indices
                .into_iter()
                .map(|index| Embedding {
                    index,
                    embedding: vec![1.; DIM],
                })
                .collect();
            assert!(Embeddings { data }.ordered(2).is_err());
        }
    }

    #[tokio::test]
    async fn rejects_wrong_service_and_redirects_before_sending_text() {
        let calls = Arc::new(AtomicUsize::new(0));
        for models in [
            get(|| async { Json(json!({"data":[{"id":"qwen-local"}]})) }),
            get(|| async { Json(json!({"data":[{"id":"forge-embed","meta":{"n_embd":768}}]})) }),
            get(|| async { Redirect::temporary("/other") }),
            get(|| async { "x".repeat(65537) }),
        ] {
            let seen = calls.clone();
            let app = Router::new()
                .route("/v1/models", models)
                .route(
                    "/other",
                    get(|| async { Json(json!({"data":[{"id":"forge-embed"}]})) }),
                )
                .route(
                    "/v1/embeddings",
                    post(move || async move {
                        seen.fetch_add(1, Ordering::SeqCst);
                    }),
                );
            let server = serve(app).await;
            assert!(!server.available().await);
            let err = server.query("private").await.unwrap_err();
            assert!(!format!("{err:#}").contains("private"));
        }
        assert_eq!(calls.load(Ordering::SeqCst), 0);
    }
}
