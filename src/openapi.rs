//! Local OpenAPI preview. This module never opens sockets, fetches references,
//! or submits examples. The client selects the resulting registrations.
use crate::{Reply, tools};
use anyhow::{Context, Result, anyhow, bail, ensure};
use axum::Json;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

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

fn body_fields(doc: &Value, schema: &Value) -> Result<(String, String)> {
    let schema = deref(doc, schema)?;
    ensure!(
        schema.get("type").is_none() || schema["type"] == "object",
        "请求体必须为 JSON 对象"
    );
    let fields = schema["properties"]
        .as_object()
        .context("缺少 JSON 对象字段定义")?;
    ensure!(fields.len() <= 64, "请求体字段超过 64 个");
    let required = match schema.get("required") {
        Some(v) => v.as_array().context("required 应为字段名数组")?.as_slice(),
        None => &[],
    };
    ensure!(
        required.len() <= 64
            && required
                .iter()
                .all(|k| k.as_str().is_some_and(|k| fields.contains_key(k))),
        "必填字段定义不完整"
    );
    let mut body = Map::new();
    let mut candidates = Vec::new();
    let mut with_defaults = Vec::new();
    for (name, raw) in fields {
        ensure!(
            name.len() <= 128 && !name.trim().is_empty() && name.trim() == name,
            "请求字段名无效"
        );
        let field = deref(doc, raw)?;
        if field["readOnly"] == true {
            continue;
        }
        let mandatory = required.iter().any(|k| k == name);
        ensure!(
            !tools::auth_key(name) && field["format"] != "password",
            "含鉴权或凭据字段，不能自动导入"
        );
        let fixed = field.get("const").or_else(|| {
            field["enum"]
                .as_array()
                .filter(|a| a.len() == 1)
                .map(|a| &a[0])
        });
        let text_field = field["type"] == "string" && field["format"] != "binary";
        if let Some(v) = fixed.or_else(|| field.get("default")) {
            ensure!(
                !v.is_array()
                    && !v.is_object()
                    && v.as_str()
                        .is_none_or(|s| s.len() <= 2048 && !s.contains("{{") && !s.contains("}}")),
                "仅支持简单标量默认值"
            );
            if fixed.is_none() && text_field {
                with_defaults.push((name, mandatory));
            }
            body.insert(name.clone(), v.clone());
        } else if text_field {
            candidates.push((name, mandatory));
        } else if mandatory {
            bail!("必填字段需要静态默认值或字符串输入");
        }
    }
    // Generators often set default: "" on the sole input. A default can
    // be overridden, unlike a const or a singleton enum.
    if candidates.is_empty() {
        candidates = with_defaults;
    }
    if candidates.iter().any(|(_, required)| *required) {
        candidates.retain(|(_, required)| *required);
    }
    ensure!(
        candidates.len() == 1,
        "需有一个明确的字符串输入字段，其他必填字段需有固定值"
    );
    let name = candidates[0].0;
    body.remove(name);
    if body.is_empty() {
        return Ok((name.clone(), String::new()));
    }
    body.insert(name.clone(), Value::String("{{input}}".into()));
    Ok((String::new(), Value::Object(body).to_string()))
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
        let mut path_param = false;
        let (field, template) = if method == "GET" {
            ensure!(
                op.get("requestBody").is_none() && params.len() == 1,
                "GET 需要单个查询或路径参数"
            );
            let p = params[0];
            path_param = p["in"] == "path";
            ensure!(path_param || p["in"] == "query", "GET 只支持查询或路径参数");
            let style = if path_param { "simple" } else { "form" };
            ensure!(
                p.get("style").is_none_or(|s| s == style),
                "不支持该 GET 参数的序列化方式"
            );
            let schema = if self.swagger {
                p
            } else {
                deref(doc, &p["schema"])?
            };
            ensure!(
                matches!(
                    schema["type"].as_str(),
                    Some("string" | "number" | "integer" | "boolean")
                ),
                "GET 只支持简单参数"
            );
            let name = p["name"].as_str().context("缺少字段名")?;
            ensure!(
                !tools::auth_key(name) && schema["format"] != "password",
                "不能将凭据作为 GET 参数"
            );
            (name.to_owned(), String::new())
        } else {
            let schema = if self.swagger {
                ensure!(
                    params.len() == 1 && params[0]["in"] == "body",
                    "写入只支持一个 JSON 请求体"
                );
                if let Some(consumes) = op.get("consumes").or_else(|| doc.get("consumes")) {
                    ensure!(
                        consumes
                            .as_array()
                            .is_some_and(|a| a.iter().any(|m| m == "application/json")),
                        "该操作不接受 application/json"
                    );
                }
                &params[0]["schema"]
            } else {
                ensure!(params.is_empty(), "写入不支持额外的查询、路径或请求头参数");
                let body = deref(doc, &op["requestBody"])?;
                body["content"]["application/json"]
                    .get("schema")
                    .context("缺少 application/json 请求体定义")?
            };
            body_fields(doc, schema)?
        };
        let mut reg = json!({"method":method,"url":format!("{server}{path}"),"input_field":field,
            "body_template":template,"path_param":path_param,"result_pointer":"",
            "requires_token":auth(doc,op,self.swagger)?,"mcp_tool":""});
        // The same validation runs again in the import transaction.
        let (name, description) = labels(op, path, method);
        reg["name"] = json!(name);
        reg["description"] = json!(description);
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
            ops.push(json!({"method":method,"path":path,"name":name,"description":description,"reason":reason,"registration":registration}));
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
                        "note":{"type":"string"},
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
}
