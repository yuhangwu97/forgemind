//! Contracts shared by the scenario wizard, editable drafts and the optional
//! department service. Only an existing compatible registration can be bound.
use super::*;
use crate::graph::Op;

pub(super) struct Operation {
    pub route: &'static str,
    pub name: &'static str,
    pub inputs: &'static [&'static str],
    pub outputs: &'static [&'static str],
}
pub(super) struct Scenario {
    pub id: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    pub ops: [Operation; 3],
    pub labels: [&'static str; 2],
    pub tasks: &'static [&'static str],
    pub limit_label: &'static str,
    pub default: i64,
    pub max: i64,
    pub keywords: &'static [&'static str],
}

const fn read(
    route: &'static str,
    name: &'static str,
    inputs: &'static [&'static str],
    outputs: &'static [&'static str],
) -> Operation {
    Operation {
        route,
        name,
        inputs,
        outputs,
    }
}
const fn write(
    route: &'static str,
    name: &'static str,
    inputs: &'static [&'static str],
) -> Operation {
    Operation {
        route,
        name,
        inputs,
        outputs: &["id"],
    }
}
pub(super) const CATALOG: &[Scenario] = &[
    Scenario {
        id: "service",
        name: "客户服务",
        description: "按订单查服务权益，核对客户和次数。审批后派单，跟进处理和回访。",
        ops: [
            read(
                "orders",
                "查询客户订单",
                &["order_id"],
                &["order_id", "customer_id", "status"],
            ),
            read(
                "plans",
                "核对服务合同",
                &["plan_id"],
                &["plan_id", "customer_id", "remaining"],
            ),
            write(
                "tickets",
                "创建服务工单",
                &["order_id", "plan_id", "customer_id", "issue", "resolution"],
            ),
        ],
        labels: ["客服主管确认", "服务团队接单"],
        tasks: &["完成服务处理", "确认客户回访"],
        limit_label: "至少可用几次",
        default: 1,
        max: 1000,
        keywords: &[
            "客服",
            "客户服务",
            "售后",
            "回访",
            "工单",
            "报修",
            "服务合同",
            "上门",
            "customer service",
            "support",
            "ticket",
        ],
    },
    Scenario {
        id: "expense",
        name: "费用报销",
        description: "关联发票和部门预算，检查重复报销与单笔限额。审批后占用预算，跟进入账。",
        ops: [
            read(
                "invoices",
                "核验报销发票",
                &["invoice_id"],
                &["invoice_id", "department", "amount", "status"],
            ),
            read(
                "budgets",
                "查询部门预算",
                &["cost_center"],
                &["cost_center", "department", "available"],
            ),
            write(
                "claims",
                "登记报销单",
                &[
                    "invoice_id",
                    "cost_center",
                    "department",
                    "amount",
                    "purpose",
                ],
            ),
        ],
        labels: ["部门主管审批", "财务复核"],
        tasks: &["确认财务复核", "核对入账记录"],
        limit_label: "单笔上限（元）",
        default: 3000,
        max: 10000000,
        keywords: &[
            "报销",
            "发票",
            "费用",
            "财务",
            "差旅",
            "expense",
            "reimburse",
            "invoice",
        ],
    },
    Scenario {
        id: "onboarding",
        name: "员工入职",
        description: "核对录用结果、部门和空缺编制。审批后登记入职，逐项跟进账号、设备和培训。",
        ops: [
            read(
                "offers",
                "查询录用结果",
                &["offer_id"],
                &["offer_id", "department", "employee", "status"],
            ),
            read(
                "positions",
                "核对岗位编制",
                &["position_id"],
                &["position_id", "department", "vacancies"],
            ),
            write(
                "onboardings",
                "登记员工入职",
                &[
                    "offer_id",
                    "position_id",
                    "department",
                    "employee",
                    "mentor",
                    "start_date",
                ],
            ),
        ],
        labels: ["人事核验", "用人部门确认"],
        tasks: &["开通工作账号", "领用设备", "完成入职培训"],
        limit_label: "至少空缺几人",
        default: 1,
        max: 1000,
        keywords: &["入职", "录用", "新员工", "岗位", "编制", "onboard", "offer"],
    },
];
pub(super) fn find(id: &str) -> Result<&'static Scenario> {
    CATALOG
        .iter()
        .find(|v| v.id == id)
        .context("请选择客户服务、费用报销或员工入职")
}
pub(super) fn label(name: &str) -> &str {
    match name {
        "order_id" => "订单号",
        "plan_id" => "服务合同号",
        "issue" => "客户问题",
        "resolution" => "处理方案",
        "invoice_id" => "发票号",
        "cost_center" => "成本中心",
        "purpose" => "报销事由",
        "offer_id" => "录用编号",
        "position_id" => "岗位编号",
        "mentor" => "入职导师",
        "start_date" => "入职日期",
        _ => name,
    }
}

