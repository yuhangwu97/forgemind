//! Local OpenAPI preview. This module never opens sockets, fetches references,
//! or submits examples. The client selects the resulting registrations.
use crate::{Reply, tools, tools::parameters as mapping};
use anyhow::{Context, Result, anyhow, bail, ensure};
use axum::Json;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Spec {
    spec: String,
    base_url: Option<String>,
}

pub async fn preview(Json(spec): Json<Spec>) -> Reply {
    let value = tokio::task::spawn_blocking(move || inspect(spec))
        .await
        .context("解析文档失败")??;
    Ok(Json(value))
}

fn parse(text: &str) -> Result<Value> {
    ensure!(text.len() <= 1024 * 1024, "OpenAPI 文档不能超过 1 MiB");
    if let Ok(doc) = serde_json::from_str(text) {
        return Ok(doc);
    }
    // Alias expansion is unnecessary for OpenAPI ($ref has separate limits).
    // Reject anchor/alias tokens before allowing serde to allocate the tree.
    for (i, _) in text.match_indices(['&', '*']) {
        let boundary = |c: char| c.is_whitespace() || ",:[]{}?-".contains(c);
        if text[..i].chars().next_back().is_none_or(boundary)
            && text[i + 1..].starts_with(|c: char| c.is_alphanumeric() || matches!(c, '_' | '-'))
        {
            bail!("请先展开 YAML 锚点或别名，再导入文档");
        }
    }
    serde_yaml_ng::from_str(text).map_err(|_| anyhow!("请检查 OpenAPI JSON 或 YAML 格式"))
}

fn deref<'a>(doc: &'a Value, mut value: &'a Value) -> Result<&'a Value> {
    for level in 0..=12 {
        let Some(reference) = value.get("$ref") else {
            return Ok(value);
        };
        if level == 12 {
            break;
        }
        let reference = reference.as_str().context("无效的 $ref")?;
        ensure!(
            reference.starts_with("#/") && reference.len() <= 1024,
            "仅支持文档内 #/ 引用，不能使用外部引用"
        );
        value = doc.pointer(&reference[1..]).context("文档内引用不存在")?;
    }
    bail!("文档引用存在循环或超过 12 层")
}

fn base(raw: &str) -> Result<String> {
    ensure!(
        !raw.contains(['{', '}']),
        "请填写展开服务器变量后的完整地址"
    );
    let url = tools::endpoint(raw.trim())?;
    Ok(url.as_str().trim_end_matches('/').to_owned())
}

fn server(v: &Value) -> Result<String> {
    base(v["servers"][0]["url"].as_str().context("缺少服务器地址")?)
}

fn swagger_base(doc: &Value) -> Result<String> {
    let host = doc["host"].as_str().context("缺少 host")?;
    let schemes = doc["schemes"].as_array();
    let proto = if schemes.is_some_and(|items| items.iter().any(|s| s == "https")) {
        "https"
    } else {
        doc["schemes"][0].as_str().unwrap_or("https")
    };
    let path = doc["basePath"].as_str().unwrap_or_default();
    ensure!(
        !host.contains('/') && (path.is_empty() || path.starts_with('/')),
        "Swagger 服务地址无效"
    );
    base(&format!("{proto}://{host}{path}"))
}

fn auth(doc: &Value, op: &Value, swagger: bool) -> Result<bool> {
    let Some(s) = op.get("security").or_else(|| doc.get("security")) else {
        return Ok(false);
    };
    let rules = s.as_array().context("鉴权格式无效")?;
    ensure!(rules.len() <= 32, "鉴权方案过多");
    if rules.is_empty()
        || rules
            .iter()
            .any(|r| r.as_object().is_some_and(Map::is_empty))
    {
        return Ok(false);
    }
    let defs = if swagger {
        &doc["securityDefinitions"]
    } else {
        &doc["components"]["securitySchemes"]
    };
    for rule in rules {
        let obj = rule.as_object().context("无法解析鉴权配置")?;
        if obj.len() != 1 {
            continue;
        }
        let scheme = deref(doc, &defs[obj.keys().next().unwrap()])?;
        if (scheme["type"] == "http"
            && scheme["scheme"]
                .as_str()
                .is_some_and(|s| s.eq_ignore_ascii_case("bearer")))
            || (scheme["type"] == "apiKey"
                && scheme["in"] == "header"
                && scheme["name"]
                    .as_str()
                    .is_some_and(|s| s.eq_ignore_ascii_case("authorization")))
        {
            return Ok(true);
        }
    }
    bail!("仅支持无鉴权或 Authorization Bearer 鉴权")
}

