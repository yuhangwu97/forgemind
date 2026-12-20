//! Incomplete requests are not executable drafts. Resolve one business
//! decision at a time against the *current* allowlist. Answers are not
//! templates, URLs, model instructions or arbitrary graph fragments.
use super::{
    Request, Tool,
    compiler::{compare_path, key, leaf, required, text_input},
    intent::{self, Plan, has},
    outputs,
};
use crate::graph::Op;
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Answers {
    pub operations: Option<Vec<String>>,
    pub filter: Option<Filter>,
    pub bindings: Option<Vec<Binding>>,
    pub review_confirmed: bool,
    pub advised: bool,
    pub all_requests: bool,
}

#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(super) struct Source {
    pub tool_id: String,
    pub pointer: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Binding {
    pub target: String,
    pub field: String,
    pub source: Option<Source>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Rule {
    pub source: Source,
    pub op: Op,
    pub value: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compare: Option<Source>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Filter {
    #[serde(default)]
    pub any: bool,
    pub rules: Vec<Rule>,
    pub otherwise: String,
}

#[derive(Default, Serialize)]
pub(super) struct Options {
    operations: Vec<String>,
    sources: Vec<Source>,
    fields: Vec<Binding>,
    #[serde(skip)]
    ambiguous: bool,
    can_filter: bool,
}

pub(super) fn operations(q: &Request, candidates: &[Tool], why: &str) -> Value {
    let (write, denied) = intent::write_policy(&q.requirement.to_lowercase());
    json!({"clarification":{
        "kind":"operations", "reason":why,
        "needs_write":write, "no_write":denied,
        "available":candidates.iter().map(|t|&t.id).collect::<Vec<_>>(),
    }})
}

pub(super) fn before_matching(q: &Request, candidates: &[Tool]) -> Result<Option<Value>> {
    if !q.guided {
        ensure!(
            q.answers.operations.is_none()
                && q.answers.filter.is_none()
                && q.answers.bindings.is_none()
                && !q.answers.review_confirmed
                && !q.answers.advised
                && !q.answers.all_requests,
            "请开启引导后再提交选择 / Enable guided mode before submitting answers"
        );
        return Ok(None);
    }
    ensure!(
        !q.answers.review_confirmed || !q.stages.is_empty(),
        "请设置审批人 / Specify the reviews"
    );
    if q.answers.operations.is_some() {
        return Ok(None);
    }
    let s = q.requirement.to_lowercase();
    let (write, denied) = intent::write_policy(&s);
    // Ask before exposing a vague request or irrelevant registrations to
    // the model. Simply mentioning a customer is not consent to create one.
    let explicit = has(
        &s,
        &[
            "查询",
            "检索",
            "查找",
            "看一下",
            "查一下",
            "查库存",
            "查看",
            "读取",
            "获取",
            "查订单",
            "只需要主管审批",
            "仅需主管审批",
            "仅审批",
            "只审批",
            "仅审核",
            "review only",
            "look up",
            "lookup",
            "read ",
            "find ",
            "check ",
            "get ",
            "search ",
            "fetch ",
        ],
    ) || has(&s, intent::KB)
        || has(&s, intent::GENERATE)
        || candidates
            .iter()
            .any(|t| t.method == "GET" && s.contains(&t.name.to_lowercase()));
    if (!write && !denied && !explicit)
        || candidates.is_empty()
            && !has(&s, intent::KB)
            && !has(&s, intent::GENERATE)
            && !has(
                &s,
                &[
                    "只需要主管审批",
                    "仅需主管审批",
                    "仅审批",
                    "只审批",
                    "仅审核",
                    "review only",
                ],
            )
        || write && candidates.iter().all(|t| t.method == "GET")
        || write && candidates.iter().filter(|t| t.method != "GET").count() > 1
    {
        return Ok(Some(operations(q, candidates, "")));
    }
    Ok(None)
}

fn paths(t: &Tool, q: &Request) -> Vec<Source> {
    let mut fields = outputs(t);
    if let Some(path) = q.pointers.get(&t.id)
        && !fields.contains(&path.as_str())
    {
        fields.push(path);
    }
    fields
        .into_iter()
        .map(|pointer| Source {
            tool_id: t.id.clone(),
            pointer: pointer.into(),
        })
        .collect()
}

// Present each read field once. Each target chooses from preceding reads
// only, so clients cannot map a value back from the future or another app.
pub(super) fn options(q: &Request, plan: &Plan<'_>) -> Result<Options> {
    let mut result = Options::default();
    if !q.guided {
        return Ok(result);
    }
    for (i, &t) in plan.tools.iter().enumerate() {
        result.operations.push(t.id.clone());
        if i > 0 && !text_input(t) {
            let previous = plan.tools[i - 1];
            let args = required(t)?;
            let mut any = false;
            for &field in &args {
                let mut matches = result
                    .sources
                    .iter()
                    .filter(|s| key(leaf(&s.pointer)) == key(field));
                let mut source = matches.next().cloned();
                let pointer = q.pointers.get(&previous.id).filter(|p| {
                    key(leaf(p)) == key(field) || args.len() == 1 && plan.condition.is_none()
                });
                if let Some(p) = pointer {
                    source = Some(Source {
                        tool_id: previous.id.clone(),
                        pointer: p.clone(),
                    });
                } else if matches.next().is_some() {
                    source = None;
                    result.ambiguous = true;
                } else if source.is_none()
                    && q.answers.filter.is_none()
                    && !previous.result_pointer.is_empty()
                    && key(leaf(&previous.result_pointer)) == key(field)
                {
                    // The legacy scalar case forwards {{text}} unchanged.
                    any = true;
                    continue;
                }
                if let Some(answers) = &q.answers.bindings {
                    let choice = answers.get(result.fields.len());
                    ensure!(
                        choice.is_some_and(|c| c.target == t.id && c.field == field),
                        "接口或参数已变化，请重新选择字段 / Review changed fields"
                    );
                    source = choice.and_then(|c| c.source.clone());
                    ensure!(
                        source.as_ref().is_none_or(|s| result.sources.contains(s)),
                        "请选择之前查询返回的字段 / Select an earlier query result"
                    );
                }
                any |= source.is_some();
                result.fields.push(Binding {
                    target: t.id.clone(),
                    field: field.into(),
                    source,
                });
            }
            if !any && t.method == "GET" && q.answers.bindings.is_none() {
                result.ambiguous = true;
            }
            if !any
                && t.method != "GET"
                && !(i + 1 == plan.tools.len()
                    && (q.answers.filter.is_some() || plan.condition.is_some()))
                && !outputs(previous).iter().any(|p| key(leaf(p)) == "found")
            {
                result.ambiguous = true;
                ensure!(
                    q.answers.bindings.is_none(),
                    "请至少带入一个查询字段，或移除无关的查询 / Use at least one query field or remove the unrelated query"
                );
            }
        }
        if t.method == "GET" {
            result.sources.extend(paths(t, q));
        }
    }
    ensure!(
        q.answers
            .bindings
            .as_ref()
            .is_none_or(|b| b.len() == result.fields.len()),
        "接口或参数已变化，请重新选择字段 / Review changed fields"
    );
    result.can_filter = !result.sources.is_empty() && (plan.approval || plan.generate);
    if let Some(filter) = &q.answers.filter {
        ensure!(
            result.can_filter && (1..=5).contains(&filter.rules.len()),
            "请选择查询及后续动作，最多 5 个条件 / Add a query and an action, with 1–5 conditions"
        );
        let declared = |s: &Source| {
            plan.tools.iter().any(|t| {
                t.id == s.tool_id && t.method == "GET" && outputs(t).contains(&s.pointer.as_str())
            })
        };
        for rule in &filter.rules {
            if rule.op.compares_fields() {
                ensure!(
                    !filter.any
                        && rule.value.is_empty()
                        && declared(&rule.source)
                        && rule.compare.as_ref().is_some_and(|other| other.tool_id
                            != rule.source.tool_id
                            && declared(other)),
                    "关联核对须选两个不同查询的返回字段，并要求全部条件满足 / Compare fields from two reads and require all rules"
                );
                continue;
            }
            ensure!(rule.compare.is_none(), "普通条件请填写比较值");
            ensure!(
                result.sources.contains(&rule.source)
                    && matches!(
                        rule.op,
                        Op::Equals | Op::Contains | Op::GreaterThan | Op::LessThan
                    )
                    && (1..=128).contains(&rule.value.trim().chars().count()),
                "请核对判断字段、比较方式和条件值 / Check the field, comparison and value"
            );
        }
        ensure!(
            (1..=200).contains(&filter.otherwise.trim().chars().count())
                && !filter.otherwise.contains(['{', '}']),
            "请填写条件未满足时的提示，限 200 字纯文本 / Enter a plain fallback message of up to 200 characters"
        );
    }
    Ok(result)
}

pub(super) fn after_matching(
    q: &Request,
    plan: &Plan<'_>,
    options: &Options,
) -> Result<Option<Value>> {
    if !q.guided {
        return Ok(None);
    }
    let s = q.requirement.to_lowercase();
    let writing = plan.tools.iter().any(|t| t.method != "GET");
    // The dialogue parser separates explicit stage labels from the text.
    // A role mentioned in a label still needs a real assignment.
    let mut route = s.clone();
    for stage in &q.stages {
        route.push(' ');
        route.push_str(&stage.label.to_lowercase());
    }
    let manager = has(
        &route,
        &["直属上级", "直属主管", "line manager", "direct manager"],
    );
    let joint = has(
        &route,
        &[
            "会签",
            "并行审批",
            "共同审批",
            "联合审批",
            "joint approval",
            "parallel review",
            "countersign",
        ],
    );
    let levels = [
        ("二级", 2),
        ("两级", 2),
        ("三级", 3),
        ("四级", 4),
        ("五级", 5),
        ("two-stage", 2),
        ("multi-stage", 2),
        ("多级", 2),
    ]
    .into_iter()
    .find(|(text, _)| s.contains(text))
    .map_or(1, |(_, n)| n);
    // A remote approval record and the local review gate are independent.
    // Never assume the remote status means it is safe to send the write.
    let external_approval = writing
        && plan.tools.iter().any(|t| {
            t.method == "GET"
                && has(&t.name.to_lowercase(), &["审批", "approval"])
                && outputs(t)
                    .iter()
                    .any(|p| matches!(key(leaf(p)).as_str(), "status" | "decision"))
        });
    let question = |kind: &str| {
        Some(json!({
            "clarification":{"kind":kind,"manager":manager,"joint":joint,"levels":levels,
                "external_approval":external_approval},
            "stages":q.stages, "guide":options,
        }))
    };
    if plan.approval
        && !q.answers.review_confirmed
        && ((writing && q.answers.advised)
            || (writing && q.stages.is_empty() && !has(&s, intent::REVIEW))
            || (levels > 1 && q.stages.len() < levels)
            || (manager
                && !q
                    .stages
                    .iter()
                    .any(|r| r.reviewer.as_deref() == Some("@manager")))
            || (joint && !q.stages.iter().any(|r| !r.reviewers.is_empty()))
            || has(
                &s,
                &[
                    "谁审批",
                    "谁审核",
                    "无需审批",
                    "不用审批",
                    "不审批",
                    "without approval",
                ],
            ))
    {
        return Ok(question("review"));
    }
    if q.answers.filter.is_none() {
        let condition = plan.condition.is_some();
        let unclear = condition
            && plan
                .tools
                .iter()
                .rfind(|t| t.method == "GET")
                .is_none_or(|t| compare_path(q, t, &outputs(t)).is_err());
        if unclear
            || (q.answers.advised && condition)
            || external_approval
            || intent::threshold(&s).is_err()
            || !condition && intent::needs_threshold(&s)
            || has(
                &s,
                &[
                    "包含",
                    "状态为",
                    "状态是",
                    "结果为",
                    "才办理",
                    "才执行",
                    "才提交",
                    "时才",
                    "含有",
                    "同一项目",
                    "同一客户",
                    "编号一致",
                    "部门一致",
                    "部门相同",
                    "同一部门",
                    "预算足够",
                    "预算充足",
                    "预算内",
                    "属于同一",
                    "符合要求",
                    "只给",
                    "只有",
                    "还有剩余",
                    "符合时",
                    "满足要求",
                    "达标时",
                    "不为空",
                    "等于",
                    "至少",
                    "至多",
                    "不超过",
                    "符合条件",
                    "按条件",
                    "有条件",
                    "条件触发",
                    "达到",
                    "满足条件",
                    "contains ",
                    "equals ",
                    "at least ",
                    "at most ",
                    "within budget",
                    "same department",
                    "does not exceed ",
                    "且",
                    "并且",
                    "或是",
                    "或者",
                    "只有在",
                    "≥",
                    "≤",
                ],
            )
        {
            return Ok(question("conditions"));
        }
        if q.answers.advised && options.can_filter && !q.answers.all_requests {
            let mut step = question("conditions").unwrap();
            step["clarification"]["optional"] = json!(true);
            return Ok(Some(step));
        }
    }
    if q.answers.bindings.is_none()
        && (options.ambiguous
            || (options.fields.iter().any(|f| f.source.is_none())
                && !has(
                    &s,
                    &[
                        "补充", "填写", "填入", "录入", "provide ", "collect ", "enter ", "add ",
                    ],
                )))
    {
        return Ok(question("bindings"));
    }
    Ok(None)
}
