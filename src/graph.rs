//! Directed, acyclic workflows. Exactly one outgoing edge executes at each step.
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

pub type Variables = serde_json::Map<String, Value>;
const MAX_RENDERED: usize = 32 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Graph {
    pub start: String,
    pub nodes: Vec<Node>,
}

/// Logical path of a single read. A batch starts *at* a GET. Later reads
/// must rebuild all arguments from the same input snapshot.
pub(crate) struct ReadStep<'a> {
    pub arguments: Option<&'a Node>,
    pub query: &'a Node,
    pub extract: Option<&'a Node>,
}
impl<'a> ReadStep<'a> {
    pub fn next(&self) -> &'a str {
        &self.extract.unwrap_or(self.query).next
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Node {
    pub id: String,
    pub next: String,
    #[serde(flatten)]
    pub action: Action,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Mapping {
    pub name: String,
    pub pointer: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct JsonField {
    pub name: String,
    pub value: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct ApprovalStage {
    pub label: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reviewer: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reviewers: Vec<String>,
}

impl ApprovalStage {
    pub(crate) fn seats(&self) -> usize {
        self.reviewers.len().max(1)
    }

    pub(crate) fn names(&self) -> impl Iterator<Item = &String> {
        self.reviewer.iter().chain(self.reviewers.iter())
    }
}

// One gate keeps the frozen request and its sequence of reviews together.
// Existing workflows serialize to the original prompt/notify shape.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ApprovalPrompt {
    pub prompt: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub stages: Vec<ApprovalStage>,
}

impl From<String> for ApprovalPrompt {
    fn from(prompt: String) -> Self {
        Self {
            prompt,
            stages: Vec::new(),
        }
    }
}

impl From<&str> for ApprovalPrompt {
    fn from(prompt: &str) -> Self {
        prompt.to_owned().into()
    }
}

impl ApprovalPrompt {
    fn validate(&self) -> Result<()> {
        ensure!(
            !self.prompt.trim().is_empty() && self.prompt.chars().count() <= 2000,
            "审批说明应为 1 到 2000 字"
        );
        ensure!(self.stages.len() <= 5, "一个审批节点最多设置五级审批");
        let mut assigned = HashSet::new();
        for stage in &self.stages {
            ensure!(
                (1..=48).contains(&stage.label.chars().count())
                    && stage.label.trim() == stage.label
                    && !stage.label.chars().any(char::is_control),
                "审批级别名称应为 1 到 48 字，不含首尾空格或控制字符"
            );
            ensure!(
                stage.reviewers.is_empty()
                    || (stage.reviewer.is_none() && (2..=8).contains(&stage.reviewers.len())),
                "会签须指定 2 至 8 人，不能同时设置单人审批"
            );
            for name in stage.names() {
                ensure!(
                    (name == "@manager" && stage.reviewers.is_empty())
                        || (1..=48).contains(&name.len())
                            && name.bytes().all(|b| b.is_ascii_lowercase()
                                || b.is_ascii_digit()
                                || b"_-.".contains(&b)),
                    "请使用有效的团队审批账号"
                );
                ensure!(assigned.insert(name), "一份申请中同一账号只能安排一次");
            }
        }
        Ok(())
    }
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
    Agent {
        tool_ids: Vec<String>,
        max_calls: usize,
    },
    Map {
        fields: Vec<Mapping>,
    },
    Json {
        fields: Vec<JsonField>,
    },
    Approval {
        #[serde(flatten)]
        prompt: ApprovalPrompt,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        notify: Option<String>,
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
            Self::Agent { .. } => "agent",
            Self::Map { .. } => "map",
            Self::Json { .. } => "json",
            Self::Approval { .. } => "approval",
        }
    }

    pub fn bindings(&self) -> impl Iterator<Item = (&str, &str)> {
        let (ids, method): (&[String], &str) = match self {
            Self::Tool { tool_id, method } | Self::AgentTool { tool_id, method } => {
                (std::slice::from_ref(tool_id), method)
            }
            Self::Agent { tool_ids, .. } => (tool_ids, "GET"),
            _ => (&[], ""),
        };
        ids.iter().map(move |id| (id.as_str(), method))
    }

    fn validate(&self) -> Result<()> {
        for (id, method) in self.bindings() {
            ensure!(
                id.len() == 32
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f')),
                "工具 ID 需为 32 位小写十六进制字符串"
            );
            ensure!(
                matches!(method, "GET" | "POST" | "PUT" | "PATCH"),
                "仅支持 GET、POST、PUT 或 PATCH 工具"
            );
            ensure!(
                method == "GET" || matches!(self, Self::Tool { .. }),
                "智能体仅可选择 GET 工具"
            );
        }
        match self {
            Self::Branch { op, value, .. } => {
                let value = value.as_deref().unwrap_or_default();
                match op {
                    Op::Contains | Op::Equals => ensure!(
                        !value.trim().is_empty() && value.chars().count() <= 4000,
                        "contains 和 equals 的比较值应为 1 到 4000 字"
                    ),
                    Op::LessThan | Op::GreaterThan => {
                        number(value)?;
                    }
                    Op::MatchesField | Op::AtMostField => check_variable(value)?,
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
                parse(text)?;
            }
            Self::Agent {
                tool_ids,
                max_calls,
            } => {
                ensure!(
                    (1..=8).contains(&tool_ids.len())
                        && tool_ids.iter().collect::<HashSet<_>>().len() == tool_ids.len(),
                    "请绑定 1 到 8 个不同的只读工具"
                );
                ensure!((1..=5).contains(max_calls), "最多调用次数应为 1 到 5");
            }
            Self::Map { fields } => {
                check_names(fields.iter().map(|field| field.name.as_str()))?;
                for Mapping { name, pointer } in fields {
                    check_variable(name)?;
                    ensure!(
                        pointer.len() <= 512
                            && (pointer.is_empty() || pointer.starts_with('/'))
                            && pointer
                                .split('~')
                                .skip(1)
                                .all(|part| part.starts_with(['0', '1'])),
                        "变量 {name} 的 JSON Pointer 无效或超过 512 字节"
                    );
                }
            }
            Self::Json { fields } => {
                check_names(fields.iter().map(|field| field.name.as_str()))?;
                for JsonField { name, value } in fields {
                    ensure!(
                        !name.trim().is_empty()
                            && name.chars().count() <= 64
                            && !name.chars().any(char::is_control)
                            && !name.contains("{{")
                            && !name.contains("}}"),
                        "JSON 字段名应为 1 到 64 字，不能含控制字符或模板变量"
                    );
                    ensure!(
                        value.chars().count() <= 6000,
                        "JSON 字段模板不能超过 6000 字"
                    );
                    parse(value)?;
                }
            }
            Self::Approval { prompt, notify } => {
                prompt.validate()?;
                ensure!(
                    notify
                        .as_deref()
                        .is_none_or(crate::automation::supported_bot),
                    "请选择飞书、钉钉或企业微信 / Choose Feishu, DingTalk or WeCom"
                );
            }
            _ => {}
        }
        Ok(())
    }
}

fn check_names<'a>(names: impl ExactSizeIterator<Item = &'a str>) -> Result<()> {
    ensure!((1..=32).contains(&names.len()), "请配置 1 到 32 个字段");
    let mut seen = HashSet::new();
    for name in names {
        ensure!(seen.insert(name), "字段名不能重复");
    }
    Ok(())
}

fn check_variable(name: &str) -> Result<()> {
    ensure!(
        name.len() <= 64
            && name.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_')
            && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'),
        "变量名应以英文字母或下划线开头，仅含英文字母、数字和下划线，最多 64 字符"
    );
    Ok(())
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Op {
    Contains,
    Equals,
    MatchesField,
    AtMostField,
    LessThan,
    GreaterThan,
    HasHits,
    NotEmpty,
}

fn number(text: &str) -> Result<f64> {
    text.trim()
        .parse::<f64>()
        .ok()
        .filter(|v| v.is_finite())
        .context("数值比较需要有效的有限数字 / Expected a finite number")
}

// Parse the full decimal representation without rounding, including in
// rehearsal. Reject signs, spaces, exponents and sub-cent precision.
fn amount_cents(text: &str) -> Option<u64> {
    let (whole, fraction) = text.split_once('.').unwrap_or((text, "00"));
    if !(1..=12).contains(&whole.len())
        || !(1..=2).contains(&fraction.len())
        || !whole
            .bytes()
            .chain(fraction.bytes())
            .all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let cents = fraction.parse::<u64>().ok()? * if fraction.len() == 1 { 10 } else { 1 };
    Some(whole.parse::<u64>().ok()? * 100 + cents)
}

impl Op {
    pub(crate) fn compares_fields(self) -> bool {
        matches!(self, Self::MatchesField | Self::AtMostField)
    }

    pub fn matches(self, text: &str, has_hits: bool, value: Option<&str>) -> Result<bool> {
        Ok(match self {
            Self::Contains => value.is_some_and(|v| text.contains(v)),
            Self::Equals => value == Some(text),
            // The designer's rehearsal supplies two literal values. A live
            // graph must resolve the two named variables first.
            Self::MatchesField => !text.trim().is_empty() && value == Some(text),
            Self::AtMostField => matches!(
                (amount_cents(text), value.and_then(amount_cents)),
                (Some(amount), Some(limit)) if amount <= limit
            ),
            Self::LessThan => number(text)? < number(value.unwrap_or_default())?,
            Self::GreaterThan => number(text)? > number(value.unwrap_or_default())?,
            Self::HasHits => has_hits,
            Self::NotEmpty => !text.trim().is_empty(),
        })
    }
}

impl Graph {
    fn only_parent(&self, id: &str) -> Result<&Node> {
        let mut parents = self.nodes.iter().filter(|n| {
            n.next == id || matches!(&n.action, Action::Branch { otherwise, .. } if otherwise == id)
        });
        let parent = parents.next().context("字段核对缺少上游节点")?;
        ensure!(
            parents.next().is_none(),
            "字段核对的输入必须来自唯一的上游节点"
        );
        Ok(parent)
    }

    fn comparison_left(&self, id: &str) -> Result<&str> {
        let Action::Template { text } = &self.only_parent(id)?.action else {
            anyhow::bail!("核对前请先选择一个查询字段")
        };
        let pieces = parse(text)?;
        let [Piece::Variable(name)] = pieces.as_slice() else {
            anyhow::bail!("字段核对只支持一个查询字段，不支持拼接文本")
        };
        Ok(*name)
    }

    // A guard is meaningful only if its input fields are always available
    // and there is no alternative path that reaches approval without it.
    fn bypasses(&self, required: &str, target: &str) -> bool {
        let mut seen = HashSet::new();
        let mut pending = vec![self.start.as_str()];
        while let Some(id) = pending.pop() {
            if id == required || !seen.insert(id) {
                continue;
            }
            if id == target {
                return true;
            }
            if let Some(n) = self.nodes.iter().find(|n| n.id == id) {
                pending.push(&n.next);
                if let Action::Branch { otherwise, .. } = &n.action {
                    pending.push(otherwise);
                }
            }
        }
        false
    }

    fn comparison_source(&self, name: &str, branch: &str) -> Result<&str> {
        let mut mappings = self.nodes.iter().filter(|n| {
            matches!(
                &n.action, Action::Map { fields } if fields.iter().any(|f| f.name == name)
            )
        });
        let mapping = mappings.next().context("核对字段已移除，请重新选择")?;
        ensure!(
            mappings.next().is_none() && !self.bypasses(&mapping.id, branch),
            "核对字段必须在每条路径上来自同一个查询"
        );
        let Action::Tool { tool_id, method } = &self.only_parent(&mapping.id)?.action else {
            anyhow::bail!("核对字段必须来自只读查询结果")
        };
        ensure!(method == "GET", "核对字段必须来自只读查询结果");
        Ok(tool_id)
    }

    pub(crate) fn compare_field(
        &self,
        op: Op,
        id: &str,
        right: &str,
        vars: &Variables,
    ) -> Result<bool> {
        // Only strings and JSON integers preserve their exact decimal digits.
        // A JSON float may have rounded before we receive the mapped value.
        let exact_value = |name: &str| match vars.get(name) {
            Some(Value::String(s)) => Some(s.clone()),
            Some(Value::Number(n)) if n.is_i64() || n.is_u64() => Some(n.to_string()),
            _ => None,
        };
        let left = self.comparison_left(id)?;
        match (exact_value(left), exact_value(right)) {
            (Some(a), Some(b)) => op.matches(&a, false, Some(&b)),
            _ => Ok(false),
        }
    }

    /// Stop at any control edge, external operation or data dependency. The
    /// actual connection type is checked again before starting any request.
    pub(crate) fn read_batch(&self, first: &str, limit: usize) -> Vec<ReadStep<'_>> {
        let node = |id: &str| self.nodes.iter().find(|n| n.id == id);
        let mut current = node(first);
        let mut arguments = None;
        let mut outputs = HashSet::new();
        let mut tools = HashSet::new();
        let mut group = vec![];
        while let Some(query) = current {
            let Action::Tool { method, tool_id } = &query.action else {
                break;
            };
            if method != "GET" || !tools.insert(tool_id) {
                break;
            }
            let extract = node(&query.next).filter(|n| matches!(n.action, Action::Map { .. }));
            if let Some(Action::Map { fields }) = extract.map(|n| &n.action) {
                outputs.extend(fields.iter().map(|f| f.name.as_str()));
            }
            let step = ReadStep {
                arguments,
                query,
                extract,
            };
            let next = step.next();
            group.push(step);
            if group.len() >= limit {
                break;
            }
            let Some(args) = node(next) else { break };
            // Match the runtime's template parser, including spaces and
            // repeated references. {{text}} always means the previous result.
            let independent = |text: &str| {
                parse(text).is_ok_and(|pieces| {
                    pieces.iter().all(|p| match p {
                        Piece::Text => false,
                        Piece::Variable(name) => !outputs.contains(name),
                        _ => true,
                    })
                })
            };
            match &args.action {
                Action::Template { text } if independent(text) => (),
                Action::Json { fields } if fields.iter().all(|f| independent(&f.value)) => (),
                _ => break,
            }
            arguments = Some(args);
            current = node(&args.next);
        }
        group
    }

    pub fn uses_model(&self) -> bool {
        self.nodes.iter().any(|n| {
            matches!(
                n.action,
                Action::Generate {} | Action::AgentTool { .. } | Action::Agent { .. }
            )
        })
    }

    pub fn bindings(&self) -> impl Iterator<Item = (&str, &str)> {
        self.nodes.iter().flat_map(|node| node.action.bindings())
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
            if let Action::Branch {
                op: Op::MatchesField | Op::AtMostField,
                value,
                otherwise,
            } = &node.action
            {
                let left = self.comparison_left(&node.id)?;
                let right = value.as_deref().context("请指定第二个核对字段")?;
                ensure!(
                    self.comparison_source(left, &node.id)?
                        != self.comparison_source(right, &node.id)?,
                    "请从两个不同的查询中选择要核对的字段"
                );
                ensure!(nodes.get(otherwise.as_str()).is_some_and(|n| n.next == "output"
                    && matches!(&n.action, Action::Template { text } if !text.contains("{{"))),
                    "字段核对未通过时必须结束办理并返回固定提示");
                ensure!(
                    approval.is_none_or(|target| !self.bypasses(&node.id, target)),
                    "所有审批路径必须先通过字段核对"
                );
            }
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

/// Check the depth of values that can become part of a persisted run. Leave
/// room for the JSON envelope when decoding an approval after a restart.
fn bounded_depth(value: &Value, remaining: usize) -> bool {
    match value {
        Value::Object(obj) => {
            remaining > 0 && obj.values().all(|v| bounded_depth(v, remaining - 1))
        }
        Value::Array(items) => {
            remaining > 0 && items.iter().all(|v| bounded_depth(v, remaining - 1))
        }
        _ => true,
    }
}

pub fn extract(text: &str, fields: &[Mapping], vars: &mut Variables) -> Result<()> {
    ensure!(text.len() <= 256 * 1024, "待提取的 JSON 超过 256 KiB");
    let source: Value = serde_json::from_str(text).context("当前文本不是有效的 JSON")?;
    let mut next = vars.clone();
    for field in fields {
        let value = source
            .pointer(&field.pointer)
            .with_context(|| format!("变量 {} 对应的 JSON 路径不存在", field.name))?;
        ensure!(
            bounded_depth(value, 32),
            "变量 {} 的 JSON 嵌套超过 32 层",
            field.name
        );
        ensure!(
            value.to_string().len() <= MAX_RENDERED,
            "单个变量不能超过 32 KiB"
        );
        next.insert(field.name.clone(), value.clone());
        ensure!(
            next.len() <= 128 && serde_json::to_vec(&next)?.len() <= 64 * 1024,
            "变量总量不能超过 128 项或 64 KiB"
        );
    }
    *vars = next;
    Ok(())
}

enum Piece<'a> {
    Literal(&'a str),
    Question,
    Text,
    Context,
    Count,
    Variable(&'a str),
}

/// Only scan the template itself. Input, documents and extracted strings
/// remain literal, even if they contain variable markers or JSON syntax.
fn parse(mut template: &str) -> Result<Vec<Piece<'_>>> {
    let mut pieces = Vec::new();
    while let Some((literal, tail)) = template.split_once("{{") {
        ensure!(!literal.contains("}}"), "模板变量缺少开始标记");
        if !literal.is_empty() {
            pieces.push(Piece::Literal(literal));
        }
        let (name, rest) = tail.split_once("}}").context("模板变量缺少结束标记")?;
        pieces.push(match name.trim() {
            "question" => Piece::Question,
            "text" => Piece::Text,
            "context" => Piece::Context,
            "count" => Piece::Count,
            other => {
                let key = other
                    .strip_prefix("vars.")
                    .context("模板仅支持 question、text、context、count 和 vars.变量名")?;
                check_variable(key)?;
                Piece::Variable(key)
            }
        });
        template = rest;
    }
    ensure!(!template.contains("}}"), "模板变量缺少开始标记");
    if !template.is_empty() {
        pieces.push(Piece::Literal(template));
    }
    Ok(pieces)
}

/// Use the same parser for static workflow edits and runtime rendering.
pub(crate) fn references(template: &str) -> Result<impl Iterator<Item = &str>> {
    Ok(parse(template)?
        .into_iter()
        .filter_map(|piece| match piece {
            Piece::Variable(name) => Some(name),
            _ => None,
        }))
}

pub struct Inputs<'a> {
    pub question: &'a str,
    pub text: &'a str,
    pub context: &'a str,
    pub count: usize,
    pub vars: &'a Variables,
}

impl Inputs<'_> {
    fn variable(&self, name: &str) -> Result<&Value> {
        self.vars
            .get(name)
            .with_context(|| format!("当前执行路径未定义变量 vars.{name}"))
    }

    fn expand(&self, pieces: &[Piece<'_>]) -> Result<String> {
        let mut result = String::new();
        for piece in pieces {
            let part = match piece {
                Piece::Literal(literal) => literal,
                Piece::Question => self.question,
                Piece::Text => self.text,
                Piece::Context => self.context,
                Piece::Count => &self.count.to_string(),
                Piece::Variable(name) => match self.variable(name)? {
                    Value::String(s) => s,
                    other => &other.to_string(),
                },
            };
            ensure!(
                result.len() + part.len() <= MAX_RENDERED,
                "模板展开结果超过 32 KiB"
            );
            result.push_str(part);
        }
        Ok(result)
    }

    pub fn render(&self, template: &str) -> Result<String> {
        self.expand(&parse(template)?)
    }

    pub fn json(&self, fields: &[JsonField]) -> Result<String> {
        let mut object = Variables::new();
        let mut bytes = 2;
        for field in fields {
            let pieces = parse(&field.value)?;
            let value = match pieces.as_slice() {
                [Piece::Variable(name)] => self.variable(name)?.clone(),
                [Piece::Count] => Value::from(self.count),
                _ => Value::String(self.expand(&pieces)?),
            };
            // Include the key, colon, optional comma and JSON escaping.
            bytes += serde_json::to_vec(&field.name)?.len()
                + 1
                + usize::from(!object.is_empty())
                + serde_json::to_vec(&value)?.len();
            ensure!(bytes <= MAX_RENDERED, "JSON 展开结果超过 32 KiB");
            object.insert(field.name.clone(), value);
        }
        Ok(serde_json::to_string(&object)?)
    }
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

    fn render(
        template: &str,
        question: &str,
        text: &str,
        context: &str,
        count: usize,
    ) -> Result<String> {
        Inputs {
            question,
            text,
            context,
            count,
            vars: &Variables::new(),
        }
        .render(template)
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
        assert!(Op::Contains.matches("aBC", false, Some("BC")).unwrap());
        assert!(!Op::Equals.matches("aBC", false, Some("BC")).unwrap());
        assert!(!Op::NotEmpty.matches("  ", false, None).unwrap());
        assert!(Op::HasHits.matches("", true, None).unwrap());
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

    #[test]
    fn agent_and_field_validation() -> Result<()> {
        let ids = ["a".repeat(32), "b".repeat(32)];
        let valid = json!({"start":"query","nodes":[
            {"id":"query","kind":"agent","tool_ids":ids,"max_calls":2,"next":"extract"},
            {"id":"extract","kind":"map","fields":[{"name":"number","pointer":"/items/0/id"}],"next":"reply"},
            {"id":"reply","kind":"json","fields":[{"name":"单号","value":"{{vars.number}}"}],"next":"output"}
        ]});
        let graph: Graph = serde_json::from_value(valid.clone())?;
        graph.validate()?;
        assert!(graph.uses_model());
        assert_eq!(
            graph.bindings().collect::<Vec<_>>(),
            vec![(ids[0].as_str(), "GET"), (ids[1].as_str(), "GET")]
        );
        let yaml = serde_yaml_ng::to_string(&graph)?;
        let copy: Graph = serde_yaml_ng::from_str(&yaml)?;
        assert_eq!(json!(copy), valid);
        for (path, bad) in [
            ("/nodes/0/tool_ids", json!([])),
            ("/nodes/0/tool_ids", json!([ids[0], ids[0]])),
            (
                "/nodes/0/tool_ids",
                json!((0..9).map(|i| format!("{i:032x}")).collect::<Vec<_>>()),
            ),
            ("/nodes/0/tool_ids/0", json!("A".repeat(32))),
            ("/nodes/0/max_calls", json!(0)),
            ("/nodes/0/max_calls", json!(6)),
            ("/nodes/1/fields", json!([])),
            ("/nodes/1/fields/0/pointer", json!("missing/slash")),
            ("/nodes/1/fields/0/pointer", json!("/bad~2")),
            ("/nodes/1/fields/0/name", json!("order.id")),
            (
                "/nodes/2/fields",
                json!([{"name":"id","value":"a"},{"name":"id","value":"b"}]),
            ),
            ("/nodes/2/fields/0/name", json!("{{text}}")),
            ("/nodes/2/fields/0/value", json!("{{vars.}}")),
            ("/nodes/2/fields/0/value", json!("{{vars.id.name}}")),
        ] {
            let mut modified = valid.clone();
            *modified.pointer_mut(path).unwrap() = bad;
            assert!(
                serde_json::from_value::<Graph>(modified)?
                    .validate()
                    .is_err(),
                "{path}"
            );
        }
        let mut unauthorized = valid;
        unauthorized["nodes"][0]["method"] = json!("POST");
        assert!(serde_json::from_value::<Graph>(unauthorized).is_err());
        Ok(())
    }

    #[test]
    fn pointers_and_typed_fields_are_literal_and_bounded() -> Result<()> {
        let fields = serde_json::from_value::<Vec<Mapping>>(json!([
            {"name":"title","pointer":"/a~1b/~0title"},
            {"name":"data","pointer":"/items"},
            {"name":"ok","pointer":"/items/0"}
        ]))?;
        let injected = "a\"},\"x\":{{question}}";
        let source = json!({"a/b":{"~title":injected},"items":[true,null,42]}).to_string();
        let mut vars = Variables::new();
        extract(&source, &fields, &mut vars)?;
        for bad in ["bad", "{}", "[]", r#"{"items":[]}"#] {
            assert!(extract(bad, &fields, &mut vars).is_err());
        }
        let root = [Mapping {
            name: "all".into(),
            pointer: String::new(),
        }];
        let deep = format!("{}0{}", "[".repeat(33), "]".repeat(33));
        assert!(extract(&deep, &root, &mut vars).is_err());
        assert!(
            extract(
                &json!("x".repeat(MAX_RENDERED)).to_string(),
                &root,
                &mut vars
            )
            .is_err()
        );
        let inputs = Inputs {
            question: "ignored",
            context: "",
            text: &source,
            count: 4,
            vars: &vars,
        };
        assert_eq!(inputs.render("{{vars.title}}")?, injected);
        let output = serde_json::from_value::<Vec<JsonField>>(json!([
            {"name":"title","value":"{{vars.title}}"},
            {"name":"data","value":"{{ vars.data }}"},
            {"name":"ok","value":"{{vars.ok}}"},
            {"name":"total","value":"{{count}}"},
            {"name":"summary","value":"ok={{vars.ok}}:{{vars.title}}"}
        ]))?;
        assert_eq!(
            serde_json::from_str::<Value>(&inputs.json(&output)?)?,
            json!({"title":injected,"data":[true,null,42],"ok":true,"total":4,"summary":format!("ok=true:{injected}")})
        );
        let special = "\n".repeat(17_000);
        let too_long = Inputs {
            question: &special,
            ..inputs
        };
        assert!(
            too_long
                .json(&[JsonField {
                    name: "x".into(),
                    value: "{{question}}".into()
                }])
                .is_err()
        );
        Ok(())
    }
}