// Operation parameters override path-level parameters with the same in/name.
fn parameters<'a>(doc: &'a Value, path: &'a Value, op: &'a Value) -> Result<Vec<&'a Value>> {
    let mut map = BTreeMap::new();
    for section in [path, op] {
        if let Some(params) = section.get("parameters") {
            let params = params.as_array().context("parameters 应为数组")?;
            ensure!(params.len() <= 32, "参数数量过多");
            for p in params {
                let p = deref(doc, p)?;
                let location = p["in"].as_str().context("缺少参数位置")?;
                let name = p["name"].as_str().context("缺少参数名")?;
                ensure!(
                    name.len() <= 128 && !name.trim().is_empty() && name.trim() == name,
                    "参数名无效"
                );
                map.insert((location, name), p);
            }
        }
    }
    Ok(map.into_values().collect())
}

// Resolve references into a bounded, portable subset. Never persist arbitrary
// OpenAPI extensions, examples or remote links in a tool.
struct Expand<'a> {
    doc: &'a Value,
    nodes: usize,
    bytes: usize,
}

impl Expand<'_> {
    fn node(&mut self, raw: &Value, depth: usize) -> Result<Value> {
        self.nodes += 1;
        ensure!(
            self.nodes <= mapping::MAX_NODES && depth <= mapping::MAX_DEPTH,
            "参数定义过深、过大或含循环引用"
        );
        let src = deref(self.doc, raw)?;
        ensure!(
            src.is_object()
                && !["not", "if", "then", "else"]
                    .iter()
                    .any(|k| src.get(k).is_some()),
            "参数需有明确的单一结构，暂不支持条件和联合类型"
        );
        ensure!(
            !matches!(src["format"].as_str(), Some("password" | "binary" | "byte")),
            "不能导入凭据或文件参数"
        );
        // Some generators use anyOf: [T, null] for optional properties.
        // Accept only that unambiguous combination, without guessing a branch.
        if let Some(union) = src.get("anyOf").or_else(|| src.get("oneOf")) {
            let pair = union
                .as_array()
                .filter(|a| a.len() == 2)
                .context("仅支持单一类型或可空类型")?;
            let member = match (pair[0]["type"] == "null", pair[1]["type"] == "null") {
                (true, false) => &pair[1],
                (false, true) => &pair[0],
                _ => bail!("仅支持单一类型或可空类型"),
            };
            let mut inner = self.node(member, depth + 1)?;
            inner["nullable"] = json!(true);
            if let Some(v) = src.get("default").filter(|v| !v.is_null()) {
                ensure!(
                    !v.is_array() && !v.is_object() && v.as_str().is_none_or(|s| s.len() <= 2048),
                    "仅支持标量默认值"
                );
                inner["default"] = v.clone();
            }
            return Ok(inner);
        }
        let mut nullable = src["nullable"] == true;
        let kind = if let Some(types) = src["type"].as_array() {
            ensure!(
                types.len() == 2 && types.iter().any(|v| v == "null"),
                "仅支持单一类型或可空类型"
            );
            nullable = true;
            types.iter().find(|v| *v != "null").and_then(Value::as_str)
        } else {
            src["type"].as_str()
        }
        .or_else(|| {
            if src.get("properties").is_some() || src.get("allOf").is_some() {
                Some("object")
            } else if src.get("items").is_some() {
                Some("array")
            } else {
                match src.get("const").unwrap_or(&src["enum"][0]) {
                    Value::String(_) => Some("string"),
                    Value::Number(n) if n.is_i64() || n.is_u64() => Some("integer"),
                    Value::Number(_) => Some("number"),
                    Value::Bool(_) => Some("boolean"),
                    _ => None,
                }
            }
        })
        .context("参数缺少类型")?;
        let mut node = json!({"type":kind});
        if nullable {
            node["nullable"] = json!(true);
        }
        match kind {
            "object" => {
                let mut props = Map::new();
                let mut required = Vec::new();
                if let Some(all) = src.get("allOf") {
                    let parts = all.as_array().context("allOf 应为数组")?;
                    ensure!(parts.len() <= 16, "组合结构超过 16 项");
                    for part in parts {
                        let mut group = self.node(part, depth + 1)?;
                        let Value::Object(fields) = group["properties"].take() else {
                            bail!("仅支持合并对象类型的 allOf")
                        };
                        for (name, value) in fields {
                            ensure!(props.insert(name, value).is_none(), "allOf 包含重复字段");
                        }
                        if let Some(names) = group["required"].as_array() {
                            required.extend_from_slice(names);
                        }
                    }
                }
                let mut readonly = Vec::new();
                if let Some(fields) = src.get("properties") {
                    let fields = fields.as_object().context("properties 应为对象")?;
                    ensure!(fields.len() <= 64, "对象字段超过 64 个");
                    for (name, child) in fields {
                        if deref(self.doc, child)?["readOnly"] == true {
                            readonly.push(name.as_str());
                            continue;
                        }
                        mapping::field_name(name)?;
                        ensure!(
                            props
                                .insert(name.clone(), self.node(child, depth + 1)?)
                                .is_none(),
                            "对象包含重复字段"
                        );
                    }
                }
                if let Some(names) = src.get("required") {
                    let names = names.as_array().context("required 应为字段名数组")?;
                    ensure!(names.len() <= 64, "必填字段过多");
                    for key in names {
                        let k = key.as_str().context("必填字段名称无效")?;
                        if readonly.contains(&k) {
                            continue;
                        }
                        ensure!(props.contains_key(k), "缺少必填字段定义");
                        if !required.contains(key) {
                            required.push(key.clone());
                        }
                    }
                }
                ensure!(!props.is_empty(), "对象缺少可写的命名字段");
                node["properties"] = Value::Object(props);
                if !required.is_empty() {
                    node["required"] = Value::Array(required);
                }
            }
            "array" => node["items"] = self.node(&src["items"], depth + 1)?,
            "string" | "integer" | "number" | "boolean" => {
                for key in [
                    "const",
                    "default",
                    "enum",
                    "minimum",
                    "maximum",
                    "minLength",
                    "maxLength",
                ] {
                    if let Some(v) = src.get(key) {
                        if nullable && key == "default" && v.is_null() {
                            continue;
                        }
                        ensure!(
                            !v.is_object() && (!v.is_array() || key == "enum"),
                            "仅支持标量默认值"
                        );
                        if key == "enum" {
                            ensure!(
                                v.as_array().is_some_and(|a| a.len() <= 64
                                    && a.iter().all(|i| !i.is_array() && !i.is_object())),
                                "枚举值无效或过多"
                            );
                        }
                        self.bytes += v.to_string().len();
                        ensure!(self.bytes <= mapping::MAX_SCHEMA, "参数映射超过 24 KiB");
                        node[key] = if nullable && key == "enum" {
                            Value::Array(
                                v.as_array()
                                    .unwrap()
                                    .iter()
                                    .filter(|v| !v.is_null())
                                    .cloned()
                                    .collect(),
                            )
                        } else {
                            v.clone()
                        };
                    }
                }
            }
            _ => bail!("不支持该参数类型"),
        }
        Ok(node)
    }
}

