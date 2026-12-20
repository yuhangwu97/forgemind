//! Review a brief before generating a workflow. Advice never executes a
//! tool, changes a draft, or authorizes a write. The caller must confirm
//! steps through the ordinary guided preview and compiler.
use super::{
    App, Mode, Reply, Request, Tool, alias, catalog, conflict, inputs, intent, model, outputs,
    tools,
};
use anyhow::{Context, ensure};
use axum::{Json, extract::State};
use serde::Deserialize;
use serde_json::json;
use std::collections::HashSet;

fn relevance(text: &str, t: &Tool) -> usize {
    let name = t.name.to_lowercase();
    if text.contains(&name) {
        return 100;
    }
    let subject = [
        "查询", "获取", "登记", "创建", "更新", "提交", "读取", "新增", "查找", "create ", "get ",
        "lookup ",
    ]
    .iter()
    .find_map(|v| name.strip_prefix(v))
    .unwrap_or(&name);
    if subject.chars().count() >= 2 && text.contains(subject) {
        return 50;
    }
    let chars: Vec<_> = subject.chars().collect();
    chars
        .windows(2)
        .filter(|p| p.iter().all(|c| !c.is_ascii()) && text.contains(&p.iter().collect::<String>()))
        .count()
        + subject
            .split_ascii_whitespace()
            .filter(|v| v.len() > 3 && v.is_ascii() && text.contains(v))
            .count()
}

pub async fn advise(State(app): State<App>, Json(q): Json<Request>) -> Reply {
    let _slot = app.slots.try_acquire().context("系统正忙，请稍后再试")?;
    let selected = q.candidates(app.db(|db| tools::catalog(db)).await?)?;
    let candidates = {
        let keys = app.tool_keys.read().await;
        selected
            .into_iter()
            .filter(|t| !t.requires_token || keys.contains_key(&t.id))
            .collect::<Vec<_>>()
    };
    let text = q.requirement.trim().to_lowercase();
    let (explicit, no_write) = intent::write_policy(&text);
    let (ai, tokens) = if q.mode == Mode::Ai && !candidates.is_empty() {
        let (p, key) = app.provider.read().await.clone();
        if q.expected_provider.as_ref() != Some(&p) {
            return Err(conflict());
        }
        p.validate()?;
        let (result, usage) = model::advise(
            &p.base,
            &key,
            &p.model,
            q.requirement.trim(),
            &catalog(&candidates),
            q.en(),
        )
        .await?;
        (Some(result), usage)
    } else {
        (None, None)
    };
    let mut reads = Vec::new();
    let mut writes = Vec::new();
    for (i, t) in candidates.iter().enumerate() {
        let score = relevance(&text, t);
        let rank = ai
            .as_ref()
            .and_then(|a| a.steps.iter().position(|step| step == &alias(i)));
        let is_read = t.method == "GET";
        if !is_read && no_write {
            continue;
        }
        if rank.is_none() && score == 0 {
            continue;
        }
        // Don't guess a mutation from a vague overlap such as "customer".
        if !is_read && score < 2 && rank.is_none() && !explicit {
            continue;
        }
        let row = (score, rank.unwrap_or(100), t);
        if is_read {
            reads.push(row)
        } else {
            writes.push(row)
        }
    }
    if reads.iter().any(|r| r.0 >= 50) {
        reads.retain(|r| r.0 >= 50 || r.1 < 100 && r.0 > 1);
    }
    reads.sort_by_key(|(_, position, t)| {
        (
            *position,
            text.find(&t.name.to_lowercase()).unwrap_or(usize::MAX),
        )
    });
    writes.sort_by_key(|(score, position, _)| (std::cmp::Reverse(*score), *position));
    let undecided = writes.len() > 1 && (writes[0].0 == writes[1].0 || writes[1].0 >= 50);
    let mut picks: Vec<_> = reads.iter().take(6).map(|v| v.2).collect();
    if explicit
        && !undecided
        && let Some((_, _, t)) = writes.first()
    {
        picks.push(t)
    }
    let mut links = Vec::new();
    let mut missing = Vec::new();
    for (i, t) in picks.iter().enumerate() {
        for field in inputs(t) {
            let matches = picks[..i]
                .iter()
                .filter(|read| {
                    outputs(read).iter().any(|p| {
                        super::compiler::key(super::compiler::leaf(p))
                            == super::compiler::key(field)
                    })
                })
                .collect::<Vec<_>>();
            if matches.len() == 1 {
                links.push(json!({"source":matches[0].id,"field":field,"target":t.id}))
            } else if matches.len() > 1 {
                missing.push(field)
            }
        }
    }
    let has_write = picks.iter().any(|t| t.method != "GET");
    let has_remaining = picks.iter().any(|t| outputs(t).contains(&"/remaining"));
    let has_budget = intent::has(&text, &["预算", "报销", "budget", "reimburse"])
        && picks.iter().any(|invoice| {
            let fields = outputs(invoice);
            invoice.method == "GET"
                && fields.contains(&"/amount")
                && fields.contains(&"/department")
                && picks.iter().any(|budget| {
                    let fields = outputs(budget);
                    budget.method == "GET"
                        && budget.id != invoice.id
                        && fields.contains(&"/available")
                        && fields.contains(&"/department")
                })
        });
    let question = if has_remaining
        && intent::has(&text, &["剩余", "还有次数"])
        && intent::threshold(&text).ok().flatten().is_none()
    {
        if q.en() {
            "Should requests with no remaining visits stop here?"
        } else {
            "合同剩余次数为零时，是否停止办理？可补充「剩余次数大于 0 时才办理」。"
        }
    } else if undecided {
        if q.en() {
            "Which record should be created first?"
        } else {
            "先在哪个系统建单，哪些动作留到拿到回执后再做？"
        }
    } else if has_budget
        && !intent::has(
            &text,
            &["部门一致", "部门相同", "同一部门", "same department"],
        )
    {
        if q.en() {
            "Should both departments match and the invoice amount stay within the available budget?"
        } else {
            "是否要求发票与预算的部门一致，且发票金额不超过可用预算？"
        }
    } else if has_write && !intent::has(&text, intent::REVIEW) {
        if q.en() {
            "Who should review before writing?"
        } else {
            "建单前由谁把关，需要主管一人审批还是多方会签？"
        }
    } else {
        ai.as_ref()
            .map(|a| a.question.trim())
            .filter(|s| s.ends_with(['？', '?']) && s.chars().count() < 100 && !text.contains(*s))
            .unwrap_or(if q.en() {
                "What should happen when an exception occurs?"
            } else {
                "还要排除哪些情况，或者补充哪些办理要求？"
            })
    };
    let checks = [
        ("no_match", picks.is_empty() && writes.is_empty()),
        ("multiple", undecided),
        ("destination", explicit && !has_write && !undecided),
        ("confirm_write", has_write && !explicit),
        (
            "condition",
            has_budget
                || intent::needs_threshold(&text)
                || text.contains("条件")
                || text.contains("符合"),
        ),
        ("approval", has_write && !intent::has(&text, intent::REVIEW)),
        ("readonly", no_write),
    ];
    let known = [
        ("飞书", "feishu"),
        ("钉钉", "dingtalk"),
        ("企微", "wecom"),
        ("企业微信", "wecom"),
        ("金蝶", "kingdee"),
        ("用友", "yonyou"),
    ];
    let missing_systems: Vec<_> = known
        .iter()
        .filter(|(label, id)| {
            text.contains(label)
                && !candidates
                    .iter()
                    .any(|t| t.preset.starts_with(id) || t.name.contains(label))
        })
        .map(|v| v.0)
        .collect();
    Ok(Json(json!({
        "source":if ai.is_some(){"ai"}else{"local"},"tokens":tokens,
        "risk":ai.as_ref().map(|a|&a.risk),"question":question,
        "operations":picks.iter().map(|t|&t.id).collect::<Vec<_>>(),
        "alternatives":writes.iter().filter(|v|!picks.iter().any(|t|t.id==v.2.id)).take(6).map(|v|&v.2.id).collect::<Vec<_>>(),
        "links":links,"ambiguous":missing,"missing_systems":missing_systems,
        "no_write":no_write,"needs_write":explicit,
        "checks":checks.iter().filter(|c|c.1).map(|c|c.0).collect::<Vec<_>>()
    })))
}

