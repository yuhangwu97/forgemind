//! Resolve aliases against registrations. The optional offline matcher
//! deliberately covers a narrower vocabulary than model-based selection.
use super::{Request, Tool, alias};
use crate::graph::Op;
use anyhow::{Result, bail, ensure};

pub(super) struct Plan<'a> {
    pub tools: Vec<&'a Tool>,
    pub retrieve: bool,
    pub generate: bool,
    pub approval: bool,
    pub condition: Option<(Op, String)>,
}

pub(super) fn has(s: &str, terms: &[&str]) -> bool {
    terms.iter().any(|word| s.contains(word))
}
const TOPICS: &[&[&str]] = &[
    &["订单", "物流", "order", "shipment"],
    &["库存", "stock", "inventory"],
    &["工单", "ticket"],
    &["客户", "customer", "client"],
    &["发票", "invoice"],
    &["退款", "refund"],
    &["天气", "weather"],
    &["飞书", "feishu", "lark"],
    &["钉钉", "dingtalk"],
    &["企业微信", "企微", "wecom"],
];
const WRITE: &[&str] = &[
    "创建",
    "新增",
    "新建",
    "提交",
    "录入",
    "新开",
    "指派",
    "建单",
    "建工单",
    "开单",
    "开工单",
    "发起",
    "生成工单",
    "登记",
    "记录到",
    "更新",
    "写入",
    "修改",
    "变更",
    "发送",
    "推送",
    "通知",
    "下单",
    "添加",
    "同步到",
    "保存到",
    "上报",
    "分配",
    "转发",
    "create",
    "submit",
    "update",
    "write to ",
    "post ",
    "send",
    "notify",
    "add ",
    "open a ticket",
    "open a support ticket",
    "raise ",
    "file a ",
    "register",
    "log ",
    "push ",
];
const NO_WRITE: &[&str] = &[
    "只读",
    "仅查询",
    "仅查看",
    "不执行",
    "不进行",
    "无需执行",
    "不发起",
    "不要",
    "禁止",
    "不建",
    "不创建",
    "不写",
    "不提交",
    "不发送",
    "不需要提交",
    "不允许",
    "不新建",
    "不能",
    "勿",
    "禁止写入",
    "无需创建",
    "无需写入",
    "无需提交",
    "read-only",
    "read only",
    "do not",
    "don't",
    "never ",
    "without ",
    "no write",
];
pub(super) const REVIEW: &[&str] = &[
    "审批",
    "审核",
    "人工确认",
    "人工复核",
    "approve",
    "approval",
    "human review",
    "human confirmation",
];
pub(super) const KB: &[&str] = &[
    "知识库",
    "文档",
    "检索资料",
    "搜索资料",
    "查阅资料",
    "根据资料",
    "knowledge base",
    "documents",
    "rag ",
];
pub(super) const GENERATE: &[&str] = &[
    "总结",
    "概括",
    "回答",
    "归纳",
    "摘要",
    "回复",
    "翻译",
    "撰写",
    "写一",
    "草拟",
    "润色",
    "生成报告",
    "answer",
    "summari",
    "compose",
    "draft ",
    "translate",
    "rewrite",
    "generate a report",
];

fn position(text: &str, tool: &Tool) -> Option<usize> {
    let name = tool.name.to_lowercase();
    let topic = TOPICS
        .iter()
        .filter(|group| has(&name, group))
        .flat_map(|group| group.iter())
        .filter_map(|term| text.find(term))
        .min();
    let simple = [
        "查询", "查找", "创建", "新增", "更新", "获取", "读取", "新建", "检索", "提交", "登记",
        "修改", "录入", "get ", "find ", "create ", "update ",
    ]
    .iter()
    .find_map(|verb| name.strip_prefix(verb))
    .unwrap_or(&name)
    .trim_end_matches("查询");
    text.find(&name)
        .or_else(|| {
            (simple.chars().count() >= 2)
                .then(|| text.find(simple))
                .flatten()
        })
        .or(topic)
}

pub(super) struct Threshold {
    op: Op,
    pub value: String,
    pub range: std::ops::Range<usize>,
}

