//! The graph has one write barrier. Reviews advance the same frozen request
//! and never resume an external action before the last approval.
use crate::{auth::Identity, graph::ApprovalStage};
use anyhow::{Result, ensure};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    time::{SystemTime, UNIX_EPOCH},
};

pub(super) fn now() -> Result<i64> {
    Ok(SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs() as i64)
}

pub(super) fn active(db: &Connection, name: &str) -> Result<bool> {
    Ok(name == "admin" || db.query_row(
        "SELECT EXISTS(SELECT 1 FROM members WHERE name=? AND role='reviewer' AND digest IS NOT NULL)",
        [name], |r| r.get(0),
    )?)
}

// Resolve the roster once per list, never once per open approval. Missing
// assignments can be cancelled by an administrator but never approved in lieu.
pub(crate) struct Roster(HashSet<String>);

impl Roster {
    fn read(db: &Connection) -> Result<Self> {
        let mut stmt =
            db.prepare("SELECT name FROM members WHERE role='reviewer' AND digest IS NOT NULL")?;
        let mut names: HashSet<String> = stmt
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        names.insert("admin".into());
        Ok(Self(names))
    }

    pub fn for_admin(db: &Connection, user: &Identity) -> Result<Option<Self>> {
        (user.team && user.role == "admin")
            .then(|| Self::read(db))
            .transpose()
    }

    fn check(&self, stages: &[ApprovalStage], owner: Option<&str>) -> Result<()> {
        for name in stages.iter().filter_map(|s| s.reviewer.as_deref()) {
            ensure!(
                Some(name) != owner,
                "申请人不能审批自己的申请，请调整审批人"
            );
            ensure!(
                self.0.contains(name),
                "审批人「{name}」不可用，请选择在用的审批员或管理员"
            );
        }
        let available = self.0.len() - usize::from(owner.is_some_and(|name| self.0.contains(name)));
        ensure!(
            available >= stages.len(),
            "团队可用审批人数不足，每一级需由不同成员处理，申请人不能参与审批"
        );
        Ok(())
    }
}

// Called on draft save / release, then against the actual applicant before
// persisting a pending run. Local workspaces may rehearse unassigned stages.
pub(crate) fn check_reviewers(
    db: &Connection,
    stages: &[ApprovalStage],
    owner: Option<&str>,
) -> Result<()> {
    if stages.is_empty() {
        return Ok(());
    }
    let team: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM workspace_policy)", [], |r| {
        r.get(0)
    })?;
    if team {
        Roster::read(db)?.check(stages, owner)?;
    } else {
        ensure!(
            stages.iter().all(|s| s.reviewer.is_none()),
            "指定审批人需启用团队工作区，本地演练请使用未指定的审批级别"
        );
    }
    Ok(())
}

#[derive(Serialize, Deserialize)]
struct Vote {
    attempt: u32,
    stage_index: usize,
    reviewer: String,
    approve: bool,
    note: String,
    decided_at: i64,
}

#[derive(Serialize, Deserialize)]
pub(crate) struct Review {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub stages: Vec<ApprovalStage>,
    #[serde(default)]
    pub stage_index: usize,
    #[serde(default = "first")]
    pub attempt: u32,
    #[serde(default)]
    decisions: Vec<Vote>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub external_reference: Option<String>,
}

fn first() -> u32 {
    1
}

impl Review {
    pub fn new(stages: Vec<ApprovalStage>) -> Self {
        Self {
            stages,
            stage_index: 0,
            attempt: first(),
            decisions: vec![],
            external_reference: None,
        }
    }

    fn count(&self) -> usize {
        self.stages.len().max(1)
    }

    pub fn last(&self) -> bool {
        self.stage_index + 1 == self.count()
    }

    pub fn can_cancel(&self, admin: Option<&Roster>, owner: &str) -> bool {
        admin.is_some_and(|roster| roster.check(&self.stages, Some(owner)).is_err())
    }

