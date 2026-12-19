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
    if (!response.ok) throw Error(result.error);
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
  let current, reviewer;
  const officeName = (order) => ({
    transfer: t("跨仓调拨", "Stock transfer"),
    "lost-reply": t("调拨回执丢失", "Lost transfer receipt"),
    purchase: t("采购补货", "Purchase order"),
    refund: t("退货退款", "Return and refund"),
  })[order.scenario];
  function officeStatus(order) {
    const stage = {
      keeper: t("仓管审批", "Warehouse review"),
      buyer: t("采购初审", "Purchase review"),
      finance: t("财务复核", "Finance review"),
    }[order.stage];
    if (stage) return stage + (order.canReview ? "" : t(" · 等待其他审批人", " · Another reviewer required"));
    return {
      running: t("待核对回执", "Awaiting receipt"),
      completed: order.reference ? t("回执 ", "Receipt ") + order.reference : t("已完成", "Completed"),
      rejected: t("已拒绝", "Rejected"),
      withdrawn: t("已撤回", "Withdrawn"),
      failed: t("未成功", "Failed"),
    }[order.status] || order.status;
  }
  function officeSummary(order) {
    const parts = [t("申请人", "Applicant") + " " + order.owner, order.sku + " × " + order.quantity];
    if (order.orderId) parts.push(order.orderId);
    if (order.totalCents != null) parts.push("¥" + (order.totalCents / 100).toFixed(2));
    return parts.join(" · ");
  }

  const dialog = el("officeDetails");
  const form = el("officeDecision");
  let selected, officeVersion = 0;
  async function openOffice(runId) {
    const order = await call("dsh/order", "POST", { runId });
    if (dialog.open) return;
    selected = order;
    form.reset();
    el("officeHeading").textContent = officeName(order) + " · " + officeStatus(order);
    const body = el("officePayload");
    body.replaceChildren();
    text(body, "b", officeSummary(order));
    text(body, "pre", order.message);
    text(body, "small", t("请求号", "Request ID") + " · " + order.requestId);
    if (order.writeCalls) text(body, "div",
      t("写入次数 ", "Writes ") + order.writeCalls + t(" · 回执查询次数 ", " · Receipt checks ") + order.receiptQueries);
    for (const event of order.history) {
      const action = {
        approve: t("通过", "Approved"), reject: t("拒绝", "Rejected"),
        withdraw: t("撤回", "Withdrawn"), reconcile: t("核对回执", "Receipt checked"),
      }[event.action];
      text(body, "div", [event.user, action, event.comment].filter(Boolean).join(" · "));
    }
    const scope = {
      refund: t("仅受理模拟退货退款申请，不会划款。", "Simulated return approval only. No funds will move."),
      purchase: order.stage === "buyer"
        ? t("通过后交由另一位成员复核，暂不下单。", "Approval forwards to another reviewer. No order is placed yet.")
        : t("模拟采购单不会直接增加库存。", "A simulated purchase does not increase available stock."),
    }[order.scenario] || t("仅调整本地模拟仓库的库存。", "Only the local simulated warehouses are affected.");
    text(body, "p", scope);
    el("officeChoices").hidden = el("officeChoices").disabled = !order.canReview;
    el("officeLegend").textContent = t("核对单据后选择审批决定", "Verify the request and choose a decision");
    el("officeApprove").textContent = t("通过", "Approve");
    el("officeReject").textContent = t("拒绝", "Reject");
    el("officeNoteLabel").textContent = t("审批意见（可选）", "Comment (optional)");
    el("officeCancel").textContent = t("关闭", "Close");
    el("officeSubmit").hidden = !order.canReview && !order.canReconcile;
    el("officeSubmit").textContent = order.canReconcile
      ? t("核对原单回执", "Check original receipt") : t("确认提交", "Submit decision");
    dialog.showModal();
  }
  function officeRow(parent, order) {
    const row = text(parent, "div", "");
    row.className = "entry";
    const summary = text(row, "div", "");
    text(summary, "b", officeName(order));
    text(summary, "span", officeStatus(order));
    text(summary, "small", officeSummary(order));
    const review = order.canReview || order.canReconcile;
    const button = text(row, "button", review ? t("核对申请", "Review") : t("查看原单", "Details"));
    if (review) button.className = "primary";
    button.onclick = async () => {
      button.disabled = true;
      try {
        await openOffice(order.runId);
      } catch (e) {
        el("officeError").textContent = e.message;
      } finally {
        button.disabled = false;
      }
    };
  }
  async function loadOffice() {
    const version = ++officeVersion;
    const rows = el("officeRows");
    try {
      const state = await call("dsh/state");
      if (version !== officeVersion) return;
      const enabled = state.connected && state.demo;
      el("office").hidden = el("workflowTitle").hidden = !enabled;
      if (!enabled) return;
      el("workflowTitle").textContent = t("工作流审批", "Workflow approvals");
      el("officeTitle").textContent = t("业务审批", "Business approvals");
      el("officeHint").textContent = t("本地模拟 ERP · 请核对申请人、数量及金额。", "Local ERP demo · Verify the applicant, quantity and amount.");
      el("officeError").textContent = "";
      const { items } = await call("dsh/orders", "POST", {});
      if (version !== officeVersion) return;
      rows.replaceChildren();
      const active = (order) => ["pending_approval", "running"].includes(order.status);
      const pending = items.filter(active);
      if (!pending.length) text(rows, "p", t("暂无待处理的业务申请。", "No pending business requests."));
      for (const order of pending) officeRow(rows, order);
      if (pending.length < items.length) {
        const history = text(rows, "details", "");
        text(history, "summary", t("已结束", "Closed") + " · " + (items.length - pending.length));
        for (const order of items) if (!active(order)) officeRow(history, order);
      }
    } catch (e) {
      if (version !== officeVersion) return;
      rows.replaceChildren();
      el("officeError").textContent = e.message;
    }
  }
  el("officeCancel").onclick = () => dialog.close();
  dialog.oncancel = (e) => { if (el("officeSubmit").disabled) e.preventDefault(); };
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (e.submitter !== el("officeSubmit") || e.submitter.disabled || e.submitter.hidden) return;
    const decision = selected.canReconcile ? "reconcile" : form.elements.choice.value;
    const { runId, stage } = selected;
    const comment = el("officeNote").value.trim();
    el("officeSubmit").disabled = el("officeCancel").disabled = el("officeChoices").disabled = true;
    try {
      const order = await call("dsh/decision", "POST", { runId, stage, decision, comment });
      el("officeResult").textContent = [officeName(order), officeStatus(order), order.requestId].join(" · ");
    } catch (e) {
      el("officeResult").textContent = e.message + t(" 请先查看原单进度。", " Check the original request before retrying.");
    } finally {
      dialog.close();
      el("officeSubmit").disabled = el("officeCancel").disabled = false;
      await loadOffice();
    }
  };
  async function open(id) {
    const run = await call("runs/" + id),
      a = run.approval;
    if (!a || run.status !== "waiting") {
      await load();
      return;
    }
    current = id;
    const body = el("payload");
    body.replaceChildren();
    text(body, "h3", run.flow.name + " · v" + run.version + " · #" + id);
    text(body, "small", t("提交人", "Submitted by") + " · " + run.owner);
    text(body, "p", a.prompt).translate = false;
    text(body, "h3", t("原始问题", "Original input"));
    text(body, "pre", run.question);
    if (a.tool) text(body, "h3", a.tool.name);
    text(body, "h3", t("请求预览", "Request preview"));
    text(body, "pre", a.preview || a.text);
    const notice = fmApprovalNotice(a, id);
    if (notice) {
      text(body, "h3", notice.title);
      text(body, "p", notice.label);
      text(body, "pre", notice.text).translate = false;
    }
    el("decision").reset();
    el("reviewError").textContent = "";
    el("details").showModal();
  }
  async function load() {
    const rows = el("rows");
    const data = await call(reviewer ? "runs?approvals=true" : "published");
    const items = data.filter((v) => !reviewer || v.status === "waiting");
    el("error").textContent = "";
    el("delivery").textContent = "";
    rows.replaceChildren();
    if (!items.length)
      text(
        rows,
        "p",
        reviewer
          ? t("目前没有待审批的请求。", "No pending requests.")
          : t("暂无已发布应用", "No published apps."),
      );
    for (const item of items) {
      const row = text(rows, "div", "");
      row.className = "entry";
      if (!reviewer) {
        const link = text(row, "a", item.name);
        link.href = "/app/" + item.id;
        link.translate = false;
      } else {
        text(
          row,
          "span",
          "#" + item.id + " · " + item.name + " · " + item.owner,
        ).translate = false;
        text(row, "button", t("审核请求", "Review")).onclick = () =>
          open(item.id).catch(error);
      }
    }
    if (reviewer) await loadOffice();
  }
  el("logout").onclick = () =>
    call("auth/logout", "POST")
      .then(() => location.reload())
      .catch(error);
  el("refresh").onclick = () => load().catch(error);
  el("cancel").onclick = () => el("details").close();
  el("decision").onsubmit = async (e) => {
    e.preventDefault();
    if (!e.submitter) return;
    const controls = el("decision").querySelectorAll("button");
    controls.forEach((b) => (b.disabled = true));
    try {
      const result = await call("runs/" + current + "/decision", "POST", {
        approve: e.submitter.value === "yes",
        credential: el("credential").value,
        note: el("note").value,
      });
      el("details").close();
      await load();
      const notice = fmApprovalNotice(result.approval, result.id);
      if (notice)
        el("delivery").textContent = "#" + result.id + " · " + notice.title + " · " + notice.label;
    } catch (error) {
      el("reviewError").textContent = error.message;
    } finally {
      el("credential").value = "";
      controls.forEach((b) => (b.disabled = false));
    }
  };
  call("me")
    .then((me) => {
      reviewer = me.role === "reviewer";
      el("user").textContent = me.name;
      el("title").textContent = reviewer
        ? t("审批队列", "Review queue")
        : t("已发布应用", "Published apps");
      el("hint").textContent = reviewer
        ? t(
            "请核对目标地址与请求内容。审批通过后会继续执行。",
            "Review the destination and request. Approving resumes execution.",
          )
        : t("选择一个应用开始提问。", "Choose an app to get started.");
      return load();
    })
    .catch(error);
})();
