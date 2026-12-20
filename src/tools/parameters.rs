//! Typed HTTP mappings shared by manually registered and imported tools.
//! The schema is data, never executable interpolation. Only declared fields
//! become URL segments, query pairs, or typed JSON.
use super::{MAX_RENDERED, auth_key, path_input, path_url};
use anyhow::{Context, Result, anyhow, bail, ensure};
use reqwest::Url;
use serde_json::{Map, Value, json};

pub(crate) const MAX_NODES: usize = 128;
pub(crate) const MAX_DEPTH: usize = 10;
pub(crate) const MAX_SCHEMA: usize = 24 * 1024;
const MAX_ITEMS: usize = 256;
type Object = Map<String, Value>;

pub(crate) fn field_name(name: &str) -> Result<()> {
    ensure!(
        !name.trim().is_empty()
            && name.trim() == name
            && name.len() <= 128
            && !name.chars().any(char::is_control)
            && !matches!(name, "__proto__" | "constructor" | "prototype"),
        "参数字段名无效"
    );
    ensure!(!auth_key(name), "不能将凭据字段导入参数映射");
    Ok(())
}

pub(crate) fn scalar(spec: &Value, value: &Value) -> Result<()> {
    let valid = match spec["type"].as_str() {
        Some("string") => value.is_string(),
        Some("boolean") => value.is_boolean(),
        Some("integer") => value.is_i64() || value.is_u64(),
        Some("number") => value.is_number(),
        _ => false,
    };
    ensure!(valid, "应为 {} 类型", spec["type"].as_str().unwrap_or(""));
    if let Some(n) = value.as_f64() {
        ensure!(
            spec["minimum"].as_f64().is_none_or(|min| n >= min)
                && spec["maximum"].as_f64().is_none_or(|max| n <= max),
            "数值超出范围"
        );
    }
    if let Some(text) = value.as_str() {
        let len = text.chars().count() as u64;
        ensure!(
            spec["minLength"].as_u64().is_none_or(|min| len >= min)
                && spec["maxLength"].as_u64().is_none_or(|max| len <= max),
            "文本长度超出范围"
        );
    }
    ensure!(
        spec.get("const").is_none_or(|c| c == value)
            && spec["enum"]
                .as_array()
                .is_none_or(|all| all.contains(value)),
        "不在允许的取值范围内"
    );
    Ok(())
}

fn object_props(spec: &Value) -> Result<&Object> {
    spec["properties"]
        .as_object()
        .context("对象需要 properties 字段")
}

fn check(spec: &Value, group: &str, depth: usize, count: &mut usize) -> Result<()> {
    *count += 1;
    ensure!(
        *count <= MAX_NODES && depth <= MAX_DEPTH,
        "参数结构超过 128 个节点或 10 层"
    );
    let keys = spec.as_object().context("参数定义必须是对象")?;
    let kind = spec["type"].as_str().context("缺少参数类型")?;
    let only = |allowed: &[&str]| -> Result<()> {
        ensure!(
            keys.keys().all(|k| k == "type"
                || (k == "nullable" && group == "body" && spec[k].is_boolean())
                || allowed.contains(&k.as_str())),
            "参数定义包含不支持的配置"
        );
        Ok(())
    };
    if depth == 1 {
        ensure!(
            kind == "object" || (group == "body" && kind == "array"),
            "路径和查询参数应为对象，请求体应为对象或数组"
        );
    } else if group != "body" {
        ensure!(
            kind != "object" && (kind != "array" || (group == "query" && depth == 2)),
            "路径只支持标量，查询支持标量或一维标量数组"
        );
    }
    match kind {
        "object" => {
            only(&["properties", "required"])?;
            let props = object_props(spec)?;
            ensure!(
                !props.is_empty() && props.len() <= 64,
                "每个对象应声明 1 至 64 个字段"
            );
            if let Some(v) = spec.get("required") {
                let required = v.as_array().context("required 应为字段名数组")?;
                ensure!(
                    required.len() <= props.len()
                        && required
                            .iter()
                            .all(|name| name.as_str().is_some_and(|n| props.contains_key(n))),
                    "必填字段未定义"
                );
            }
            for (name, item) in props {
                field_name(name)?;
                check(item, group, depth + 1, count)
                    .with_context(|| format!("字段 {name} 的参数定义无效"))?;
            }
        }
        "array" => {
            if group == "query" {
                only(&["items", "explode"])?;
                ensure!(
                    spec.get("explode").is_none_or(Value::is_boolean),
                    "explode 应为布尔值"
                );
            } else {
                only(&["items"])?;
            }
            check(&spec["items"], group, depth + 1, count)?;
        }
        "string" | "boolean" | "integer" | "number" => {
            only(&[
                "default",
                "const",
                "enum",
                "minimum",
                "maximum",
                "minLength",
                "maxLength",
            ])?;
            for key in ["minimum", "maximum"] {
                ensure!(
                    spec.get(key)
                        .is_none_or(|v| matches!(kind, "integer" | "number") && v.is_number()),
                    "数值范围定义无效"
                );
            }
            for key in ["minLength", "maxLength"] {
                ensure!(
                    spec.get(key).is_none_or(|v| kind == "string" && v.is_u64()),
                    "文本长度定义无效"
                );
            }
            ensure!(
                spec["minimum"]
                    .as_f64()
                    .zip(spec["maximum"].as_f64())
                    .is_none_or(|(min, max)| min <= max)
                    && spec["minLength"]
                        .as_u64()
                        .zip(spec["maxLength"].as_u64())
                        .is_none_or(|(min, max)| min <= max),
                "参数范围的下限不能超过上限"
            );
            if let Some(v) = spec.get("enum") {
                ensure!(
                    v.as_array().is_some_and(|a| (1..=64).contains(&a.len())),
                    "enum 应为 1 至 64 个值的数组"
                );
            }
            for v in spec
                .get("const")
                .into_iter()
                .chain(spec.get("default"))
                .chain(spec["enum"].as_array().into_iter().flatten())
            {
                scalar(spec, v)?;
                if let Some(text) = v.as_str() {
                    let lower = text.trim_start().to_ascii_lowercase();
                    ensure!(
                        text.len() <= 2048
                            && !lower.starts_with("bearer ")
                            && !lower.starts_with("basic "),
                        "默认值过长或含鉴权凭据"
                    );
                }
                if group == "path" {
                    path_input(&plain(v))?;
                }
            }
        }
        _ => bail!("不支持此参数类型"),
    }
    Ok(())
}