// Keep v0.5's plain-text input only when it loses no dynamic fields.
fn legacy(groups: &Map<String, Value>) -> Option<(String, String, bool)> {
    if groups.len() != 1 {
        return None;
    }
    let (location, group) = groups.iter().next()?;
    let fields = group.get("properties")?.as_object()?;
    if location != "body" {
        let (name, spec) = fields.iter().next()?;
        if fields.len() == 1
            && spec.as_object()?.len() == 1
            && matches!(
                spec["type"].as_str(),
                Some("string" | "integer" | "number" | "boolean")
            )
        {
            return Some((name.clone(), String::new(), location == "path"));
        }
        return None;
    }
    if group["nullable"] == true {
        return None;
    }
    let mut dynamic = None;
    let mut constants = Map::new();
    for (name, spec) in fields {
        let fixed = spec.get("const").or_else(|| {
            spec["enum"]
                .as_array()
                .filter(|a| a.len() == 1)
                .map(|a| &a[0])
        });
        if spec["type"] == "string"
            && fixed.is_none()
            && (spec.as_object()?.len() == 1
                || (fields.len() == 1
                    && spec.get("default").is_some()
                    && spec.as_object()?.len() == 2))
        {
            if dynamic.replace(name).is_some() {
                return None;
            }
        } else {
            constants.insert(name.clone(), fixed.or_else(|| spec.get("default"))?.clone());
        }
    }
    let name = dynamic?;
    if constants.is_empty() {
        return Some((name.clone(), String::new(), false));
    }
    constants.insert(name.clone(), json!("{{input}}"));
    Some((String::new(), Value::Object(constants).to_string(), false))
}

// Only collect field paths declared by successful JSON responses. Unsupported
// response schemas must not break import of an otherwise usable operation.
#[derive(Default)]
struct Outputs<'a> {
    paths: BTreeSet<String>,
    stack: Vec<&'a Value>,
    nodes: usize,
    bytes: usize,
}

