"use strict";
(() => {
  const el = (id) => document.getElementById(id);
  const t = (zh, en) => (window.fmLang === "en" ? en : zh);
  const text = (parent, tag, value) => {
    const node = document.createElement(tag);
    node.textContent = value;
    parent.append(node);
    return node;
  };
  async function call(path, method = "GET", body, token) {
    const headers = { "X-ForgeMind": "1" };
    if (token) headers.Authorization = "Bearer " + token;
    if (body) headers["Content-Type"] = "application/json";
    const response = await fetch("/api/" + path, {
      method,
      headers,
      body: JSON.stringify(body),
      redirect: "error",
    });
    if (response.status === 401 && !token) location.reload();
    const result = await response.json();
    if (!response.ok) throw Object.assign(Error(result.error), { status: response.status });
    return result;
  }
  const error = (e) => {
    el("error").textContent = e.message;
  };
  if (el("signin")) {
    el("signin").onsubmit = async (e) => {
      e.preventDefault();
      const token = el("accessKey").value.trim();
      el("accessKey").value = "";
      try {
        await call("auth/login", "POST", null, token);
        location.reload();
      } catch (e) {
        error(e);
        el("accessKey").focus();
      }
    };
    return;
  }
  let current, queue, opening = false;
  const { officeName, officeSummary, officeStatus, officeSource, formatTime, workflowStatus, writePanel } = businessInbox;

  const dialog = el("officeDetails");
  const form = el("officeDecision");
  let selected;
  async function openOffice(runId) {
    const order = await call("dsh/order", "POST", { runId });
    if (dialog.open) return;
    selected = order;
    form.reset();
    const heading = (o) => (o.fulfillment ? o.reference : officeName(o)) + " · " + officeStatus(o);
    el("officeHeading").textContent = heading(order);
    const body = el("officePayload");
    body.replaceChildren();
    text(body, "b", [officeSource(order), t("申请人 ", "Applicant ") + order.owner,
      officeSummary(order)].join(" · "));
    if (order.fulfillment) {
      const panel = text(body, "div", "");
      purchaseDesk.mount(panel, order, call, (fresh) => {
        if (panel.isConnected && selected?.runId === fresh.runId) {
          selected = fresh;
          el("officeHeading").textContent = heading(fresh);
        }
        load().catch(error);
      });
    } else {
      if (order.reference) text(body, "div", t("业务回执 ", "Receipt ") + order.reference);
      if (order.message) text(body, "p", businessInbox.basisText(order));
    }
    const details = text(body, "details", "");
    text(details, "summary", t("单据编号与原始记录", "Identifiers and source record"));
    text(details, "div", t("请求号", "Request ID") + " · " + order.requestId);
    text(details, "div", t("运行编号", "Run ID") + " · " + order.runId);
    if (order.basis) text(details, "pre", order.message);
    if (order.writeCalls) text(details, "div",
      t("写入次数 ", "Writes ") + order.writeCalls + t(" · 回执查询次数 ", " · Receipt checks ") + order.receiptQueries);
    const log = order.fulfillment ? details : body;
    for (const event of order.history || []) {
      const action = {
        approve: t("通过", "Approved"), reject: t("拒绝", "Rejected"),
        withdraw: t("撤回", "Withdrawn"), reconcile: t("核对回执", "Receipt checked"),
        assign: t("分配", "Assigned"),
      }[event.action] || event.action;
      text(log, "div", [event.role && businessInbox.stage(event.role), event.user, action, event.comment].filter(Boolean).join(" · "));
      if (event.at) text(log, "small", formatTime(event.at / 1000));
    }
    const enterprise = order.source === "enterprise";
    const scope = enterprise
      ? t("此单连接企业系统，审批通过可能产生实际业务写入。请核对申请人、商品和金额。",
          "Connected to an enterprise system. Approval can change business records. Check the applicant, item and amount.")
      : {
          refund: t("仅受理模拟退货退款申请，不会划款。", "Simulated return approval only. No funds will move."),
          purchase: order.stage === "buyer"
            ? t("通过后交由另一位成员复核，暂不下单。", "Approval forwards to another reviewer. No order is placed yet.")
            : t("模拟采购单不会直接增加库存。", "A simulated purchase does not increase available stock."),
        }[order.scenario] || t("仅调整本地模拟仓库的库存。", "Only the local simulated warehouses are affected.");
    if (order.canReview) text(body, "p", scope).className = enterprise ? "enterprise-notice" : "";
    else if (order.status === "pending_approval")
      text(body, "p", t("请等待另一位有权限的审批人处理。", "Another authorized reviewer must act."));
    else if (order.canReconcile)
      text(body, "p", t("核对原单只查询回执，不会再次提交申请。", "This checks the receipt without submitting the request again."));
    el("officeChoices").hidden = el("officeChoices").disabled = !order.canReview;
    el("officeLegend").textContent = t("核对单据后选择审批决定", "Verify the request and choose a decision");
    el("officeApprove").textContent = t("通过", "Approve");
    el("officeReject").textContent = t("拒绝", "Reject");
    el("officeNoteLabel").textContent = t("审批意见（可选）", "Comment (optional)");
    el("officeCancel").textContent = t("关闭", "Close");
    el("officeSubmit").hidden = !order.canReview && !order.canReconcile;
    el("officeSubmit").disabled = order.canReview;
    el("officeSubmit").textContent = order.canReconcile
      ? t("核对原单回执", "Check original receipt") : t("请先选择决定", "Choose a decision");
    dialog.showModal();
  }
  el("officeCancel").onclick = () => dialog.close();
  dialog.oncancel = (e) => { if (el("officeCancel").disabled) e.preventDefault(); };
  el("officeChoices").onchange = () => {
    const choice = form.elements.choice.value;
    if (!choice || el("officeChoices").disabled) return;
    el("officeSubmit").textContent = choice === "approve" ? t("确认通过", "Confirm approval") : t("确认拒绝", "Confirm rejection");
    el("officeSubmit").disabled = false;
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (e.submitter !== el("officeSubmit") || e.submitter.disabled || e.submitter.hidden) return;
    const decision = selected.canReconcile ? "reconcile" : form.elements.choice.value;
    const { runId, stage } = selected;
    const comment = el("officeNote").value.trim();
    el("officeSubmit").disabled = el("officeCancel").disabled = el("officeChoices").disabled = true;
    try {
      const order = await call("dsh/decision", "POST", { runId, stage, decision, comment });
      el("delivery").textContent = [officeName(order), officeStatus(order),
        order.reference && t("回执 ", "Receipt ") + order.reference, order.requestId].filter(Boolean).join(" · ");
    } catch (e) {
      const original = await call("dsh/order", "POST", { runId }).catch(() => null);
      const known = original && [officeName(original), officeStatus(original), original.reference].filter(Boolean).join(" · ");
      el("delivery").textContent = [selected.requestId, known, e.message,
        t("请先查看原单进度。", "Check the original before retrying.")].filter(Boolean).join(" · ");
    } finally {
      dialog.close();
      el("officeSubmit").disabled = el("officeCancel").disabled = false;
      await load();
    }
  };
  async function open(id) {
    const run = await call("runs/" + id),
      a = run.approval;
    if (!a) throw Error(t("审批记录不存在，请刷新。", "Approval record no longer available. Refresh the list."));
    const waiting = run.status === "waiting";
    const canDecide = waiting && run.can_decide;
    current = canDecide || run.can_recover ? run : null;
    el("reviewTitle").textContent = waiting ? t("审核请求", "Review request") : workflowStatus(run);
    el("workflowChoices").disabled = el("workflowChoices").hidden = !canDecide;
    el("credential").hidden = el("credential").disabled = !run.approver_protected;
    document.querySelector('label[for="credential"]').hidden = !run.approver_protected;
    el("decline").hidden = !canDecide;
    el("accept").hidden = !current || run.approval_stale;
    el("accept").textContent = run.can_recover ? t("确认核对结果", "Confirm outcome") : businessInbox.approveLabel(run);
    el("cancel").textContent = t("关闭", "Close");
    const body = el("payload");
    body.replaceChildren();
    text(body, "h3", run.flow.name + " · v" + run.version + " · #" + id).translate = false;
    text(body, "small", t("提交人", "Submitted by") + " · " + run.owner).translate = false;
    const progress = businessInbox.progressPanel(run);
    if (progress) body.append(progress);
    if (canDecide && run.approval_stale) text(body, "p", businessInbox.staleReason());
    if (waiting && !canDecide) text(body, "p", t("请等待当前审批人处理。", "Waiting for the assigned reviewer."));
    const write = writePanel(run, true);
    if (write) body.append(write);
    else {
      text(body, "p", a.prompt).translate = false;
      text(body, "h3", t("原始问题", "Original input"));
      text(body, "pre", run.question);
      if (a.tool) text(body, "h3", a.tool.name);
      text(body, "h3", t("请求预览", "Request preview"));
      text(body, "pre", a.preview || a.text);
    }
    const notice = fmApprovalNotice(a, id);
    if (notice) {
      text(body, "h3", notice.title);
      text(body, "p", notice.label);
      text(body, "pre", notice.text).translate = false;
    }
    if (!waiting && !a.stages?.length) {
      text(body, "h3", t("审批结果", "Review outcome"));
      text(body, "p", [run.reviewer, a.decision == null ? "" : a.decision
        ? t("已通过", "Approved") : workflowStatus(run), formatTime(a.decided_at)].filter(Boolean).join(" · "));
      if (a.note) text(body, "p", a.note).translate = false;
    }
    if (!waiting) {
      if (run.error) text(body, "pre", run.error);
      if (run.answer && !write) text(body, "pre", run.answer);
      if (run.status === "processing")
        text(body, "p", t("正在执行。请核对原单，勿重复提交。", "Processing. Check the original request before any further action."));
    }
    const recovery = businessInbox.recoveryPanel(run, run.approver_protected);
    if (recovery) {
      body.append(recovery);
      businessInbox.bindRecovery(body);
    }
    el("decision").reset();
    el("decision").querySelector(".fm-plan-confirm")?.remove();
    el("workflowChoices").querySelector(".fm-review-options")?.remove();
    document.querySelector('label[for="note"]').textContent = t("审批备注（可选）", "Review note (optional)");
    if (canDecide) businessInbox.bindDecision(run, el("decision"), el("note"), el("accept"), el("decline"));
    el("reviewError").textContent = "";
    el("details").showModal();
  }
  async function inspect(row, button) {
    if (opening || dialog.open || el("details").open) return;
    opening = button.disabled = true;
    el("error").textContent = "";
    try {
      if (row.type === "office") await openOffice(row.id);
      else await open(row.id);
    } catch (e) {
      error(e);
    } finally {
      opening = button.disabled = false;
    }
  }
  async function load() {
    el("error").textContent = "";
    if (queue) return queue();
    const rows = el("rows");
    const items = await call("apps");
    appLibrary.mount(rows,items,call);
  }
  el("logout").onclick = () =>
    call("auth/logout", "POST")
      .then(() => location.reload())
      .catch(error);
  el("refresh").onclick = () => load().catch(error);
  el("cancel").onclick = () => el("details").close();
  el("details").oncancel = (e) => { if (el("cancel").disabled) e.preventDefault(); };
  el("details").onclose = () => {
    el("credential").value = "";
    el("payload").replaceChildren();
    current = null;
  };
  // Enter in the credential field must not pick the first decision button.
  el("decision").onkeydown = (e) => {
    if (e.key === "Enter" && e.target.tagName === "INPUT") e.preventDefault();
  };
  el("decision").onsubmit = async (e) => {
    e.preventDefault();
    if (!e.submitter || e.submitter.disabled || e.submitter.hidden || !current) return;
    const controls = el("decision").querySelectorAll("button");
    controls.forEach((b) => (b.disabled = true));
    try {
      const path = "runs/" + current.id;
      const body = current.can_recover ? businessInbox.recoveryBody(current, el("payload")) : {
        ...businessInbox.decisionBody(current, el("decision"), e.submitter.value === "yes", el("note").value),
        credential: el("credential").value,
      };
      let result;
      try {
        result = await call(path + (current.can_recover ? "/recovery" : "/decision"), "POST", body);
      } catch (original) {
        // A lost response can hide a successful decision. Read once, never retry a write.
        result = await call(path).catch(() => null);
        if (!businessInbox.changed(current, result)) throw original;
      }
      el("details").close();
      const notice = fmApprovalNotice(result.approval, result.id);
      const delivery = el("delivery");
      delivery.textContent = ["#" + result.id, workflowStatus(result), notice?.title,
        notice?.label].filter(Boolean).join(" · ");
      const progress = businessInbox.progressPanel(result);
      if (progress) delivery.append(progress);
      const write = writePanel(result);
      if (write) delivery.append(write);
      await load().catch(error);
    } catch (error) {
      el("reviewError").textContent = error.message;
    } finally {
      el("credential").value = "";
      controls.forEach((b) => (b.disabled = false));
    }
  };
  call("me")
    .then((me) => {
      const reviewer = me.role === "reviewer";
      if (reviewer) queue = businessInbox.portal(me,
        (path, method, body) => call(path.slice(1), method, body), inspect, el("rows"));
      el("user").textContent = me.name;
      el("title").textContent = reviewer
        ? t("统一待办", "Inbox")
        : t("我的应用", "My apps");
      el("hint").textContent = reviewer
        ? t(
            "在「待我处理」核对申请。处理后，打开详情查看审批记录和执行结果。",
            "Review requests under To do. Open the details to see decisions and execution results.",
          )
        : t("选择应用发起申请，或点申请编号查看进度。", "Open an app or select a request number to check progress.");
      return load();
    })
    .catch(error);
})();
