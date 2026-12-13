//! Newline-delimited MCP over stdio. Only published workflows are reachable.
//! The desktop server owns the database, model configuration and run history.
use std::time::Duration;

use anyhow::{Result, anyhow, ensure};
use reqwest::{Client, RequestBuilder, redirect::Policy};
use serde_json::{Value, json};
use tokio::io::{self, AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

const MAX_LINE: usize = 256 * 1024;
const MAX_RESPONSE: usize = 4 * 1024 * 1024;
const MODERN: &str = "2026-07-28";
const LEGACY: &[&str] = &["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

struct Studio {
    client: Client,
    published: String,
}

impl Studio {
    fn connect(port: u16) -> Result<Self> {
        Ok(Self {
            client: Client::builder()
                .redirect(Policy::none())
                .no_proxy()
                .connect_timeout(Duration::from_secs(3))
                .timeout(Duration::from_secs(260))
                .build()?,
            published: format!("http://127.0.0.1:{port}/api/published"),
        })
    }

    async fn tools(&self) -> Result<Value> {
        let flows = request(self.client.get(&self.published)).await?;
        let mut tools = Vec::new();
        for flow in flows.as_array().ok_or_else(|| anyhow!("工作流列表无效"))? {
            let id = flow["id"]
                .as_u64()
                .ok_or_else(|| anyhow!("工作流 ID 无效"))?;
            let name = flow["name"]
                .as_str()
                .ok_or_else(|| anyhow!("工作流名称无效"))?;
            tools.push(json!({
                "name": format!("flow_{id}"),
                "description": format!("运行已发布的 ForgeMind 工作流「{name}」"),
                "inputSchema": {
                    "type": "object",
                    "properties": {"question":{"type":"string","minLength":1,"maxLength":4000}},
                    "required": ["question"],
                    "additionalProperties": false
                }
            }));
        }
        tools.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
        Ok(json!({"tools":tools}))
    }

    async fn run(&self, id: u64, question: &str) -> Result<String> {
        let result = request(
            self.client
                .post(format!("{}/{id}/run", self.published))
                .json(&json!({"question":question})),
        )
        .await?;
        if result["status"] == "waiting" {
            let run = result["id"]
                .as_i64()
                .ok_or_else(|| anyhow!("缺少运行编号"))?;
            return Ok(format!(
                "运行 #{run} 正在等待人工审批。请在 ForgeMind 的审批队列查看进度，请勿重复提交。"
            ));
        }
        // Keep matching passages, prompt configuration, and traces in Studio.
        result["answer"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .map(str::to_owned)
            .ok_or_else(|| anyhow!("工作流没有返回回答"))
    }

    async fn dispatch(&self, message: Value) -> Option<Value> {
        let id = &message["id"];
        if message["jsonrpc"] != "2.0" || !message["method"].is_string() {
            return Some(error(&Value::Null, -32600, "无效的 JSON-RPC 请求"));
        }
        // All notifications, including notifications/initialized, have no response.
        message.get("id")?;
        if !(id.is_string() || id.is_i64() || id.is_u64()) {
            return Some(error(&Value::Null, -32600, "请求 ID 无效"));
        }
        let method = message["method"].as_str()?;
        let params = &message["params"];
        let meta = &params["_meta"]["io.modelcontextprotocol/protocolVersion"];
        let modern = meta == MODERN || method == "server/discover";
        let versions: Vec<_> = std::iter::once(MODERN)
            .chain(LEGACY.iter().copied())
            .collect();
        if !meta.is_null() && meta != MODERN {
            let mut reply = error(id, -32022, "Unsupported protocol version");
            reply["error"]["data"] = json!({"supported":versions,"requested":meta});
            return Some(reply);
        }
        let info = json!({"name":"forgemind","version":env!("CARGO_PKG_VERSION")});
        let mut result = match method {
            "initialize" => {
                let version = params["protocolVersion"]
                    .as_str()
                    .filter(|v| LEGACY.contains(v))
                    .unwrap_or(LEGACY[0]);
                json!({"protocolVersion":version,"capabilities":{"tools":{}},"serverInfo":info})
            }
            "server/discover" => json!({"supportedVersions":versions,"capabilities":{"tools":{}}}),
            "ping" => json!({}),
            "tools/list" => match self.tools().await {
                Ok(tools) => tools,
                Err(err) => return Some(error(id, -32603, &err.to_string())),
            },
            "tools/call" => {
                let Some((flow_id, question)) = arguments(params) else {
                    return Some(error(
                        id,
                        -32602,
                        "需要 flow_<id> 和 1 到 4000 字的 question 字符串",
                    ));
                };
                let (text, failed) = match self.run(flow_id, question).await {
                    Ok(answer) => (answer, false),
                    Err(err) => (err.to_string(), true),
                };
                json!({"content":[{"type":"text","text":text}],"isError":failed})
            }
            _ => return Some(error(id, -32601, "未支持的 MCP 方法")),
        };
        if modern {
            result["resultType"] = json!("complete");
            result["_meta"] = json!({"io.modelcontextprotocol/serverInfo":info});
        }
        Some(json!({"jsonrpc":"2.0","id":id,"result":result}))
    }
}

fn arguments(params: &Value) -> Option<(u64, &str)> {
    let name = params["name"].as_str()?;
    let id = name.strip_prefix("flow_")?.parse::<u64>().ok()?;
    let args = params["arguments"].as_object()?;
    let question = args.get("question")?.as_str()?.trim();
    (id > 0
        && name == format!("flow_{id}")
        && args.len() == 1
        && (1..=4000).contains(&question.chars().count()))
    .then_some((id, question))
}

async fn request(req: RequestBuilder) -> Result<Value> {
    let req = match std::env::var("FORGEMIND_ACCESS_TOKEN") {
        Ok(token) => req.bearer_auth(token),
        Err(_) => req,
    };
    let mut response = req.header("x-forgemind", "1").send().await.map_err(|e| {
        if e.is_timeout() {
            anyhow!("工作流调用超时")
        } else {
            anyhow!("请先在本机启动 ForgeMind Studio 并检查端口")
        }
    })?;
    let status = response.status();
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        ensure!(bytes.len() + chunk.len() <= MAX_RESPONSE, "工作流响应过大");
        bytes.extend_from_slice(&chunk);
    }
    let value: Value = serde_json::from_slice(&bytes)
        .map_err(|_| anyhow!("本地服务响应无效，HTTP {}", status.as_u16()))?;
    if let Some(msg) = value["error"].as_str() {
        return Err(anyhow!("{msg}"));
    }
    ensure!(
        status.is_success(),
        "本地服务请求失败，HTTP {}",
        status.as_u16()
    );
    Ok(value)
}

fn error(id: &Value, code: i32, message: &str) -> Value {
    json!({"jsonrpc":"2.0", "id":id, "error":{"code":code,"message":message}})
}

async fn process(
    studio: &Studio,
    mut input: impl AsyncBufRead + Unpin,
    mut output: impl io::AsyncWrite + Unpin,
) -> Result<()> {
    let mut line = Vec::new();
    loop {
        line.clear();
        let n = (&mut input)
            .take((MAX_LINE + 1) as u64)
            .read_until(b'\n', &mut line)
            .await?;
        if n == 0 {
            return Ok(());
        }
        let reply = if n > MAX_LINE {
            // Drain only the rest of this frame without accumulating it.
            while !line.ends_with(b"\n") {
                line.clear();
                let n = (&mut input)
                    .take(MAX_LINE as u64)
                    .read_until(b'\n', &mut line)
                    .await?;
                if n == 0 {
                    break;
                }
            }
            error(&Value::Null, -32600, "MCP 消息超过 256 KiB")
        } else {
            match serde_json::from_slice(&line) {
                Ok(message) => match studio.dispatch(message).await {
                    Some(reply) => reply,
                    None => continue,
                },
                Err(_) => error(&Value::Null, -32700, "无法解析 JSON"),
            }
        };
        let mut bytes = serde_json::to_vec(&reply)?;
        bytes.push(b'\n');
        output.write_all(&bytes).await?;
        output.flush().await?;
    }
}

pub async fn serve(port: u16) -> Result<()> {
    process(
        &Studio::connect(port)?,
        BufReader::new(io::stdin()),
        io::stdout(),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        Json, Router,
        http::{HeaderMap, StatusCode},
        routing::{get, post},
    };
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn framing_and_handshake() {
        let mut input = vec![b'x'; MAX_LINE + 50];
        input.extend_from_slice(br#"
{
{"jsonrpc":"2.0","id":"init","method":"initialize","params":{"protocolVersion":"2025-06-18"}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":8,"method":"ping"}
{"jsonrpc":"2.0","id":9,"method":"server/discover","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28"}}}
"#);
        let mut out = Vec::new();
        process(&Studio::connect(1).unwrap(), input.as_slice(), &mut out)
            .await
            .unwrap();
        let replies: Vec<Value> = std::str::from_utf8(&out)
            .unwrap()
            .lines()
            .map(|s| serde_json::from_str(s).unwrap())
            .collect();
        assert_eq!(replies.len(), 5);
        assert_eq!(replies[0]["error"]["code"], -32600);
        assert_eq!(replies[1]["error"]["code"], -32700);
        assert_eq!(replies[2]["result"]["protocolVersion"], "2025-06-18");
        assert_eq!(replies[3]["id"], 8);
        assert_eq!(replies[4]["result"]["resultType"], "complete");
    }

    #[tokio::test]
    async fn published_flow_round_trip() {
        let app = Router::new()
            .route(
                "/api/published",
                get(|headers: HeaderMap| async move {
                    assert_eq!(headers["x-forgemind"], "1");
                    Json(json!([{"id":2,"name":"文档助手"}]))
                }),
            )
            .route(
                "/api/published/2/run",
                post(|headers: HeaderMap, Json(body): Json<Value>| async move {
                    assert_eq!(headers["x-forgemind"], "1");
                    assert_eq!(body, json!({"question":"问题"}));
                    Json(json!({"answer":"回答","hits":[{"text":"private"}]}))
                }),
            )
            .route(
                "/api/published/3/run",
                post(|| async {
                    (StatusCode::BAD_REQUEST, Json(json!({"error":"已取消发布"})))
                }),
            );
        let socket = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let studio = Studio::connect(socket.local_addr().unwrap().port()).unwrap();
        tokio::spawn(async move { axum::serve(socket, app).await.unwrap() });
        assert_eq!(studio.tools().await.unwrap()["tools"][0]["name"], "flow_2");
        let call = |name: &str| json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":name,"arguments":{"question":"问题"}}});
        let result = studio.dispatch(call("flow_2")).await.unwrap();
        assert_eq!(result["result"]["content"][0]["text"], "回答");
        assert!(!result.to_string().contains("private"));
        let failed = studio.dispatch(call("flow_3")).await.unwrap();
        assert_eq!(failed["result"]["isError"], true);
        let invalid = studio.dispatch(call("flow_2/x")).await.unwrap();
        assert_eq!(invalid["error"]["code"], -32602);
    }
}
