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
    pub(crate) fn read(db: &Connection) -> Result<Self> {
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
        let mut assigned = HashSet::new();
        for name in stages
            .iter()
            .flat_map(ApprovalStage::names)
            .map(String::as_str)
        {
            if name == "@manager" && owner.is_none() {
                continue;
            }
            ensure!(
                assigned.insert(name),
                "直属主管与其他审批人重复，请调整人选"
            );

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
            available >= stages.iter().map(ApprovalStage::seats).sum::<usize>(),
            "团队可用审批人数不足，各级和会签席位需由不同成员处理，申请人不能参与审批"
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
            stages.iter().all(|s| s.names().next().is_none()),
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
struct Handoff {
    attempt: u32,
    stage_index: usize,
    from: String,
    to: String,
    note: String,
    handed_at: i64,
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
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    handoffs: Vec<Handoff>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    manager: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub return_note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revision_of: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    revision_id: Option<i64>,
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
            handoffs: vec![],
            manager: None,
            return_note: None,
            revision_of: None,
            revision_id: None,
            external_reference: None,
        }
    }

    fn count(&self) -> usize {
        self.stages.len().max(1)
    }

    pub fn last(&self) -> bool {
        self.stage_index + 1 == self.count()
    }

    // Resolve the applicant's manager exactly once. Keep the published
    // definition unchanged for the runtime's snapshot equality check.
    pub(crate) fn bind(&mut self, db: &Connection, owner: &str) -> Result<()> {
        if self
            .stages
            .iter()
            .any(|s| s.reviewer.as_deref() == Some("@manager"))
        {
            let manager = crate::auth::manager_for(db, owner)?;
            ensure!(manager.is_some(), "申请人尚未配置直属主管，请联系管理员");
            self.manager = manager;
        }
        self.validate(db, owner)
    }

    fn assigned(&self) -> Vec<ApprovalStage> {
        let mut stages = self.stages.clone();
        for stage in &mut stages {
            if stage.reviewer.as_deref() == Some("@manager") && self.manager.is_some() {
                stage.reviewer.clone_from(&self.manager);
            }
        }
        stages
    }

    pub(super) fn validate(&self, db: &Connection, owner: &str) -> Result<()> {
        check_reviewers(db, &self.assigned(), Some(owner))?;
        for h in self.handoffs.iter().filter(|h| h.attempt == self.attempt) {
            ensure!(
                active(db, &h.to)? && h.to != owner,
                "接手审批的成员已不可用，请联系管理员"
            );
        }
        Ok(())
    }

    pub fn can_cancel(&self, admin: Option<&Roster>, owner: &str) -> bool {
        admin.is_some_and(|roster| {
            roster.check(&self.assigned(), Some(owner)).is_err()
                || self
                    .handoffs
                    .iter()
                    .any(|h| h.attempt == self.attempt && !roster.0.contains(&h.to))
        })
    }

    // An empty list denotes one open seat. A handoff replaces exactly
    // the caller's seat, never the entire set of parallel approvers.
    fn reviewers(&self, index: usize) -> Vec<&str> {
        let mut people: Vec<_> = self
            .stages
            .get(index)
            .into_iter()
            .flat_map(ApprovalStage::names)
            .map(|n| {
                if n == "@manager" {
                    self.manager.as_deref().unwrap_or("@manager")
                } else {
                    n.as_str()
                }
            })
            .collect();
        for h in self
            .handoffs
            .iter()
            .filter(|h| h.attempt == self.attempt && h.stage_index == index)
        {
            if people.is_empty() {
                people.push(&h.to);
            } else if let Some(seat) = people.iter_mut().find(|n| **n == h.from) {
                *seat = &h.to;
            }
        }
        people
    }

    fn voted(&self, name: &str) -> bool {
        self.decisions
            .iter()
            .any(|v| v.attempt == self.attempt && v.reviewer == name)
    }

    pub fn can_decide(&self, user: &Identity, owner: &str) -> bool {
        if !matches!(user.role.as_str(), "admin" | "reviewer") || self.stage_index >= self.count() {
            return false;
        }
        let people = self.reviewers(self.stage_index);
        if !people.is_empty() && (!user.team || !people.contains(&user.name.as_str())) {
            return false;
        }
        if !user.team {
            return true;
        }
        // Preserve old unassigned one-step policy until a recovery / handoff.
        if self.stages.is_empty() && self.attempt == 1 && people.is_empty() {
            return true;
        }
        owner != user.name
            && !self.voted(&user.name)
            && !(self.stage_index + 1..self.count())
                .any(|i| self.reviewers(i).contains(&user.name.as_str()))
    }

    pub(super) fn handoff_count(&self) -> usize {
        self.handoffs.len()
    }

    pub(crate) fn transfer_targets(&self, roster: &Roster, owner: &str, from: &str) -> Vec<String> {
        let i = self.stage_index;
        if from == owner
            || self
                .stages
                .get(i)
                .is_some_and(|s| s.reviewer.as_deref() == Some("@manager"))
            || self
                .handoffs
                .iter()
                .any(|h| h.attempt == self.attempt && h.stage_index == i && h.to == from)
        {
            return vec![];
        }
        // Never make someone responsible for two seats, allow a transfer
        // chain or let a delegated seat return to the previous holder.
        let mut blocked: HashSet<&str> =
            (0..self.count()).flat_map(|i| self.reviewers(i)).collect();
        blocked.extend([owner, from]);
        blocked.extend(
            self.handoffs
                .iter()
                .filter(|h| h.attempt == self.attempt)
                .map(|h| h.from.as_str()),
        );
        let mut candidates: Vec<_> = roster
            .0
            .iter()
            .filter(|name| !blocked.contains(name.as_str()) && !self.voted(name))
            .cloned()
            .collect();
        candidates.sort();
        candidates
    }

    pub(super) fn transfer(
        &mut self,
        db: &Connection,
        owner: &str,
        from: &str,
        to: String,
        note: String,
    ) -> Result<()> {
        ensure!(
            self.transfer_targets(&Roster::read(db)?, owner, from)
                .contains(&to),
            "不能转交给该成员，请刷新后确认可选人"
        );
        self.handoffs.push(Handoff {
            attempt: self.attempt,
            stage_index: self.stage_index,
            from: from.to_string(),
            to,
            note,
            handed_at: now()?,
        });
        Ok(())
    }

    fn signed(&self, index: usize) -> impl Iterator<Item = &Vote> {
        self.decisions
            .iter()
            .filter(move |v| v.attempt == self.attempt && v.stage_index == index && v.approve)
    }

    fn required(&self, index: usize) -> usize {
        self.stages.get(index).map_or(1, ApprovalStage::seats)
    }

    pub(super) fn stage_complete(&self) -> bool {
        self.signed(self.stage_index).count() == self.required(self.stage_index)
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
        // Runtime-only legacy snapshots may predate the per-reviewer log.
        if self.stages.is_empty() && self.handoffs.is_empty() {
            return true;
        }
        self.last()
            && self
                .decisions
                .iter()
                .filter(|v| v.attempt == self.attempt)
                .all(|v| v.stage_index < self.count() && v.approve)
            && (0..self.count()).all(|index| {
                let votes: HashSet<_> = self.signed(index).map(|v| v.reviewer.as_str()).collect();
                votes.len() == self.required(index)
                    && votes.len() == self.signed(index).count()
                    && self
                        .reviewers(index)
                        .iter()
                        .all(|name| votes.contains(name))
            })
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
        out["signed_count"] = json!(self.signed(self.stage_index).count());
        out["required_count"] = json!(self.required(self.stage_index));
        if let Some(note) = &self.return_note {
            out["return_note"] = json!(note);
        }
        if let Some(previous) = self.revision_of {
            out["revision_of"] = json!(previous);
        }
        if let Some(next) = self.revision_id {
            out["revision_id"] = json!(next);
        }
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
        let can_cancel = status == "waiting"
            && (self.can_cancel(admin, owner) || (!valid && user.role == "admin"));
        let can_decide = !can_cancel && status == "waiting" && self.can_decide(user, owner);
        let can_recover = receipt && self.can_recover(user, owner, reviewer, status, http);
        let can_return = can_decide
            && valid
            && self.attempt == 1
            && owner != "automation"
            && out["source"] == "api";
        let pending: Vec<_> = self
            .reviewers(self.stage_index)
            .into_iter()
            .filter(|name| !self.voted(name))
            .collect();
        let stale = status == "waiting" && !valid;
        out["approval_stale"] = json!(stale);
        out["can_cancel"] = json!(can_cancel);
        out["can_decide"] = json!(can_decide);
        out["can_return"] = json!(can_return);
        out["can_recover"] = json!(can_recover);
        out["can_reopen"] = json!(can_recover && self.can_reopen(valid, http));
        out["handoff_count"] = json!(self.handoffs.len());
        out["decision_count"] = json!(self.decisions.len());
        out["stage_reviewer"] = json!((!pending.is_empty()).then(|| pending.join("、")));
    }
}
