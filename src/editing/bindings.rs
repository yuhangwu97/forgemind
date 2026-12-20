//! Plan and validate data dependencies on a saved graph without calling tools.
//! A value on just one arm of a branch cannot feed a use after the join.
use super::topology::{incoming, splice};
use crate::{
    designer::{
        compiler::{key, required, text_input, variable},
        outputs,
    },
    graph::{self, Action, Graph, JsonField, Mapping, Node, Op},
    practice,
    tools::Tool,
};
use anyhow::{Context, Result, bail, ensure};
use std::collections::{BTreeMap, BTreeSet};

fn node<'a>(graph: &'a Graph, id: &str) -> Result<&'a Node> {
    graph
        .nodes
        .iter()
        .find(|n| n.id == id)
        .context("节点不存在 / Unknown node")
}

fn parents<'a>(graph: &'a Graph, id: &'a str) -> impl Iterator<Item = &'a str> + Clone {
    graph
        .nodes
        .iter()
        .filter(move |n| {
            n.next == id || matches!(&n.action, Action::Branch{otherwise,..} if otherwise == id)
        })
        .map(|n| n.id.as_str())
}

// The runtime leaves text intact across map, retrieve, branch and approval.
// Intersect available names and producers, union possible text origins. A name
// supplied on both paths stays usable, but it may have no unique provenance.
#[derive(Clone, Default)]
struct State<'a> {
    text: BTreeSet<&'a str>,
    vars: BTreeMap<&'a str, Option<(&'a str, &'a str)>>,
    dominators: BTreeSet<&'a str>,
}
impl<'a> State<'a> {
    fn join(&mut self, other: &Self) {
        self.text.extend(&other.text);
        self.dominators.retain(|id| other.dominators.contains(id));
        self.vars.retain(|name, origin| {
            let Some(value) = other.vars.get(name) else {
                return false;
            };
            if value != origin {
                *origin = None;
            }
            true
        });
    }
    fn advance(&mut self, n: &'a Node) {
        let id = n.id.as_str();
        self.dominators.insert(id);
        match &n.action {
            Action::Map { fields } => {
                for f in fields {
                    let origin = (self.text.len() == 1)
                        .then(|| (*self.text.first().unwrap(), f.pointer.as_str()));
                    self.vars.insert(&f.name, origin);
                }
            }
            Action::Template { text } if text == "{{text}}" || text == "{{ text }}" => (),
            Action::Branch { .. } | Action::Approval { .. } | Action::Retrieve {} => (),
            _ => self.text = BTreeSet::from([id]),
        }
    }
}

struct Analysis<'a> {
    before: BTreeMap<&'a str, State<'a>>,
    after: BTreeMap<&'a str, State<'a>>,
}

fn analyze(graph: &Graph) -> Result<Analysis<'_>> {
    let mut before = BTreeMap::new();
    let mut after = BTreeMap::from([(
        "input",
        State {
            text: BTreeSet::from(["input"]),
            ..State::default()
        },
    )]);
    // Topological order is independent of the user-visible order of nodes.
    while after.len() <= graph.nodes.len() {
        let count = after.len();
        for n in &graph.nodes {
            if after.contains_key(n.id.as_str()) {
                continue;
            }
            let mut state = if n.id == graph.start {
                after["input"].clone()
            } else {
                let mut incoming = parents(graph, &n.id);
                let first = incoming.next().context("节点不可达 / Unreachable node")?;
                if !after.contains_key(first) || !incoming.clone().all(|id| after.contains_key(id))
                {
                    continue;
                }
                let mut state = after[first].clone();
                for parent in incoming {
                    state.join(&after[parent]);
                }
                state
            };
            before.insert(n.id.as_str(), state.clone());
            state.advance(n);
            after.insert(n.id.as_str(), state);
        }
        ensure!(
            after.len() > count,
            "循环或无效连线 / Cycle or invalid edge"
        );
    }
    Ok(Analysis { before, after })
}

fn tool_by_id<'a>(tools: &'a [Tool], id: &str) -> Result<&'a Tool> {
    tools
        .iter()
        .find(|t| t.id == id)
        .context("工具已移除 / Tool no longer registered")
}

