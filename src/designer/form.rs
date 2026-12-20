//! Collect the caller's fields once, before the first tool runs. JSON
//! variables retain their types. Only a tool's own arguments reach its API.
use super::{Tool, compiler::variable};
use crate::{
    Flow,
    graph::{Action, Graph, Node},
    practice,
    tools::parameters,
};
use anyhow::Result;
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

#[derive(Serialize)]
pub(super) struct Field {
    pub name: String,
    // Independent systems may both ask for "id". Give the caller distinct
    // input names without changing either connector's parameter name.
    #[serde(skip)]
    pub parameter: Option<String>,
    #[serde(rename = "type")]
    kind: String,
    pub tool_id: String,
    required: bool,
    schema: Value,
    #[serde(skip)]
    sample: Value,
}

#[derive(Serialize)]
pub(super) struct Form {
    #[serde(rename = "input_format")]
    pub format: &'static str,
    #[serde(rename = "input_fields")]
    pub fields: Vec<Field>,
    #[serde(skip)]
    pub sample: String,
}

fn text_field(t: &Tool) -> Field {
    let name = if t.input_field.is_empty() {
        "input"
    } else {
        &t.input_field
    };
    let sample = match (practice::is_demo(t), name) {
        (true, "sku") => "SKU-2",
        (true, _) => "FM2048",
        _ => "",
    };
    Field {
        name: name.to_owned(),
        parameter: None,
        kind: "string".into(),
        tool_id: t.id.clone(),
        required: true,
        schema: json!({"type":"string"}),
        sample: json!(sample),
    }
}

// A single grouped request with duplicate field names or an array at its root
// cannot be represented by a flat form. Keep its original JSON editor.
fn fields(t: &Tool) -> Option<Vec<Field>> {
    let Some(schema) = &t.request_schema else {
        return Some(vec![text_field(t)]);
    };
    let groups = schema.as_object()?;
    let sample: Value = serde_json::from_str(t.input_example.as_deref()?).ok()?;
    let mut fields = Vec::<Field>::new();
    for group in ["path", "query", "body"] {
        let Some(spec) = groups.get(group) else {
            continue;
        };
        let values = if groups.len() == 1 {
            &sample
        } else {
            &sample[group]
        };
        for (name, child) in spec["properties"].as_object()? {
            if child.get("const").is_some() {
                continue;
            }
            if fields.iter().any(|f| &f.name == name)
                || groups.len() > 1 && groups.contains_key(name)
            {
                return None;
            }
            fields.push(Field {
                name: name.clone(),
                parameter: None,
                kind: child["type"].as_str()?.into(),
                tool_id: t.id.clone(),
                required: group == "path"
                    || spec["required"]
                        .as_array()
                        .is_some_and(|r| r.iter().any(|v| v == name)),
                schema: child.clone(),
                sample: values[name].clone(),
            });
        }
    }
    Some(fields)
}

fn separate_inputs(fields: &mut [Field]) -> Result<()> {
    let reserved: HashSet<_> = fields.iter().map(|f| f.name.clone()).collect();
    let mut seen = HashSet::new();
    for f in fields {
        if !seen.insert(f.name.clone()) {
            let mut number = 2;
            loop {
                let alias = format!("{}_{number}", f.name);
                if !reserved.contains(&alias) && seen.insert(alias.clone()) {
                    f.parameter = Some(std::mem::replace(&mut f.name, alias));
                    break;
                }
                number += 1;
            }
        }
        parameters::field_name(&f.name)?;
    }
    Ok(())
}

impl Form {
    pub fn new(first: Option<&Tool>) -> Self {
        let fields = first.and_then(fields).unwrap_or_default();
        let json = first.is_some_and(|t| t.request_schema.is_some());
        let sample = if json {
            first
                .and_then(|t| t.input_example.clone())
                .unwrap_or_default()
        } else {
            fields
                .first()
                .and_then(|f| f.sample.as_str())
                .unwrap_or_default()
                .to_owned()
        };
        let mut form = Self {
            format: if json { "json" } else { "text" },
            fields,
            sample,
        };
        if json && !form.fields.is_empty() {
            form.flatten();
        }
        form
    }

    fn flatten(&mut self) {
        self.format = "json";
        self.sample = Value::Object(
            self.fields
                .iter()
                .map(|f| (f.name.clone(), f.sample.clone()))
                .collect(),
        )
        .to_string();
    }

    pub fn supplement(&mut self, t: &Tool, missing: &[&str]) -> Result<()> {
        let mut available = fields(t).unwrap_or_default();
        for &name in missing {
            let Some(index) = available.iter().position(|f| f.name == name && f.required) else {
                anyhow::bail!("请在画布手动映射 {name} / Map this parameter on the canvas");
            };
            self.fields.push(available.remove(index));
        }
        Ok(())
    }