    pub fn can_decide(&self, user: &Identity, owner: &str) -> bool {
        if !matches!(user.role.as_str(), "admin" | "reviewer") {
            return false;
        }
        // Existing unassigned one-step approvals retain their original policy.
        if self.stages.is_empty() {
            return self.attempt == 1 || !user.team || owner != user.name;
        }
        let Some(stage) = self.stages.get(self.stage_index) else {
            return false;
        };
        if let Some(name) = &stage.reviewer
            && (!user.team || name != &user.name)
        {
            return false;
        }
        if !user.team {
            return true;
        }
        // Don't let a named later reviewer take an earlier open slot.
        owner != user.name
            && !self
                .decisions
                .iter()
                .any(|v| v.attempt == self.attempt && v.reviewer == user.name)
            && !self.stages[self.stage_index + 1..]
                .iter()
                .any(|s| s.reviewer.as_ref() == Some(&user.name))
    }

    pub fn vote(&mut self, reviewer: String, approve: bool, note: String, decided_at: i64) {
        self.decisions.push(Vote {
            attempt: self.attempt,
            stage_index: self.stage_index,
            reviewer,
            approve,
            note,
            decided_at,
        });
    }

    pub fn preserve_legacy(&mut self, reviewer: &str, note: &str, decided_at: i64) {
        if self.decisions.is_empty() {
            self.vote(reviewer.to_owned(), true, note.to_owned(), decided_at);
        }
    }

    pub fn approved(&self) -> bool {
        if self.stages.is_empty() {
            return true;
        }
        let mut votes = self.decisions.iter().filter(|v| v.attempt == self.attempt);
        self.last()
            && self.stages.iter().enumerate().all(|(i, s)| {
                votes.next().is_some_and(|v| {
                    v.approve
                        && v.stage_index == i
                        && s.reviewer.as_ref().is_none_or(|r| r == &v.reviewer)
                })
            })
            && votes.next().is_none()
    }

    pub fn can_recover(
        &self,
        user: &Identity,
        owner: &str,
        reviewer: Option<&str>,
        status: &str,
        http: Option<u16>,
    ) -> bool {
        // An unassigned legacy gate allowed the sole administrator to submit
        // and approve. Another reviewer must be able to reconcile that case.
        let legacy_self_review =
            self.stages.is_empty() && owner == "admin" && reviewer == Some(owner);
        self.external_reference.is_none()
            && (status == "failed" || status == "succeeded" && http == Some(202))
            && (!user.team || user.name != owner)
            && (user.role == "admin"
                || user.role == "reviewer"
                    && (Some(user.name.as_str()) == reviewer || legacy_self_review))
    }

    // Any HTTP success (including 202) rules out another send, even if
    // parsing the response or a later workflow step failed.
    pub fn can_reopen(&self, valid: bool, http: Option<u16>) -> bool {
        valid && self.attempt < 4 && http.is_none_or(|n| !(200..300).contains(&n))
    }

    pub fn progress(&self, out: &mut Value) {
        out["stage_index"] = json!(self.stage_index);
        out["stage_count"] = json!(self.count());
        out["stage_label"] = json!(self.stages.get(self.stage_index).map(|s| &s.label));
        out["attempt"] = json!(self.attempt);
        if let Some(reference) = &self.external_reference {
            out["external_reference"] = json!(reference);
        }
    }

    // Use the same policy for queue buttons and transactional mutation checks.
    pub fn decorate(
        &self,
        out: &mut Value,
        user: &Identity,
        admin: Option<&Roster>,
        valid: bool,
        receipt: bool,
    ) {
        self.progress(out);
        let status = out["status"].as_str().unwrap_or_default();
        let owner = out["owner"].as_str().unwrap_or("local");
        let reviewer = out["reviewer"].as_str();
        let http = out["write_http_status"]
            .as_u64()
            .or_else(|| out["approval"]["write_receipt"]["http_status"].as_u64())
            .and_then(|v| u16::try_from(v).ok());
        let can_cancel = status == "waiting" && self.can_cancel(admin, owner);
        let can_decide = !can_cancel && status == "waiting" && self.can_decide(user, owner);
        let can_recover = receipt && self.can_recover(user, owner, reviewer, status, http);
        out["can_cancel"] = json!(can_cancel);
        out["can_decide"] = json!(can_decide);
        out["can_recover"] = json!(can_recover);
        out["can_reopen"] = json!(can_recover && self.can_reopen(valid, http));
        out["stage_reviewer"] = json!(
            self.stages
                .get(self.stage_index)
                .and_then(|s| s.reviewer.as_deref())
        );
    }
}
