//! Check proposed operations against evidence in this turn. In particular
//! model output alone never grants permission to send an approval notice.
use super::fields::Surface;
use crate::model::Edit;
use anyhow::{Context as _, Result, bail, ensure};

const NO_MATCH: &str =
    "没有找到可修改的设置。请说明目标和新值 / Specify a supported setting and its new value";
const MISMATCH: &str = "模型建议与指令不一致，未应用。请明确目标和新值，或使用本地规则 / Model suggestion does not match. Rephrase or use local rules.";
fn has(s: &str, words: &[&str]) -> bool {
    words.iter().any(|w| s.contains(w))
}
fn make(op: &str, target: &str, value: &str) -> Edit {
    Edit {
        op: op.into(),
        target: target.into(),
        value: value.into(),
    }
}

pub(super) fn number(text: &str) -> Result<Option<&str>> {
    let mut numbers = vec![];
    for (start, _) in text.match_indices(|c: char| c.is_ascii_digit()) {
        if text[..start].ends_with(|c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '_')) {
            continue;
        }
        let begin = if text[..start].ends_with('-') {
            start - 1
        } else {
            start
        };
        let end = start
            + text[start..]
                .bytes()
                .take_while(|c| c.is_ascii_digit() || *c == b'.')
                .count();
        let suffix = text[end..].trim_start();
        ensure!(
            !suffix.starts_with(['%', '％', '万', '千', '亿', 'e', 'E'])
                && !suffix
                    .starts_with(|c: char| c == ','
                        && suffix.as_bytes().get(1).is_some_and(u8::is_ascii_digit)),
            "请用不含单位的完整数字 / Use a plain number"
        );
        let n = text[begin..end].trim_end_matches('.');
        ensure!(
            n.len() <= 64 && n.parse::<f64>().is_ok_and(|v| v.is_finite()),
            "请使用有限数字 / Use a finite number"
        );
        numbers.push(n);
    }
    ensure!(
        numbers.len() < 2 || numbers.len() == 2 && has(text, &["从", "from "]),
        "请每轮只指定一个新数值 / Specify one new number per turn"
    );
    Ok(numbers.pop())
}

fn literal(text: &str) -> Option<&str> {
    for (left, right) in [('“', '”'), ('「', '」'), ('"', '"'), ('\'', '\'')] {
        if let Some((_, body)) = text.split_once(left)
            && let Some((value, tail)) = body.split_once(right)
            && tail.trim_matches([' ', '。', '.']).is_empty()
        {
            return Some(value.trim());
        }
    }
    let lower = text.to_ascii_lowercase();
    [
        "改名为",
        "重命名为",
        "改成",
        "改为",
        "设为",
        "设置为",
        " to ",
        ":",
        "：",
    ]
    .iter()
    .filter_map(|sep| lower.find(sep).map(|i| i + sep.len()))
    .min()
    .map(|i| text[i..].trim())
}

fn branch<'a>(s: &str, surface: &'a Surface, focus: Option<&Edit>) -> Result<&'a str> {
    ensure!(
        !surface.branches.is_empty(),
        "当前工作流没有数值条件，请先在画布添加 / No numeric condition in this workflow"
    );
    let identifiers: Vec<_> = s
        .split(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '_' | '-')))
        .filter(|v| !v.is_empty())
        .collect();
    let explicit: Vec<_> = surface
        .branches
        .iter()
        .filter(|b| {
            identifiers.contains(&b.id.to_ascii_lowercase().as_str())
                || identifiers.contains(&b.alias.as_str())
        })
        .collect();
    if let [b] = explicit.as_slice() {
        return Ok(&b.alias);
    }
    ensure!(
        explicit.is_empty(),
        "请每次指定一个条件 / Choose one condition"
    );
    let mut candidates = Vec::new();
    let mut named = false;
    for (tags, fields) in [
        (
            &["库存", "stock", "inventory"][..],
            &["available", "stock", "inventory", "quantity"][..],
        ),
        (
            &["金额", "价格", "余额", "amount", "balance", "price"][..],
            &["total", "amount", "balance", "price"][..],
        ),
        (&["评分", "分数", "score"][..], &["score", "points"][..]),
    ] {
        if has(s, tags) {
            named = true;
            candidates.extend(
                surface
                    .branches
                    .iter()
                    .filter(|b| has(&b.field.to_lowercase(), fields)),
            );
        }
    }
    if !named {
        if let [b] = surface.branches.as_slice() {
            return Ok(&b.alias);
        }
        candidates.extend(surface.branches.iter().filter(|b| {
            !b.field.is_empty() && identifiers.contains(&b.field.to_lowercase().as_str())
        }));
        if candidates.is_empty()
            && has(s, &["再改", "它", "again", "change it", "instead"])
            && let Some(e) = focus
            && let Some(b) = surface.branches.iter().find(|b| b.alias == e.target)
        {
            return Ok(&b.alias);
        }
    } else if let [b] = surface.branches.as_slice()
        && b.field.is_empty()
    {
        return Ok(&b.alias);
    }
    if let [b] = candidates.as_slice() {
        return Ok(&b.alias);
    }
    let ids = surface
        .branches
        .iter()
        .map(|b| format!("{} ({})", b.id, b.field))
        .collect::<Vec<_>>()
        .join(", ");
    bail!("无法唯一定位条件，请指定节点编号 / Specify one condition ID — {ids}")
}