pub(super) struct Guard {
    pub read: usize,
    pub field: &'static str,
    pub op: Op,
    pub value: String,
    pub compare: Option<&'static str>,
    pub rule: String,
    pub stop: String,
}
fn check(
    read: usize,
    field: &'static str,
    op: Op,
    value: impl ToString,
    rule: &str,
    stop: &str,
) -> Guard {
    Guard {
        read,
        field,
        op,
        value: value.to_string(),
        compare: None,
        rule: rule.into(),
        stop: stop.into(),
    }
}
fn same(field: &'static str, rule: &str, stop: &str) -> Guard {
    Guard {
        compare: Some(field),
        ..check(0, field, Op::MatchesField, "", rule, stop)
    }
}
impl Scenario {
    pub fn guards(&self, limit: i64) -> Vec<Guard> {
        match self.id {
            "service" => vec![
                check(
                    0,
                    "status",
                    Op::Equals,
                    "eligible",
                    "订单仍可申请服务",
                    "订单已关闭或已申请服务，请先查询原工单。",
                ),
                same(
                    "customer_id",
                    "订单和合同属于同一客户",
                    "订单和合同属于不同客户，请核对服务合同号。",
                ),
                check(
                    1,
                    "remaining",
                    Op::GreaterThan,
                    limit - 1,
                    &format!("服务余量至少 {limit} 次"),
                    &format!("可用服务次数不足 {limit} 次，请核对合同或联系续约。"),
                ),
            ],
            "expense" => vec![
                check(
                    0,
                    "status",
                    Op::Equals,
                    "valid",
                    "发票有效且未报销",
                    "发票已使用或无效，请先核对原报销单。",
                ),
                same(
                    "department",
                    "发票和预算归属部门一致",
                    "发票与预算归属部门不一致，请选择正确的成本中心。",
                ),
                Guard {
                    compare: Some("available"),
                    ..check(
                        0,
                        "amount",
                        Op::AtMostField,
                        "",
                        "发票金额不超过可用预算",
                        "部门可用预算不足或金额格式有误，请核对预算和票面金额。",
                    )
                },
                check(
                    0,
                    "amount",
                    Op::GreaterThan,
                    "0",
                    "发票金额为正数",
                    "发票金额必须大于零，请核实票面金额。",
                ),
                // The preceding money comparison rejects fractions of a cent.
                check(
                    0,
                    "amount",
                    Op::LessThan,
                    format!("{limit}.01"),
                    &format!("每单不超过 {limit} 元"),
                    &format!("超过单笔 {limit} 元的上限，请联系财务办理超额申请。"),
                ),
            ],
            _ => vec![
                check(
                    0,
                    "status",
                    Op::Equals,
                    "accepted",
                    "候选人已接受录用",
                    "录用尚未确认或已登记，请先向人事核对。",
                ),
                same(
                    "department",
                    "录用部门和岗位部门一致",
                    "录用部门和岗位不一致，请核对岗位编号。",
                ),
                check(
                    1,
                    "vacancies",
                    Op::GreaterThan,
                    limit - 1,
                    &format!("至少空缺 {limit} 人"),
                    &format!("岗位空缺不足 {limit} 人，请联系用人部门确认编制。"),
                ),
            ],
        }
    }
    pub fn stages(&self) -> Value {
        json!(self.labels.map(|label| json!({"label":label})))
    }
    pub fn samples(&self, guards: &[Guard]) -> Result<Vec<Value>> {
        let mut cases = vec![];
        // Hypothetical source values belong to the preview only. The real run
        // calls both services and resolves every guard against the live values.
        for (a, b, title) in [
            (101, 101, "正常办理"),
            (101, 102, "可用额度不足"),
            (101, 103, "归属不符"),
            (102, 101, "原单状态异常"),
            (103, 101, "大额费用"),
        ] {
            if a == 103 && self.id != "expense" {
                continue;
            }
            let (question, first, second) = match self.id {
                "service" => (
                    json!({"order_id":format!("O-{a}"),"plan_id":format!("P-{b}"),"issue":"客户希望更改上门时间","resolution":"协调服务人员改约并回访"}),
                    json!({"customer_id":"A","status":if a==102{"closed"}else{"eligible"}}),
                    json!({"customer_id":if b==103{"B"}else{"A"},"remaining":if b==102{0}else{40}}),
                ),
                "expense" => (
                    json!({"invoice_id":format!("I-{a}"),"cost_center":format!("B-{b}"),"purpose":"客户拜访往返交通"}),
                    json!({"department":"销售部","amount":if a==103{3200}else{680},"status":if a==102{"used"}else{"valid"}}),
                    json!({"department":if b==103{"财务部"}else{"销售部"},"available":if b==102{100}else{50000}}),
                ),
                _ => (
                    json!({"offer_id":format!("H-{a}"),"position_id":format!("J-{b}"),"mentor":"业务导师","start_date":"2027-03-01"}),
                    json!({"department":"客户服务部","status":if a==102{"pending"}else{"accepted"}}),
                    json!({"department":if b==103{"财务部"}else{"客户服务部"},"vacancies":if b==102{0}else{30}}),
                ),
            };
            let text = |v: &Value| {
                v.as_str()
                    .map(str::to_owned)
                    .unwrap_or_else(|| v.to_string())
            };
            let mut reason = None;
            for guard in guards {
                let left = text(if guard.read == 0 {
                    &first[guard.field]
                } else {
                    &second[guard.field]
                });
                let right = guard
                    .compare
                    .map(|key| text(&second[key]))
                    .unwrap_or_else(|| guard.value.clone());
                if !guard.op.matches(&left, false, Some(&right))? {
                    reason = Some(&guard.stop);
                    break;
                }
            }
            let label = match (self.id, a, b) {
                ("service", 101, 101) => "同一客户的合同",
                ("expense", 101, 101) => "680 元差旅",
                ("onboarding", 101, 101) => "同部门的岗位",
                ("expense", 103, 101) => "3,200 元差旅",
                ("onboarding", 101, 102) => "岗位已满",
                ("service", 101, 102) => "服务用尽",
                _ => title,
            };
            cases.push(json!({"label":label,"question":question,"passes":reason.is_none(),"reason":reason.map(String::as_str).unwrap_or("满足条件，进入审批")}));
        }
        Ok(cases)
    }
}
