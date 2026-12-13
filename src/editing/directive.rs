//! Bind the operation to literal, unambiguous targets in the current preview.
//! Never take node IDs, expressions or tool names from the model response.
use super::topology::{self, Edge, Item, Operation, Test};
use crate::{
    graph::{Action, Graph, Op},
    tools::Tool,
};
use anyhow::{Context, Result, bail, ensure};

fn has(s: &str, words: &[&str]) -> bool {
    words.iter().any(|v| s.contains(v))
}

fn quoted(s: &str) -> Option<(&str, &str, &str)> {
    for (open, close) in [('“', '”'), ('「', '」'), ('"', '"'), ('\'', '\'')] {
        if let Some((left, rest)) = s.split_once(open)
            && let Some((value, right)) = rest.rsplit_once(close)
        {
            return Some((left, value, right));
        }
    }
    None
}

fn outside(text: &str) -> String {
    quoted(text)
        .map(|(a, _, b)| format!("{a} {b}"))
        .unwrap_or_else(|| text.into())
        .to_lowercase()
}

fn negative_port(s: &str) -> bool {
    has(
        s,
        &[
            "否分支",
            "否边",
            "否路径",
            "不满足",
            "未命中",
            "否则分支",
            "不成立",
            "otherwise",
            "false branch",
            "no branch",
            "on no",
            "else branch",
        ],
    )
}
fn yes_port(s: &str) -> bool {
    has(
        s,
        &[
            "是分支",
            "是路径",
            "满足时",
            "成立时",
            "yes branch",
            "true branch",
            "on yes",
        ],
    )
}
fn verb(s: &str) -> Option<&'static str> {
    if has(
        s,
        &[
            "交换",
            "互换",
            "对调",
            "调换",
            "切换是和否",
            "swap ",
            "switch branches",
            "reverse branches",
        ],
    ) {
        Some("swap")
    } else if has(
        s,
        &[
            "连接到",
            "连到",
            "改连",
            "连向",
            "接到",
            "重连",
            "连线",
            "指向",
            "转到",
            "改接到",
            "改走",
            "connect ",
            "rewire ",
            "link ",
            "route ",
            "->",
            "→",
        ],
    ) {
        Some("connect")
    } else if has(
        s,
        &[
            "删除", "删掉", "去掉", "移除", "删去", "delete ", "remove ", "drop ",
        ],
    ) && !has(s, &["通知", "notification", "notice"])
    {
        Some("delete")
    } else if has(
        s,
        &[
            "添加",
            "加一个",
            "加个",
            "加上",
            "插入",
            "新增",
            "增加",
            "追加",
            "加一步",
            "加一",
            "加道",
            "加审批",
            "后加",
            "前加",
            "面加",
            "加检索",
            "加生成",
            "加条件",
            "加模板",
            "加工具",
            "add ",
            "insert ",
            "append ",
            "prepend ",
            "put ",
        ],
    ) && !has(
        s,
        &[
            "增加到",
            "增加至",
            "增加了",
            "increase by",
            "提高",
            "阈值增加",
            "再加 ",
        ],
    ) {
        Some("insert")
    } else if has(s, &["条件", "判断", "condition ", "rule "])
        && has(
            s,
            &[
                "包含",
                "等于",
                "非空",
                "有命中",
                "contains",
                "equals",
                "not empty",
                "has hits",
                "低于",
                "高于",
                "小于",
                "大于",
                "below ",
                "above ",
            ],
        )
    {
        Some("condition")
    } else {
        None
    }
}

pub(super) struct Request<'a> {
    text: &'a str,
    action: &'static str,
}