fn paths(n: &Node, tools: &[Tool]) -> Result<Vec<String>> {
    Ok(match &n.action {
        Action::Tool { tool_id, .. } => outputs(tool_by_id(tools, tool_id)?)
            .into_iter()
            .map(str::to_string)
            .collect(),
        Action::Json { fields } => fields
            .iter()
            .map(|f| format!("/{}", f.name.replace('~', "~0").replace('/', "~1")))
            .collect(),
        _ => vec![],
    })
}

// Old manually authored maps can legitimately consume undeclared input.
// Once rewired, a different producer must positively declare the mapped fields.
pub(super) fn preserve(before: &Graph, after: &Graph, tools: &[Tool]) -> Result<()> {
    let old = analyze(before)?;
    let new = analyze(after)?;
    for n in &after.nodes {
        if !matches!(n.action, Action::Map { .. }) || !old.before.contains_key(n.id.as_str()) {
            continue;
        }
        let was = &old.before[n.id.as_str()].text;
        for id in new.before[n.id.as_str()].text.difference(was) {
            ensure!(
                *id != "input" && !paths(node(after, id)?, tools)?.is_empty(),
                "节点 {} 的映射来源已改变，无法核对字段 / Cannot verify new mapping source",
                n.id
            );
        }
    }
    Ok(())
}

pub(super) fn validate(graph: &Graph, tools: &[Tool]) -> Result<()> {
    let states = analyze(graph)?;
    let mut practice_mode = None;
    for (id, _) in graph.bindings() {
        let demo = practice::is_demo(tool_by_id(tools, id)?);
        ensure!(
            practice_mode.get_or_insert(demo) == &demo,
            "练习与真实接口请分开使用 / Keep practice tools separate"
        );
    }
    for n in &graph.nodes {
        let incoming = &states.before[n.id.as_str()];
        let check = |text: &str| -> Result<()> {
            for name in graph::references(text)? {
                ensure!(
                    incoming.vars.contains_key(name),
                    "节点 {} 的变量 vars.{name} 在部分路径没有来源 / Undefined variable on an incoming path",
                    n.id
                );
            }
            Ok(())
        };
        match &n.action {
            Action::Template { text } => check(text)?,
            Action::Json { fields } => {
                for f in fields {
                    check(&f.value)?
                }
            }
            Action::Map { fields } => {
                for &id in &incoming.text {
                    if id == "input" {
                        continue;
                    }
                    let out = paths(node(graph, id)?, tools)?;
                    if out.is_empty() {
                        continue;
                    }
                    for f in fields {
                        ensure!(
                            f.pointer.is_empty()
                                || out.iter().any(|p| {
                                    p == &f.pointer
                                        || p.starts_with(&format!("{}/", f.pointer))
                                        || f.pointer.strip_prefix(&format!("{p}/")).is_some_and(
                                            |s| s.starts_with(|c: char| c.is_ascii_digit()),
                                        )
                                }),
                            "节点 {} 的变量 {} 需要 {}，上游 {id} 没有此字段 / Missing source field",
                            n.id,
                            f.name,
                            f.pointer
                        );
                    }
                }
            }
            _ => (),
        }
    }
    Ok(())
}

pub(super) fn anchor(graph: &Graph, from: &str, otherwise: bool) -> Result<(String, bool)> {
    ensure!(
        from != "input" || !otherwise,
        "输入没有否分支 / Input has no alternate edge"
    );
    let mut id = from;
    let mut alt = otherwise;
    for _ in 0..=graph.nodes.len() {
        let dest = if id == "input" {
            &graph.start
        } else {
            let n = node(graph, id)?;
            match (&n.action, alt) {
                (Action::Branch { otherwise, .. }, true) => otherwise,
                (_, false) => &n.next,
                _ => bail!("没有否分支 / No alternate edge"),
            }
        };
        if dest == "output"
            || !matches!(node(graph, dest)?.action, Action::Map { .. })
            || (id != "input" && incoming(graph, dest).len() != 1)
        {
            return Ok((id.to_string(), alt));
        }
        id = dest;
        alt = false;
    }
    bail!("映射链循环 / Cyclic mapping chain")
}

fn leaf(pointer: &str) -> String {
    pointer
        .rsplit('/')
        .next()
        .unwrap_or_default()
        .replace("~1", "/")
        .replace("~0", "~")
}