impl<'a> Outputs<'a> {
    fn full(&self) -> bool {
        self.nodes >= mapping::MAX_NODES || self.paths.len() >= tools::MAX_OUTPUTS
    }

    fn collect(&mut self, doc: &'a Value, raw: &'a Value, path: &str) {
        if self.full() || self.stack.len() >= mapping::MAX_DEPTH || path.len() > 512 {
            return;
        }
        self.nodes += 1;
        let Ok(schema) = deref(doc, raw) else { return };
        if !schema.is_object()
            || raw["writeOnly"] == true
            || schema["writeOnly"] == true
            || schema["format"] == "password"
            || self.stack.iter().any(|s| std::ptr::eq(*s, schema))
        {
            return;
        }
        self.stack.push(schema);
        if let Some(union) = schema.get("anyOf").or_else(|| schema.get("oneOf")) {
            // Optional object wrappers (T | null) are common in generated specs.
            // Do not invent a branch for arbitrary unions.
            if let Some([a, b]) = union.as_array().map(Vec::as_slice) {
                match (a["type"] == "null", b["type"] == "null") {
                    (false, true) => self.collect(doc, a, path),
                    (true, false) => self.collect(doc, b, path),
                    _ => (),
                }
            }
        } else if let Some(parts) = schema["allOf"].as_array() {
            for part in parts.iter().take(16) {
                self.collect(doc, part, path);
            }
        }
        if let Some(props) = schema["properties"].as_object() {
            for (name, child) in props.iter().take(mapping::MAX_NODES) {
                if self.full() {
                    break;
                }
                if mapping::field_name(name).is_err() {
                    continue;
                }
                let key = name.replace('~', "~0").replace('/', "~1");
                self.collect(doc, child, &format!("{path}/{key}"));
            }
        } else if !path.is_empty()
            && schema.get("allOf").is_none()
            && schema.get("anyOf").is_none()
            && schema.get("oneOf").is_none()
            && schema["type"] != "object"
            && schema["type"] != "null"
            && self.bytes + path.len() <= tools::OUTPUT_BYTES
            && self.paths.insert(path.into())
        {
            // Arrays are values. No particular element is guaranteed to exist.
            self.bytes += path.len();
        }
        self.stack.pop();
    }
}

fn json_mime(raw: &str) -> bool {
    let mime = raw
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    mime == "application/json" || mime.ends_with("+json")
}

fn output_fields(doc: &Value, op: &Value, swagger: bool) -> BTreeSet<String> {
    let mut out = Outputs::default();
    let Some(responses) = op["responses"].as_object() else {
        return out.paths;
    };
    if swagger
        && let Some(produces) = op.get("produces").or_else(|| doc.get("produces"))
        && !produces
            .as_array()
            .is_some_and(|types| types.iter().filter_map(Value::as_str).any(json_mime))
    {
        return out.paths;
    }
    for (status, raw) in responses.iter().take(128) {
        if out.full() {
            break;
        }
        if !(status.eq_ignore_ascii_case("2XX")
            || matches!(status.as_bytes(), [b'2', b'0'..=b'9', b'0'..=b'9']))
        {
            continue;
        }
        let Ok(reply) = deref(doc, raw) else { continue };
        if swagger {
            out.collect(doc, &reply["schema"], "");
        } else if let Some(media) = reply["content"].as_object() {
            for (mime, body) in media.iter().take(16) {
                if json_mime(mime) {
                    out.collect(doc, &body["schema"], "");
                }
            }
        }
    }
    out.paths
}

struct ContextSpec<'a> {
    doc: &'a Value,
    swagger: bool,
    overridden: bool,
    root: String,
}