impl<'a> Request<'a> {
    pub fn detect(text: &'a str) -> Option<Self> {
        let action = verb(&outside(text))?;
        Some(Self { text, action })
    }
    pub fn candidate(&self) -> Option<&'static str> {
        if self.action == "insert" {
            insertion_kind(&outside(self.text)).1
        } else {
            Some(self.action)
        }
    }

    pub fn plan(
        &self,
        g: &Graph,
        tools: &[Tool],
        focus: Option<&str>,
        suggested: Option<&str>,
    ) -> Result<Vec<Operation>> {
        let s = outside(self.text);
        ensure!(
            !has(
                &s,
                &[
                    "不要",
                    "别删",
                    "不删除",
                    "不添加",
                    "不用",
                    "不需要",
                    "不执行",
                    "无需",
                    "能否",
                    "是否",
                    "吗",
                    "跳过审批",
                    "绕过",
                    "发布",
                    "http://",
                    "https://",
                    "do not ",
                    "don't ",
                    "without ",
                    "never ",
                    "bypass",
                    "publish",
                    "instead of",
                    "?",
                    "？"
                ]
            ),
            "请直接说明允许的修改 / Please specify a positive edit instruction"
        );
        ensure!(
            !has(
                &s,
                &[
                    "再删除",
                    "同时删除",
                    "并删除",
                    "再添加",
                    "并添加",
                    "再增加",
                    "并增加",
                    "再插入",
                    "并插入",
                    "再连接",
                    "并连接",
                    " and add ",
                    " and delete ",
                    " and remove ",
                    " and connect "
                ]
            ),
            "请每轮只做一项修改，多条连线用分号分开 / Make one edit at a time, or separate connections with semicolons"
        );
        if self.action == "insert" {
            ensure!(
                !s.contains([';', '；'])
                    && !has(
                        &s,
                        &[
                            "通知",
                            "notify ",
                            "notification",
                            "然后",
                            "再把",
                            " and then "
                        ]
                    ),
                "请先添加节点，再单独发送下一条指令 / Add the node first, then send the next edit"
            );
            return Ok(vec![insert(self.text, &s, g, tools, focus, suggested)?]);
        }
        ensure!(suggested.is_none_or(|op| op == self.action), MISMATCH);
        if self.action == "connect" {
            ensure!(
                !has(
                    &s,
                    &[
                        "删除", "添加", "插入", "新增", "delete ", "remove ", "add ", "insert "
                    ]
                ),
                "请把节点修改和连线分开发送 / Send node and connection edits separately"
            );
            let routes = s
                .split([';', '；'])
                .map(|part| route(part.trim(), g, tools))
                .collect::<Result<Vec<_>>>()?;
            ensure!(
                routes.len() <= 8,
                "每轮最多 8 条连线 / Up to 8 connections per turn"
            );
            let mut seen = std::collections::HashSet::new();
            for op in &routes {
                if let Operation::Route(e, _) = op {
                    ensure!(
                        seen.insert((&e.from, e.otherwise)),
                        "同一出口只能连接一次 / Duplicate source port"
                    );
                }
            }
            return Ok(routes);
        }
        ensure!(
            !s.contains([';', '；']),
            "请逐项修改节点 / One node at a time"
        );
        let id = resolve(&s, g, tools, focus)?;
        let op = match self.action {
            "delete" => {
                let keep = if has(&s, &["保留", "keep ", "keeping "]) {
                    ensure!(
                        negative_port(&s) != yes_port(&s),
                        "请明确保留哪个分支 / Specify one branch to keep"
                    );
                    Some(negative_port(&s))
                } else {
                    None
                };
                Operation::Delete(id, keep)
            }
            "swap" => Operation::Swap(id),
            "condition" => Operation::Condition(id, test(self.text, &s)?),
            _ => bail!(MISMATCH),
        };
        Ok(vec![op])
    }
}
const MISMATCH: &str = "模型建议与指令不一致，请明确节点和操作，或使用本地规则 / Model action does not match the instruction. Rephrase or use local rules.";
const CHOOSE: &str = "请指定唯一节点编号，如 n2 / Specify one existing node ID, e.g. n2";