pub(crate) fn validate(schema: &Value, raw: &str, method: &str) -> Result<String> {
    let groups = schema.as_object().context("参数映射必须是 JSON 对象")?;
    ensure!(
        !groups.is_empty() && schema.to_string().len() <= MAX_SCHEMA,
        "参数映射为空或超过 24 KiB"
    );
    let mut count = 0;
    for (name, spec) in groups {
        ensure!(
            matches!(name.as_str(), "query" | "path") || (name == "body" && method != "GET"),
            "GET 仅支持 path、query，写入还可使用 body"
        );
        check(spec, name, 1, &mut count).map_err(|e| anyhow!("{name}：{e:#}"))?;
    }
    let names: Vec<_> = schema["path"]["properties"]
        .as_object()
        .into_iter()
        .flat_map(|p| p.keys().map(String::as_str))
        .collect();
    path_url(raw, &names)
}

fn fallback(spec: &Value) -> Option<&Value> {
    spec.get("const")
        .or_else(|| spec.get("default"))
        .or_else(|| {
            spec["enum"]
                .as_array()
                .filter(|a| a.len() == 1)
                .and_then(|a| a.first())
        })
}

fn sample(spec: &Value) -> Value {
    if let Some(v) = fallback(spec).or_else(|| spec["enum"].as_array().and_then(|a| a.first())) {
        return v.clone();
    }
    match spec["type"].as_str() {
        Some("object") => Value::Object(
            spec["properties"]
                .as_object()
                .into_iter()
                .flat_map(|p| p.iter().map(|(k, v)| (k.clone(), sample(v))))
                .collect(),
        ),
        Some("array") => json!([sample(&spec["items"])]),
        Some("boolean") => json!(false),
        Some("number" | "integer") => spec
            .get("minimum")
            .cloned()
            .or_else(|| {
                spec.get("maximum")
                    .filter(|v| v.as_f64().is_some_and(|n| n < 1.))
                    .cloned()
            })
            .unwrap_or(json!(1)),
        _ => {
            if spec["maxLength"].as_u64() == Some(0) {
                return json!("");
            }
            let n = spec["minLength"].as_u64().unwrap_or(1).clamp(1, 512);
            if spec["maxLength"].as_u64().is_some_and(|lim| lim < 4) || n > 4 {
                json!("x".repeat(n as usize))
            } else {
                json!("text")
            }
        }
    }
}

pub(crate) fn example(schema: &Value) -> String {
    match schema.as_object() {
        Some(groups) if groups.len() == 1 => sample(groups.values().next().unwrap()).to_string(),
        Some(groups) => {
            Value::Object(groups.iter().map(|(k, v)| (k.clone(), sample(v))).collect()).to_string()
        }
        None => String::new(),
    }
}