// Run the exact same comparison primitives as the workflow, on hypothetical
// values only. One input value per distinct field, including repeated bounds.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Scenario {
    filter: super::guide::Filter,
    values: Vec<String>,
}
pub async fn rehearse(Json(s): Json<Scenario>) -> Reply {
    Ok(Json(simulate(s)?))
}
fn simulate(s: Scenario) -> anyhow::Result<serde_json::Value> {
    let mut fields = vec![];
    let mut seen = HashSet::new();
    let mut results = Vec::new();
    let f = s.filter;
    ensure!(
        (1..=5).contains(&f.rules.len())
            && s.values.len() <= 10
            && s.values.iter().all(|v| v.chars().count() <= 256)
            && f.otherwise.chars().count() <= 200,
        "请核对条件"
    );
    for r in f.rules {
        let key = (r.source.tool_id, r.source.pointer);
        if seen.insert(key.clone()) {
            fields.push(key.clone())
        }
        let i = fields.iter().position(|k| *k == key).context("未知条件")?;
        let value = s.values.get(i).context("请填写试算值")?;
        use crate::graph::Op;
        if let Some(rhs) = r.compare {
            ensure!(
                !f.any && r.op.compares_fields() && rhs.tool_id != key.0 && r.value.is_empty(),
                "请选两个不同查询的返回字段，要求全部条件满足"
            );
            let other = (rhs.tool_id, rhs.pointer);
            if seen.insert(other.clone()) {
                fields.push(other.clone())
            }
            let j = fields
                .iter()
                .position(|k| *k == other)
                .context("未找到比对字段")?;
            let compare = s.values.get(j).context("请填写两侧的试算值")?;
            results.push(r.op.matches(value, false, Some(compare))?);
            continue;
        }
        ensure!(
            matches!(
                r.op,
                Op::Contains | Op::Equals | Op::GreaterThan | Op::LessThan
            ) && (1..=128).contains(&r.value.chars().count())
                && value.chars().count() <= 256,
            "请核对试算字段"
        );
        results.push(r.op.matches(value, false, Some(&r.value))?);
    }
    ensure!(s.values.len() == fields.len(), "试算值和条件不匹配");
    let passes = if f.any {
        results.contains(&true)
    } else {
        !results.contains(&false)
    };
    Ok(json!({"matches":results,"passes":passes}))
}
