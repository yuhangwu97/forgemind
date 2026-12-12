//! Directed, acyclic workflows. Exactly one outgoing edge executes at each step.
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Graph {
    pub start: String,
    pub nodes: Vec<Node>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Node {
    pub id: String,
    pub next: String,
    #[serde(flatten)]
    pub action: Action,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Action {
    Branch {
        op: Op,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        value: Option<String>,
        otherwise: String,
    },
    Template {
        text: String,
    },
    Retrieve {},
    Generate {},
    Tool {
        tool_id: String,
        method: String,
    },
    AgentTool {
        tool_id: String,
        method: String,
    },
    Approval {
        prompt: String,
    },
}

impl Action {
    pub fn step(&self) -> &'static str {
        match self {
            Self::Branch { .. } => "branch",
            Self::Template { .. } => "template",
            Self::Retrieve {} => "retrieve",
            Self::Generate {} => "generate",
            Self::Tool { .. } => "tool",
            Self::AgentTool { .. } => "agent_tool",
            Self::Approval { .. } => "approval",
        }
    }

    fn validate(&self) -> Result<()> {
        match self {
            Self::Branch { op, value, .. } => {
                let value = value.as_deref().unwrap_or_default();
                match op {
                    Op::Contains | Op::Equals => ensure!(
                        !value.trim().is_empty() && value.chars().count() <= 4000,
                        "contains 和 equals 的比较值应为 1 到 4000 字"
                    ),
                    Op::HasHits | Op::NotEmpty => {
                        ensure!(value.is_empty(), "has_hits 和 not_empty 不接受比较值")
                    }
                }
            }
            Self::Template { text } => {
                ensure!(
                    !text.trim().is_empty() && text.chars().count() <= 6000,
                    "模板应为 1 到 6000 字"
                );
                render(text, "", "", "", 0)?;
            }
            Self::Tool { tool_id, method } | Self::AgentTool { tool_id, method } => {
                ensure!(
                    tool_id.len() == 32
                        && tool_id
                            .bytes()
                            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f')),
                    "工具 ID 需为 32 位小写十六进制字符串"
                );
                ensure!(
                    matches!(method.as_str(), "GET" | "POST" | "PUT" | "PATCH"),
                    "仅支持 GET、POST、PUT 或 PATCH 工具"
                );
                ensure!(
                    method == "GET" || matches!(self, Self::Tool { .. }),
                    "智能体仅可选择 GET 工具"
                );
            }
            Self::Approval { prompt } => ensure!(
                !prompt.trim().is_empty() && prompt.chars().count() <= 2000,
                "审批说明应为 1 到 2000 字"
            ),
            _ => {}
        }
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Op {
    Contains,
    Equals,
    HasHits,
    NotEmpty,
}

impl Op {
    pub fn matches(self, text: &str, has_hits: bool, value: Option<&str>) -> bool {
        match self {
            Self::Contains => value.is_some_and(|v| text.contains(v)),
            Self::Equals => value == Some(text),
            Self::HasHits => has_hits,
            Self::NotEmpty => !text.trim().is_empty(),
        }
    }
}

impl Graph {
    pub fn uses_model(&self) -> bool {
        self.nodes
            .iter()
            .any(|n| matches!(n.action, Action::Generate {} | Action::AgentTool { .. }))
    }

    pub fn bindings(&self) -> impl Iterator<Item = (&str, &str)> {
        self.nodes.iter().filter_map(|node| match &node.action {
            Action::Tool { tool_id, method } | Action::AgentTool { tool_id, method } => {
                Some((tool_id.as_str(), method.as_str()))
            }
            _ => None,
        })
    }

    pub fn validate(&self) -> Result<()> {
        ensure!(
            (1..=32).contains(&self.nodes.len()),
            "工作流图应包含 1 到 32 个节点"
        );
        let mut nodes = HashMap::new();
        for node in &self.nodes {
            let id = node.id.as_str();
            ensure!(
                !matches!(id, "input" | "output")
                    && id.len() <= 32
                    && id.starts_with(|c: char| c.is_ascii_alphabetic())
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-')),
                "节点 ID 需以英文字母开头，只能含英文字母、数字、下划线、连字符，最长 32 字符，不能使用 input 或 output"
            );
            ensure!(nodes.insert(id, node).is_none(), "重复节点 ID：{id}");
            node.action
                .validate()
                .map_err(|e| anyhow::anyhow!("节点 {id}：{e}"))?;
        }
        ensure!(nodes.contains_key(self.start.as_str()), "工作流起点不存在");
        // Every incoming edge to a write needs its own direct approval. Since a
        // graph has at most one approval, this also caps it at one write step.
        let mut approval = None;
        for node in &self.nodes {
            if matches!(node.action, Action::Approval { .. }) {
                ensure!(
                    approval.replace(node.id.as_str()).is_none(),
                    "每个工作流最多设置一个人工审批节点"
                );
            }
        }
        let is_write = |id: &str| {
            nodes
                .get(id)
                .is_some_and(|n| matches!(&n.action, Action::Tool{method,..} if method != "GET"))
        };
        ensure!(
            !is_write(&self.start),
            "写入工具不能作为起点，请先添加人工审批"
        );
        for node in &self.nodes {
            if Some(node.id.as_str()) != approval {
                ensure!(
                    !is_write(&node.next),
                    "节点 {} 直接连接写入工具，写入前必须经过人工审批",
                    node.id
                );
                if let Action::Branch { otherwise, .. } = &node.action {
                    ensure!(
                        !is_write(otherwise),
                        "节点 {} 的否分支不能绕过人工审批直接写入",
                        node.id
                    );
                }
            }
        }
        let mut visited = HashSet::new();
        walk(&self.start, &nodes, &mut HashSet::new(), &mut visited)?;
        for node in &self.nodes {
            ensure!(
                visited.contains(node.id.as_str()),
                "节点 {} 无法从起点到达",
                node.id
            );
        }
        Ok(())
    }
}

// Validate both alternatives, including branches not taken by the current input.
// Only walk from the start, so disconnected components are rejected separately.
fn walk<'a>(
    id: &'a str,
    nodes: &HashMap<&str, &'a Node>,
    path: &mut HashSet<&'a str>,
    visited: &mut HashSet<&'a str>,
) -> Result<()> {
    if id == "output" || visited.contains(id) {
        return Ok(());
    }
    let node = nodes.get(id).context("连线指向不存在的节点")?;
    ensure!(path.insert(id), "节点 {id} 形成循环");
    walk(&node.next, nodes, path, visited)?;
    if let Action::Branch { otherwise, .. } = &node.action {
        walk(otherwise, nodes, path, visited)?;
    }
    path.remove(id);
    visited.insert(id);
    Ok(())
}

/// Only scan the template itself. User or document text is always literal,
/// including sequences that look like template variables.
pub fn render(
    mut template: &str,
    question: &str,
    text: &str,
    context: &str,
    count: usize,
) -> Result<String> {
    let count = count.to_string();
    let mut output = String::new();
    while let Some((literal, tail)) = template.split_once("{{") {
        ensure!(!literal.contains("}}"), "模板变量缺少开始标记");
        let (name, rest) = tail.split_once("}}").context("模板变量缺少结束标记")?;
        let replacement = match name.trim() {
            "question" => question,
            "text" => text,
            "context" => context,
            "count" => &count,
            _ => anyhow::bail!("模板仅支持 question、text、context 和 count 变量"),
        };
        output.push_str(literal);
        ensure!(
            output.len() + replacement.len() <= 32 * 1024,
            "模板展开结果超过 32 KiB"
        );
        output.push_str(replacement);
        template = rest;
    }
    ensure!(!template.contains("}}"), "模板变量缺少开始标记");
    ensure!(
        output.len() + template.len() <= 32 * 1024,
        "模板展开结果超过 32 KiB"
    );
    output.push_str(template);
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn validates_the_whole_graph() {
        let good = json!({
            "start":"check",
            "nodes":[
                {"id":"check","kind":"branch","op":"not_empty","next":"say-yes","otherwise":"lookup"},
                {"id":"say-yes","kind":"template","text":"yes","next":"reply_2"},
                {"id":"lookup","kind":"retrieve","next":"reply_2"},
                {"id":"reply_2","kind":"generate","next":"output"}
            ]
        });
        let graph: Graph = serde_json::from_value(good.clone()).unwrap();
        graph.validate().unwrap();
        assert!(graph.uses_model());
        let yaml = serde_yaml_ng::to_string(&graph).unwrap();
        assert!(yaml.contains("kind: branch") && !yaml.contains("!branch"));
        let decoded: Graph = serde_yaml_ng::from_str(&yaml).unwrap();
        assert_eq!(serde_json::to_value(decoded).unwrap(), good);
        for (path, invalid) in [
            ("/start", "output"),
            ("/start", "missing"),
            ("/nodes/0/otherwise", "say-yes"),
            ("/nodes/0/otherwise", "input"),
            ("/nodes/2/next", "check"),
            ("/nodes/3/next", "reply_2"),
            ("/nodes/1/id", "lookup"),
            ("/nodes/1/id", "123"),
            ("/nodes/1/id", "input"),
            ("/nodes/1/id", "output"),
            ("/nodes/1/id", "bad name"),
            (
                "/nodes/1/id",
                "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ",
            ),
            ("/nodes/1/text", "{{unknown}}"),
            ("/nodes/1/text", "{{question"),
            ("/nodes/0/op", "contains"),
            ("/nodes/0/op", "equals"),
        ] {
            let mut bad = good.clone();
            *bad.pointer_mut(path).unwrap() = json!(invalid);
            assert!(
                serde_json::from_value::<Graph>(bad)
                    .unwrap()
                    .validate()
                    .is_err(),
                "{path} {invalid}"
            );
        }
        for index in 0..4 {
            let mut bad = good.clone();
            bad["nodes"][index]["extra"] = json!(42);
            assert!(
                serde_json::from_value::<Graph>(bad).is_err(),
                "node {index}"
            );
        }
    }

    #[test]
    fn templates_are_one_pass_and_bounded() {
        assert_eq!(
            render(
                "{{question}} {{ text }} {{context}} {{count}}",
                "{{count}}",
                "x",
                "{{text}}",
                7
            )
            .unwrap(),
            "{{count}} x {{text}} 7"
        );
        assert!(render("{{text}}{{text}}", "", &"a".repeat(17000), "", 0).is_err());
        assert!(Op::Contains.matches("aBC", false, Some("BC")));
        assert!(!Op::Equals.matches("aBC", false, Some("BC")));
        assert!(!Op::NotEmpty.matches("  ", false, None));
        assert!(Op::HasHits.matches("", true, None));
    }
    #[test]
    fn every_write_path_must_pass_through_approval() {
        let id = "0123456789abcdef0123456789abcdef";
        let valid = json!({"start":"route","nodes":[
            {"id":"route","kind":"branch","op":"not_empty","next":"review","otherwise":"output"},
            {"id":"review","kind":"approval","prompt":"确认写入","next":"save"},
            {"id":"save","kind":"tool","method":"POST","tool_id":id,"next":"output"}
        ]});
        let graph: Graph = serde_json::from_value(valid.clone()).unwrap();
        graph.validate().unwrap();
        assert_eq!(graph.bindings().collect::<Vec<_>>(), vec![(id, "POST")]);
        assert!(!graph.uses_model());
        for (path, v) in [
            ("/nodes/0/otherwise", "save"),
            ("/nodes/0/next", "save"),
            ("/start", "save"),
            ("/nodes/2/kind", "agent_tool"),
            ("/nodes/2/method", "DELETE"),
            ("/nodes/2/tool_id", "invalid"),
            ("/nodes/2/tool_id", "0123456789ABCDEF0123456789ABCDEF"),
            ("/nodes/1/prompt", ""),
        ] {
            let mut bad = valid.clone();
            *bad.pointer_mut(path).unwrap() = json!(v);
            assert!(
                serde_json::from_value::<Graph>(bad)
                    .unwrap()
                    .validate()
                    .is_err(),
                "{path}: {v}"
            );
        }
        let mut bad = valid;
        bad["nodes"][0] = json!({"id":"route","kind":"approval","prompt":"另一次","next":"review"});
        assert!(
            serde_json::from_value::<Graph>(bad)
                .unwrap()
                .validate()
                .is_err()
        );
        let get: Graph = serde_json::from_value(json!({"start":"lookup","nodes":[
            {"id":"lookup","kind":"agent_tool","tool_id":id,"method":"GET","next":"output"}
        ]}))
        .unwrap();
        get.validate().unwrap();
        assert!(get.uses_model());
    }
}