pub(super) fn threshold(s: &str) -> Result<Option<Threshold>> {
    let mut result = None;
    for (pattern, op) in [
        ("低于", Op::LessThan),
        ("小于", Op::LessThan),
        ("少于", Op::LessThan),
        ("不足", Op::LessThan),
        ("低过", Op::LessThan),
        ("below ", Op::LessThan),
        ("less than ", Op::LessThan),
        ("under ", Op::LessThan),
        ("<", Op::LessThan),
        ("高于", Op::GreaterThan),
        ("大于", Op::GreaterThan),
        ("超过", Op::GreaterThan),
        ("above ", Op::GreaterThan),
        ("greater than ", Op::GreaterThan),
        ("more than ", Op::GreaterThan),
        (">", Op::GreaterThan),
    ] {
        for (i, tail) in s.match_indices(pattern) {
            let after = s[i + tail.len()..].trim_start();
            let literal: String = after
                .chars()
                .take_while(|c| c.is_ascii_digit() || matches!(c, '.' | '-'))
                .collect();
            let literal = literal.trim_end_matches('.');
            ensure!(
                !s[..i].ends_with(['不', '未', '没'])
                    && result.is_none()
                    && literal.parse::<f64>().is_ok_and(|v| v.is_finite())
                    && !after[literal.len()..].starts_with(['%', '万', '千', '亿', 'e', 'E']),
                "请写一个明确的数值条件，例如「库存低于 5」 / Use one numeric condition such as stock below 5"
            );
            result = Some(Threshold {
                op,
                value: literal.to_owned(),
                range: i..s.len() - after.len() + literal.len(),
            });
        }
    }
    Ok(result)
}

pub(super) fn write_policy(s: &str) -> (bool, bool) {
    // Submitting for review alone is not permission to call a write API.
    let actions = s
        .replace("提交审批", "")
        .replace("提交审核", "")
        .replace("submit for approval", "")
        .replace("submit for review", "");
    let denied = WRITE.iter().any(|verb| {
        s.match_indices(verb).any(|(pos, _)| {
            let prefix = s[..pos].trim_end();
            [
                "不", "别", "无需", "无须", "不必", "不能", "不得", "禁止", "不要", "勿",
            ]
            .iter()
            .any(|word| prefix.ends_with(word))
        })
    });
    let no_write = denied || has(s, NO_WRITE);
    (has(&actions, WRITE) && !no_write, no_write)
}

pub(super) fn needs_threshold(s: &str) -> bool {
    // The approval gate is already mandatory on writes. A reviewer
    // passing the request is not an additional numeric condition.
    let conditions = s
        .replace("审批通过后才", "")
        .replace("审批通过才", "")
        .replace("审批后才", "")
        .replace("审核通过后才", "")
        .replace("人工确认后才", "")
        .replace("if approved", "")
        .replace("when approved", "");
    has(
        &conditions,
        &[
            "如果",
            "否则",
            "满足",
            "当且仅当",
            "若",
            "when ",
            "if ",
            "unless ",
            "otherwise",
            "only when",
            "才创建",
            "异常时",
            "不足时",
            "成功后",
            "失败时",
            "等于",
            "不超过",
            "至少",
            "至多",
            "≥",
            "≤",
        ],
    )
}

