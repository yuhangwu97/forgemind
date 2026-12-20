//! One revision is a complete, inspectable requirement plus structured reviews.
//! The browser keeps the transcript. Neither past plans nor assigned accounts
//! become model instructions, and every turn goes through the normal compiler.
use super::{Request, intent};
use crate::graph::ApprovalStage;
use anyhow::{Result, bail, ensure};

fn trim_prefix<'a>(s: &'a str, words: &[&str]) -> &'a str {
    words
        .iter()
        .find_map(|p| s.strip_prefix(p))
        .unwrap_or(s)
        .trim()
}

fn review_label(text: &str) -> Option<&str> {
    let part = text
        .trim()
        .trim_end_matches("通过后")
        .trim_end_matches('后');
    let label = trim_prefix(
        part,
        &[
            "先由",
            "再由",
            "再加一级",
            "追加一级",
            "增加一级",
            "再加",
            "先让",
            "再让",
            "最后由",
            "然后由",
            "改由",
            "由",
            "先",
            "然后",
            "最后",
            "再",
            "追加",
            "增加",
            "加上",
        ],
    );
    let role = [
        "初审", "复审", "审批", "复核", "终审", "审核", "确认", "把关", "批准",
    ]
    .iter()
    .find_map(|word| label.strip_suffix(word))?
    .trim();
    if role.is_empty()
        || [
            "人工",
            "提交",
            "需要",
            "进行",
            "经人工",
            "人工进行",
            "通过",
            "交给人工",
            "两级",
            "分级",
            "多级",
            "只",
            "仅",
            "二级",
            "三级",
            "四级",
            "五级",
        ]
        .contains(&role)
        || (part == label
            && !["初审", "复核", "复审", "终审"]
                .iter()
                .any(|word| label.ends_with(word)))
        || role.chars().count() > 24
        || [
            "查询", "创建", "登记", "更新", "不要", "取消", "无需", "不再", "改为", "改成", "写入",
            "添加", "提交", "通知", "发送", "低于", "超过", "再由", "先由", "并", "不", "禁止",
        ]
        .iter()
        .any(|word| role.contains(word))
    {
        return None;
    }
    Some(label)
}