fn matches_name(request: &str, candidate: &str, aliases: bool) -> bool {
    let wanted = key(request);
    let actual = key(candidate);
    if wanted.is_empty() {
        return request == candidate;
    }
    if wanted == actual {
        return true;
    }
    aliases
        && [
            &[
                "库存",
                "库存量",
                "可用库存",
                "数量",
                "available",
                "stock",
                "inventory",
                "quantity",
                "qty",
            ][..],
            &["金额", "订单金额", "总额", "总价", "amount", "total"][..],
            &["价格", "price"][..],
            &["余额", "balance"][..],
            &["分数", "评分", "积分", "score", "points"][..],
        ]
        .iter()
        .any(|group| group.contains(&wanted.as_str()) && group.contains(&actual.as_str()))
}

#[derive(Debug)]
enum Source {
    Variable(String),
    Path(String, String),
    Current,
}

fn resolve(
    graph: &Graph,
    state: &State<'_>,
    name: &str,
    tools: &[Tool],
    aliases: bool,
) -> Result<Source> {
    let name = name.strip_prefix("vars.").unwrap_or(name);
    if state.vars.contains_key(name) {
        return Ok(Source::Variable(name.into()));
    }
    // Keep origins distinct even if a model labels them with the same word.
    // A projected JSON field and the variable it copies are a single source.
    let mut hits: BTreeMap<(&str, String), Option<&str>> = BTreeMap::new();
    for &id in &state.dominators {
        let n = node(graph, id)?;
        for path in paths(n, tools)? {
            let label = leaf(&path);
            if !matches_name(name, &label, aliases) {
                continue;
            }
            if let Action::Json { fields } = &n.action
                && let Some(projected) = fields.iter().find(|f| f.name == label)
                && state.vars.iter().any(|(v, origin)| {
                    variable(v) == projected.value
                        && origin.is_some_and(|(_, p)| matches_name(name, &leaf(p), aliases))
                })
            {
                continue;
            }
            hits.insert((id, path), None);
        }
    }
    for (&v, &origin) in &state.vars {
        if let Some((id, path)) = origin
            && (matches_name(name, &leaf(path), aliases) || matches_name(name, v, aliases))
        {
            hits.insert((id, path.to_string()), Some(v));
        }
    }
    ensure!(
        hits.len() <= 1,
        "字段 {name} 有多个上游来源，请明确变量名 / Ambiguous source"
    );
    if let Some(((id, path), var)) = hits.into_iter().next() {
        return Ok(match var {
            Some(v) => Source::Variable(v.into()),
            None => Source::Path(id.into(), path),
        });
    }
    if let Some(&id) = state.text.first()
        && id != "input"
        && state.text.len() == 1
        && let Action::Tool { tool_id, .. } = &node(graph, id)?.action
        && let t = tool_by_id(tools, tool_id)?
        && !t.result_pointer.is_empty()
        && matches_name(name, &leaf(&t.result_pointer), aliases)
    {
        return Ok(Source::Current);
    }
    bail!(
        "未找到字段 {name} 的唯一上游来源，请检查响应定义或先添加变量映射 / Missing field mapping"
    )
}

fn bind(graph: &mut Graph, source: &str, path: &str) -> Result<String> {
    let existing: BTreeSet<&str> = graph
        .nodes
        .iter()
        .filter_map(|n| match &n.action {
            Action::Map { fields } => Some(fields),
            _ => None,
        })
        .flatten()
        .map(|f| f.name.as_str())
        .collect();
    let mut base: String = leaf(path)
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
        .take(44)
        .collect();
    if base.is_empty() {
        base = "value".into()
    }
    if base.starts_with(|c: char| c.is_ascii_digit()) {
        base.insert_str(0, "v_")
    }
    let mut name = base.clone();
    let mut suffix = 2;
    while existing.contains(name.as_str()) {
        name = format!("{base}_{suffix}");
        suffix += 1;
    }
    let mapping = Mapping {
        name: name.clone(),
        pointer: path.to_string(),
    };
    let next = node(graph, source)?.next.clone();
    if incoming(graph, &next).len() == 1
        && let Some(n) = graph.nodes.iter_mut().find(|n| n.id == next)
        && let Action::Map { fields } = &mut n.action
        && fields.len() < 32
    {
        fields.push(mapping);
    } else {
        splice(
            graph,
            source,
            false,
            vec![Action::Map {
                fields: vec![mapping],
            }],
        )?;
    }
    Ok(name)
}

