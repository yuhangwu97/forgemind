//! Only evaluate direct fields from a server-derived form. The graph and
//! target connectors never receive the review-only values used for routing.
use super::*;
use std::cmp::Ordering;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Condition {
    field: String,
    op: Operator,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) value: Option<String>,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Operator {
    Eq,
    Ne,
    Contains,
    Present,
    Absent,
    Gte,
    Lte,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(super) struct Branch {
    pub(super) label: String,
    pub(super) matched: bool,
}

pub(super) fn fields(db: &Connection, flow: &Flow) -> Result<Vec<Value>> {
    let form = crate::designer::published_form(flow, &tools::catalog(db)?).unwrap_or_default();
    Ok(form["input_fields"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|field| {
            matches!(
                field["type"].as_str(),
                Some("string" | "integer" | "number" | "boolean")
            ) || matches!(
                field["display"]["control"].as_str(),
                Some("items" | "attachment")
            )
        })
        .cloned()
        .collect())
}

// Form previews and API submissions must agree. Refuse to route on
// quantities whose adjacent integers cannot be distinguished in the browser.
const MAX_SAFE_NUMBER: f64 = 9_007_199_254_740_991.0;

fn comparable(value: f64) -> bool {
    value.abs() <= MAX_SAFE_NUMBER
}

// Do not compare floating point sums or trust a client-side total.
fn fen(s: &str) -> Option<u64> {
    let (whole, fraction) = match s.split_once('.') {
        Some((a, b)) if (1..=2).contains(&b.len()) => (a, b),
        None => (s, ""),
        _ => return None,
    };
    if whole.is_empty()
        || !whole
            .bytes()
            .chain(fraction.bytes())
            .all(|b| b.is_ascii_digit())
    {
        return None;
    }
    format!("{whole}{fraction:0<2}").parse().ok()
}

fn amount(rows: &Value, priced: bool) -> Option<u64> {
    rows.as_array()?.iter().try_fold(0_u64, |sum, r| {
        let unit = if priced {
            r["unit_price_cents"].as_u64()?
        } else {
            1
        };
        sum.checked_add(r["quantity"].as_u64()?.checked_mul(unit)?)
    })
}

impl Condition {
    pub(super) fn spec<'a>(&self, fields: &'a [Value]) -> Result<&'a Value> {
        use Operator::*;
        let f = fields
            .iter()
            .find(|f| f["name"] == self.field)
            .context("执行条件引用的表单字段已删除或不支持，请先调整条件")?;
        if matches!(self.op, Present | Absent) {
            ensure!(self.value.is_none(), "判断是否填写时无需设置比较值");
            return Ok(f);
        }
        let value = self.value.as_deref().context("请填写执行条件的比较值")?;
        ensure!(
            !value.is_empty()
                && value.trim() == value
                && value.chars().count() <= 128
                && !value.chars().any(char::is_control),
            "条件比较值应为 1 至 128 字，无首尾空格和换行"
        );
        let control = &f["display"]["control"];
        ensure!(control != "attachment", "凭证只允许判断有无填写");
        if control == "items" {
            ensure!(
                matches!(self.op, Gte | Lte)
                    && if f["display"]["priced"] == true {
                        fen(value).is_some()
                    } else {
                        value.parse::<u64>().is_ok()
                    },
                "明细只能按合计金额（元，最多两位小数）或总数量（整数）比较"
            );
        } else if f["type"] == "string" {
            ensure!(
                matches!(self.op, Eq | Ne | Contains),
                "文字只支持等于、不等于或包含"
            );
            if let Some(options) = f["display"]["options"]
                .as_array()
                .or_else(|| f["schema"]["enum"].as_array())
            {
                ensure!(
                    options.iter().any(|n| n == value),
                    "条件中的选项已变更，请重新选择"
                );
            }
        } else if f["type"] == "boolean" {
            ensure!(
                matches!(self.op, Eq | Ne) && matches!(value, "true" | "false"),
                "是非字段只可判断是或否"
            );
        } else {
            ensure!(
                matches!(self.op, Gte | Lte) && value.parse::<f64>().is_ok_and(comparable),
                "数字比较值的绝对值不能超过 9007199254740991"
            );
        }
        Ok(f)
    }

    pub(super) fn evaluate(&self, fields: &[Value], answers: &Value) -> Result<Branch> {
        use Operator::*;
        let f = self.spec(fields)?;
        let data = &answers[&self.field];
        let present = !data.is_null() && data.as_str().is_none_or(|s| !s.trim().is_empty());
        let value = self.value.as_deref().unwrap_or_default();
        let items = f["display"]["control"] == "items";
        let priced = f["display"]["priced"] == true;
        let matched = match self.op {
            Present => present,
            Absent => !present,
            _ if !present => false,
            Gte | Lte => {
                let cmp = if items {
                    let total = amount(data, priced).context("明细无法计算合计")?;
                    let threshold = if priced {
                        fen(value)
                    } else {
                        value.parse().ok()
                    }
                    .context("明细比较值不正确")?;
                    total.cmp(&threshold)
                } else {
                    data.as_f64()
                        .filter(|v| comparable(*v))
                        .context("申请表的条件字段必须为数字，且绝对值不能超过 9007199254740991")?
                        .partial_cmp(&value.parse()?)
                        .context("无法比较数字")?
                };
                if matches!(self.op, Gte) {
                    cmp != Ordering::Less
                } else {
                    cmp != Ordering::Greater
                }
            }
            Eq | Ne | Contains => {
                let text = if let Some(b) = data.as_bool() {
                    if b { "true" } else { "false" }
                } else {
                    data.as_str().context("申请表比较值不是文字")?
                };
                match self.op {
                    Eq => text == value,
                    Ne => text != value,
                    _ => text.contains(value),
                }
            }
        };
        let unit = if !items {
            ""
        } else if priced {
            " · 合计金额（元）"
        } else {
            " · 总数量"
        };
        let label = format!(
            "{}{}",
            f["display"]["label"].as_str().unwrap_or(&self.field),
            unit
        );
        Ok(Branch { label, matched })
    }
}