impl ContextSpec<'_> {
    fn registration(&self, path: &str, item: &Value, method: &str, op: &Value) -> Result<Value> {
        ensure!(
            matches!(method, "GET" | "POST" | "PUT" | "PATCH"),
            "仅支持 GET、POST、PUT 和 PATCH"
        );
        ensure!(op.is_object(), "操作定义格式错误");
        ensure!(
            path.starts_with('/')
                && !path.starts_with("//")
                && !path.contains(['#', '?', '\\'])
                && !path.split('/').any(|s| matches!(
                    s.to_ascii_lowercase().replace("%2e", ".").as_str(),
                    "." | ".."
                )),
            "路径须以 / 开头且不能带查询、片段或点段"
        );
        let doc = self.doc;
        let local = [op, item].into_iter().find(|v| v.get("servers").is_some());
        let server = match local {
            Some(v) if !self.overridden && !self.swagger => server(v)?,
            _ => self.root.clone(),
        };
        ensure!(!server.is_empty(), "请填写完整的服务器前缀");
        let params = parameters(doc, item, op)?;
        let mut expand = Expand {
            doc,
            nodes: 0,
            bytes: 0,
        };
        let mut groups = Map::new();
        let mut body = None;
        for p in params {
            let location = p["in"].as_str().context("参数位置无效")?;
            if self.swagger && location == "body" {
                ensure!(
                    body.replace(&p["schema"]).is_none(),
                    "写入只支持一个 JSON 请求体"
                );
                continue;
            }
            ensure!(
                matches!(location, "query" | "path"),
                "仅支持路径、查询和 JSON 请求体参数，不能导入请求头或 Cookie"
            );
            let name = p["name"].as_str().context("缺少参数名")?;
            mapping::field_name(name)?;
            let style = if location == "path" { "simple" } else { "form" };
            ensure!(
                p.get("style").is_none_or(|s| s == style),
                "不支持该参数的序列化方式"
            );
            let mut spec = expand.node(if self.swagger { p } else { &p["schema"] }, 2)?;
            // Absent optional query values are omitted on the wire. HTTP
            // query parameters have no portable representation for JSON null.
            if location == "query" {
                spec.as_object_mut().unwrap().remove("nullable");
            }
            if spec["type"] == "array" {
                ensure!(location == "query", "路径参数必须是标量");
                let explode = if self.swagger {
                    match p["collectionFormat"].as_str().unwrap_or("csv") {
                        "multi" => true,
                        "csv" => false,
                        _ => bail!("查询数组仅支持 multi 或 csv"),
                    }
                } else {
                    p["explode"].as_bool().unwrap_or(true)
                };
                spec["explode"] = json!(explode);
            }
            let section = groups
                .entry(location)
                .or_insert_with(|| json!({"type":"object","properties":{},"required":[]}));
            section["properties"][name] = spec;
            if location == "path" || p["required"] == true {
                section["required"]
                    .as_array_mut()
                    .unwrap()
                    .push(json!(name));
            }
        }
        if self.swagger {
            if body.is_some()
                && let Some(consumes) = op.get("consumes").or_else(|| doc.get("consumes"))
            {
                ensure!(
                    consumes
                        .as_array()
                        .is_some_and(|a| a.iter().any(|m| m == "application/json")),
                    "该操作不接受 application/json"
                );
            }
        } else if let Some(raw) = op.get("requestBody") {
            let request = deref(doc, raw)?;
            body = Some(
                request["content"]["application/json"]
                    .get("schema")
                    .context("缺少 application/json 请求体定义")?,
            );
        }
        if let Some(schema) = body {
            ensure!(method != "GET", "GET 不能使用 JSON 请求体");
            groups.insert("body".into(), expand.node(schema, 1)?);
        }
        ensure!(!groups.is_empty(), "请声明路径、查询或 JSON 请求体参数");
        let mut reg = json!({"method":method,"url":format!("{server}{path}"),"input_field":"","body_template":"",
            "path_param":false,"result_pointer":"","requires_token":auth(doc,op,self.swagger)?,"mcp_tool":""});
        let mapped = Value::Object(groups);
        mapping::validate(&mapped, reg["url"].as_str().unwrap(), method)?;
        if let Some((field, template, path_param)) = legacy(mapped.as_object().unwrap()) {
            reg["input_field"] = json!(field);
            reg["body_template"] = json!(template);
            reg["path_param"] = json!(path_param);
        } else {
            reg["request_schema"] = mapped;
        }
        // The same validation runs again in the import transaction.
        let (name, description) = labels(op, path, method);
        reg["name"] = json!(name);
        reg["description"] = json!(description);
        reg["output_fields"] = json!(output_fields(doc, op, self.swagger));
        let url = tools::validate(&serde_json::from_value(reg.clone())?)?;
        reg["url"] = json!(url);
        Ok(reg)
    }
}

fn labels(op: &Value, path: &str, method: &str) -> (String, String) {
    let raw = op["summary"]
        .as_str()
        .or_else(|| op["operationId"].as_str())
        .unwrap_or_default()
        .trim();
    let fallback = format!("{method} {path}");
    let name = if raw.is_empty() { &fallback } else { raw };
    let name = name.chars().filter(|c| !c.is_control()).take(64).collect();
    let desc = op["description"]
        .as_str()
        .unwrap_or_default()
        .chars()
        .take(1000)
        .collect();
    (name, desc)
}