pub(super) fn resolve<'a>(
    q: &Request,
    candidates: &'a [Tool],
    model: Option<Vec<String>>,
    warnings: &mut Vec<&'static str>,
) -> Result<Plan<'a>> {
    let s = q.requirement.to_lowercase();
    let (wants_write, no_write) = write_policy(&s);
    let review = !q.stages.is_empty()
        || q.guided
            && has(
                &s,
                &[
                    "会签",
                    "并行审批",
                    "joint approval",
                    "parallel review",
                    "直属上级",
                    "直属主管",
                ],
            )
        || has(&s, REVIEW) && !has(&s, &["无需审批", "不用审批", "不审批", "without approval"]);
    // An explicit catalog name can contain terms such as “文档” or “摘要”.
    // In that case the user named an API, not a separate RAG or LLM step.
    let mut remainder = s.clone();
    let mut named = Vec::new();
    for (i, t) in candidates.iter().enumerate() {
        let name = t.name.to_lowercase();
        if let Some(pos) = s.find(&name) {
            named.push((pos..pos + name.len(), i));
            remainder = remainder.replace(&name, " ");
        }
    }
    let requested_kb = has(&remainder, KB);
    let requested_generation = has(&remainder, GENERATE);
    let condition = if q.answers.filter.is_some() {
        None
    } else if q.guided {
        // Incomplete or compound expressions are handled by the question
        // about fields and comparisons. Never drop them into a draft.
        threshold(&s).unwrap_or_default().map(|t| (t.op, t.value))
    } else {
        threshold(&s)?.map(|t| (t.op, t.value))
    };
    for alternative in ["否则", "else ", "otherwise"] {
        if let Some((_, tail)) = s.split_once(alternative) {
            ensure!(
                !has(tail, WRITE)
                    && !has(tail, REVIEW)
                    && !has(tail, GENERATE)
                    && !has(tail, &["查询", "调用", "look up", "check "]),
                "否则分支只支持返回结果，请将操作写在条件成立分支 / Use the else path for returning data only"
            );
        }
    }
    // Do not infer another operation from a word inside a named tool.
    // In particular, “创建客户” must not select both create and update.
    let named_write = named.iter().any(|(_, i)| candidates[*i].method != "GET");
    let eligible = |i: usize| {
        let t = &candidates[i];
        named.iter().any(|(_, j)| *j == i)
            || ((t.method == "GET" || !named_write)
                && position(&s, t)
                    .is_none_or(|p| !named.iter().any(|(range, _)| range.contains(&p))))
    };
    let mut mentioned: Vec<_> = candidates
        .iter()
        .enumerate()
        .filter_map(|(i, t)| {
            let pos = position(&s, t)?;
            ((t.method == "GET" || wants_write) && eligible(i)).then_some((pos, i))
        })
        .collect();
    ensure!(
        q.answers.operations.is_some()
            || mentioned
                .iter()
                .filter(|(_, i)| candidates[*i].method != "GET")
                .count()
                <= 1,
        "匹配到多个写入接口，请只勾选要执行的目标 / Select a single matching write tool"
    );
    mentioned.sort_by_key(|&(pos, i)| (candidates[i].method != "GET", pos));
    let mut chosen = Vec::new();
    if let Some(ids) = &q.answers.operations {
        ensure!(
            !ids.is_empty(),
            "请选择业务操作 / Select at least one operation"
        );
        for id in ids {
            let Some(i) = candidates.iter().position(|t| &t.id == id) else {
                bail!("所选业务操作已变化，请重新选择 / Review the selected operations")
            };
            ensure!(
                !chosen.contains(&i),
                "同一操作只能选一次 / Duplicate operation"
            );
            ensure!(
                candidates[i].method == "GET" || !no_write,
                "原需求禁止写入，请返回修改原文或只选查询 / The request prohibits writes"
            );
            chosen.push(i);
        }
    } else if let Some(ids) = &model {
        for id in ids {
            if let Some(i) = (0..candidates.len()).find(|&i| alias(i) == *id) {
                if candidates[i].method != "GET" && !wants_write {
                    warnings.push(if q.en() {
                        "Excluded a write because the request did not allow it."
                    } else {
                        "需求未明确允许写入，已排除模型建议的写操作。"
                    });
                    continue;
                }
                chosen.push(i);
            }
        }
    } else {
        let ambiguous = mentioned
            .windows(2)
            .any(|w| w[0].0 == w[1].0 && candidates[w[0].1].method == candidates[w[1].1].method);
        ensure!(
            !ambiguous,
            "多个接口匹配同一操作，请缩小范围 / Narrow the list of matching tools"
        );
        chosen.extend(mentioned.iter().map(|&(_, i)| i));
    }

    // For unambiguous literal matches, reconcile a small model's omissions
    // and order. Never infer extra writes unless the requested target matches.
    if model.is_some() {
        let original = chosen.clone();
        chosen.retain(|&i| eligible(i));
        let has_selection = !original.is_empty();
        for &(pos, i) in &mentioned {
            if !has_selection {
                break;
            }
            let same = |j: usize| {
                position(&s, &candidates[j]) == Some(pos)
                    && candidates[j].method == candidates[i].method
            };
            if mentioned.iter().filter(|(_, j)| same(*j)).count() == 1
                && !chosen.iter().any(|&j| same(j))
            {
                chosen.push(i);
            }
        }
        chosen.retain(|&i| {
            let t = &candidates[i];
            if t.method != "GET" {
                // An unmentioned write is never selected over a matching
                // target, nor can the model choose between unnamed writes.
                return position(&s, t).is_some()
                    || q.tool_ids.is_some()
                        && candidates.iter().filter(|t| t.method != "GET").count() == 1;
            }
            !TOPICS
                .iter()
                .any(|group| has(&t.name.to_lowercase(), group))
                || position(&s, t).is_some()
        });
        if chosen
            .iter()
            .all(|&i| position(&s, &candidates[i]).is_some())
        {
            chosen.sort_by_key(|&i| (candidates[i].method != "GET", position(&s, &candidates[i])));
        }
        if original != chosen {
            warnings.push(if q.en(){
                "Adjusted the model's selection to match explicit tool names and order. Review the sequence."
            }else{
                "已按需求中的接口名称和顺序修正模型选择，请核对步骤。"
            });
        }
    }
    let tools: Vec<_> = chosen.iter().map(|&i| &candidates[i]).collect();
    let writes = tools.iter().filter(|t| t.method != "GET").count();
    ensure!(
        writes <= 1
            && tools
                .iter()
                .take(tools.len().saturating_sub(1))
                .all(|t| t.method == "GET"),
        "一次只支持最后执行一个写操作，请拆分流程 / Split writes into separate workflows"
    );
    if wants_write && writes == 0 {
        bail!("找不到匹配的写入接口，请先注册或勾选目标工具 / Select a matching write tool");
    }
    for topic in TOPICS {
        if q.answers.operations.is_none()
            && has(&s, topic)
            && !tools.iter().any(|t| {
                has(
                    &format!("{} {}", t.name, t.description).to_lowercase(),
                    topic,
                )
            })
        {
            ensure!(
                (no_write
                    && !tools.is_empty()
                    && !topic.contains(&"订单")
                    && !topic.contains(&"库存"))
                    || requested_kb
                    || requested_generation,
                "缺少需求中的业务接口，请检查候选范围 / Missing a requested business tool"
            );
        }
    }
    let retrieve = requested_kb;
    let generate = requested_generation
        || retrieve && !has(&s, &["仅检索", "只检索", "search only", "retrieve only"]);
    ensure!(
        !tools.is_empty()
            || retrieve
            || generate
            || review
                && !wants_write
                && has(
                    &s,
                    &[
                        "仅审批",
                        "只审批",
                        "仅审核",
                        "只需要主管审批",
                        "仅需主管审批",
                        "review only"
                    ]
                ),
        "没有匹配的接口。请先接入工具，或试试「检索知识库并总结」 / No matching tools. Connect an API or try a knowledge base summary."
    );
    ensure!(
        !retrieve || tools.is_empty() || generate && writes == 0,
        "知识库与写入接口组合请在画布继续配置 / Configure knowledge search with writes on the canvas"
    );
    if !q.guided && needs_threshold(&s) && condition.is_none() {
        bail!(
            "请明确数值条件，例如「库存低于 5」，其他条件请在画布设置 / Specify a numeric threshold or configure the condition on the canvas"
        );
    }
    ensure!(
        condition.is_none()
            || tools.iter().any(|t| t.method == "GET") && (writes > 0 || review || generate),
        "请指定查询接口及条件成立时的动作 / Specify a read and an action for the true path"
    );
    Ok(Plan {
        tools,
        retrieve,
        generate,
        approval: review || writes > 0,
        condition,
    })
}
