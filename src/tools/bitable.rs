//! A Feishu Base grant identifies one table, one direction, and a closed list
//! of column mappings. Runtime inputs never select a different table or field.
use super::{Registration, Tool, parameters};
use anyhow::{Context, Result, ensure};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashSet;

pub(super) const GET: &str = "bitable_get";
pub(super) const CREATE: &str = "bitable_create";
const PREFIX: &str = "https://open.feishu.cn/open-apis/bitable/v1/apps/";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Table {
    app_token: String,
    table_id: String,
    name: String,
    fields: Vec<Field>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Field {
    column: String,
    alias: String,
    kind: String,
    #[serde(default)]
    read: bool,
    #[serde(default)]
    write: bool,
}

fn identifier(s: &str, prefix: &str) -> bool {
    s.starts_with(prefix)
        && s.len() > prefix.len()
        && s.len() <= 100
        && s.bytes().all(|b| b.is_ascii_alphanumeric())
}

impl Table {
    pub(super) fn validate(&self, read: bool, write: bool) -> Result<()> {
        ensure!(
            identifier(&self.app_token, "") && identifier(&self.table_id, "tbl"),
            "请核对多维表格标识和 tbl 开头的数据表编号，请勿填写应用密钥或完整链接"
        );
        let label = |s: &str| {
            !s.is_empty()
                && s.trim() == s
                && s.chars().count() <= 40
                && !s.chars().any(char::is_control)
        };
        ensure!(label(&self.name), "请给数据表填写 1 至 40 字的业务名称");
        ensure!(
            (1..=16).contains(&self.fields.len()),
            "每次接入 1 至 16 个表格字段"
        );
        let mut aliases = HashSet::new();
        let mut columns = HashSet::new();
        for f in &self.fields {
            parameters::field_name(&f.column)?;
            parameters::field_name(&f.alias)?;
            ensure!(
                label(&f.column)
                    && label(&f.alias)
                    && f.alias.chars().all(|c| c.is_alphanumeric() || c == '_')
                    && !matches!(
                        f.alias.to_ascii_lowercase().as_str(),
                        "id" | "record_id" | "body" | "query" | "path" | "fields"
                    ),
                "请用 1 至 40 字的列名和业务字段，业务字段仅限中文、字母、数字和下划线，不能使用保留名 id、record_id、body、query、path、fields"
            );
            ensure!(
                columns.insert(&f.column) && aliases.insert(f.alias.to_lowercase()),
                "飞书列名和业务字段不能重复"
            );
            ensure!(
                matches!(f.kind.as_str(), "string" | "number" | "boolean"),
                "只支持文本、数字和复选框"
            );
            ensure!(
                (f.read || f.write) && (!f.read || read) && (!f.write || write),
                "请核对每个字段的读写用途与上方勾选的操作"
            );
        }
        ensure!(
            read == self.fields.iter().any(|f| f.read)
                && write == self.fields.iter().any(|f| f.write),
            "每项选中的操作至少要指定一个字段"
        );
        Ok(())
    }

    // Do not put the other operation's private columns into a saved tool or
    // approval snapshot when an administrator installs both in one dialog.
    pub(super) fn scope(&self, preset: &str) -> Option<Self> {
        if !matches!(preset, GET | CREATE) {
            return None;
        }
        let mut table = self.clone();
        table.fields.retain_mut(|f| {
            f.read &= preset == GET;
            f.write &= preset == CREATE;
            f.read || f.write
        });
        Some(table)
    }

    pub(super) fn registration(&self, preset: &str) -> Result<Registration> {
        ensure!(matches!(preset, GET | CREATE), "请选择多维表格操作");
        let read = preset == GET;
        self.validate(read, !read)?;
        let mut url = format!(
            "{PREFIX}{}/tables/{}/records",
            self.app_token, self.table_id
        );
        let mut output = vec!["/id".to_owned()];
        let (name, method, schema) = if read {
            url.push_str("/batch_get");
            output.extend(self.fields.iter().map(|f| format!("/{}", f.alias)));
            (
                "查询飞书记录",
                "GET",
                json!({"query":{"type":"object","required":["record_id"],
                "properties":{"record_id":{"type":"string","minLength":4,"maxLength":100}}}}),
            )
        } else {
            let props: Map<_, _> = self
                .fields
                .iter()
                .map(|f| (f.alias.clone(), f.spec()))
                .collect();
            let names: Vec<_> = props.keys().collect();
            (
                "新增飞书记录",
                "POST",
                json!({"body":{"type":"object","required":names,"properties":props}}),
            )
        };
        let keys = self
            .fields
            .iter()
            .map(|f| f.alias.as_str())
            .collect::<Vec<_>>()
            .join("、");
        Ok(Registration {
            name: format!("{name} · {}", self.name),
            description: if read {
                format!("按记录编号查多维表格，仅返回编号和{keys}。")
            } else {
                format!("审批后在多维表格新增一行，写入{keys}，返回新记录编号。")
            },
            url,
            method: method.into(),
            input_field: String::new(),
            body_template: String::new(),
            path_param: false,
            mcp_tool: String::new(),
            result_pointer: None,
            request_schema: Some(schema),
            requires_token: true,
            token: None,
            output_fields: output,
        })
    }
}

impl Field {
    fn spec(&self) -> Value {
        if self.kind == "string" {
            json!({"type":"string","minLength":1,"maxLength":2000})
        } else {
            json!({"type":self.kind})
        }
    }

    fn check(&self, v: &Value) -> Result<()> {
        parameters::scalar(&self.spec(), v)
            .with_context(|| format!("请核对「{}」列的类型和值", self.column))?;
        if let Some(s) = v.as_str() {
            ensure!(!s.trim().is_empty(), "请填写「{}」", self.alias);
        }
        Ok(())
    }
}

pub(super) fn checked(tool: &Tool) -> Result<&Table> {
    let table = tool.bitable.as_ref().context("请重新接入多维表格")?;
    let reg = table.registration(&tool.preset)?;
    ensure!(
        reg.url == tool.url
            && reg.method == tool.method
            && reg.request_schema == tool.request_schema
            && reg.output_fields == tool.output_fields
            && tool.requires_token
            && tool.mcp_tool.is_empty()
            && !tool.path_param
            && tool.input_field.is_empty()
            && tool.body_template.is_empty()
            && tool.result_pointer.is_empty(),
        "多维表格绑定已变化，请重新核对授权"
    );
    Ok(table)
}

fn record_id(url: &Url) -> Result<String> {
    let mut pairs = url.query_pairs();
    let (key, id) = pairs.next().context("请填写飞书记录编号")?;
    ensure!(
        pairs.next().is_none() && key == "record_id" && identifier(&id, "rec"),
        "请填写 rec 开头的飞书记录编号"
    );
    Ok(id.into_owned())
}

// ForgeMind treats lookups as GETs. Only this server-owned, fixed Base
// endpoint uses a read-only POST on the wire. No user payload is forwarded.
pub(super) fn lookup_body(tool: &Tool, url: &mut Url) -> Result<String> {
    checked(tool)?;
    let id = record_id(url)?;
    url.set_query(None);
    ensure!(
        tool.preset == GET
            && url.as_str() == tool.url
            && url.path().ends_with("/records/batch_get"),
        "只允许调用指定的飞书记录查询接口"
    );
    Ok(json!({"record_ids":[id],"with_shared_url":false,"automatic_fields":false}).to_string())
}

pub(super) fn map_request(tool: &Tool, url: &Url, body: &mut Option<String>) -> Result<()> {
    let table = checked(tool)?;
    if tool.preset == GET {
        let id = record_id(url)?;
        ensure!(
            url.as_str() == format!("{}?record_id={id}", tool.url) && body.is_none(),
            "飞书记录地址与授权范围不符"
        );
    } else {
        ensure!(url.as_str() == tool.url, "飞书数据表与授权范围不符");
        let values: Value = serde_json::from_str(body.as_deref().context("缺少写入字段")?)?;
        let mut fields = Map::new();
        for f in &table.fields {
            let value = &values[&f.alias];
            f.check(value)?;
            fields.insert(f.column.clone(), value.clone());
        }
        *body = Some(json!({"fields":fields}).to_string());
    }
    Ok(())
}

// Feishu takes a UUID in the query, while the workflow engine reconstructs
// its stable key from the random tool identifier and the run number.
pub(super) fn client_token(key: &str) -> String {
    let mut bytes = Sha256::digest(key.as_bytes());
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex = format!("{bytes:x}");
    format!(
        "{}-{}-{}-{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    )
}

pub(super) fn project(tool: &Tool, data: &Value, url: &Url) -> Result<Value> {
    let table = checked(tool)?;
    let record = if tool.preset == CREATE {
        &data["record"]
    } else {
        let empty = |v: &Value| v.is_null() || v.as_array().is_some_and(Vec::is_empty);
        ensure!(
            empty(&data["forbidden_record_ids"])
                && empty(&data["absent_record_ids"])
                && data["records"].as_array().is_some_and(|r| r.len() == 1),
            "飞书未返回唯一可读记录，请核对编号和行权限"
        );
        &data["records"][0]
    };
    let id = record["record_id"]
        .as_str()
        .filter(|v| identifier(v, "rec"))
        .context("飞书未返回有效的记录编号")?;
    let mut result = json!({"id":id});
    if tool.preset == CREATE {
        return Ok(result);
    }
    ensure!(record_id(url)? == id, "飞书返回的记录编号与查询不符");
    for f in &table.fields {
        let value = &record["fields"][&f.column];
        // Some text columns arrive as rich text. Accept only ordinary text
        // segments and never propagate user mentions, IDs or linked objects.
        let value = if f.kind == "string"
            && let Some(parts) = value.as_array()
        {
            let mut text = String::new();
            for part in parts {
                ensure!(part["type"] == "text", "请选用普通文本列");
                text.push_str(part["text"].as_str().context("飞书文本列内容无效")?);
            }
            Value::String(text)
        } else {
            value.clone()
        };
        f.check(&value)?;
        result[&f.alias] = value;
    }
    ensure!(
        result.to_string().len() <= super::OUTPUT_BYTES,
        "返回的字段内容过长，请缩小查询范围"
    );
    Ok(result)
}
