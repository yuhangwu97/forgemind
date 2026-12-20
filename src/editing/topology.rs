//! Apply a small, typed set of graph operations. No model-supplied node
//! definitions, URLs, credentials or variable pointers are accepted.
use super::bindings;
use crate::{
    Flow,
    graph::{Action, Graph, Node, Op},
    runtime::Step,
    tools::Tool,
};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Edge {
    pub from: String,
    pub otherwise: bool,
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Test {
    pub op: Op,
    pub value: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) enum Item {
    Approval,
    Generate,
    Retrieve,
    Template(String),
    Tool(String),
    Branch {
        test: Test,
        field: Option<String>,
        fallback: String,
        review: bool,
    },
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) enum Operation {
    Insert(Edge, Item),
    Delete(String, Option<bool>),
    Route(Edge, String),
    Swap(String),
    Condition(String, Test),
}

pub(super) fn graph_of(flow: &Flow) -> Result<Graph> {
    if let Some(graph) = &flow.graph {
        return Ok(graph.clone());
    }
    let mut graph = Graph {
        start: "output".into(),
        nodes: vec![],
    };
    let actions = match flow.steps.as_slice() {
        [Step::Retrieve, Step::Generate] => vec![Action::Retrieve {}, Action::Generate {}],
        [Step::Generate] => vec![Action::Generate {}],
        // A linear search returns the context, or a message on no hits.
        [Step::Retrieve] => vec![
            Action::Retrieve {},
            Action::Branch {
                op: Op::HasHits,
                value: None,
                otherwise: "n4".into(),
            },
            Action::Template {
                text: "{{context}}".into(),
            },
        ],
        _ => bail!(
            "动态规划步骤无法转换为节点图 / Dynamic plan steps cannot be converted to a graph"
        ),
    };
    splice(&mut graph, "input", false, actions)?;
    if flow.steps == [Step::Retrieve] {
        graph.nodes.push(Node {
            id: "n4".into(),
            next: "output".into(),
            action: Action::Template {
                text: crate::runtime::NO_HITS.into(),
            },
        });
    }
    Ok(graph)
}

fn node_mut<'a>(graph: &'a mut Graph, id: &str) -> Result<&'a mut Node> {
    graph
        .nodes
        .iter_mut()
        .find(|n| n.id == id)
        .context("节点不存在 / Unknown node")
}

fn destination<'a>(graph: &'a mut Graph, from: &str, otherwise: bool) -> Result<&'a mut String> {
    if from == "input" && !otherwise {
        return Ok(&mut graph.start);
    }
    let node = node_mut(graph, from)?;
    if !otherwise {
        return Ok(&mut node.next);
    }
    let Action::Branch { otherwise, .. } = &mut node.action else {
        bail!("此节点没有否分支 / Not a condition")
    };
    Ok(otherwise)
}

// Only splice the specified outgoing edge. Never redirect sibling branches.
pub(super) fn splice(
    graph: &mut Graph,
    from: &str,
    otherwise: bool,
    actions: Vec<Action>,
) -> Result<Vec<String>> {
    let last = destination(graph, from, otherwise)?.clone();
    ensure!(
        actions.len() + graph.nodes.len() <= 32,
        "最多 32 个节点 / 32 nodes maximum"
    );
    let mut ids: Vec<String> = Vec::new();
    let mut candidate = 1;
    for action in actions {
        while graph.nodes.iter().any(|n| n.id == format!("n{candidate}")) {
            candidate += 1;
        }
        let id = format!("n{candidate}");
        if let Some(prev) = ids.last() {
            *destination(graph, prev, false)? = id.clone();
        } else {
            *destination(graph, from, otherwise)? = id.clone();
        }
        graph.nodes.push(Node {
            id: id.clone(),
            action,
            next: last.clone(),
        });
        ids.push(id);
    }
    Ok(ids)
}

pub(super) fn incoming(graph: &Graph, target: &str) -> Vec<Edge> {
    let mut edges = vec![];
    if graph.start == target {
        edges.push(Edge {
            from: "input".into(),
            otherwise: false,
        });
    }
    for n in &graph.nodes {
        if n.next == target {
            edges.push(Edge {
                from: n.id.clone(),
                otherwise: false,
            });
        }
        if matches!(&n.action, Action::Branch{otherwise,..} if otherwise==target) {
            edges.push(Edge {
                from: n.id.clone(),
                otherwise: true,
            });
        }
    }
    edges
}

fn approval() -> Action {
    Action::Approval {
        prompt: "请核对并确认结果。 / Review and approve this result.".into(),
        notify: None,
    }
}