fn normalize(spec: &Value, input: &Value, loc: &str, budget: &mut usize) -> Result<Value> {
    ensure!(*budget > 0, "输入参数过多");
    *budget -= 1;
    if input.is_null() && spec["nullable"] == true {
        return Ok(Value::Null);
    }
    match spec["type"].as_str() {
        Some("object") => {
            let props = object_props(spec)?;
            let values = input
                .as_object()
                .with_context(|| format!("{loc} 应为 JSON 对象"))?;
            ensure!(
                values.keys().all(|key| props.contains_key(key)),
                "{loc} 存在未声明的字段"
            );
            let mut obj = Object::new();
            for (k, child) in props {
                if let Some(v) = values.get(k).or_else(|| fallback(child)) {
                    obj.insert(
                        k.clone(),
                        normalize(child, v, &format!("{loc}.{k}"), budget)?,
                    );
                } else {
                    ensure!(
                        loc != "path"
                            && !spec["required"]
                                .as_array()
                                .is_some_and(|r| r.iter().any(|v| v == k)),
                        "缺少必填字段 {loc}.{k}"
                    );
                }
            }
            Ok(Value::Object(obj))
        }
        Some("array") => {
            let values = input
                .as_array()
                .with_context(|| format!("{loc} 应为数组"))?;
            ensure!(values.len() <= MAX_ITEMS, "{loc} 超过 256 项");
            Ok(Value::Array(
                values
                    .iter()
                    .enumerate()
                    .map(|(i, v)| normalize(&spec["items"], v, &format!("{loc}[{i}]"), budget))
                    .collect::<Result<_>>()?,
            ))
        }
        _ => {
            scalar(spec, input).map_err(|e| anyhow!("{loc} {e}"))?;
            Ok(input.clone())
        }
    }
}

// A single location needs no envelope. In a mixed request the conventional
// path/query/body envelope is unambiguous. Flat input is accepted only for
// fields with exactly one destination.
fn split(groups: &Object, input: Value) -> Result<Object> {
    if groups.len() == 1 {
        let name = groups.keys().next().unwrap();
        if input.as_object().is_some_and(|o| {
            o.len() == 1 && o.contains_key(name) && groups[name]["properties"].get(name).is_none()
        }) {
            return Ok(input.as_object().unwrap().clone());
        }
        return Ok(Object::from_iter([(name.clone(), input)]));
    }
    let Value::Object(values) = input else {
        bail!("组合参数必须为 JSON 对象")
    };
    if values.keys().all(|k| groups.contains_key(k)) {
        return Ok(values);
    }
    let mut result = Object::new();
    for (key, value) in values {
        let mut matches = groups
            .iter()
            .filter(|(_, spec)| spec["properties"].get(&key).is_some());
        let (group, _) = matches
            .next()
            .context("存在未声明的字段，请按 path、query、body 分组输入")?;
        ensure!(
            matches.next().is_none(),
            "同名参数需要按 path、query、body 分组输入"
        );
        result.entry(group.clone()).or_insert_with(|| json!({}))[key] = value;
    }
    Ok(result)
}

fn plain(v: &Value) -> String {
    v.as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| v.to_string())
}

pub(super) fn build(
    schema: &Value,
    raw: &str,
    method: &str,
    input: &str,
) -> Result<(Url, Option<String>)> {
    let mut fixed = validate(schema, raw, method)?;
    let groups = schema.as_object().context("缺少参数映射")?;
    let value = serde_json::from_str(input).context("请按工具的输入样例传入 JSON 文本")?;
    let values = split(groups, value)?;
    let mut normalized = Object::new();
    let mut budget = 2048;
    for (name, spec) in groups {
        let empty = json!({});
        let part = values.get(name).unwrap_or(&empty);
        normalized.insert(name.clone(), normalize(spec, part, name, &mut budget)?);
    }
    if let Some(path) = normalized.get("path").and_then(Value::as_object) {
        for (k, v) in path {
            fixed = fixed.replace(&format!("{{{k}}}"), &path_input(&plain(v))?);
        }
    }
    let mut url = Url::parse(&fixed).context("工具 URL 无效")?;
    if let Some(query) = normalized.get("query").and_then(Value::as_object) {
        for (name, value) in query {
            if let Some(items) = value.as_array() {
                ensure!(!items.is_empty(), "查询数组不能为空");
                if schema["query"]["properties"][name]["explode"] == false {
                    let entries: Vec<_> = items.iter().map(plain).collect();
                    ensure!(
                        !entries.iter().any(|s| s.contains(',')),
                        "逗号分隔的查询项不能含逗号"
                    );
                    url.query_pairs_mut().append_pair(name, &entries.join(","));
                } else {
                    for item in items {
                        url.query_pairs_mut().append_pair(name, &plain(item));
                    }
                }
            } else {
                url.query_pairs_mut().append_pair(name, &plain(value));
            }
        }
    }
    ensure!(url.as_str().len() <= 8192, "工具 URL 超过 8192 字节");
    let body = normalized.get("body").map(Value::to_string);
    ensure!(
        body.as_ref().is_none_or(|b| b.len() <= MAX_RENDERED),
        "生成的 JSON 超过 64 KiB"
    );
    Ok((url, body))
}

