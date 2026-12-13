//! The model chooses a semantic action, never executable graph JSON. The
//! editor resolves anchors, values and destinations from the user's words.
use super::{messages, post, reject_echo};
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Decision {
    action: String,
}

const SYSTEM: &str =
    r#"将工作流编辑要求分类。返回 JSON {"action":"类型"}。只判断操作类型，位置和参数另行处理。"#;

const EXAMPLES: &[(&str, &str)] = &[
    ("approval", "在 n1 后加一个人工审核 Add review"),
    ("generate", "在 n1 前添加生成节点 Generate"),
    ("retrieve", "在 n3 后加入知识库检索 Add retrieval"),
    ("template", "在 n1 的否分支添加模板“你好” Add template"),
    (
        "branch",
        "在 n2 后新增条件，金额高于 5 时需审批，否则输出 Add a condition",
    ),
    ("tool", "在 n1 后增加工具“查询客户” Add tool"),
    ("connect", "将 n2 的否分支连接到 n4 Connect"),
    ("delete", "删除节点 n2 Delete node"),
    ("swap", "交换 n2 的是和否分支 Swap branches"),
    ("condition", "修改 n2 的条件为包含“申请” Change condition"),
];

pub async fn structure(
    base: &str,
    key: &str,
    model: &str,
    request: &str,
    kinds: &[&str],
    explicit: Option<&str>,
) -> Result<(String, Option<u64>)> {
    // Respect an explicit requested operation. With freer phrasing the model
    // can infer a review, retrieval or generation step. Never infer a tool.
    let ops = match explicit {
        Some(action) => vec![action, "none"],
        None => vec!["generate", "approval", "retrieve", "none"],
    };
    let examples = EXAMPLES
        .iter()
        .filter(|(op, _)| ops.contains(op))
        .map(|(op, q)| format!(r#"{q} => {{"action":"{op}"}}"#))
        .collect::<Vec<_>>()
        .join("\n");
    let prompt = format!(
        "节点类型：{}\n示例\n{examples}\n{request} =>",
        kinds.join(", ")
    );
    let mut body = json!({"model":model,"messages":messages(SYSTEM,&prompt,&[]),"temperature":0,"stream":false,"max_tokens":96});
    if model == "qwen-local" && base.starts_with("http://127.0.0.1:") {
        body["response_format"] = json!({"type":"json_schema","json_schema":{"name":"structure","strict":true,
            "schema":{"type":"object","properties":{"action":{"type":"string","enum":ops}},"required":["action"],"additionalProperties":false}}});
    }
    let (message, tokens) = post(base, key, body).await?;
    ensure!(
        (message["tool_calls"].is_null()
            || message["tool_calls"].as_array().is_some_and(Vec::is_empty))
            && message["function_call"].is_null()
            && message["refusal"].is_null(),
        "不允许模型调用工具 / Unexpected model tool call"
    );
    let raw = message["content"]
        .as_str()
        .context("模型没有返回操作 / No action returned")?
        .trim();
    reject_echo(raw, key)?;
    let content = raw
        .strip_prefix("\x60\x60\x60json")
        .and_then(|s| s.strip_suffix("\x60\x60\x60"))
        .unwrap_or(raw)
        .trim();
    ensure!(
        content.starts_with('{') && content.len() <= 1024,
        "无效的操作 / Invalid action"
    );
    let decision: Decision =
        serde_json::from_str(content).context("模型返回格式错误 / Invalid action")?;
    ensure!(
        decision.action != "none" && ops.contains(&decision.action.as_str()),
        "未识别修改要求，请明确节点和操作 / Specify an action and node"
    );
    Ok((decision.action, tokens))
}