fn route(message: &str) -> Result<(String, Vec<&str>)> {
    let mut labels = Vec::new();
    let mut rest = Vec::new();
    for clause in message
        .split(['，', ',', '。', '；', ';', '\n'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let explicit = [
            "审批顺序",
            "审批流程",
            "审批节点",
            "Approval order",
            "approval order",
        ]
        .iter()
        .find_map(|p| clause.strip_prefix(p))
        .and_then(|s| {
            [":", "：", "改为", "改成"]
                .iter()
                .find_map(|p| s.trim().strip_prefix(p))
        });
        if let Some(list) = explicit {
            for name in list.split(['→', '、']).map(str::trim) {
                ensure!(
                    !name.is_empty(),
                    "请给每一级审批命名 / Name each review stage"
                );
                labels.push(name);
            }
        } else {
            let (candidate, tail) = clause
                .split_once("通过后")
                .or_else(|| {
                    clause
                        .split_once('后')
                        .filter(|(left, _)| !left.ends_with('然'))
                })
                .unwrap_or((clause, ""));
            if let Some(label) = review_label(candidate) {
                labels.push(label);
                if !tail.trim().is_empty() {
                    rest.push(tail);
                }
            } else {
                rest.push(clause);
            }
        }
    }
    if labels.is_empty() {
        return Ok((message.to_owned(), labels));
    }
    ensure!(
        labels.len() <= 5,
        "顺序审批最多 5 级 / Maximum of five approval stages"
    );
    Ok((rest.join("，"), labels))
}

fn replace_threshold(previous: &str, message: &str) -> Result<Option<String>> {
    // Reuse the existing numeric parser: replace precisely the old expression,
    // never all occurrences of an amount or an unrelated order number.
    let Some(old) = intent::threshold(&previous.to_ascii_lowercase())? else {
        return Ok(None);
    };
    let lower = message.to_ascii_lowercase();
    let change = [
        "改成",
        "改为",
        "调整为",
        "调整到",
        "提高到",
        "降低到",
        "调到",
        "设为",
        "换成",
        " to ",
    ]
    .iter()
    .find_map(|p| lower.rsplit_once(p));
    let Some((what, value)) = change else {
        return Ok(None);
    };
    ensure!(
        !["不要", "禁止", "不改", "无需", "别改", "don't ", "do not "]
            .iter()
            .any(|word| what.contains(word)),
        "请明确需要调整的条件 / Clarify which condition to change"
    );
    if ![
        "阈值",
        "门槛",
        "条件",
        "金额",
        "数量",
        "库存",
        "低于",
        "高于",
        "小于",
        "大于",
        "threshold",
        "limit",
        "below",
        "above",
    ]
    .iter()
    .any(|key| what.contains(key))
    {
        return Ok(None);
    }
    let value = value.trim().trim_end_matches(['。', '.']).trim();
    let mut result = previous.to_owned();
    if let Some(new) = intent::threshold(value)? {
        ensure!(
            new.range.end == value.len(),
            "请单独说明新条件 / Specify only the new condition"
        );
        result.replace_range(old.range, &value[new.range]);
    } else {
        ensure!(
            value.parse::<f64>().is_ok_and(|v| v.is_finite()),
            "请明确新的门槛数值 / Specify a new threshold"
        );
        result.replace_range(old.range.end - old.value.len()..old.range.end, value);
    }
    Ok(Some(result))
}

pub(super) fn merge(q: &mut Request) -> Result<()> {
    let message = q.requirement.trim();
    ensure!(
        (1..=1000).contains(&message.chars().count()),
        "请输入 1 到 1000 字的需求 / Enter 1–1000 characters"
    );
    let (rest, labels) = route(message)?;
    let previous = q.previous_requirement.as_deref().map(str::trim);
    if let Some(prior) = previous {
        ensure!(
            (1..=1000).contains(&prior.chars().count()),
            "上一轮需求无效 / Invalid prior requirement"
        );
    }
    if !labels.is_empty() && !q.answers.review_confirmed {
        let append = previous.is_some()
            && ["追加", "增加", "再加", "加上", "再由"]
                .iter()
                .any(|p| message.starts_with(p));
        let mut stages = if append { q.stages.clone() } else { vec![] };
        if append && stages.is_empty() {
            stages.push(ApprovalStage {
                label: if q.en() {
                    "Human approval"
                } else {
                    "人工审批"
                }
                .into(),
                reviewer: None,
                reviewers: vec![],
            });
        }
        for label in labels {
            let existing = q.stages.iter().find(|s| s.label == label);
            stages.push(ApprovalStage {
                label: label.into(),
                reviewer: existing.and_then(|s| s.reviewer.clone()),
                reviewers: existing.map(|s| s.reviewers.clone()).unwrap_or_default(),
            });
        }
        ensure!(
            q.stages
                .iter()
                .filter(|s| s.reviewer.is_some() || !s.reviewers.is_empty())
                .all(|s| stages.contains(s)),
            "已有指定审批人，请在审批设置中调整级次和人选 / Edit assigned reviews in the approval settings"
        );
        q.stages = stages;
    } else if !q.guided
        && [
            "两级审批",
            "二级审批",
            "多级审批",
            "三级审批",
            "四级审批",
            "五级审批",
            "两级审核",
            "多级审核",
            "two-stage approval",
            "multi-stage approval",
        ]
        .iter()
        .any(|word| message.contains(word))
    {
        bail!(
            "请写明审批顺序，例如「先由部门主管初审，再由财务复核」 / Specify the stages, e.g. Approval order: Manager → Finance"
        );
    }
    ensure!(
        q.stages.len() <= 5,
        "顺序审批最多 5 级 / Maximum of five approval stages"
    );
    q.requirement = match previous {
        None if rest.is_empty() && !q.stages.is_empty() => {
            if q.en() { "Review only" } else { "仅审批" }.into()
        }
        None => rest,
        Some(prior) if rest.is_empty() => prior.into(),
        Some(prior) => {
            if q.answers.filter.is_none()
                && let Some(revised) = replace_threshold(prior, &rest)?
            {
                revised
            } else {
                // Place additions on the main path before any fallback.
                let lower = prior.to_ascii_lowercase();
                let pos = ["否则", "otherwise", "else "]
                    .iter()
                    .filter_map(|word| lower.find(word))
                    .min()
                    .unwrap_or(prior.len());
                format!("{}\n{}\n{}", &prior[..pos], rest, &prior[pos..])
                    .trim()
                    .into()
            }
        }
    };
    Ok(())
}
