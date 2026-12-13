use super::*;
use crate::graph::{Inputs, Variables};
use serde_json::{Value, json};

fn fixture() -> Result<(Graph, Vec<Tool>)> {
    let tools: Vec<Tool> = serde_json::from_value(json!([
        {"id":"1".repeat(32),"name":"order","description":"","url":"https://practice.forgemind.invalid/orders","method":"GET",
         "input_field":"order","result_pointer":"","output_fields":["/data/found","/data/sku"],"requires_token":false,"has_token":false},
        {"id":"2".repeat(32),"name":"stock","description":"","url":"https://practice.forgemind.invalid/inventory","method":"GET",
         "input_field":"sku","result_pointer":"","output_fields":["/available","/sku"],"requires_token":false,"has_token":false}
    ]))?;
    let graph = serde_json::from_value(json!({
        "start":"order","nodes":[{"id":"order","kind":"tool","method":"GET","tool_id":tools[0].id,"next":"output"}]
    }))?;
    Ok((graph, tools))
}

#[test]
fn order_inventory_and_condition_share_typed_mappings() -> Result<()> {
    let (mut g, tools) = fixture()?;
    insert(&mut g, "order", false, &tools[1], &tools)?;
    g.validate()?;
    validate(&g, &tools)?;
    let Action::Map { fields } = &node(&g, &node(&g, "order")?.next)?.action else {
        panic!()
    };
    let mut vars = Variables::new();
    let text = practice::invoke(&tools[0], "FM4096", None).unwrap()?;
    graph::extract(&text, fields, &mut vars)?;
    let inventory = g
        .nodes
        .iter()
        .find(|n| matches!(&n.action,Action::Tool{tool_id,..} if tool_id==&tools[1].id))
        .unwrap()
        .id
        .clone();
    let Action::Template { text: template } =
        &node(&g, parents(&g, &inventory).next().unwrap())?.action
    else {
        panic!()
    };
    let sku = Inputs {
        question: "FM4096",
        text: &text,
        context: "",
        count: 0,
        vars: &vars,
    }
    .render(template)?;
    assert_eq!(sku, "SKU-8");
    let reply = practice::invoke(&tools[1], &sku, None).unwrap()?;
    let name = field(&mut g, &inventory, false, "库存", &tools)?;
    assert_eq!(name, field(&mut g, &inventory, false, "stock", &tools)?);
    let (id, _) = anchor(&g, &inventory, false)?;
    let Action::Map { fields } = &node(&g, &id)?.action else {
        panic!()
    };
    assert_eq!(fields.len(), 1);
    graph::extract(&reply, fields, &mut vars)?;
    assert_eq!(vars[&name], 8);
    assert_eq!(vars["found"], true);
    assert_eq!(
        g.nodes
            .iter()
            .filter(|n| matches!(n.action, Action::Branch { .. }))
            .count(),
        1
    );
    g.validate()?;
    validate(&g, &tools)
}

#[test]
fn joins_require_all_paths_and_rewires_need_declared_fields() -> Result<()> {
    let mut g: Graph = serde_json::from_value(json!({
        "start":"choose","nodes":[
            {"id":"out","kind":"json","fields":[{"name":"id","value":"{{ vars.sku }}"}],"next":"output"},
            {"id":"choose","kind":"branch","op":"not_empty","next":"map","otherwise":"out"},
            {"id":"map","kind":"map","fields":[{"name":"sku","pointer":"/id"}],"next":"out"}
        ]
    }))?;
    g.validate()?;
    assert!(validate(&g, &[]).is_err());
    g.nodes[0].action = Action::Template {
        text: "sku = {{vars.sku}}".into(),
    };
    assert!(validate(&g, &[]).is_err());
    if let Action::Branch { otherwise, .. } = &mut g.nodes[1].action {
        *otherwise = "output".into()
    }
    validate(&g, &[])?;
    let before = g.clone();
    splice(&mut g, "choose", false, vec![Action::Generate {}])?;
    g.validate()?;
    assert!(preserve(&before, &g, &[]).is_err());
    let mut wrong = before.clone();
    splice(
        &mut wrong,
        "choose",
        false,
        vec![Action::Json {
            fields: vec![JsonField {
                name: "other".into(),
                value: "x".into(),
            }],
        }],
    )?;
    assert!(validate(&wrong, &[]).is_err());
    Ok(())
}

