//! Versioned presentation and stricter input rules for typed business flows.
//! Derive connector parameters from the graph on every binding check. Never
//! trust a client to provide a schema, tool ID or a new outbound parameter.
mod details;
use crate::{Flow, designer, graph::Action, tools};
use anyhow::{Context, Result, ensure};
pub(crate) use details::review_value;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use std::collections::HashSet;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Design {
    #[serde(default)]
    description: String,
    fields: Vec<Field>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Field {
    name: String,
    label: String,
    #[serde(default)]
    help: String,
    #[serde(default)]
    section: String,
    #[serde(default)]
    control: Control,
    #[serde(default)]
    width: Width,
    #[serde(default)]
    required: bool,
    #[serde(default)]
    extra: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    options: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    min_chars: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    when: Option<Condition>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    priced: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    attachment_host: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Condition {
    field: String,
    equals: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Control {
    #[default]
    Auto,
    Text,
    Textarea,
    Date,
    Select,
    Items,
    Attachment,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Width {
    #[default]
    Full,
    Half,
}

fn bounded(s: &str, limit: usize) -> bool {
    s.chars().count() <= limit && !s.chars().any(char::is_control) && s.trim() == s
}

fn date(text: &str) -> bool {
    let b = text.as_bytes();
    if b.len() != 10
        || b[4] != b'-'
        || b[7] != b'-'
        || b.iter()
            .enumerate()
            .any(|(i, c)| i != 4 && i != 7 && !c.is_ascii_digit())
    {
        return false;
    }
    let year = text[..4].parse::<u32>().unwrap_or(0);
    let day = text[8..].parse::<u32>().unwrap_or(0);
    let days = match &text[5..7] {
        "01" | "03" | "05" | "07" | "08" | "10" | "12" => 31,
        "04" | "06" | "09" | "11" => 30,
        "02" if year % 400 == 0 || year % 4 == 0 && year % 100 != 0 => 29,
        "02" => 28,
        _ => 0,
    };
    year >= 1000 && (1..=days).contains(&day)
}

impl Design {
    pub fn validate(&self, flow: &Flow) -> Result<()> {
        let graph = flow
            .graph
            .as_ref()
            .context("业务表单需要有输入参数的流程")?;
        ensure!(
            bounded(&self.description, 200),
            "请将填表说明控制在 200 字内"
        );
        ensure!(
            (1..=40).contains(&self.fields.len()),
            "表单应包含 1 至 40 项"
        );
        if self.fields.iter().any(|f| f.extra) {
            ensure!(
                !flow.uses_model()
                    && graph
                        .nodes
                        .iter()
                        .any(|n| matches!(n.action, Action::Approval { .. })),
                "补充审批字段仅用于不调用模型的人工审批流程"
            );
        }
        let mut names = HashSet::new();
        let mut labels = HashSet::new();
        for f in &self.fields {
            tools::parameters::field_name(&f.name)?;
            ensure!(names.insert(&f.name), "字段重复，请重新核对表单");
            ensure!(
                !f.label.is_empty() && bounded(&f.label, 40) && labels.insert(&f.label),
                "字段标题须填写、不能重名且不超过 40 字"
            );
            ensure!(
                bounded(&f.section, 32) && bounded(&f.help, 160),
                "「{}」分组不能超过 32 字，填写提示不能超过 160 字",
                f.label
            );
            if f.extra {
                ensure!(
                    f.name.strip_prefix("extra_").is_some_and(|v| !v.is_empty()
                        && v.len() <= 8
                        && v.bytes().all(|b| b.is_ascii_digit())),
                    "请使用表单设计器添加审批字段"
                );
            }
            details::validate_control(f)?;
            if let Some(rule) = &f.when {
                // A single, unconditional selector avoids circular or hidden requirements.
                ensure!(
                    f.extra
                        && self.fields.iter().any(|source| source.name == rule.field
                            && source.name != f.name
                            && source.when.is_none()
                            && source.control == Control::Select
                            && source.options.contains(&rule.equals)),
                    "请为「{}」选择有效的下拉选项作为显示条件",
                    f.label
                );
            }
            if f.control == Control::Select {
                let mut options = HashSet::new();
                ensure!(
                    (1..=32).contains(&f.options.len())
                        && f.options
                            .iter()
                            .all(|v| !v.is_empty() && bounded(v, 80) && options.insert(v)),
                    "「{}」需要 1 至 32 个不同选项，每项不超过 80 字",
                    f.label
                );
            } else {
                ensure!(f.options.is_empty(), "请先为「{}」选择下拉控件", f.label);
            }
            if let Some(min) = f.min_chars {
                ensure!(
                    matches!(f.control, Control::Auto | Control::Text | Control::Textarea)
                        && (1..=4000).contains(&min),
                    "请核对「{}」的最低字数",
                    f.label
                );
            }
        }
        Ok(())
    }

    // Only add display metadata and tighten requirements. The declared field's
    // real name, connector target and schema remain the server's own values.
    pub fn apply(&self, form: &mut Value) -> Result<()> {
        ensure!(
            form["input_format"] == "json",
            "请使用包含业务字段的输入表单"
        );
        let base = form["input_fields"].as_array().context("找不到表单字段")?;
        let mut ordered = Vec::new();
        for f in &self.fields {
            let existing = base.iter().find(|v| v["name"] == f.name);
            let mut field = if f.extra {
                ensure!(existing.is_none(), "审批字段与接口参数重复，请重新添加");
                if let Some(max) = details::max_rows(f) {
                    ordered.push(
                        json!({"name":f.name,"required":f.required,"system_required":false,
                        "type":"array", "display":f, "schema":{"type":"array","minItems":1,
                         "maxItems":max,"items":{"type":"object"}}}),
                    );
                    continue;
                }
                json!({"name":f.name, "required":false, "type":"string",
                    "schema":{"type":"string","maxLength":1000}})
            } else {
                existing
                    .context("连接字段已经变化，请重新核对表单")?
                    .clone()
            };
            let schema = &field["schema"];
            let string = field["type"] == "string";
            ensure!(
                string
                    || matches!(
                        field["type"].as_str(),
                        Some("integer" | "number" | "boolean")
                    ),
                "该表单包含嵌套参数，暂不支持可视化编辑"
            );
            if f.control != Control::Auto || f.min_chars.is_some() {
                ensure!(string, "「{}」必须保留系统设定的类型", f.label);
                ensure!(
                    schema.get("enum").is_none() || f.control == Control::Select,
                    "「{}」必须使用系统可选值",
                    f.label
                );
            }
            let min = schema["minLength"].as_u64().unwrap_or(0);
            let max = schema["maxLength"].as_u64().unwrap_or(4000).min(4000);
            ensure!(
                f.min_chars.is_none_or(|n| n >= min && n <= max),
                "「{}」最低字数须在 {} 到 {} 之间",
                f.label,
                min,
                max
            );
            if f.control == Control::Date {
                ensure!(min <= 10 && max >= 10, "「{}」无法容纳完整日期", f.label);
            }
            for option in &f.options {
                let len = option.chars().count() as u64;
                ensure!(
                    (min..=max).contains(&len)
                        && schema["enum"]
                            .as_array()
                            .is_none_or(|items| items.iter().any(|item| item == option)),
                    "「{}」选项不符合原接口的长度或取值限制",
                    f.label
                );
            }
            field["system_required"] = json!(field["required"] == true);
            field["required"] = json!(field["required"] == true || f.required);
            field["display"] = json!(f);
            ordered.push(field);
        }
        ensure!(
            base.iter()
                .all(|v| self.fields.iter().any(|f| !f.extra && v["name"] == f.name)),
            "表单缺少原有字段，请核对连接操作"
        );
        form["description"] = json!(self.description);
        form["input_fields"] = json!(ordered);
        Ok(())
    }
}

pub fn check_bindings(db: &Connection, flow: &Flow) -> Result<()> {
    let Some(design) = &flow.form else {
        return Ok(());
    };
    let mut unstyled = flow.clone();
    unstyled.form = None;
    let mut base = designer::input_form(&unstyled, &tools::catalog(db)?)
        .context("流程已变化，无法定位原有表单，请核对字段来源")?;
    design.apply(&mut base)
}

fn validate_value(f: &Field, schema: &Value, v: &Value) -> Result<()> {
    if let Some(max) = details::max_rows(f) {
        return details::validate_rows(f, v, max);
    }
    let valid = match schema["type"].as_str() {
        Some("integer") => v.is_i64() || v.is_u64(),
        Some("number") => v.is_number(),
        Some("boolean") => v.is_boolean(),
        Some("string") => v.is_string(),
        _ => false,
    };
    ensure!(valid, "「{}」填写格式有误", f.label);
    ensure!(
        schema["enum"]
            .as_array()
            .is_none_or(|allowed| allowed.contains(v)),
        "请核对「{}」的可选值",
        f.label
    );
    if let Some(n) = v.as_f64() {
        ensure!(
            schema["minimum"].as_f64().is_none_or(|min| n >= min)
                && schema["maximum"].as_f64().is_none_or(|max| n <= max),
            "「{}」超出允许范围",
            f.label
        );
    }
    if let Some(text) = v.as_str() {
        let min = schema["minLength"]
            .as_u64()
            .unwrap_or(0)
            .max(f.min_chars.unwrap_or(0));
        let max = schema["maxLength"].as_u64().unwrap_or(4000).min(4000);
        ensure!(
            (min..=max).contains(&(text.trim().chars().count() as u64))
                && text.chars().count() as u64 <= max,
            "「{}」请填写 {} 至 {} 字",
            f.label,
            min,
            max
        );
        match f.control {
            Control::Select => ensure!(
                f.options.iter().any(|o| o == text),
                "请选择有效的「{}」",
                f.label
            ),
            Control::Date => ensure!(date(text), "「{}」请填写有效的日期", f.label),
            Control::Auto if f.name == "start_date" && min == 10 && max == 10 => {
                ensure!(date(text), "「{}」请填写有效的日期", f.label)
            }
            Control::Text => ensure!(!text.contains(['\n', '\r']), "「{}」需要单行文本", f.label),
            _ => {}
        }
    }
    Ok(())
}

// This projection runs before the first lookup, including on API and job
// paths. The output is the only question seen by the workflow graph.
pub fn project(db: &Connection, flow: &Flow, raw: &str) -> Result<String> {
    let design = flow.form.as_ref().context("未配置业务表单")?;
    let form = designer::input_form(flow, &tools::catalog(db)?)
        .context("应用字段已变化，请联系发布人核对")?;
    let fields = form["input_fields"].as_array().context("未找到业务表单")?;
    let values: Map<String, Value> = serde_json::from_str(raw).context("请通过表单填写本次申请")?;
    ensure!(
        values
            .keys()
            .all(|k| design.fields.iter().any(|f| &f.name == k)),
        "申请中有表单未定义的字段，请刷新后重试"
    );
    let mut result = Map::new();
    for (f, spec) in design.fields.iter().zip(fields) {
        let v = values.get(&f.name);
        if let Some(rule) = &f.when
            && values.get(&rule.field).and_then(Value::as_str) != Some(rule.equals.as_str())
        {
            ensure!(v.is_none(), "「{}」当前无需填写，请核对显示条件", f.label);
            continue;
        }
        if spec["required"] == true {
            ensure!(
                v.is_some_and(|n| n.as_str().is_none_or(|t| !t.trim().is_empty())),
                "请填写「{}」",
                f.label
            );
        }
        if let Some(v) = v {
            validate_value(f, &spec["schema"], v)?;
            if !f.extra {
                result.insert(f.name.clone(), v.clone());
            }
        }
    }
    Ok(Value::Object(result).to_string())
}
