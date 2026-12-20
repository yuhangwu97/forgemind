//! Rows used by human reviewers stay in the application, never in connectors.
//! Prices are integer fen. Quantities and totals are derived from the rows,
//! so an applicant cannot substitute an independently supplied total.
use super::{Control, Field, Width, bounded};
use anyhow::{Context, Result, ensure};
use serde_json::Value;
use std::collections::HashSet;

pub(super) fn max_rows(f: &Field) -> Option<usize> {
    match f.control {
        Control::Items => Some(20),
        Control::Attachment => Some(5),
        _ => None,
    }
}

fn valid_host(host: &str) -> bool {
    host.len() <= 253
        && host.contains('.')
        && host
            .rsplit('.')
            .next()
            .is_some_and(|s| s.len() >= 2 && s.bytes().all(|b| b.is_ascii_lowercase()))
        && host.split('.').all(|part| {
            (1..=63).contains(&part.len())
                && !part.starts_with('-')
                && !part.ends_with('-')
                && part
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
}

pub(super) fn validate_control(f: &Field) -> Result<()> {
    ensure!(
        f.control == Control::Items || !f.priced,
        "仅明细表可启用计价"
    );
    if let Some(host) = &f.attachment_host {
        ensure!(
            f.control == Control::Attachment && valid_host(host),
            "「{}」请填写允许的文档域名，例如 docs.example.com",
            f.label
        );
    }
    if max_rows(f).is_some() {
        ensure!(
            f.extra && f.width == Width::Full,
            "「{}」需要使用独占一行的内部审批字段",
            f.label
        );
    }
    Ok(())
}

fn segment(s: &str) -> bool {
    !matches!(s, "" | "." | "..")
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~'))
}

// A plain text reference only. No fetching, previews, access tokens, ports,
// redirects, percent escapes, credentials, fragments or query parameters.
fn valid_reference(reference: &str, host: Option<&str>) -> bool {
    match host {
        None => reference.len() <= 96 && segment(reference),
        Some(host) => {
            reference.len() <= 360
                && reference
                    .strip_prefix(&format!("https://{host}/"))
                    .is_some_and(|path| path.split('/').all(segment))
        }
    }
}

pub(super) fn validate_rows(f: &Field, v: &Value, max: usize) -> Result<()> {
    let rows = v
        .as_array()
        .filter(|a| (1..=max).contains(&a.len()))
        .with_context(|| format!("「{}」请填写 1 至 {max} 行", f.label))?;
    let mut refs = HashSet::new();
    for (i, value) in rows.iter().enumerate() {
        let index = i + 1;
        let row = value
            .as_object()
            .with_context(|| format!("「{}」第 {index} 行格式不正确", f.label))?;
        let title = if f.control == Control::Items {
            "item"
        } else {
            "title"
        };
        ensure!(
            value[title]
                .as_str()
                .is_some_and(|s| !s.is_empty() && bounded(s, 80)),
            "「{}」第 {index} 行请填写 1 至 80 字的名称",
            f.label
        );
        if f.control == Control::Items {
            ensure!(
                value["quantity"]
                    .as_u64()
                    .is_some_and(|n| (1..=9999).contains(&n)),
                "「{}」第 {index} 行数量请填写 1 至 9999 的整数",
                f.label
            );
            if f.priced {
                ensure!(
                    value["unit_price_cents"]
                        .as_u64()
                        .is_some_and(|n| n <= 99_999_999),
                    "「{}」第 {index} 行请核对单价，最多保留两位小数",
                    f.label
                );
            }
            ensure!(
                row.len() == 2 + usize::from(f.priced),
                "「{}」第 {index} 行包含未定义字段，请核对明细",
                f.label
            );
        } else {
            let reference = value["reference"]
                .as_str()
                .filter(|s| row.len() == 2 && valid_reference(s, f.attachment_host.as_deref()))
                .with_context(|| {
                    format!("「{}」第 {index} 行附件引用格式或来源不符合要求", f.label)
                })?;
            ensure!(
                refs.insert(reference),
                "「{}」第 {index} 行附件引用重复",
                f.label
            );
        }
    }
    Ok(())
}

// List and history cells use the field definition captured at submission.
pub(crate) fn review_value(field: &Value, value: &Value) -> Option<String> {
    let rows = value.as_array()?;
    match field["control"].as_str()? {
        "items" => {
            let priced = field["priced"] == true;
            let mut quantity = 0_u64;
            let mut amount = 0_u64;
            for row in rows {
                let count = row["quantity"].as_u64()?;
                quantity = quantity.checked_add(count)?;
                if priced {
                    amount = amount
                        .checked_add(count.checked_mul(row["unit_price_cents"].as_u64()?)?)?;
                }
            }
            let mut summary = format!("{} 项 · 数量 {quantity}", rows.len());
            if priced {
                summary.push_str(&format!(" · 合计 ¥{}.{:02}", amount / 100, amount % 100));
            }
            Some(summary)
        }
        "attachment" => Some(format!("{} 份附件引用", rows.len())),
        _ => None,
    }
}