#[cfg(test)]
mod tests {
    use super::*;
    const URL: &str = "https://example.invalid/teams/{team}/tasks/{task}";

    #[test]
    fn flat_and_grouped_match_exact_url_and_json() -> Result<()> {
        let schema = json!({
            "path":{"type":"object","properties":{"team":{"type":"string"},"task":{"type":"integer"}}},
            "query":{"type":"object","properties":{"page":{"type":"integer","default":1},"tags":{"type":"array","items":{"type":"string"}}}},
            "body":{"type":"object","properties":{"notes":{"type":"array","items":{"type":"object","properties":{"value":{"type":"boolean"},"origin":{"type":"string","const":"ops"}},"required":["value"]}}},"required":["notes"]}
        });
        let flat = json!({"task":12,"team":"A?&","tags":["x#","y"],"notes":[{"value":false}]});
        let grouped = json!({"path":{"task":12,"team":"A?&"},"query":{"tags":["x#","y"]},"body":{"notes":[{"value":false}]}});
        let (url, body) = build(&schema, URL, "PATCH", &flat.to_string())?;
        assert_eq!(
            url.as_str(),
            "https://example.invalid/teams/A%3F%26/tasks/12?page=1&tags=x%23&tags=y"
        );
        assert_eq!(
            body.as_deref(),
            Some(r#"{"notes":[{"origin":"ops","value":false}]}"#)
        );
        assert_eq!(
            build(&schema, URL, "PATCH", &grouped.to_string())?,
            (url, body)
        );
        build(&schema, URL, "PATCH", &example(&schema))?;
        for bad in [
            json!({"value":0}),
            json!({"value":true,"origin":"other"}),
            json!({"secret":"oops"}),
            json!({}),
        ] {
            let mut input = grouped.clone();
            input["body"]["notes"][0] = bad;
            assert!(build(&schema, URL, "PATCH", &input.to_string()).is_err());
        }
        Ok(())
    }

    #[test]
    fn schema_rejects_dynamic_urls_sensitive_keys_and_extra_groups() {
        let url = "https://example.invalid/orders";
        for schema in [
            json!({"header":{"type":"object","properties":{"key":{"type":"string"}}}}),
            json!({"body":{"type":"object","properties":{"key":{"type":"string"}}}}),
            json!({"query":{"type":"object","properties":{"q":{"type":"object","properties":{"hidden":{"type":"string"}}}}}}),
            json!({"query":{"type":"object","properties":{"access_token":{"type":"string"}}}}),
            json!({"query":{"type":"object","properties":{"q":{"type":"string","default":"Bearer private"}}}}),
            json!({"query":{"type":"object","properties":{"q":{"type":"integer","default":"1"}}}}),
        ] {
            assert!(validate(&schema, url, "GET").is_err());
        }
        let two = json!({"path":{"type":"object","properties":{"team":{"type":"string"},"task":{"type":"integer"}}}});
        for url in [
            "https://{team}/a/{task}",
            "https://example.invalid/{team}/{team}",
            "https://example.invalid/{team}/{task}/..",
            URL,
        ] {
            assert!(build(&two, url, "GET", r#"{"team":"%2fother","task":1}"#).is_err());
        }
    }

    #[test]
    fn collisions_need_envelope_and_body_arrays_are_typed() -> Result<()> {
        let url = "https://example.invalid/items/{id}";
        let groups = json!({"path":{"type":"object","properties":{"id":{"type":"integer"}}},"body":{"type":"object","properties":{"id":{"type":"string"}}}});
        assert!(build(&groups, url, "PUT", r#"{"id":4}"#).is_err());
        let (address, body) = build(
            &groups,
            url,
            "PUT",
            r#"{"path":{"id":4},"body":{"id":"target"}}"#,
        )?;
        assert_eq!(address.as_str(), "https://example.invalid/items/4");
        assert_eq!(body.as_deref(), Some(r#"{"id":"target"}"#));
        let array = json!({"body":{"type":"array","items":{"type":"number","nullable":true}}});
        let url = "https://example.invalid/jobs";
        assert_eq!(
            build(&array, url, "POST", "[null,1.2]")?.1.as_deref(),
            Some("[null,1.2]")
        );
        assert!(build(&array, url, "POST", &json!(vec![0; 257]).to_string()).is_err());
        Ok(())
    }
}
