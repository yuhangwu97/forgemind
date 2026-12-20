//! One published page always narrows the application audience. A saved
//! filter, direct URL, or aggregation must never expand the record scope.
use super::*;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Page {
    pub id: String,
    pub title: String,
    pub kind: String,
    pub scope: String,
    pub filter: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub columns: Vec<String>,
    #[serde(default)]
    pub group_by: String,
}

impl Layout {
    pub(crate) fn multipage(&self) -> bool {
        !self.pages.is_empty()
    }

    pub(super) fn navigation(&self, admin: bool) -> Vec<Page> {
        if !self.multipage() {
            return vec![Page {
                id: "records".into(),
                title: "业务台账".into(),
                kind: "list".into(),
                scope: "all".into(),
                filter: "all".into(),
                description: String::new(),
                columns: Vec::new(),
                group_by: String::new(),
            }];
        }
        self.pages
            .iter()
            .filter(|p| admin || p.scope != "admin")
            .cloned()
            .collect()
    }

    pub(super) fn check_pages(&self, fields: &[Value]) -> Result<()> {
        let mut ids = HashSet::new();
        let mut titles = HashSet::new();
        ensure!(self.pages.len() <= 8, "一个应用最多设置 8 个页面");
        ensure!(
            !self.multipage() || self.pages.iter().any(|p| p.scope != "admin"),
            "请为申请人保留至少一个可用页面"
        );
        for p in &self.pages {
            ensure!(
                (1..=32).contains(&p.id.len())
                    && p.id
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
                    && ids.insert(&p.id),
                "页面标识无效或重复，请重新添加该页"
            );
            ensure!(
                !p.title.trim().is_empty()
                    && p.title == p.title.trim()
                    && p.title.chars().count() <= 24
                    && !p.title.chars().any(char::is_control)
                    && titles.insert(&p.title)
                    && p.description.chars().count() <= 140
                    && !p.description.chars().any(char::is_control),
                "页面名称不能重复，最多 24 字。说明限一行 140 字"
            );
            ensure!(
                matches!(p.kind.as_str(), "overview" | "list" | "board")
                    && matches!(p.scope.as_str(), "all" | "mine" | "admin")
                    && matches!(p.filter.as_str(), "all" | "open" | "attention" | "done"),
                "请检查「{}」的页面类型、使用范围与办理状态",
                p.title
            );
            let mut seen = HashSet::new();
            ensure!(
                p.columns.len() <= 8
                    && p.columns
                        .iter()
                        .all(|k| seen.insert(k) && fields.iter().any(|f| f["name"] == *k)),
                "「{}」最多展示 8 列，不能含有重复或已移除字段",
                p.title
            );
            if !p.group_by.is_empty() {
                ensure!(
                    p.kind == "overview"
                        && fields.iter().any(|f| f["name"] == p.group_by
                            && !matches!(
                                f["display"]["control"].as_str(),
                                Some("attachment" | "items" | "textarea")
                            )),
                    "「{}」请改用普通文本、选项、日期或数值进行分组",
                    p.title
                );
            }
        }
        Ok(())
    }
}

pub(super) fn condition(filter: &str) -> &'static str {
    match filter {
        "open" => "status NOT IN ('returned','check','failed','overdue','done','rejected')",
        "attention" => "status IN ('returned','check','failed','overdue')",
        "done" => "status IN ('done','rejected')",
        _ => "1",
    }
}

// The same filtered SQL relation drives the table and every chart. Compute
// counts before pagination. UTC+8 matches dashboard and automation days.
// Department-only rows with a non-shared grouping key do not enter buckets.
pub(super) const METRICS: &str = "
, days AS (SELECT date('now','+8 hours','-'||value||' days') AS day FROM json_each('[6,5,4,3,2,1,0]')),
counts AS (SELECT status,count(*) AS n FROM filtered GROUP BY status),
daily AS (SELECT date(created,'unixepoch','+8 hours') AS day,count(*) AS n FROM filtered
    WHERE created>=unixepoch('now','-7 days') GROUP BY day),
buckets AS (
    SELECT CAST(v.value AS TEXT) AS label,count(*) AS n
    FROM filtered f JOIN json_each(CASE WHEN json_valid(f.question) THEN f.question ELSE '{}' END) v
    WHERE ?13<>'' AND v.key=?13 AND v.type IN ('text','integer','real','true','false')
        AND v.value<>'' AND (f.full_access OR ?13 IN (SELECT value FROM json_each(?12)))
    GROUP BY label ORDER BY n DESC,label LIMIT 8)
SELECT (SELECT json_group_object(status,n) FROM counts),
    (SELECT json_group_array(json_object('day',day,'count',coalesce(n,0))) FROM days LEFT JOIN daily USING(day)),
    (SELECT json_group_array(json_object('label',label,'count',n)) FROM buckets)";