pub(super) struct Context {
    pub prompt: String,
    requested: Vec<Edit>,
    // A model can interpret less formulaic numeric requests. It must still
    // select a valid field and a value literally present in this instruction.
    loose_number: Option<String>,
    only_branch: Option<String>,
}
impl Context {
    pub fn parse(text: &str, surface: &Surface, history: &[Edit]) -> Result<Self> {
        let previous = history.iter().rev().find(|e| {
            matches!(
                e.op.as_str(),
                "threshold" | "compare" | "top_k" | "temperature"
            )
        });
        let s = text.to_lowercase();
        let mut ctx = Self {
            prompt: text.into(),
            requested: vec![],
            loose_number: None,
            only_branch: None,
        };
        let rename = has(
            &s,
            &[
                "改名",
                "重命名",
                "流程名称",
                "工作流名字",
                "rename",
                "workflow name",
            ],
        );
        let review = has(
            &s,
            &[
                "审批说明",
                "审批提示",
                "审批文案",
                "review prompt",
                "approval prompt",
                "review instructions",
            ],
        );
        if rename || review {
            ensure!(
                !rename || !review,
                "请分开修改名称和审批说明 / Change one text field at a time"
            );
            ensure!(
                !review || surface.approval.is_some(),
                "此流程没有审批节点 / No approval step"
            );
            let value = literal(text)
                .filter(|v| !v.is_empty())
                .context("请用引号写出新的完整文本 / Quote the new text")?;
            ensure!(
                !rename || value.chars().count() <= 64 && !value.chars().any(char::is_control),
                "名称最多 64 字 / Use a name of at most 64 characters"
            );
            ctx.requested.push(if rename {
                make("rename", "flow", value)
            } else {
                make("review", "a1", value)
            });
            return Ok(ctx);
        }
        ensure!(
            !has(
                &s,
                &[
                    "取消审批步骤",
                    "删除审批",
                    "跳过",
                    "绕过",
                    "移除审批",
                    "无需审批",
                    "不要审批",
                    "自动通过",
                    "审批前",
                    "拒绝",
                    "失败",
                    "驳回",
                    "未通过",
                    "未批准",
                    "未同意",
                    "未审批",
                    "尚未",
                    "批准前",
                    "通过前",
                    "增加到原来",
                    "再加",
                    "再减",
                    "增加 ",
                    "减少 ",
                    "increase by",
                    "decrease by",
                    "reject",
                    "declin",
                    "denied",
                    "failure",
                    "不通过",
                    "删除节点",
                    "发布",
                    "不要改",
                    "别改",
                    "不改",
                    "无需修改",
                    "skip ",
                    "bypass",
                    "remove approval step",
                    "cancel approval step",
                    "before approval",
                    "publish",
                    "don't change",
                    "do not change",
                    "http://",
                    "https://"
                ]
            ),
            "不支持此指令。可以调整设置或关闭通知，不能绕过审批 / Unsupported request. Approval cannot be bypassed."
        );
        ensure!(
            !has(&s, &["取消审批", "cancel approval", "remove approval"])
                || has(
                    &s,
                    &[
                        "取消审批通知",
                        "取消审批通过后的通知",
                        "cancel approval notification",
                        "remove approval notice"
                    ]
                ),
            "不能移除审批 / Cannot remove approval"
        );
        let off = has(
            &s,
            &[
                "关闭",
                "取消",
                "关掉",
                "移除",
                "停止",
                "不再",
                "不要",
                "禁用",
                "停用",
                "不通知",
                "别通知",
                "不发送",
                "不想",
                "disable",
                "remove",
                "turn off",
                "stop ",
                "no longer",
                "cancel",
                "without notifying",
                "no notification",
                "do not notify",
                "don't notify",
            ],
        );
        let selected: Vec<_> = [
            ("feishu", &["飞书", "feishu", "lark"][..]),
            ("dingtalk", &["钉钉", "dingtalk"][..]),
            ("wecom", &["企业微信", "企微", "wecom"][..]),
        ]
        .into_iter()
        .filter(|(_, names)| has(&s, names))
        .collect();
        let notice = has(
            &s,
            &[
                "通知",
                "推送",
                "提醒",
                "发送",
                "发到",
                "notify",
                "notification",
                "alert",
                "message",
                "send ",
            ],
        );
        let follow_channel = (off || !selected.is_empty())
            && history.iter().any(|e| e.op == "notify")
            && has(
                &s,
                &[
                    "改成", "换成", "改为", "switch", "instead", "change", "关闭", "取消",
                    "turn off",
                ],
            );
        if notice || !selected.is_empty() || follow_channel {
            ensure!(
                !has(
                    &s,
                    &[
                        "审批时",
                        "提交时",
                        "发送给",
                        "订单详情",
                        "审批内容",
                        "审批备注",
                        "手机号",
                        "客户信息",
                        "personal data",
                        "order details",
                        "review notes"
                    ]
                ),
                "仅支持审批通过后的固定状态通知 / Only the fixed approval status can be sent"
            );
            ensure!(
                surface.approval.is_some(),
                "当前流程没有人工审批。请先在画布添加审批节点 / Add an approval step before configuring notifications."
            );
            ensure!(
                notice || follow_channel,
                "请明确写出「审批通过后通知飞书」 / Specify when to notify"
            );
            ensure!(
                selected.len() <= 1,
                "每次审批只能选择一个通知渠道 / Choose one notification channel"
            );
            let channel = if off {
                "off"
            } else {
                selected
                    .first()
                    .context("请指定飞书、钉钉或企业微信 / Choose Feishu, DingTalk or WeCom")?
                    .0
            };
            ctx.requested.push(make("notify", "a1", channel));
        }
        ensure!(
            !has(
                &s,
                &[
                    "不低于",
                    "不高于",
                    "不超过",
                    "不少于",
                    "小于等于",
                    "大于等于",
                    "至少",
                    "至多",
                    ">=",
                    "<=",
                    "≥",
                    "≤",
                    "at least",
                    "at most",
                    "or equal"
                ]
            ),
            "仅支持严格小于或大于 / Only strict comparisons are supported"
        );
        let num = number(&s)?;
        let top = has(
            &s,
            &[
                "top k",
                "top_k",
                "top-k",
                "topk",
                "检索数量",
                "检索条数",
                "检索结果",
                "取回",
                "retrieval count",
                "retrieval limit",
            ],
        );
        let temp = has(&s, &["温度", "temperature"]);
        let less = has(&s, &["低于", "少于", "小于", "below", "less than", "<"]);
        let greater = has(
            &s,
            &["高于", "多于", "大于", "超过", "above", "greater than", ">"],
        );
        let threshold = less
            || greater
            || has(
                &s,
                &[
                    "阈值",
                    "门槛",
                    "库存",
                    "threshold",
                    "stock",
                    "inventory",
                    "cutoff",
                    "临界值",
                ],
            );
        ensure!(
            [top, temp, threshold].into_iter().filter(|v| *v).count() <= 1,
            "请每轮修改一类数值 / Edit one numeric setting per turn"
        );
        if top || temp {
            ensure!(
                (top && surface.retrieval) || (temp && surface.generate),
                "此流程没有对应节点 / This setting is not used by the flow"
            );
            ctx.requested.push(make(
                if top { "top_k" } else { "temperature" },
                "flow",
                num.context(NO_MATCH)?,
            ));
        } else if threshold {
            let id = branch(&s, surface, previous)?;
            ensure!(
                !(less && greater),
                "请明确一个比较方向 / Choose one comparison"
            );
            if (less || greater) && num.is_some() {
                ctx.prompt = format!("{text} ({id} compare + threshold)");
            }
            if less || greater {
                ctx.requested.push(make(
                    "compare",
                    id,
                    if less { "less_than" } else { "greater_than" },
                ));
            }
            if let Some(v) = num {
                ctx.requested.push(make("threshold", id, v));
            }
        } else if let Some(v) = num {
            if let Some(e) = previous
                && has(
                    &s,
                    &[
                        "再",
                        "改成",
                        "改为",
                        "调到",
                        "换成",
                        "it ",
                        "instead",
                        "again",
                        "make ",
                        "change to",
                        "set to",
                    ],
                )
            {
                let op = if e.op == "compare" {
                    "threshold"
                } else {
                    &e.op
                };
                ctx.prompt = format!("{text} ({} {})", e.target, op);
                ctx.requested.push(make(op, &e.target, v));
            } else if ctx.requested.is_empty() {
                ctx.loose_number = Some(v.into());
                ctx.only_branch = branch(&s, surface, previous).ok().map(str::to_owned);
            } else {
                bail!("请拆开修改数值与通知 / Specify the numeric setting separately");
            }
        }
        ensure!(
            !ctx.requested.is_empty() || ctx.loose_number.is_some(),
            NO_MATCH
        );
        Ok(ctx)
    }

    pub fn resolve(self, suggestions: Option<Vec<Edit>>) -> Result<Vec<Edit>> {
        let Some(edits) = suggestions else {
            ensure!(!self.requested.is_empty(), NO_MATCH);
            return Ok(self.requested);
        };
        if let Some(value) = self.loose_number {
            ensure!(
                edits.len() == 1
                    && edits[0].value == value
                    && edits[0].op == "threshold"
                    && self.only_branch.as_deref() == Some(edits[0].target.as_str()),
                MISMATCH
            );
            return Ok(edits);
        }
        ensure!(
            edits.len() == self.requested.len()
                && self.requested.iter().all(|item| edits.contains(item)),
            MISMATCH
        );
        Ok(edits)
    }
}
