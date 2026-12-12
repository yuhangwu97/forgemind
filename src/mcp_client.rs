//! Outbound MCP tools over Streamable HTTP. A session belongs to exactly one
//! discovery or invocation. Never inherit endpoint credentials across tools.
use crate::{
    App, Reply,
    tools::{self, Tool},
};
use anyhow::{Context, Result, anyhow, bail, ensure};
use axum::{Json, extract::State};
use reqwest::{Client, Method, RequestBuilder, Response, Url, redirect::Policy};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashSet, time::Duration};

const VERSIONS: [&str; 3] = ["2025-11-25", "2025-06-18", "2025-03-26"];
const MAX_FRAME: usize = 1024 * 1024;
const MAX_TOOLS: usize = 100;

pub fn valid_name(name: &str) -> bool {
    (1..=128).contains(&name.len())
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b'.'))
}

// Only consume data events for the outstanding request. Notification frames,
// SSE comments and keepalives can precede a response on a long-lived stream.
fn decode_frame(raw: &[u8], id: u64, stream: bool) -> Result<Option<Value>> {
    let mut frame: Value = serde_json::from_slice(raw).context("MCP 返回了无效 JSON")?;
    ensure!(frame["jsonrpc"] == "2.0", "MCP 返回的协议标识无效");
    if stream && frame.get("id").is_none() && frame["method"].is_string() {
        return Ok(None);
    }
    ensure!(
        frame["id"] == id && frame.get("method").is_none(),
        "MCP 响应编号不匹配"
    );
    ensure!(
        frame.get("error").is_none(),
        "MCP 服务拒绝请求，请核对工具与参数"
    );
    ensure!(frame["result"].is_object(), "MCP 响应缺少结果");
    Ok(Some(frame["result"].take()))
}

