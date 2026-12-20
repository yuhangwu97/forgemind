//! Enumerate editable slots locally. Addresses, user prompts, document IDs,
//! linked tool IDs and free-form node bodies stay out of the model catalog.
use crate::{
    Flow,
    graph::{Action, Graph, Node, Op},
    model::Edit,
    runtime::Step,
};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};

pub(super) struct Branch {
    pub alias: String,
    pub field: String,
    pub id: String,
    index: usize,
}

pub(super) struct Surface {
    pub branches: Vec<Branch>,
    pub approval: Option<usize>,
    pub catalog: Value,
    pub retrieval: bool,
    pub generate: bool,
}

fn numeric(op: &Op) -> bool {
    matches!(op, Op::LessThan | Op::GreaterThan)
}
fn variable(graph: &Graph, node: &Node) -> String {
    let mut parents = graph.nodes.iter().filter(|n| {
        n.next == node.id || matches!(&n.action,Action::Branch{otherwise,..} if *otherwise==node.id)
    });
    if let Some(Node {
        action: Action::Template { text },
        ..
    }) = parents.next()
        && parents.next().is_none()
        && let Some(name) = text
            .trim()
            .strip_prefix("{{vars.")
            .and_then(|v| v.strip_suffix("}}"))
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return name.into();
    }
    String::new()
}

pub(super) fn channel(flow: &Flow) -> Option<&str> {
    flow.graph
        .as_ref()?
        .nodes
        .iter()
        .find_map(|n| match &n.action {
            Action::Approval { notify, .. } => notify.as_deref(),
            _ => None,
        })
}
impl Surface {
    pub fn new(flow: &Flow) -> Self {
        let mut catalog = Vec::new();
        let mut branches = Vec::new();
        let mut approval = None;
        let mut retrieval = flow.steps.contains(&Step::Retrieve);
        let mut generate = flow.steps.contains(&Step::Generate);
        if let Some(graph) = &flow.graph {
            for (index, node) in graph.nodes.iter().enumerate() {
                match &node.action {
                    Action::Retrieve {} => retrieval = true,
                    Action::Generate {} => generate = true,
                    Action::Branch { op, value, .. } if numeric(op) => {
                        let alias = format!("b{}", branches.len() + 1);
                        let field = variable(graph, node);
                        catalog.push(json!({"id":alias,"kind":op,"field":field,"value":value}));
                        branches.push(Branch {
                            index,
                            alias,
                            field,
                            id: node.id.clone(),
                        });
                    }
                    Action::Approval { notify, .. } => {
                        catalog.push(json!({"id":"a1","kind":"approval","notify":notify.as_deref().unwrap_or("off")}));
                        approval = Some(index);
                    }
                    _ => (),
                }
            }
        }
        catalog.push(json!({"id":"flow","kind":"flow","retrieval":retrieval,"generate":generate}));
        Self {
            branches,
            approval,
            catalog: Value::Array(catalog),
            retrieval,
            generate,
        }
    }