fn insert(graph: &mut Graph, edge: &Edge, item: &Item, tools: &[Tool]) -> Result<()> {
    let mut anchor = (edge.from.clone(), edge.otherwise);
    let mut actions = vec![];
    match item {
        Item::Approval => actions.push(approval()),
        Item::Generate => actions.push(Action::Generate {}),
        Item::Retrieve => actions.push(Action::Retrieve {}),
        Item::Template(text) => {
            // Reuse variables by name or bind a unique declared response
            // field. Replace only parsed variable names, never literal text.
            let mut rendered = String::new();
            let mut rest = text.as_str();
            while let Some((literal, tail)) = rest.split_once("{{") {
                let (token, after) = tail
                    .split_once("}}")
                    .context("模板变量缺少结束标记 / Unclosed variable")?;
                rendered.push_str(literal);
                rendered.push_str("{{");
                if let Some(name) = token.trim().strip_prefix("vars.") {
                    ensure!(
                        !name.is_empty()
                            && name.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_'),
                        "模板变量名无效 / Invalid variable"
                    );
                    let var = bindings::field(graph, &edge.from, edge.otherwise, name, tools)?;
                    rendered.push_str("vars.");
                    rendered.push_str(&var);
                    anchor = bindings::anchor(graph, &edge.from, edge.otherwise)?;
                } else {
                    rendered.push_str(token);
                }
                rendered.push_str("}}");
                rest = after;
            }
            rendered.push_str(rest);
            actions.push(Action::Template { text: rendered });
        }
        Item::Tool(id) => {
            let tool = tools
                .iter()
                .find(|t| t.id == *id)
                .context("工具已移除 / Tool is no longer registered")?;
            return bindings::insert(graph, &edge.from, edge.otherwise, tool, tools);
        }
        Item::Branch {
            test,
            field,
            fallback,
            review,
        } => {
            if let Some(name) = field {
                let variable = bindings::field(graph, &edge.from, edge.otherwise, name, tools)?;
                anchor = bindings::anchor(graph, &edge.from, edge.otherwise)?;
                actions.push(Action::Template {
                    text: format!("{{{{vars.{variable}}}}}"),
                });
            }
            ensure!(
                *review || *destination(graph, &anchor.0, anchor.1)? != *fallback,
                "两条分支去向相同，请指定不同目标或写明满足条件时进入审批 / Choose distinct destinations or request approval"
            );
            actions.push(Action::Branch {
                op: test.op,
                value: test.value.clone(),
                otherwise: fallback.clone(),
            });
            if *review {
                actions.push(approval());
            }
        }
    }
    splice(graph, &anchor.0, anchor.1, actions)?;
    Ok(())
}

impl Operation {
    pub(super) fn inserted_kind(&self) -> Option<&'static str> {
        let Self::Insert(_, item) = self else {
            return None;
        };
        Some(match item {
            Item::Approval => "approval",
            Item::Retrieve => "retrieve",
            Item::Generate => "generate",
            Item::Template(_) => "template",
            Item::Tool(_) => "tool",
            Item::Branch { .. } => "branch",
        })
    }

    fn apply(&self, graph: &mut Graph, tools: &[Tool]) -> Result<()> {
        match self {
            Self::Insert(edge, item) => insert(graph, edge, item, tools)?,
            Self::Delete(id, keep_no) => {
                let node = node_mut(graph, id)?;
                let next = if let Action::Branch { otherwise, .. } = &node.action {
                    match keep_no {
                        Some(true) => otherwise.clone(),
                        Some(false) => node.next.clone(),
                        None => bail!(
                            "删除条件时请指明保留是分支或否分支 / Specify which branch to keep"
                        ),
                    }
                } else {
                    ensure!(keep_no.is_none(), "该节点不是条件 / Not a condition");
                    node.next.clone()
                };
                for e in incoming(graph, id) {
                    *destination(graph, &e.from, e.otherwise)? = next.clone();
                }
                graph.nodes.retain(|n| n.id != *id);
            }
            Self::Route(edge, to) => *destination(graph, &edge.from, edge.otherwise)? = to.clone(),
            Self::Swap(id) => {
                let node = node_mut(graph, id)?;
                let Action::Branch { otherwise, .. } = &mut node.action else {
                    bail!("只能交换条件节点的分支 / Expected a condition")
                };
                std::mem::swap(&mut node.next, otherwise);
            }
            Self::Condition(id, test) => {
                let Action::Branch { op, value, .. } = &mut node_mut(graph, id)?.action else {
                    bail!("请选择条件节点 / Choose a condition")
                };
                *op = test.op;
                value.clone_from(&test.value);
            }
        }
        Ok(())
    }
}

pub(super) fn apply(flow: &Flow, operations: &[Operation], tools: &[Tool]) -> Result<Flow> {
    let before = graph_of(flow)?;
    ensure!(
        !before.nodes.iter().any(|n| matches!(
            n.action,
            Action::Branch {
                op: Op::MatchesField | Op::AtMostField,
                ..
            }
        )),
        "此流程含跨系统字段核对，请在设计器核对字段和办理条件，不能自动修改连线 / Review cross-system checks in the designer before changing routes"
    );
    let mut graph = before.clone();
    for operation in operations {
        operation.apply(&mut graph, tools)?;
    }
    graph.validate()?;
    bindings::repair(&before, &mut graph, tools)?;
    graph.validate()?;
    bindings::preserve(&before, &graph, tools)?;
    bindings::validate(&graph, tools)?;
    let mut next = flow.clone();
    next.steps.clear();
    next.graph = Some(graph);
    next.validate()?;
    ensure!(
        serde_yaml_ng::to_string(&next)?.len() <= 256 * 1024,
        "配置文件超过 256 KiB"
    );
    Ok(next)
}