fn identifiers(s: &str) -> impl Iterator<Item = &str> {
    s.split(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '_' | '-')))
        .filter(|v| !v.is_empty())
}

fn resolve(s: &str, g: &Graph, tools: &[Tool], focus: Option<&str>) -> Result<String> {
    let words: Vec<_> = identifiers(s).collect();
    let mut ids = vec![];
    for id in words {
        if id == "output" || id == "input" {
            ids.push(id);
        } else {
            let n = ids.len();
            ids.extend(
                g.nodes
                    .iter()
                    .filter(|v| v.id.eq_ignore_ascii_case(id))
                    .map(|v| v.id.as_str()),
            );
            if n == ids.len()
                && id
                    .strip_prefix('n')
                    .is_some_and(|v| !v.is_empty() && v.bytes().all(|b| b.is_ascii_digit()))
            {
                bail!("节点 {id} 不存在 / Unknown node {id}");
            }
        }
    }
    if let [one] = ids.as_slice() {
        return Ok((*one).into());
    }
    ensure!(ids.is_empty(), CHOOSE);
    if has(
        s,
        &[
            "刚才",
            "刚加",
            "上一步新增",
            "这个节点",
            "该节点",
            "last added",
            "that node",
            "this node",
        ],
    ) {
        return Ok(focus.context(CHOOSE)?.into());
    }
    if has(s, &["输出", "结束", "终点", "end of", "the end"]) {
        return Ok("output".into());
    }
    if has(s, &["输入端", "输入节点", "起点", "开头", "the start"]) {
        return Ok("input".into());
    }
    let mut found = vec![];
    for n in &g.nodes {
        let matches = match &n.action {
            Action::Branch { .. } => has(
                s,
                &["分支", "条件", "判断", "branch", "condition", "otherwise"],
            ),
            Action::Template { .. } => has(s, &["模板", "template"]),
            Action::Retrieve {} => has(s, &["检索", "retriev", "search"]),
            Action::Generate {} => has(s, &["生成", "总结", "generate", "generation", "summary"]),
            Action::Approval { .. } => has(s, &["审批", "审核", "把关", "approval", "review"]),
            Action::Tool { tool_id, .. } => tools.iter().any(|t| {
                t.id == *tool_id && s.contains(&t.name.trim_start_matches("练习 · ").to_lowercase())
            }),
            Action::Map { .. } => has(s, &["变量映射", "映射节点", "mapping"]),
            Action::Json { .. } => has(s, &["结构化输出", "json"]),
            _ => false,
        };
        if matches {
            found.push(&n.id);
        }
    }
    let [id] = found.as_slice() else {
        bail!(CHOOSE)
    };
    Ok((*id).clone())
}

fn route(s: &str, g: &Graph, tools: &[Tool]) -> Result<Operation> {
    let (left, right) = [
        "连接到",
        "改连到",
        "连到",
        "改连",
        "连向",
        "接到",
        "重连到",
        "重连为",
        "指向",
        "转到",
        "改走",
        "->",
        "→",
        " to ",
        " into ",
    ]
    .iter()
    .find_map(|v| s.split_once(v))
    .context("请明确连线的起点和终点 / Specify source and destination")?;
    let from = resolve(left, g, tools, None)?;
    let to = resolve(right, g, tools, None)?;
    ensure!(
        !negative_port(left) || !yes_port(left),
        "请指定单个出口 / Select one outgoing edge"
    );
    Ok(Operation::Route(
        Edge {
            from,
            otherwise: negative_port(left),
        },
        to,
    ))
}

