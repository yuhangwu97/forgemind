//! Model advice is limited to choosing a playbook and suggesting a question.
//! The brief itself is the only source for a numeric limit. A reviewer label
//! is deliberately not treated as an authorization or account identifier.
use super::*;
use crate::designer::Mode;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Brief {
    requirement: String,
    mode: Mode,
    #[serde(default)]
    offer_internal: bool,
    expected_provider: Option<crate::Provider>,
}
fn threshold(text: &str, s: &Scenario) -> Option<i64> {
    let prefixes: &[&str] = if s.id == "expense" {
        &[
            "单笔上限",
            "上限",
            "最高",
            "限额",
            "不超过",
            "单笔最多",
            "单笔不高于",
            "每单最多",
            "每笔最多",
            "最多",
            "limit",
            "upto",
            "atmost",
            "maximum",
            "cap",
        ]
    } else {
        &[
            "至少保留",
            "至少有",
            "余量至少",
            "空缺至少",
            "至少",
            "不低于",
            "最低",
            "不少于",
            "minimum",
            "atleast",
        ]
    };
    let compact = text.replace([' ', '\t'], "");
    let mut numbers = HashSet::new();
    for word in prefixes {
        for rest in compact
            .match_indices(word)
            .map(|(i, w)| &compact[i + w.len()..])
        {
            let rest = ["改成", "改为", "调整为", "调整到", "设置为"]
                .into_iter()
                .find_map(|prefix| rest.strip_prefix(prefix))
                .unwrap_or(rest);
            let value =
                rest.trim_start_matches(['为', '设', '是', '到', '有', '：', ':', '¥', '￥', '=']);
            let n = value.bytes().take_while(u8::is_ascii_digit).count();
            if n == 0 || value[n..].starts_with(['.', ',', '万', '千', '亿', '%', '折', '天', '级'])
            {
                continue;
            }
            if let Ok(v) = value[..n].parse::<i64>() {
                numbers.insert(v);
            }
        }
    }
    if numbers.len() != 1 {
        return None;
    }
    numbers.into_iter().find(|v| (1..=s.max).contains(v))
}
pub(super) async fn interpret(State(app): State<App>, Json(b): Json<Brief>) -> Reply {
    let text = b.requirement.trim().to_lowercase();
    if !(1..=1000).contains(&text.chars().count()) {
        return Err(anyhow::anyhow!("请用一句话说明要办理的业务").into());
    }
    let mut candidates: Vec<_> = CATALOG
        .iter()
        .filter(|s| s.keywords.iter().any(|key| text.contains(key)))
        .collect();
    // The unified workbench can offer a form without inventing a write
    // target. Existing scenario-only clients keep their original contract.
    if candidates.is_empty() && b.offer_internal {
        return Ok(Json(json!({"internal":true})));
    }
    let mut questions = vec![];
    let ai = b.mode == Mode::Ai;
    if ai {
        let _slot = app
            .slots
            .try_acquire()
            .context("顾问正在处理其他请求，请稍后再试")?;
        let (p, key) = app.provider.read().await.clone();
        if b.expected_provider.as_ref() != Some(&p) {
            return Err(crate::conflict());
        }
        p.validate()?;
        let choices: Vec<_> = CATALOG
            .iter()
            .map(|s| json!({"id":s.id,"name":s.name,"method":"POST","purpose":s.description}))
            .collect();
        let (advice, _) = crate::model::advise(
            &p.base,
            &key,
            &p.model,
            &b.requirement,
            &json!(choices),
            false,
        )
        .await?;
        if let [id] = advice.steps.as_slice()
            && let Some(s) = CATALOG.iter().find(|s| s.id == id)
            && (candidates.is_empty() || candidates.iter().any(|pick| pick.id == s.id))
        {
            candidates = vec![s];
        }
        if !advice.question.trim().is_empty() {
            questions.push(advice.question);
        }
    }
    let [s] = candidates.as_slice() else {
        return Err(anyhow::anyhow!(
            "请明确本次先办客户服务、费用报销还是员工入职。其他业务可选「对话创建」。"
        )
        .into());
    };
    // A new explicit limit replaces an earlier number. A follow-up about
    // fields, sign-off or fulfillment keeps the existing limit.
    let limit = text.rsplit("\n补充：").find_map(|line| threshold(line, s));
    if limit.is_none() {
        questions.push(format!(
            "{}暂按 {}，是否需要调整？",
            s.limit_label, s.default
        ));
    }
    let single = text
        .rsplit("\n补充：")
        .find_map(|line| {
            if [
                "两级审批",
                "二级审批",
                "再由财务",
                "财务复核",
                "two approvals",
            ]
            .iter()
            .any(|v| line.contains(v))
            {
                Some(false)
            } else {
                ["一级审批", "只需主管审批", "只由主管", "single approval"]
                    .iter()
                    .any(|v| line.contains(v))
                    .then_some(true)
            }
        })
        .unwrap_or(false);
    let mut stages = s.stages();
    if single {
        stages = json!([{"label":"业务主管审批"}]);
    }
    if text.contains("主管") && !single {
        stages[0]["label"] = json!("主管审批");
    }
    let (hints, field, condition, dependent, actions): (&[&str], _, _, _, &[&str]) = match s.id {
        "service" => (
            &["上门", "预约"],
            "服务方式",
            "上门服务",
            "预约时段",
            &["派工", "回访"],
        ),
        "expense" => (
            &["自驾", "出行", "行驶路线"],
            "出行方式",
            "自驾",
            "行驶路线",
            &["入账", "归档"],
        ),
        _ => (
            &["远程", "设备寄送"],
            "办公方式",
            "远程办公",
            "设备寄送安排",
            &["账号", "设备", "培训"],
        ),
    };
    if hints.iter().any(|v| text.contains(v)) {
        questions.push(format!("只有选择「{condition}」时才必填「{dependent}」吗？保存草稿后，可在「设计表单」使用「{field}联动」。"));
    }
    let requested = actions
        .iter()
        .filter(|v| text.contains(**v))
        .copied()
        .collect::<Vec<_>>();
    if !requested.is_empty() {
        questions.push(format!(
            "是否在终审建单后安排{}？保存后可在「审批后执行」逐项选择系统。尚未添加任何操作。",
            requested.join("、")
        ));
    }
    questions.push("请在下一步确认审批顺序和人选，审批名称不会自动分配给同名人员。".into());
    if ["自动通过", "免审", "无需审批", "不审批", "无需审核"]
        .iter()
        .any(|v| text.contains(v))
    {
        questions.insert(0, "写入业务系统前需要人工审批，已保留确认步骤。".into());
    }
    let limit = limit.unwrap_or(s.default);
    Ok(Json(json!({"scenario":s.id,"limit":limit,"stages":stages,
        "questions":questions,"summary":format!("{} {} · {}",s.description,s.limit_label,limit),
        "source":if ai{"ai"}else{"local"}})))
}