#[derive(Default)]
struct Events {
    line: Vec<u8>,
    data: Vec<u8>,
    last_cr: bool,
}
impl Events {
    fn read(&mut self, chunk: &[u8], id: u64) -> Result<Option<Value>> {
        for &b in chunk {
            if b == b'\n' && self.last_cr {
                self.last_cr = false;
                continue;
            }
            self.last_cr = b == b'\r';
            if !matches!(b, b'\r' | b'\n') {
                self.line.push(b);
                continue;
            }
            if self.line.is_empty() && !self.data.is_empty() {
                let value = decode_frame(&self.data, id, true)?;
                self.data.clear();
                if value.is_some() {
                    return Ok(value);
                }
            } else if let Some(payload) = self.line.strip_prefix(b"data:") {
                let payload = payload.strip_prefix(b" ").unwrap_or(payload);
                if !self.data.is_empty() {
                    self.data.push(b'\n');
                }
                self.data.extend(payload);
            }
            self.line.clear();
        }
        Ok(None)
    }
}
async fn response(mut res: Response, id: u64) -> Result<Value> {
    let mime = res
        .headers()
        .get("content-type")
        .and_then(|s| s.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    ensure!(
        matches!(mime.as_str(), "application/json" | "text/event-stream"),
        "MCP 响应格式不受支持"
    );
    let mut events = Events::default();
    let mut data = vec![];
    let mut size = 0;
    while let Some(chunk) = res
        .chunk()
        .await
        .map_err(|_| anyhow!("读取 MCP 响应失败"))?
    {
        size += chunk.len();
        ensure!(size <= MAX_FRAME, "MCP 响应超过 1 MiB");
        if mime == "text/event-stream" {
            if let Some(v) = events.read(&chunk, id)? {
                return Ok(v);
            }
        } else {
            data.extend_from_slice(&chunk)
        }
    }
    if mime == "text/event-stream" {
        bail!("MCP 事件流在返回结果前关闭")
    }
    decode_frame(&data, id, false)?.context("MCP 没有返回结果")
}

struct Session<'a> {
    client: Client,
    url: Url,
    token: Option<&'a str>,
    session: Option<String>,
    version: Option<String>,
    seq: u64,
}
impl<'a> Session<'a> {
    fn new(url: &str, token: Option<&'a str>) -> Result<Self> {
        let url = tools::endpoint(url)?;
        let client = Client::builder()
            .no_proxy()
            .redirect(Policy::none())
            .retry(reqwest::retry::never())
            .connect_timeout(Duration::from_secs(4))
            .timeout(Duration::from_secs(20))
            .build()
            .context("无法初始化 MCP 客户端")?;
        Ok(Self {
            client,
            url,
            token,
            session: None,
            version: None,
            seq: 0,
        })
    }
    fn request(&self, method: Method) -> RequestBuilder {
        let mut r = self
            .client
            .request(method, self.url.clone())
            .header("Accept", "application/json, text/event-stream");
        if let Some(key) = self.token {
            r = r.bearer_auth(key)
        }
        if let Some(session) = &self.session {
            r = r.header("Mcp-Session-Id", session)
        }
        if let Some(version) = &self.version {
            r = r.header("MCP-Protocol-Version", version)
        }
        r
    }
    async fn rpc(
        &mut self,
        method: &str,
        params: Value,
        idempotency: Option<String>,
    ) -> Result<Value> {
        self.seq += 1;
        let id = self.seq;
        let mut req = self
            .request(Method::POST)
            .json(&json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}));
        if let Some(key) = idempotency {
            req = req.header("Idempotency-Key", key)
        }
        let res = req
            .send()
            .await
            .map_err(|_| anyhow!("无法连接 MCP 服务或请求超时"))?;
        ensure!(
            res.status().is_success(),
            "MCP 服务返回 HTTP {}",
            res.status().as_u16()
        );
        if method == "initialize"
            && let Some(value) = res.headers().get("mcp-session-id")
        {
            ensure!(
                (1..=1024).contains(&value.len())
                    && value.as_bytes().iter().all(u8::is_ascii_graphic),
                "MCP 会话标识无效"
            );
            self.session = Some(value.to_str()?.to_owned());
        }
        let result = response(res, id).await?;
        if let Some(key) = self.token {
            ensure!(!tools::echoes(&result, key), "MCP 服务回显令牌，已丢弃响应")
        }
        Ok(result)
    }
    async fn initialize(&mut self) -> Result<()> {
        let result = self
            .rpc(
                "initialize",
                json!({"protocolVersion":VERSIONS[0],"capabilities":{},
            "clientInfo":{"name":"ForgeMind Studio","version":env!("CARGO_PKG_VERSION")}}),
                None,
            )
            .await?;
        let version = result["protocolVersion"]
            .as_str()
            .context("MCP 服务未返回协议版本")?;
        ensure!(VERSIONS.contains(&version), "MCP 服务协议版本不兼容");
        self.version = Some(version.to_owned());
        ensure!(
            result["capabilities"]["tools"].is_object(),
            "MCP 服务没有声明工具能力"
        );
        let res = self
            .request(Method::POST)
            .json(&json!({"jsonrpc":"2.0","method":"notifications/initialized"}))
            .send()
            .await
            .map_err(|_| anyhow!("发送 MCP 初始化通知失败"))?;
        ensure!(
            res.status().is_success(),
            "MCP 初始化失败，HTTP {}",
            res.status().as_u16()
        );
        Ok(())
    }
    async fn close(&self) {
        if self.session.is_some() {
            let _ = self
                .request(Method::DELETE)
                .timeout(Duration::from_secs(2))
                .send()
                .await;
        }
    }
    async fn list(&mut self) -> Result<Vec<Value>> {
        self.initialize().await?;
        let mut params = json!({});
        let mut seen = HashSet::new();
        let mut names = HashSet::new();
        let mut items = vec![];
        let mut size = 0;
        loop {
            let result = self.rpc("tools/list", params, None).await?;
            size += result.to_string().len();
            ensure!(size <= 2 * MAX_FRAME, "MCP 工具目录超过 2 MiB");
            for item in result["tools"].as_array().context("MCP 工具列表无效")? {
                let name = item["name"].as_str().context("MCP 工具缺少名称")?;
                ensure!(
                    valid_name(name) && names.insert(name.to_string()),
                    "MCP 工具名无效或重复"
                );
                ensure!(items.len() < MAX_TOOLS, "一次最多发现 100 个 MCP 工具");
                ensure!(item["inputSchema"].is_object(), "缺少 MCP 工具参数定义");
                let description: String = item["description"]
                    .as_str()
                    .unwrap_or("")
                    .chars()
                    .take(1000)
                    .collect();
                items.push(
                    json!({"name":name,"inputSchema":item["inputSchema"],"description":description,
                    "readOnlyHint":item["annotations"]["readOnlyHint"]==true}),
                );
            }
            if result["nextCursor"].is_null() {
                break;
            }
            let cursor = result["nextCursor"].as_str().context("MCP 分页标识无效")?;
            ensure!(
                seen.len() < 9
                    && !cursor.is_empty()
                    && cursor.len() <= 4096
                    && seen.insert(cursor.to_owned()),
                "MCP 分页无效或超过 10 页"
            );
            params = json!({"cursor":cursor});
        }
        Ok(items)
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Discovery {
    url: String,
    token: Option<String>,
}

pub async fn discover(State(app): State<App>, Json(d): Json<Discovery>) -> Reply {
    let _slot = app
        .slots
        .try_acquire()
        .map_err(|_| anyhow!("运行时繁忙，请稍后再试"))?;
    let token = d.token.as_deref().filter(|s| !s.is_empty());
    if let Some(key) = token {
        tools::validate_token(key)?
    }
    let mut session = Session::new(&d.url, token)?;
    let result = tokio::time::timeout(Duration::from_secs(25), session.list()).await;
    session.close().await;
    let tools = result.context("MCP 工具发现超时")??;
    Ok(Json(json!({"url":session.url.as_str(),"tools":tools})))
}

fn output(result: Value) -> Result<String> {
    ensure!(
        result.get("isError").is_none_or(|v| v == false),
        "MCP 工具执行失败"
    );
    let text = if let Some(data) = result.get("structuredContent") {
        ensure!(data.is_object(), "MCP 结构化结果不是对象");
        data.to_string()
    } else {
        let blocks = result["content"]
            .as_array()
            .context("MCP 工具没有返回内容")?;
        let text: Vec<_> = blocks
            .iter()
            .filter(|b| b["type"] == "text")
            .filter_map(|b| b["text"].as_str())
            .collect();
        ensure!(
            !text.is_empty() || blocks.is_empty(),
            "MCP 工具未返回文本或结构化数据"
        );
        text.join("\n")
    };
    ensure!(text.len() <= 256 * 1024, "MCP 工具结果超过 256 KiB");
    Ok(text)
}

pub async fn call(
    tool: &Tool,
    arguments: Value,
    token: Option<&str>,
    run_id: Option<i64>,
) -> Result<String> {
    ensure!(
        arguments.is_object() && valid_name(&tool.mcp_tool),
        "MCP 参数或名称无效"
    );
    let write = tool.method == "POST";
    let idempotency = if write {
        Some(format!(
            "forgemind-{}-{}",
            run_id.context("缺少已审批的运行")?,
            tool.id
        ))
    } else {
        None
    };
    let mut session = Session::new(&tool.url, token)?;
    let result = tokio::time::timeout(Duration::from_secs(25), async {
        session.initialize().await?;
        output(
            session
                .rpc(
                    "tools/call",
                    json!({"name":tool.mcp_tool,"arguments":arguments}),
                    idempotency,
                )
                .await?,
        )
    })
    .await;
    session.close().await;
    result
        .unwrap_or_else(|_| Err(anyhow!("MCP 工具调用超时")))
        .map_err(|e| {
            if write {
                anyhow!("{e}。请先核对外部系统结果，勿重复提交")
            } else {
                e
            }
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stream_handles_split_events_and_utf8() -> Result<()> {
        let mut events = Events::default();
        let input = ":alive\r\n\r\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\"}\n\ndata: {\"jsonrpc\":\"2.0\",\r\ndata: \"id\":4,\"result\":{\"text\":\"订单\"}}\r\n\r\n";
        let mut found = vec![];
        for b in input.as_bytes() {
            if let Some(value) = events.read(&[*b], 4)? {
                found.push(value)
            }
        }
        assert_eq!(found, vec![json!({"text":"订单"})]);
        assert!(decode_frame(br#"{"jsonrpc":"2.0","id":5,"result":{}}"#, 4, true).is_err());
        Ok(())
    }
    #[test]
    fn extract_results_and_reject_tool_errors() -> Result<()> {
        assert_eq!(
            output(json!({"structuredContent":{"count":3},"content":[]}))?,
            r#"{"count":3}"#
        );
        assert_eq!(
            output(json!({"content":[{"type":"text","text":"a"},{"type":"text","text":"b"}]}))?,
            "a\nb"
        );
        assert!(
            output(json!({"isError":true,"content":[{"type":"text","text":"secret"}]})).is_err()
        );
        assert!(valid_name("orders.lookup_v2") && !valid_name("bad/name"));
        Ok(())
    }
}