fn test(text: &str, s: &str) -> Result<Test> {
    ensure!(
        !has(
            s,
            &[
                "不低于",
                "不高于",
                "至少",
                "至多",
                "不超过",
                "不包含",
                "不等于",
                "大于等于",
                "小于等于",
                ">=",
                "<=",
                "≥",
                "≤",
                "at least",
                "at most",
                "or equal",
                "not equal",
                "not contain"
            ]
        ),
        "不支持此比较方式 / Unsupported comparison"
    );
    if has(s, &["非空", "not empty"]) {
        return Ok(Test {
            op: Op::NotEmpty,
            value: None,
        });
    }
    if has(s, &["有命中", "检索命中", "has hits"]) {
        return Ok(Test {
            op: Op::HasHits,
            value: None,
        });
    }
    let contains = has(s, &["包含", "contains", "contain "]);
    if contains || has(s, &["等于", "equals", "equal to"]) {
        let (_, v, _) = quoted(text).context("请用引号给出比较文本 / Quote the comparison text")?;
        return Ok(Test {
            op: if contains { Op::Contains } else { Op::Equals },
            value: Some(v.to_owned()),
        });
    }
    let lt = has(s, &["小于", "低于", "少于", "below", "less than", "<"]);
    let gt = has(s, &["大于", "高于", "超过", "above", "greater than", ">"]);
    ensure!(lt != gt, "请指定条件，如库存低于 10 / Specify a comparison");
    let n = super::intent::number(s)?.context("缺少比较值 / Missing value")?;
    Ok(Test {
        op: if lt { Op::LessThan } else { Op::GreaterThan },
        value: Some(n.into()),
    })
}

fn field_name(s: &str) -> Option<String> {
    for marker in ["vars.", "字段 ", "field "] {
        if let Some((_, tail)) = s.split_once(marker) {
            return identifiers(tail).next().map(str::to_owned);
        }
    }
    [
        "库存",
        "数量",
        "金额",
        "总价",
        "价格",
        "余额",
        "评分",
        "分数",
        "积分",
        "available",
        "stock",
        "inventory",
        "quantity",
        "amount",
        "total",
        "balance",
        "price",
        "score",
        "points",
    ]
    .into_iter()
    .find(|v| s.contains(v))
    .map(str::to_owned)
}

fn position(s: &str, g: &Graph, tools: &[Tool], focus: Option<&str>) -> Result<Edge> {
    if let Some((both, _)) = s
        .split_once("之间")
        .or_else(|| s.split_once("between ").map(|(_, v)| (v, "")))
    {
        let (left, right) = both
            .split_once('和')
            .or_else(|| both.split_once('与'))
            .or_else(|| both.split_once(" and "))
            .context(CHOOSE)?;
        let from = resolve(left, g, tools, focus)?;
        let to = resolve(right, g, tools, focus)?;
        let mut edges = topology::incoming(g, &to);
        edges.retain(|edge| edge.from == from);
        ensure!(
            edges.len() == 1,
            "请指定已有连线 / Choose one existing edge"
        );
        return Ok(edges.remove(0));
    }
    let (anchor, before) = if has(s, &["最后", "末尾", "结尾", "at the end", "append "]) {
        ("output", true)
    } else if let Some((_, tail)) = s.split_once("before ") {
        (tail, true)
    } else if let Some((_, tail)) = s.split_once("after ") {
        (tail, false)
    } else if let Some((_, tail)) = s.split_once(" on ") {
        (tail, false)
    } else if let Some((head, _)) = s.split_once('后') {
        (head, false)
    } else if let Some((head, _)) = s.split_once('前') {
        (head, true)
    } else if has(s, &["否分支", "是分支", "否则分支"]) {
        (
            s.split(
                ["添加", "插入", "增加", "加一个"]
                    .iter()
                    .find(|w| s.contains(**w))
                    .copied()
                    .unwrap_or("添加"),
            )
            .next()
            .unwrap_or(s),
            false,
        )
    } else if has(s, &["开头", "开始处", "prepend ", "at the start"]) {
        ("input", false)
    } else {
        bail!("请指定位置，例如「在 n2 后添加模板」 / Specify a position, e.g. after n2")
    };
    let anchor = anchor
        .split([',', '，', '。', ':', '：'])
        .next()
        .unwrap_or(anchor);
    let id = resolve(anchor, g, tools, focus)?;
    if before {
        let mut edges = topology::incoming(g, &id);
        ensure!(
            edges.len() == 1,
            "此处有多个入口，请指定上游节点和出口 / Specify one upstream edge"
        );
        Ok(edges.remove(0))
    } else {
        Ok(Edge {
            from: id,
            otherwise: negative_port(anchor),
        })
    }
}