pub(super) fn field(
    graph: &mut Graph,
    from: &str,
    otherwise: bool,
    name: &str,
    tools: &[Tool],
) -> Result<String> {
    let (id, _) = anchor(graph, from, otherwise)?;
    let state = analyze(graph)?;
    match resolve(graph, &state.after[id.as_str()], name, tools, true)? {
        Source::Variable(v) => Ok(v),
        Source::Path(source, path) => bind(graph, &source, &path),
        Source::Current => {
            bail!("工具已经返回单值，请直接按当前文本判断 / Compare the current scalar directly")
        }
    }
}

// If a previous query exposes a unique found flag, avoid invoking downstream
// tools on missing records. An existing decision on that flag is preserved.
fn lookup_guard(
    graph: &mut Graph,
    from: &str,
    otherwise: bool,
    tools: &[Tool],
    used: &BTreeSet<String>,
) -> Result<Option<String>> {
    let (id, _) = anchor(graph, from, otherwise)?;
    let analysis = analyze(graph)?;
    let state = &analysis.after[id.as_str()];
    let mut candidates = BTreeSet::new();
    for name in used {
        let Some(Some((source, _))) = state.vars.get(name.as_str()) else {
            continue;
        };
        if *source == "input" || !matches!(node(graph, source)?.action, Action::Tool { .. }) {
            continue;
        }
        for pointer in paths(node(graph, source)?, tools)? {
            if key(&leaf(&pointer)) == "found" {
                candidates.insert((*source, pointer));
            }
        }
    }
    if candidates.len() != 1 {
        return Ok(None);
    }
    let (source, pointer) = candidates.pop_first().unwrap();
    if let Some((&name, _)) = state
        .vars
        .iter()
        .find(|(_, origin)| **origin == Some((source, pointer.as_str())))
    {
        for &id in &state.dominators {
            let n = node(graph, id)?;
            if let Action::Template { text } = &n.action
                && text == &variable(name)
                && n.next != "output"
                && state.dominators.contains(n.next.as_str())
                && matches!(node(graph, &n.next)?.action, Action::Branch { .. })
            {
                return Ok(None);
            }
        }
        return Ok(Some(name.into()));
    }
    let origin = source.to_owned();
    bind(graph, &origin, &pointer).map(Some)
}

fn prepare(
    graph: &mut Graph,
    from: &str,
    otherwise: bool,
    tool: &Tool,
    tools: &[Tool],
    append: Vec<Action>,
) -> Result<()> {
    let mut actions = Vec::new();
    let mut used = BTreeSet::new();
    let (id, _) = anchor(graph, from, otherwise)?;
    let analysis = analyze(graph)?;
    let state = &analysis.after[id.as_str()];
    let first = state.text == BTreeSet::from(["input"]) && state.vars.is_empty();
    if !first && !text_input(tool) {
        let mut arguments = Vec::new();
        let mut sources = vec![];
        for name in required(tool)? {
            sources.push((name, resolve(graph, state, name, tools, false)?));
        }
        for (name, source) in sources {
            let var = match source {
                Source::Path(source, path) => Some(bind(graph, &source, &path)?),
                Source::Variable(v) => Some(v),
                Source::Current => {
                    ensure!(
                        tool.request_schema.is_none(),
                        "无法推断单值的 JSON 类型 / Cannot infer scalar type"
                    );
                    None
                }
            };
            let value = var
                .as_deref()
                .map(variable)
                .unwrap_or_else(|| "{{text}}".into());
            if let Some(v) = var {
                used.insert(v);
            }
            arguments.push(JsonField {
                name: name.into(),
                value,
            });
        }
        if tool.request_schema.is_some() {
            actions.push(Action::Json { fields: arguments });
        } else {
            actions.push(Action::Template {
                text: arguments.pop().context("缺少输入参数")?.value,
            });
        }
    }
    let guard = lookup_guard(graph, from, otherwise, tools, &used)?;
    if let Some(name) = &guard {
        actions.insert(
            0,
            Action::Template {
                text: variable(name),
            },
        );
        actions.insert(
            1,
            Action::Branch {
                op: Op::Equals,
                value: Some("true".into()),
                otherwise: "output".into(),
            },
        );
    }
    actions.extend(append);
    if actions.is_empty() {
        return Ok(());
    }
    let (id, alt) = anchor(graph, from, otherwise)?;
    let added = splice(graph, &id, alt, actions)?;
    if guard.is_some() {
        splice(
            graph,
            &added[1],
            true,
            vec![Action::Template {
                text: "未找到记录，后续操作已停止。 / Record not found.".into(),
            }],
        )?;
    }
    Ok(())
}