    pub fn prepare_mapping(&mut self) -> Result<()> {
        self.fields.retain(|f| f.required);
        separate_inputs(&mut self.fields)?;
        self.flatten();
        Ok(())
    }
}

fn node<'a>(graph: &'a Graph, id: &str) -> Option<&'a Node> {
    graph.nodes.iter().find(|n| n.id == id)
}

// An argument projection reaches exactly one tool, optionally via approval.
fn target<'a>(graph: &Graph, id: &str, tools: &'a [Tool]) -> Option<&'a Tool> {
    let mut n = node(graph, id)?;
    if matches!(n.action, Action::Approval { .. }) {
        n = node(graph, &n.next)?;
    }
    let Action::Tool { tool_id, method } = &n.action else {
        return None;
    };
    tools
        .iter()
        .find(|t| &t.id == tool_id && &t.method == method)
}

// Recover only direct tool inputs and the compiler's flat, one-to-one
// projections. A canvas edit may change the source or the destination. Never
// guess a form for an unfamiliar graph or rely on a saved sample.
pub(crate) fn input_form(flow: &Flow, tools: &[Tool]) -> Option<Value> {
    let mut form = contract(flow, tools)?;
    if let Some(design) = &flow.form {
        design.apply(&mut form).ok()?;
    }
    if let Some(layout) = &flow.workspace {
        for field in form["input_fields"].as_array_mut()? {
            if field["name"]
                .as_str()
                .is_some_and(|name| layout.department_shared(name))
            {
                field["department_shared"] = json!(true);
            }
        }
    }
    Some(form)
}

fn contract(flow: &Flow, tools: &[Tool]) -> Option<Value> {
    if flow.workspace.as_ref().is_some_and(|view| view.internal) {
        return Some(json!({"input_format":"json","input_fields":[]}));
    }
    let g = flow.graph.as_ref()?;
    let start = node(g, &g.start)?;
    // The form associates each field with a tool ID. Repeated calls to
    // the same tool need a node-specific editor rather than a guessed form.
    let mut seen = HashSet::new();
    for n in &g.nodes {
        if let Action::Tool { tool_id, .. } = &n.action
            && !seen.insert(tool_id)
        {
            return None;
        }
    }
    let Action::Map { fields: inputs } = &start.action else {
        let form = Form::new(Some(target(g, &g.start, tools)?));
        return (!form.fields.is_empty()).then(|| json!(form));
    };
    if inputs.is_empty() || inputs.len() > 32 {
        return None;
    }
    let mut fields_by_var = HashMap::new();
    for n in &g.nodes {
        if let Action::Map { fields } = &n.action
            && n.id != g.start
            && fields.iter().any(|f| f.name.starts_with("input_"))
        {
            return None;
        }
        if !matches!(n.action, Action::Json { .. } | Action::Template { .. }) {
            continue;
        }
        let Some(t) = target(g, &n.next, tools) else {
            continue;
        };
        for field in fields(t)? {
            let value = match &n.action {
                Action::Template { text } if t.request_schema.is_none() => text,
                Action::Json { fields } if t.request_schema.is_some() => {
                    let Some(arg) = fields.iter().find(|a| a.name == field.name) else {
                        continue;
                    };
                    &arg.value
                }
                _ => continue,
            };
            if value.starts_with("{{vars.input_")
                && fields_by_var.insert(value.clone(), field).is_some()
            {
                return None;
            }
        }
    }
    let mut result = Vec::new();
    for (i, input) in inputs.iter().enumerate() {
        let field = fields_by_var.remove(&variable(&input.name))?;
        if input.name != format!("input_{}", i + 1) || !field.required {
            return None;
        }
        result.push(field);
    }
    separate_inputs(&mut result).ok()?;
    if !fields_by_var.is_empty()
        || inputs.iter().zip(&result).any(|(input, field)| {
            input.pointer != format!("/{}", field.name.replace('~', "~0").replace('/', "~1"))
        })
    {
        return None;
    }
    Some(json!({"input_format":"json","input_fields":result}))
}

// Published clients only need the input contract. Do not expose tool IDs,
// examples, fixed arguments, nested schemas, defaults or the rest of the graph.
pub(crate) fn published_form(flow: &Flow, tools: &[Tool]) -> Option<Value> {
    let mut form = input_form(flow, tools)?;
    if form["input_format"] != "json" {
        return None;
    }
    for field in form["input_fields"].as_array_mut()? {
        field.as_object_mut()?.remove("tool_id");
        let schema = field["schema"].as_object_mut()?;
        schema.retain(|key, _| {
            matches!(
                key.as_str(),
                "type" | "minLength" | "maxLength" | "minimum" | "maximum" | "enum" | "items"
            )
        });
        if let Some(items) = schema.get_mut("items") {
            items
                .as_object_mut()?
                .retain(|key, _| matches!(key.as_str(), "type" | "minLength" | "maxLength"));
        }
    }
    Some(form)
}