fn insert(
    text: &str,
    s: &str,
    g: &Graph,
    tools: &[Tool],
    focus: Option<&str>,
    suggested: Option<&str>,
) -> Result<Operation> {
    let edge = position(s, g, tools, focus)?;
    let (subject, expected) = insertion_kind(s);
    let op = suggested
        .or(expected)
        .context("请选择节点类型 / Specify a node type")?;
    ensure!(expected.is_none_or(|v| v == op), MISMATCH);
    let item = match op {
        "template" => {
            let (_, literal, _) =
                quoted(text).context("请用引号给出模板 / Quote the template text")?;
            Item::Template(literal.into())
        }
        "approval" => Item::Approval,
        "generate" => Item::Generate,
        "retrieve" => Item::Retrieve,
        "tool" => {
            let name = quoted(text).map(|(_, v, _)| v.trim());
            let choices: Vec<_> = tools
                .iter()
                .filter(|t| {
                    let short = t.name.trim_start_matches("练习 · ");
                    if let Some(name) = name {
                        t.name.eq_ignore_ascii_case(name) || short.eq_ignore_ascii_case(name)
                    } else {
                        s.contains(&short.to_lowercase())
                    }
                })
                .collect();
            let [tool] = choices.as_slice() else {
                bail!("请用引号指定唯一的已注册工具名称 / Quote a unique registered tool name")
            };
            Item::Tool(tool.id.clone())
        }
        "branch" => {
            let condition = test(text, s)?;
            let fallback = if let Some((_, dest)) =
                s.split_once("否则").or_else(|| s.split_once("otherwise "))
            {
                resolve(dest, g, tools, focus)?
            } else {
                "output".into()
            };
            let review = has(
                subject,
                &[
                    "进入人工审批",
                    "进入审批",
                    "转人工审批",
                    "转审批",
                    "需要审批",
                    "需审批",
                    "需人工审批",
                    "require approval",
                    "require review",
                    "require human approval",
                ],
            );
            let field = field_name(subject);
            Item::Branch {
                test: condition,
                field,
                fallback,
                review,
            }
        }
        _ => bail!(MISMATCH),
    };
    Ok(Operation::Insert(edge, item))
}

fn insertion_kind(s: &str) -> (&str, Option<&'static str>) {
    // Separate the addressed node from the new node. A tool name or a
    // template literal was removed before matching any instruction words.
    let subject = s
        .split_once("之间")
        .or_else(|| s.split_once(['前', '后']))
        .map(|(_, tail)| tail)
        .unwrap_or_else(|| {
            s.split(" before ")
                .next()
                .unwrap_or(s)
                .split(" after ")
                .next()
                .unwrap_or(s)
                .split(" on ")
                .next()
                .unwrap_or(s)
        });
    let expected = if has(subject, &["模板", "template"]) {
        Some("template")
    } else if has(
        subject,
        &[
            "条件",
            "判断",
            "condition",
            "if ",
            "分支节点",
            "branch node",
        ],
    ) {
        Some("branch")
    } else if has(subject, &["工具", "接口", "tool ", "调用", "查询"]) {
        Some("tool")
    } else if has(subject, &["审批", "审核", "把关", "approval", "review"]) {
        Some("approval")
    } else if has(
        subject,
        &[
            "生成",
            "总结",
            "generate",
            "generation",
            "summary",
            "summari",
        ],
    ) {
        Some("generate")
    } else if has(subject, &["检索", "retriev", "knowledge search"]) {
        Some("retrieve")
    } else {
        None
    };
    (subject, expected)
}
