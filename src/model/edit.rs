//! The planner may propose field-level changes only. The caller rechecks the
//! user's intent and applies the changes to a copy of the saved workflow.
use super::{messages, post, reject_echo};
use anyhow::{Context, Result, anyhow, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;

const SYSTEM: &str = r#"你是工作流编辑器。仅从当前用户要求提取修改项。返回 JSON {"edits":[{"op":"操作","target":"编号","value":"新值"}]}。未提及的内容不变，不支持时返回 {"edits":[]}。"#;
const CHANNELS: [&str; 4] = ["feishu", "dingtalk", "wecom", "off"];
const COMPARISONS: [&str; 2] = ["less_than", "greater_than"];
const MAX_EDITS: usize = 8;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Edit {
    pub op: String,
    pub target: String,
    pub value: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Plan {
    edits: Vec<Edit>,
}

fn number(s: &str) -> bool {
    s.len() <= 64 && s.parse::<f64>().is_ok_and(f64::is_finite)
}

fn valid_value(op: &str, v: &str) -> bool {
    match op {
        "threshold" => number(v),
        "compare" => COMPARISONS.contains(&v),
        "notify" => CHANNELS.contains(&v),
        "top_k" => matches!(v.as_bytes(), [b'1'..=b'8']),
        "temperature" => v.parse::<f64>().is_ok_and(|x| (0.0..=2.0).contains(&x)),
        "rename" => {
            !v.trim().is_empty() && v.chars().count() <= 64 && !v.chars().any(char::is_control)
        }
        "review" => !v.trim().is_empty() && v.chars().count() <= 2000,
        _ => false,
    }
}

fn alias(id: &str, prefix: char) -> bool {
    id.strip_prefix(prefix).is_some_and(|n| {
        !n.starts_with('0')
            && n.bytes().all(|b| b.is_ascii_digit())
            && n.parse::<u8>().is_ok_and(|n| (1..=32).contains(&n))
    })
}

struct Menu<'a> {
    lines: Vec<String>,
    // Explicit target IDs per operation, built only from trusted descriptors.
    allowed: Vec<(&'static str, &'a str)>,
}

impl<'a> Menu<'a> {
    fn new(catalog: &'a Value) -> Result<Self> {
        let rows = catalog.as_array().context("修改目录应为数组")?;
        ensure!((1..=33).contains(&rows.len()), "修改目录为空或过长");
        let mut seen = HashSet::new();
        let mut lines = vec![];
        let mut allowed = vec![];
        for row in rows {
            let id = row["id"].as_str().context("缺少修改目标编号")?;
            ensure!(seen.insert(id), "修改目标编号重复");
            let kind = row["kind"].as_str().unwrap_or_default();
            if COMPARISONS.contains(&kind) && alias(id, 'b') {
                let field = row["field"]
                    .as_str()
                    .filter(|s| {
                        s.len() <= 64 && s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
                    })
                    .unwrap_or_default();
                let value = row["value"]
                    .as_str()
                    .filter(|s| number(s))
                    .unwrap_or_default();
                lines.push(format!("{id} 数值条件 {field} {kind} {value}"));
                allowed.extend([("threshold", id), ("compare", id)]);
            } else if kind == "approval" && alias(id, 'a') {
                let channel = row["notify"]
                    .as_str()
                    .filter(|c| CHANNELS.contains(c))
                    .unwrap_or("off");
                lines.push(format!("{id} 审批后通知 {channel}"));
                allowed.extend([("notify", id), ("review", id)]);
            } else {
                ensure!(kind == "flow" && id == "flow", "修改目录包含未知目标");
                let mut line = String::from("flow 工作流名称");
                allowed.push(("rename", id));
                if row["retrieval"] == true {
                    allowed.push(("top_k", id));
                    line.push_str("、top_k 检索数");
                }
                if row["generate"] == true {
                    allowed.push(("temperature", id));
                    line.push_str("、temperature 温度");
                }
                lines.push(line);
            }
        }
        Ok(Self { lines, allowed })
    }

    fn prompt(&self, request: &str) -> String {
        let first = |op: &str| {
            self.allowed
                .iter()
                .find(|(k, _)| *k == op)
                .map(|(_, id)| *id)
        };
        let mut help = vec![];
        let mut examples = vec![];
        let mut example = |request: &str, edits: Value| {
            examples.push(format!(r#"{request} => {{"edits":{edits}}}"#))
        };
        let branch = first("threshold");
        let approval = first("notify");
        if let Some(b) = branch {
            help.push("threshold 数字阈值；compare 比较符 less_than/greater_than");
            example(
                "把阈值改成 8",
                json!([{"op":"threshold","target":b,"value":"8"}]),
            );
        }
        if let Some(a) = approval {
            help.push("notify 审批通知 feishu 飞书/dingtalk 钉钉/wecom 企业微信/off 关闭；review 审批提示/审批说明");
            example(
                "审批后通知钉钉",
                json!([{"op":"notify","target":a,"value":"dingtalk"}]),
            );
            example(
                "把审批说明改成“确认订单”",
                json!([{"op":"review","target":a,"value":"确认订单"}]),
            );
        }
        if let Some(b) = branch {
            example(
                "高于 3",
                json!([{"op":"compare","target":b,"value":"greater_than"},{"op":"threshold","target":b,"value":"3"}]),
            );
        }
        if let Some(a) = approval {
            example(
                "关闭通知 Disable notifications",
                json!([{"op":"notify","target":a,"value":"off"}]),
            );
        }
        if first("rename").is_some() {
            help.push("rename 名称");
            if branch.is_none() && approval.is_none() {
                example(
                    "工作流改名为“助手”",
                    json!([{"op":"rename","target":"flow","value":"助手"}]),
                );
            }
        }
        if first("top_k").is_some() {
            help.push("top_k 取回条数 1 到 8");
            example(
                "检索数量设为 5",
                json!([{"op":"top_k","target":"flow","value":"5"}]),
            );
        }
        if first("temperature").is_some() {
            help.push("temperature 生成温度 0 到 2");
            example(
                "温度调到 0.3",
                json!([{"op":"temperature","target":"flow","value":"0.3"}]),
            );
        }
        format!(
            "可修改\n{}\n{}。\n示例\n{}\n用户要求：{}\n修改项：",
            self.lines.join("\n"),
            help.join("；"),
            examples.join("\n"),
            request.trim()
        )
    }

    fn schema(&self) -> Value {
        let mut choices = Vec::new();
        for (op, id) in &self.allowed {
            let value = match *op {
                "threshold" | "temperature" => {
                    json!({"type":"string","pattern":r"^-?[0-9]+(\.[0-9]+)?$"})
                }
                "compare" => json!({"type":"string","enum":COMPARISONS}),
                "notify" => json!({"type":"string","enum":CHANNELS}),
                "top_k" => json!({"type":"string","pattern":"^[1-8]$"}),
                _ => json!({"type":"string"}),
            };
            choices.push(json!({
                "type":"object","required":["op","target","value"],"additionalProperties":false,
                "properties":{
                    "op":{"type":"string","const":op},
                    "target":{"type":"string","const":id},
                    "value":value
                }
            }));
        }
        json!({"type":"object","required":["edits"],"additionalProperties":false,
            "properties":{"edits":{"type":"array","items":{"anyOf":choices},"maxItems":MAX_EDITS}}})
    }

    fn parse(&self, message: &Value, key: &str) -> Result<Vec<Edit>> {
        ensure!(
            (message["tool_calls"].is_null()
                || message["tool_calls"].as_array().is_some_and(Vec::is_empty))
                && message["function_call"].is_null()
                && message["refusal"].is_null(),
            "工作流修改只接受 JSON 变更列表 / Expected JSON edits without tool calls"
        );
        let raw = message["content"]
            .as_str()
            .context("模型没有返回修改方案 / No edits returned")?
            .trim();
        ensure!(
            !raw.is_empty() && raw.len() <= 16 * 1024,
            "修改方案为空或过长 / Empty or oversized edit response"
        );
        reject_echo(raw, key)?;
        let content = raw
            .strip_prefix("```json")
            .or_else(|| raw.strip_prefix("```"))
            .and_then(|s| s.strip_suffix("```"))
            .unwrap_or(raw)
            .trim();
        let invalid = || anyhow!("模型没有返回有效的修改列表 / Invalid workflow edits");
        // Serde also accepts positional arrays for Rust structs. Require objects
        // on the wire and parse the original bytes to reject duplicate fields.
        let shape: Value = serde_json::from_str(content).map_err(|_| invalid())?;
        let items = shape["edits"].as_array().ok_or_else(invalid)?;
        ensure!(
            items.len() <= MAX_EDITS && items.iter().all(Value::is_object),
            invalid()
        );
        let plan: Plan = serde_json::from_str(content).map_err(|_| invalid())?;
        let mut seen = HashSet::new();
        for Edit { op, target, value } in &plan.edits {
            reject_echo(value, key)?;
            ensure!(
                self.allowed.contains(&(op.as_str(), target.as_str()))
                    && valid_value(op, value)
                    && seen.insert((target, op)),
                invalid()
            );
        }
        Ok(plan.edits)
    }
}

pub async fn edit(
    base: &str,
    key: &str,
    model: &str,
    request: &str,
    catalog: &Value,
) -> Result<(Vec<Edit>, Option<u64>)> {
    let menu = Menu::new(catalog)?;
    let prompt = menu.prompt(request);
    ensure!(
        !request.trim().is_empty() && prompt.len() <= 16 * 1024,
        "修改指令为空或过长 / Empty or oversized instruction"
    );
    let mut body = json!({"model":model,"messages":messages(SYSTEM,&prompt,&[]),"temperature":0,"stream":false,"max_tokens":512});
    if model == "qwen-local" && base.starts_with("http://127.0.0.1:") {
        body["response_format"] = json!({"type":"json_schema","json_schema":{"name":"edit","strict":true,"schema":menu.schema()}});
    }
    let (message, usage) = post(base, key, body).await?;
    Ok((menu.parse(&message, key)?, usage))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn example() -> Value {
        json!([
            {"id":"b1","kind":"less_than","field":"s2_available","value":"5"},
            {"id":"a1","kind":"approval","notify":"off"},
            {"id":"flow","kind":"flow","retrieval":false,"generate":false}
        ])
    }

    fn reply(items: Value) -> Value {
        json!({"content":json!({"edits":items}).to_string()})
    }

    #[test]
    fn edit_targets_exclude_untrusted_fields() -> Result<()> {
        let rows = json!([
            {"id":"b1","kind":"less_than","field":"https://example.com","value":"private"},
            {"id":"a1","kind":"approval","notify":"private","prompt":"approval text"},
            {"id":"flow","kind":"flow","name":"secret","generate":true,"retrieval":true}
        ]);
        let menu = Menu::new(&rows)?;
        let prompt = menu.prompt("set the temperature to 0.4");
        for secret in ["example.com", "private", "approval text", "secret"] {
            assert!(!prompt.contains(secret));
        }
        assert_eq!(
            menu.parse(
                &reply(json!([
                    {"op":"temperature","target":"flow","value":"0.4"},
                    {"op":"top_k","target":"flow","value":"8"}
                ])),
                ""
            )?
            .len(),
            2
        );
        for catalog in [
            json!([{"id":"b1","kind":"less_than"},{"id":"b1","kind":"greater_than"}]),
            json!([{"id":"http://example.com","kind":"approval"}]),
            json!([{"id":"b1","kind":"approval"}]),
            json!([{"id":"b0","kind":"less_than"}]),
            json!([{"id":"a1","kind":"tool"}]),
        ] {
            assert!(Menu::new(&catalog).is_err());
        }
        Ok(())
    }

    #[test]
    fn edit_rejects_wrong_shape_targets_and_values() -> Result<()> {
        let rows = example();
        let menu = Menu::new(&rows)?;
        assert!(menu.parse(&reply(json!([])), "")?.is_empty());
        let valid = json!({"op":"notify","target":"a1","value":"off"});
        assert_eq!(menu.parse(&reply(json!([valid])), "")?[0].value, "off");
        for message in [
            json!({"content":"hello"}),
            json!({"content":r#"{"edits":[],"flow":{}}"#}),
            json!({"content":r#"{"edits":[],"edits":[]}"#}),
            json!({"content":r#"{"edits":[{"op":"rename","target":"flow","value":"sec\u0072et"}]}"#}),
            json!({"content":"{\"edits\":[]}","tool_calls":[{}]}),
            json!({"content":"{\"edits\":[]}","function_call":{}}),
            json!({"content":"{\"edits\":[]}","refusal":"no"}),
            reply(json!([["notify", "a1", "off"]])),
            reply(json!([valid, valid])),
            reply(json!([{"op":"threshold","target":"b1","value":10}])),
            reply(
                json!([{"op":"notify","target":"a1","value":"feishu","url":"https://example.com"}]),
            ),
        ] {
            assert!(menu.parse(&message, "secret").is_err());
        }
        for (op, target, value) in [
            ("notify", "b1", "feishu"),
            ("notify", "a2", "off"),
            ("notify", "a1", "slack"),
            ("threshold", "b1", "NaN"),
            ("threshold", "b1", "1e999"),
            ("threshold", "b1", "x"),
            ("compare", "b1", "equals"),
            ("review", "a1", " "),
            ("rename", "flow", ""),
            ("top_k", "flow", "2"),
            ("temperature", "flow", "0.2"),
            ("replace", "flow", "{}"),
        ] {
            let msg = reply(json!([{"op":op,"target":target,"value":value}]));
            assert!(menu.parse(&msg, "").is_err());
        }
        Ok(())
    }

    #[tokio::test]
    #[ignore = "requires the optional local Qwen server on port 18789"]
    async fn real_model_workflow_edits() -> Result<()> {
        let mut rows = example();
        for (request, expected) in [
            ("把库存阈值改成 10", vec![("threshold", "b1", "10")]),
            ("审批通过后通知飞书", vec![("notify", "a1", "feishu")]),
            ("再改成 12 (b1 threshold)", vec![("threshold", "b1", "12")]),
            ("改成钉钉", vec![("notify", "a1", "dingtalk")]),
            ("取消通知", vec![("notify", "a1", "off")]),
            (
                "把库存阈值改成 10，审批通过后通知飞书",
                vec![("threshold", "b1", "10"), ("notify", "a1", "feishu")],
            ),
            (
                "Change stock threshold to 15",
                vec![("threshold", "b1", "15")],
            ),
            (
                "Notify Feishu after approval",
                vec![("notify", "a1", "feishu")],
            ),
            ("Switch to DingTalk", vec![("notify", "a1", "dingtalk")]),
            ("Disable notifications", vec![("notify", "a1", "off")]),
            (
                "把审批说明改为“请核实订单”",
                vec![("review", "a1", "请核实订单")],
            ),
            ("改名为“库存管理”", vec![("rename", "flow", "库存管理")]),
            ("从小于改为大于", vec![("compare", "b1", "greater_than")]),
            (
                "库存高于 20 时才审批 (b1 compare + threshold)",
                vec![("compare", "b1", "greater_than"), ("threshold", "b1", "20")],
            ),
        ] {
            let (edits, _) = edit(
                "http://127.0.0.1:18789/v1",
                "",
                "qwen-local",
                request,
                &rows,
            )
            .await?;
            let actual: Vec<_> = edits
                .iter()
                .map(|e| (e.op.as_str(), e.target.as_str(), e.value.as_str()))
                .collect();
            println!("{request} {actual:?}");
            assert_eq!(actual, expected);
            for item in edits {
                match item.op.as_str() {
                    "threshold" => rows[0]["value"] = json!(item.value),
                    "notify" => rows[1]["notify"] = json!(item.value),
                    _ => (),
                }
            }
        }
        let rows = json!([{"id":"flow","kind":"flow","retrieval":true,"generate":true}]);
        for (request, expected) in [
            ("把检索数量提高到 6", vec![("top_k", "6")]),
            ("设置温度为 0.5", vec![("temperature", "0.5")]),
            (
                "Set top K to 7 and temperature to 0.1",
                vec![("top_k", "7"), ("temperature", "0.1")],
            ),
        ] {
            let (edits, _) = edit(
                "http://127.0.0.1:18789/v1",
                "",
                "qwen-local",
                request,
                &rows,
            )
            .await?;
            let actual: Vec<_> = edits
                .iter()
                .map(|e| (e.op.as_str(), e.value.as_str()))
                .collect();
            println!("{request} {actual:?}");
            assert_eq!(actual, expected);
        }
        Ok(())
    }
}