#[test]
fn duplicate_matches_fail_and_structured_writes_are_gated() -> Result<()> {
    let (mut g, mut tools) = fixture()?;
    tools[0].output_fields.push("/other/sku".into());
    assert!(insert(&mut g, "order", false, &tools[1], &tools).is_err());
    tools[0].output_fields = vec!["/data/sku".into(), "/data/quantity".into()];
    tools[0].result_pointer = "/data".into();
    tools[0].url = "https://example.org/orders".into();
    tools[1].url = "https://example.org/update/{sku}".into();
    tools[1].method = "POST".into();
    tools[1].input_field.clear();
    tools[1].request_schema = Some(json!({
        "path":{"type":"object","properties":{"sku":{"type":"string"}},"required":["sku"]},
        "body":{"type":"object","properties":{"quantity":{"type":"integer"}},"required":["quantity"]}
    }));
    insert(&mut g, "order", false, &tools[1], &tools)?;
    g.validate()?;
    validate(&g, &tools)?;
    let Action::Map { fields } = &node(&g, &node(&g, "order")?.next)?.action else {
        panic!()
    };
    let mut vars = Variables::new();
    graph::extract(r#"{"sku":"SKU-2","quantity":2}"#, fields, &mut vars)?;
    let action = g
        .nodes
        .iter()
        .find(|n| matches!(n.action, Action::Json { .. }))
        .unwrap();
    let Action::Json { fields } = &action.action else {
        panic!()
    };
    let body = Inputs {
        question: "",
        text: "",
        context: "",
        count: 0,
        vars: &vars,
    }
    .json(fields)?;
    assert_eq!(serde_json::from_str::<Value>(&body)?["quantity"], 2);
    let request = crate::tools::preview(&tools[1], &body)?;
    assert!(request.contains("/update/SKU-2") && request.contains(r#""quantity":2"#));
    assert!(matches!(
        node(&g, &action.next)?.action,
        Action::Approval { .. }
    ));
    Ok(())
}

#[test]
fn changed_tool_inputs_are_repaired_without_bypassing_reviews() -> Result<()> {
    let (mut g, mut tools) = fixture()?;
    tools[0].output_fields = vec!["/data/sku".into()];
    tools[1].method = "POST".into();
    splice(
        &mut g,
        "order",
        false,
        vec![Action::Approval {
            prompt: "review".into(),
            notify: None,
        }],
    )?;
    let approval = g.nodes[0].next.clone();
    insert(&mut g, &approval, false, &tools[1], &tools)?;
    g.validate()?;
    validate(&g, &tools)?;
    let before = g.clone();
    let adapter = parents(&g, &approval).next().unwrap().to_owned();
    let map = parents(&g, &adapter).next().unwrap().to_owned();
    g.nodes.retain(|n| n.id != adapter && n.id != map);
    g.nodes[0].next = approval.clone();
    g.validate()?;
    let mut missing = g.clone();
    repair(&before, &mut g, &tools)?;
    g.validate()?;
    validate(&g, &tools)?;
    let source = node(&g, parents(&g, &approval).next().unwrap())?;
    assert!(matches!(&source.action,Action::Template{text} if text=="{{vars.sku}}"));
    let unchanged = serde_json::to_value(&g)?;
    repair(&before, &mut g, &tools)?;
    assert_eq!(unchanged, serde_json::to_value(&g)?);
    tools[0].output_fields.clear();
    assert!(repair(&before, &mut missing, &tools).is_err());
    Ok(())
}