/// Reuse the same field mappings as importing the bundled OpenAPI file.
pub(crate) fn bundled_action(
    spec: &'static str,
    base_url: String,
    method: &str,
    path: &str,
) -> Result<tools::Registration> {
    let preview = inspect(Spec {
        spec: spec.into(),
        base_url: Some(base_url),
    })?;
    let operation = preview["operations"]
        .as_array()
        .and_then(|ops| {
            ops.iter()
                .find(|op| op["method"] == method && op["path"] == path)
        })
        .context("预置操作不存在")?;
    serde_json::from_value(operation["registration"].clone()).context("预置操作参数不完整")
}

pub(crate) fn bundled_operations(document: &str, base_url: &str) -> Result<Value> {
    inspect(Spec {
        spec: document.into(),
        base_url: Some(base_url.into()),
    })
}

fn inspect(input: Spec) -> Result<Value> {
    let doc = parse(&input.spec)?;
    let swagger = doc["swagger"] == "2.0" || doc["swagger"].as_f64() == Some(2.0);
    ensure!(
        swagger || doc["openapi"].as_str().is_some_and(|s| s.starts_with("3.")),
        "仅支持 OpenAPI 3.x 和 Swagger 2.0"
    );
    let override_base = input.base_url.as_deref().unwrap_or_default().trim();
    let root = if !override_base.is_empty() {
        base(override_base)?
    } else if swagger {
        swagger_base(&doc).unwrap_or_default()
    } else {
        server(&doc).unwrap_or_default()
    };
    let ctx = ContextSpec {
        doc: &doc,
        swagger,
        overridden: !override_base.is_empty(),
        root,
    };
    let paths = doc["paths"].as_object().context("缺少 paths 对象")?;
    ensure!(paths.len() <= 500, "路径数量超过 500");
    let mut ops = vec![];
    for (path, raw) in paths {
        if path.starts_with("x-") {
            continue;
        }
        ensure!(path.len() <= 2048, "路径过长");
        let item = match deref(&doc, raw) {
            Ok(item) => item,
            Err(e) => {
                ops.push(json!({"method":"","name":path,"description":"","path":path,"registration":null,"reason":e.to_string()}));
                continue;
            }
        };
        for method in [
            "get", "post", "put", "patch", "delete", "head", "options", "trace", "query",
        ] {
            let Some(op) = item.get(method) else { continue };
            let method = method.to_ascii_uppercase();
            let (name, description) = labels(op, path, &method);
            let (registration, reason) = match ctx.registration(path, item, &method, op) {
                Ok(v) => (v, String::new()),
                Err(e) => (Value::Null, e.to_string()),
            };
            let example = registration.get("request_schema").map(mapping::example);
            ops.push(json!({"method":method,"path":path,"name":name,"description":description,"reason":reason,"registration":registration,"input_example":example}));
            ensure!(ops.len() <= 500, "操作数量超过 500");
        }
    }
    ensure!(
        !ops.is_empty() && ops.len() <= 500,
        "文档需要 1 到 500 个操作"
    );
    Ok(json!({"base_url":ctx.root,"operations":ops}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn inspect_text(spec: &str, base: Option<&str>) -> Result<Value> {
        inspect(Spec {
            spec: spec.to_owned(),
            base_url: base.map(str::to_owned),
        })
    }

    #[test]
    fn response_fields_follow_local_refs_without_samples_or_credentials() -> Result<()> {
        let spec = r#"
openapi: 3.1.0
components:
  responses:
    Ok:
      content:
        application/vnd.order+json; charset=utf-8:
          schema:
            properties:
              data:
                anyOf: [{$ref: '#/components/schemas/Order'}, {type: 'null'}]
        text/plain:
          schema: {properties: {wrongMime: {type: string}}}
  schemas:
    Order:
      allOf:
        - properties:
            sku: {type: string, example: do-not-copy, default: keep-private}
            a~/b: {type: integer}
            ids: {type: array, items: {type: integer}}
        - properties:
            token: {type: string}
            pin: {type: string, format: password}
            note: {type: string, writeOnly: true}
            other: {$ref: 'https://example.invalid/other.json'}
            loop: {$ref: '#/components/schemas/Order'}
paths:
  /orders:
    get:
      parameters: [{in: query, name: q, schema: {type: string}}]
      responses:
        200: {$ref: '#/components/responses/Ok'}
        2XX: {$ref: '#/components/responses/Ok'}
        404:
          content:
            application/json:
              schema: {properties: {error: {type: string}}}
"#;
        let result = inspect_text(spec, Some("http://localhost:9000"))?;
        assert_eq!(
            result["operations"][0]["registration"]["output_fields"],
            json!(["/data/a~0~1b", "/data/ids", "/data/sku"])
        );
        for private in ["do-not-copy", "keep-private", "example.invalid"] {
            assert!(!result.to_string().contains(private));
        }
        Ok(())
    }

    #[test]
    fn swagger_output_limits_and_media_override() {
        let props: Map<_, _> = (0..500)
            .map(|i| (format!("k{i}"), json!({"type":"string"})))
            .collect();
        let doc = json!({"produces":["text/xml"]});
        let mut op = json!({"responses":{"201":{"schema":{"properties":props}}}});
        assert!(output_fields(&doc, &op, true).is_empty());
        op["produces"] = json!(["application/json"]);
        assert_eq!(output_fields(&doc, &op, true).len(), tools::MAX_OUTPUTS);
        let prefix = "a".repeat(120);
        let props = op["responses"]["201"]["schema"]["properties"].take();
        op["responses"]["201"]["schema"]["properties"] =
            json!({&prefix:{"properties":{&prefix:{"properties":props}}}});
        let fields = output_fields(&doc, &op, true);
        assert!(!fields.is_empty() && fields.len() < tools::MAX_OUTPUTS);
        assert!(fields.iter().map(String::len).sum::<usize>() <= tools::OUTPUT_BYTES);
    }

    #[test]
    fn swagger_yaml_accepts_numeric_response_codes_and_local_refs() -> Result<()> {
        let spec = r#"
swagger: '2.0'
host: localhost:8080
schemes: [http]
basePath: /api/
consumes: [application/json]
parameters:
  Query: {name: q, in: query, type: string}
definitions:
  Ticket:
    type: object
    properties:
        text: {type: string, default: ''}
paths:
  /orders:
    get:
      operationId: ordersLookup
      parameters: [{$ref: '#/parameters/Query'}]
      responses:
        200: {description: ok}
  /tickets:
    post:
      parameters:
        - name: body
          in: body
          schema: {$ref: '#/definitions/Ticket'}
"#;
        let result = inspect_text(spec, None)?;
        assert_eq!(result["base_url"], "http://127.0.0.1:8080/api");
        let ops = &result["operations"];
        assert_eq!(ops[0]["registration"]["name"], "ordersLookup");
        assert_eq!(ops[0]["registration"]["input_field"], "q");
        assert_eq!(
            ops[1]["registration"]["url"],
            "http://127.0.0.1:8080/api/tickets"
        );
        assert_eq!(ops[1]["registration"]["input_field"], "text");
        Ok(())
    }

    #[test]
    fn openapi_previews_bearer_path_and_constant_body_without_examples() -> Result<()> {
        let spec=json!({
            "openapi":"3.1.0", "servers":[{"url":"https://example.invalid/v1"}],
            "security":[{"bearer":[]}],
            "components":{
                "securitySchemes":{"bearer":{"type":"http","scheme":"bearer"}},
                "schemas":{
                    "Ticket":{"type":"object","required":["title","project"],"properties":{
                        "title":{"type":"string","example":"do-not-copy"},
                        "project":{"type":"string","const":"ops"},
                        "priority":{"type":"integer","default":2}
                    }}
                }
            },
            "paths":{
                "/orders/{id}":{
                    "parameters":[{"name":"id","in":"path","required":true,"schema":{"type":"integer"}}],
                    "get":{"summary":"查询订单","servers":[{"url":"https://example.invalid/v2"}]},
                    "delete":{}
                },
                "/tickets":{"patch":{"security":[],"requestBody":{"content":{
                    "application/json":{"schema":{"$ref":"#/components/schemas/Ticket"}}
                }}}}
            }
        }).to_string();
        let result = inspect_text(&spec, None)?;
        let ops = &result["operations"];
        let read = &ops[0]["registration"];
        assert_eq!(read["url"], "https://example.invalid/v2/orders/{id}");
        assert_eq!(read["requires_token"], true);
        assert_eq!(read["path_param"], true);
        assert!(read.get("token").is_none());
        assert_eq!(ops[1]["method"], "DELETE");
        assert!(!ops[1]["reason"].as_str().unwrap().is_empty());
        assert!(ops[1]["registration"].is_null());
        let write = &ops[2]["registration"];
        assert_eq!(write["requires_token"], false);
        let body: Value = serde_json::from_str(write["body_template"].as_str().unwrap())?;
        assert_eq!(
            body,
            json!({"title":"{{input}}","project":"ops","priority":2})
        );
        assert!(!result.to_string().contains("do-not-copy"));
        let overridden = inspect_text(&spec, Some("https://example.invalid/v3/"))?;
        assert_eq!(
            overridden["operations"][0]["registration"]["url"],
            "https://example.invalid/v3/orders/{id}"
        );
        Ok(())
    }

    #[test]
    fn rejects_unusable_refs_auth_and_ambiguous_parameters_per_operation() -> Result<()> {
        let spec = r#"
openapi: 3.0.3
components:
  parameters:
    A: {$ref: '#/components/parameters/B'}
    B: {$ref: '#/components/parameters/A'}
paths:
  /loop:
    get: {parameters: [{$ref: '#/components/parameters/A'}]}
  /remote:
    get: {parameters: [{$ref: 'https://example.invalid/order.json'}]}
  /multi:
    get:
      parameters:
        - {in: query, name: q, schema: {type: string}}
        - {in: header, name: version, schema: {type: integer}}
  /secret:
    post:
      requestBody:
        content:
          application/json:
            schema:
              properties:
                title: {type: string}
                api_key: {type: string, default: do-not-copy}
  /token:
    get:
      parameters:
        - {in: query, name: access_token, schema: {type: string}}
"#;
        let result = inspect_text(spec, Some("http://localhost:9000"))?;
        assert!(!result.to_string().contains("do-not-copy"));
        let ops = result["operations"].as_array().unwrap();
        assert_eq!(ops.len(), 5);
        for op in ops {
            assert!(op["registration"].is_null());
            assert!(!op["reason"].as_str().unwrap().is_empty());
        }
        assert!(inspect_text(spec, Some("https://name:pass@example.invalid")).is_err());
        Ok(())
    }

    #[test]
    fn sizes_aliases_and_invalid_documents_are_bounded() {
        for text in [
            "",
            "not a spec",
            "openapi: 3.0.0\npaths: {}",
            "root: &node [*node]",
        ] {
            assert!(inspect_text(text, None).is_err());
        }
        assert!(inspect_text(&"x".repeat(1024 * 1024 + 1), None).is_err());
        assert!(parse("x: &node [1]\ny: *node").is_err());
        assert!(parse("description: |\n  **Bold** docs, accepts */*").is_ok());
    }

    #[test]
    fn generated_nullable_unions_keep_their_type() -> Result<()> {
        let src = json!({"type":"object","properties":{
            "count":{"anyOf":[{"type":"integer","minimum":1},{"type":"null"}],"default":2},
            "note":{"oneOf":[{"type":"null"},{"type":"string"}]}
        }});
        let mut expand = Expand {
            doc: &src,
            nodes: 0,
            bytes: 0,
        };
        let body = expand.node(&src, 1)?;
        assert_eq!(
            body["properties"]["count"],
            json!({"type":"integer","minimum":1,"nullable":true,"default":2})
        );
        assert_eq!(
            body["properties"]["note"],
            json!({"type":"string","nullable":true})
        );
        assert!(
            expand
                .node(&json!({"anyOf":[{"type":"number"},{"type":"string"}]}), 1)
                .is_err()
        );
        Ok(())
    }

    #[test]
    fn swagger_body_and_openapi_nested_ref_limits() -> Result<()> {
        let spec = r#"
swagger: '2.0'
paths:
  /items/{id}:
    put:
      parameters:
        - {name: id, in: path, type: integer, required: true}
        - {name: flags, in: query, type: array, items: {type: integer}}
        - {name: data, in: body, schema: {$ref: '#/definitions/Order'}}
definitions:
  Order:
    allOf:
      - {type: object, properties: {region: {type: string}}}
      - {type: object, properties: {count: {type: integer}, items: {type: array, items: {type: boolean}}}}
"#;
        let doc = inspect_text(spec, Some("https://example.invalid"))?;
        let op = &doc["operations"][0];
        assert_eq!(op["reason"], "");
        let schema = &op["registration"]["request_schema"];
        assert_eq!(schema["query"]["properties"]["flags"]["explode"], false);
        let sample: Value = serde_json::from_str(op["input_example"].as_str().unwrap())?;
        assert_eq!(
            sample["body"],
            json!({"region":"text","count":1,"items":[false]})
        );
        for change in [
            "{$ref: '#/definitions/Order'}",
            "{type: object, properties: {apiKey: {type: string}}}",
            "{$ref: 'https://example.invalid/external'}",
        ] {
            let problematic = spec.replace("{type: boolean}", change);
            let result = inspect_text(&problematic, Some("https://example.invalid"))?;
            let row = &result["operations"][0];
            assert!(row["registration"].is_null() && row["reason"] != "");
        }
        Ok(())
    }
}