    pub fn apply(&self, source: &Flow, edits: &[Edit]) -> Result<Flow> {
        let mut flow = source.clone();
        for e in edits {
            let text = e.value.trim();
            match (e.op.as_str(), e.target.as_str()) {
                ("rename", "flow") => flow.name = text.into(),
                ("top_k", "flow") if self.retrieval => {
                    flow.top_k = text.parse().context("Top K 应为 1 到 8")?
                }
                ("temperature", "flow") if self.generate => {
                    flow.temperature = text.parse().context("温度应为 0 到 2")?
                }
                ("notify" | "review", "a1") => {
                    let index = self
                        .approval
                        .context("流程没有审批节点 / No approval step")?;
                    let graph = flow.graph.as_mut().context("Missing graph")?;
                    let Action::Approval { notify, prompt } = &mut graph.nodes[index].action else {
                        bail!("审批节点已变更")
                    };
                    if e.op == "review" {
                        prompt.prompt = text.into();
                    } else {
                        ensure!(
                            matches!(text, "feishu" | "dingtalk" | "wecom" | "off"),
                            "未知通知渠道 / Unknown notification channel"
                        );
                        *notify = (text != "off").then(|| text.to_owned());
                    }
                }
                ("threshold" | "compare", target) => {
                    let b = self
                        .branches
                        .iter()
                        .find(|b| b.alias == target)
                        .context("未知条件节点 / Unknown condition")?;
                    let graph = flow.graph.as_mut().context("Missing graph")?;
                    let Action::Branch { op, value, .. } = &mut graph.nodes[b.index].action else {
                        bail!("条件节点已变更")
                    };
                    ensure!(numeric(op), "只能改变数值条件");
                    if e.op == "threshold" {
                        ensure!(
                            text.parse::<f64>().is_ok_and(|x| x.is_finite()),
                            "阈值应为有效数字 / Use a finite number"
                        );
                        *value = Some(text.into());
                    } else {
                        *op = match text {
                            "less_than" => Op::LessThan,
                            "greater_than" => Op::GreaterThan,
                            _ => bail!("不支持此比较方式"),
                        };
                    }
                }
                _ => bail!("当前流程不支持此修改 / Edit is unavailable on this workflow"),
            }
        }
        flow.validate()?;
        ensure!(
            serde_yaml_ng::to_string(&flow)?.len() <= 256 * 1024,
            "配置文件超过 256 KiB"
        );
        Ok(flow)
    }
}

// The endpoints, node order and branch aliases can all change between turns.
// Compare persistent IDs, never positions, and report the net changes only.
pub(super) fn diff(base: &Flow, next: &Flow) -> Vec<Value> {
    let mut diff = vec![];
    let mut add = |op: &str, node: &str, field: &str, a: Value, b: Value| {
        if a != b {
            diff.push(json!({"op":op,"node_id":node,"field":field,"before":a,"after":b}));
        }
    };
    add("rename", "", "name", json!(base.name), json!(next.name));
    add("top_k", "", "top_k", json!(base.top_k), json!(next.top_k));
    add(
        "temperature",
        "",
        "temperature",
        json!(base.temperature),
        json!(next.temperature),
    );
    let Some(after) = &next.graph else {
        return diff;
    };
    let Ok(before) = super::topology::graph_of(base) else {
        return diff;
    };
    add(
        "rewire",
        "input",
        "next",
        json!(before.start),
        json!(after.start),
    );
    for n in &before.nodes {
        let id = &n.id;
        let Some(m) = after.nodes.iter().find(|a| a.id == *id) else {
            add("delete_node", id, n.action.step(), json!(n), Value::Null);
            continue;
        };
        match (&n.action, &m.action) {
            (
                Action::Branch {
                    op,
                    value,
                    otherwise,
                },
                Action::Branch {
                    op: new_op,
                    value: new_value,
                    otherwise: no,
                },
            ) => {
                if numeric(op) && numeric(new_op) {
                    let field = variable(&before, n);
                    add("compare", id, &field, json!(op), json!(new_op));
                    add("threshold", id, &field, json!(value), json!(new_value));
                } else {
                    add(
                        "condition",
                        id,
                        "condition",
                        json!({"op":op,"value":value}),
                        json!({"op":new_op,"value":new_value}),
                    );
                }
                add("rewire", id, "otherwise", json!(otherwise), json!(no));
            }
            (
                Action::Approval { notify, prompt },
                Action::Approval {
                    notify: to,
                    prompt: updated,
                },
            ) => {
                add(
                    "review",
                    id,
                    "prompt",
                    json!(prompt.prompt),
                    json!(updated.prompt),
                );
                add("notify", id, "notify", json!(notify), json!(to));
            }
            (Action::Map { fields: a }, Action::Map { fields: b }) => {
                add("mapping", id, "fields", json!(a), json!(b))
            }
            _ if json!(n.action) != json!(m.action) => {
                add("delete_node", id, n.action.step(), json!(n), Value::Null);
                add("add_node", id, m.action.step(), Value::Null, json!(m));
                continue;
            }
            _ => (),
        }
        add("rewire", id, "next", json!(n.next), json!(m.next));
    }
    for m in &after.nodes {
        if !before.nodes.iter().any(|n| n.id == m.id) {
            add("add_node", &m.id, m.action.step(), Value::Null, json!(m));
        }
    }
    diff
}