fn request_edge(graph: &Graph, target: &str) -> Result<super::topology::Edge> {
    let mut incoming = incoming(graph, target);
    ensure!(
        incoming.len() == 1,
        "节点 {target} 有多个入口，请逐条确认参数来源 / Specify a single input edge"
    );
    Ok(incoming.remove(0))
}

pub(super) fn insert(
    graph: &mut Graph,
    from: &str,
    otherwise: bool,
    tool: &Tool,
    tools: &[Tool],
) -> Result<()> {
    let action = Action::Tool {
        tool_id: tool.id.clone(),
        method: tool.method.clone(),
    };
    let mut tail = vec![];
    if tool.method != "GET" {
        if from != "input"
            && !otherwise
            && matches!(node(graph, from)?.action, Action::Approval { .. })
        {
            // The reviewed payload must already be complete at the gate.
            let edge = request_edge(graph, from)?;
            prepare(graph, &edge.from, edge.otherwise, tool, tools, vec![])?;
            splice(graph, from, false, vec![action])?;
            return Ok(());
        }
        tail.push(Action::Approval {
            prompt: format!(
                "请核对并批准「{}」的请求。 / Review and approve this request.",
                tool.name
            )
            .into(),
            notify: None,
        });
    }
    tail.push(action);
    prepare(graph, from, otherwise, tool, tools, tail)
}

// A deleted adapter or a changed edge can leave a tool consuming raw JSON
// as a single argument. Repair only the changed edges of an existing tool.
// Preserve authored templates, unchanged sources and review boundaries.
pub(super) fn repair(before: &Graph, after: &mut Graph, tools: &[Tool]) -> Result<()> {
    let original = analyze(before)?;
    let targets: Vec<_> = after
        .nodes
        .iter()
        .filter_map(|n| {
            if let Action::Tool { tool_id, .. } = &n.action
                && let Ok(previous) = node(before, &n.id)
                && matches!(&previous.action,Action::Tool{tool_id:old,..} if old==tool_id)
            {
                Some((n.id.clone(), tool_id.clone()))
            } else {
                None
            }
        })
        .collect();
    for (id, tool_id) in targets {
        let tool = tool_by_id(tools, &tool_id)?;
        if text_input(tool) {
            continue;
        }
        let old = &original.before[id.as_str()].text;
        let target = if tool.method == "GET" {
            id
        } else {
            request_edge(after, &id)?.from
        };
        for edge in incoming(after, &target) {
            let analysis = analyze(after)?;
            let origins = &analysis.after[edge.from.as_str()].text;
            if origins.is_subset(old) {
                continue;
            }
            ensure!(
                origins.len() == 1,
                "节点 {target} 的输入来自多条路径，请先为每条路径映射参数 / Ambiguous input after rewiring"
            );
            let source = *origins.first().unwrap();
            ensure!(
                source != "input",
                "节点 {target} 的原参数映射已断开，不能直接使用用户输入 / Missing input mapping after rewiring"
            );
            match &node(after, source)?.action {
                Action::Template { .. } => continue,
                Action::Json { fields } if tool.request_schema.is_some() => {
                    let fields = fields
                        .iter()
                        .map(|f| f.name.as_str())
                        .collect::<BTreeSet<_>>();
                    if required(tool)?.iter().all(|name| fields.contains(name)) {
                        continue;
                    }
                }
                Action::Tool { .. } | Action::Json { .. } => (),
                _ => bail!(
                    "节点 {target} 的新来源 {source} 没有声明字段，请手动映射参数 / Unknown source schema"
                ),
            }
            prepare(after, &edge.from, edge.otherwise, tool, tools, vec![])?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
