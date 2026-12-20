"use strict";

// The Studio and the reviewer portal share one list and filters. Detail dialogs
// re-read the authoritative record and enforce the permissions of that page.
const deliveryRules = (() => {
  const ui = (zh,en) => window.fmLang === "en" ? en : zh;
  const duration = m => !m ? ui("不限时","No deadline") :
    m%1440===0 ? ui(m/1440+" 天",m/1440+" d") :
    m%60===0 ? ui(m/60+" 小时",m/60+" h") : ui(m+" 分钟",m+" min");
  const operators={
    eq:ui("等于","equals"),ne:ui("不等于","is not"),contains:ui("包含","contains"),
    gte:ui("大于等于","at least"),lte:ui("小于等于","at most"),
    present:ui("已填写","is set"),absent:ui("未填写","is empty"),
  };
  const caption=f=>inputFields.label(f)+(f.display?.control==="items"?
    f.display.priced?ui(" · 合计金额（元）"," · Total (CNY)"):ui(" · 总数量"," · Total quantity"):"");
  function ruleLabel(p,fields=[]) {
    const labels=[];
    if (p.when) {
      const {field,op,value}=p.when;
      const f=fields.find(v=>v.name===field);
      const name=f?caption(f):p.branch?.label&&p.branch.label!==field?p.branch.label:inputFields.label({name:field});
      labels.push([name,operators[op],value].filter(Boolean).join(" "));
    }
    if (p.delay_minutes) labels.push(ui("延后 ","Delay ")+duration(p.delay_minutes));
    return labels.join(" · ");
  }
  return {duration,operators,caption,ruleLabel};
})();

const businessInbox = (() => {
  const t = (zh, en) => window.fmLang === "en" ? en : zh;
  const pageSize = 12;
  const status = (code) => ({
    waiting: t("待审批", "Waiting for review"),
    processing: t("执行中", "Executing"),
    running: t("待核对回执", "Awaiting receipt"),
    completed: t("已完成", "Completed"),
    succeeded: t("已完成", "Completed"),
    rejected: t("已拒绝", "Rejected"),
    withdrawn: t("已撤回", "Withdrawn"),
    failed: t("执行失败", "Failed"),
  })[code] || code;
  const stage = (code) => ({
    keeper: t("仓管审批", "Warehouse review"),
    buyer: t("采购初审", "Purchasing review"),
    finance: t("财务复核", "Finance review"),
  })[code] || t("业务审批", "Business review");
  const officeName = (order) => ({
    transfer: t("跨仓调拨", "Stock transfer"),
    "lost-reply": t("调拨回执丢失", "Lost transfer receipt"),
    purchase: t("采购补货", "Purchase order"),
    refund: t("退货退款", "Return and refund"),
  })[order.scenario] || t("业务申请", "Business request");
  function officeStatus(order) {
    if (order.status === "pending_approval") return t("待", "Pending · ") + stage(order.stage);
    if (order.status !== "completed" || order.scenario !== "purchase") return status(order.status);
    const f = order.fulfillment;
    if (!f) return t("已下单", "PO issued");
    if (!f.remaining) return t("已入库", "Received");
    if (f.rejected) return t("拒收待补送", "Replacement due");
    return f.received ? t("部分入库", "Partially received") : t("待到货", "Awaiting delivery");
  }
  function overdue(f) {
    return !!(f?.remaining && f.expectedDate && f.expectedDate < new Date(Date.now()+8*3600000).toISOString().slice(0,10));
  }
  const officeSummary = (order) => [
    [order.sku, order.quantity].filter((v) => v != null).join(" × "),
    order.orderId,
    order.fulfillment?.supplier,
    order.totalCents == null ? "" : "¥" + (order.totalCents / 100).toFixed(2),
  ].filter(Boolean).join(" · ");
  function basisText(order) {
    if (!order.basis) return order.message;
    const { east, west, minimum, reserve, unitCents, planning } = order.basis;
    const gap = minimum - east;
    const available = Math.max(0, west - reserve);
    const price = "¥" + (unitCents / 100).toFixed(2);
    return t(`申请时东仓有 ${east} 件，目标 ${minimum} 件，缺 ${gap} 件。西仓保留 ${reserve} 件后可调 ${available} 件。`,
      `At submission East had ${east} against a target of ${minimum}, a gap of ${gap}. West can spare ${available} after reserving ${reserve}. `) +
      (order.scenario === "purchase"
        ? t(`采购 ${order.quantity} 件，每件 ${price}。`, `Purchase ${order.quantity} at ${price} each. `)
        : t(`调拨后东仓 ${east + order.quantity} 件，西仓 ${west - order.quantity} 件。`, `After transfer East will have ${east + order.quantity} and West ${west - order.quantity}. `)) +
      (planning ? planningText(planning, order.scenario === "purchase") : "");
  }
  function planningText(p, purchase) {
    const demand = t(`近 ${p.days} 天售出 ${p.sold} 件，交期 ${p.leadDays} 天预计消耗 ${p.projected} 件。加安全库存 ${p.safety} 件，与最低库存 ${p.floor} 件取较高值。`,
      `${p.sold} sold in ${p.days} days. Demand over the ${p.leadDays}-day lead time is ${p.projected} units. Add ${p.safety} safety units and keep at least ${p.floor}.`);
    return demand + (purchase ? t(`${p.supplier}按每包 ${p.pack} 件整包供货。`, ` ${p.supplier} ships packs of ${p.pack}.`) : "");
  }
  const officeSource = (order) => order.source === "enterprise"
    ? order.connector || t("企业 ERP", "Enterprise ERP")
    : t("模拟 ERP", "Demo ERP");
  const formatTime = (seconds) => seconds
    ? new Date(seconds * 1000).toLocaleString(window.fmLang === "en" ? "en-GB" : "zh-CN", {
        year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
      })
    : "";
  const waitSeconds = (r, now) => r.created > 0 && r.created <= now ? now - r.created : null;
  function waitLabel(seconds) {
    if (seconds == null) return t("请核对申请时间", "Check creation time");
    const minutes = Math.floor(seconds / 60), hours = Math.floor(minutes / 60);
    const days = Math.floor(hours / 24);
    const duration = days ? t(`${days} 天 ${hours % 24} 小时`, `${days}d ${hours % 24}h`)
      : hours ? t(`${hours} 小时 ${minutes % 60} 分`, `${hours}h ${minutes % 60}m`)
        : minutes ? t(`${minutes} 分钟`, `${minutes}m`) : t("不足 1 分钟", "< 1m");
    return t("已等待 ", "Waiting ") + duration;
  }
  const pending = (o) => o.status === "pending_approval" || o.status === "running" || o.fulfillment?.remaining > 0;
  const actionable = (o) => !!(o.canReview || o.canReconcile ||
    (o.fulfillment?.remaining && (o.fulfillment.canTrack || o.fulfillment.canReceive)));

  // An HTTP 202 finishes the workflow, but the destination may still be working.
  const accepted = (run) => run.status === "succeeded" &&
    (run.approval?.write_receipt?.http_status ?? run.write_http_status) === 202;
  const indexOf = (run) => run.stage_index ?? run.approval?.stage_index ?? 0;
  const attemptOf = (run) => run.attempt ?? run.approval?.attempt ?? 1;
  const stagesOf = (run) => run.approval?.stages || [];
  const totalOf = (run) => run.stage_count || stagesOf(run).length || 1;
  const forwards = (run) => indexOf(run) + 1 < totalOf(run);
  const awaitingOthers = (run) => (run.signed_count || 0) + 1 < run.required_count;
  const decisionKey = (run) => ({ stage_index: indexOf(run), attempt: attemptOf(run), handoff_count: run.handoff_count || 0 });
  const changed = (before, after) => after && (before.status !== after.status ||
    indexOf(before) !== indexOf(after) || attemptOf(before) !== attemptOf(after) ||
    before.handoff_count !== after.handoff_count || before.decision_count !== after.decision_count ||
    before.external_reference !== after.external_reference);
  const staleReason = () => t("流程或申请权限已变更。请拒绝旧申请，由有权限的同事按当前流程重新提交。此次不会发送业务请求。",
    "The workflow or access has changed. Reject this request and ask an authorized colleague to resubmit. Nothing will be sent.");
  const approveLabel = (run) => awaitingOthers(run)
    ? t("同意会签", "Sign off") : forwards(run)
    ? t("通过并转交下一级", "Approve and forward") : t("通过并执行", "Approve and execute");
  function workflowStatus(run) {
    if (run.external_reference) return t("已核对原单", "Verified externally");
    if (run.return_note) return run.revision_id
      ? t("已重新提交", "Resubmitted") + " · #" + run.revision_id : t("已退回修改", "Returned for changes");
    if (run.status === "waiting" && run.stage_label) {
      const progress = run.required_count > 1
        ? t(" · 会签 ", " · Signed ") + run.signed_count + "/" + run.required_count : "";
      return (indexOf(run) + 1) + "/" + totalOf(run) + " · " + run.stage_label + progress;
    }
    const delivery = run.delivery?.status || run.delivery_status;
    if (delivery === "overdue") return t("后续办理已超期","Overdue");
    if (delivery === "confirm") return t("待经办人办结","Awaiting completion");
    if (delivery === "check") return t("后续执行待核对", "Check follow-up");
    if (delivery === "running" || delivery === "pending") return t("后续执行中", "Following up");
    if (delivery === "done") return t("后续办理已完成", "Follow-up complete");
    return accepted(run) ? t("已受理", "Accepted") : status(run.status);
  }

  function workflowRow(run, me) {
    const todo = !!(run.can_decide || run.can_cancel || run.can_recover);
    const fields = inputFields.summary(run.question);
    const summary = run.question_summary || (fields ? fields.map(([k, v]) => k + " " + v).join(" · ") : run.question);
    const next = ["overdue","confirm"].includes(run.delivery_status) ? t("到自动执行记录核实办理进度","Check action history") : run.delivery_status === "check" ? t("请管理员在自动执行记录中查原单","Ask the admin to check action history") :
      run.external_reference || (run.return_note
      ? run.revision_id ? t("查看新申请", "See new request") + " #" + run.revision_id : t("等待申请人修改", "Awaiting changes")
      : run.can_cancel ? t("审批人不可用", "Reviewer unavailable") : run.can_recover ? t("先查原单，勿重发", "Verify before retrying")
      : run.status === "waiting"
        ? run.stage_reviewer || (todo ? t("核对请求后决定", "Check the request") : t("等待审批人处理", "Awaiting a reviewer"))
        : run.status === "processing" ? t("请勿重复提交", "Do not resubmit")
          : accepted(run) ? t("请到业务系统查进度", "Check the destination for progress")
            : run.reviewer || (run.source === "api" ? t("已发布", "Published") : t("试运行", "Trial run")));
    return {
      type: "workflow", id: run.id, todo, active: !!run.can_recover || ["waiting", "processing"].includes(run.status),
      waiting: run.status === "waiting", reviewerUnavailable: run.can_cancel,
      reconcile: run.can_recover, exception: ["check","overdue"].includes(run.delivery_status) || !run.external_reference && (run.status === "failed" || accepted(run)),
      title: run.name, label: t("工作流", "Workflow"), number: "#" + run.id,
      summary, owner: run.owner, created: run.created, status: workflowStatus(run), next,
      failed: !run.external_reference && run.status === "failed", search: [run.reviewer, run.question,
        run.revision_of && "#" + run.revision_of, run.revision_id && "#" + run.revision_id].join(" "),
    };
  }
  function officeRow(o) {
    const todo = actionable(o);
    const f = o.fulfillment;
    const incoming = f?.remaining > 0;
    const due = overdue(f) ? t("逾期 ", "Overdue ") : "";
    const progress = incoming ? t(`待收 ${f.remaining} 件`, `${f.remaining} due`) + (f.expectedDate ? " · " + due + f.expectedDate : "")
      : f ? t(`已收 ${f.received} 件`, `${f.received} received`) : "";
    return {
      type: "office", id: o.runId, todo, active: pending(o), reconcile: o.canReconcile,
      waiting: o.status === "pending_approval",
      title: officeName(o), label: officeSource(o), number: f ? o.reference : o.requestId,
      shipping: !!(o.sku || f), incoming, late: overdue(f), receipt: incoming && f.canReceive, track: incoming && f.canTrack,
      summary: officeSummary(o), owner: o.owner, created: o.created, status: officeStatus(o),
      next: progress || o.reference || (o.canReconcile ? t("只查原单", "Check original only")
        : o.canReview ? t("核对单据后决定", "Check the request")
          : pending(o) ? t("等待其他审批人", "Another reviewer needed") : ""),
      failed: o.status === "failed",
      search: [o.requestId, o.reference, o.name, o.orderId, o.scenario, o.message,
        ...(f?.receipts || []).flatMap((r) => [r.deliveryNo, r.reference, r.user])].join(" "),
    };
  }

  function element(parent, tag, className, value) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value != null) node.textContent = value;
    parent.append(node);
    return node;
  }

  // Both reviewer surfaces use the same frozen stage, decision history and
  // recovery options. The server rechecks authority at commit time.
  function progressPanel(run) {
    const a = run.approval;
    if (!a) return null;
    const stages = stagesOf(run);
    const recoveries = a.recoveries || [];
    const handoffs = a.handoffs || [];
    if (!stages.length && !recoveries.length && !handoffs.length && !run.return_note && !run.revision_of && !run.external_reference) return null;
    const panel = document.createElement("section");
    panel.className = "review-path";
    panel.translate = false;
    const decisions = a.decisions || [];
    const attempt = attemptOf(run);
    const label = (i) => stages[i]?.label || t("人工审批", "Review");
    const outcome = (d) => [d.approve ? t("已通过", "Approved")
      : run.return_note ? t("退回修改", "Returned") : t("已拒绝", "Rejected"),
      d.reviewer, formatTime(d.decided_at), d.note].filter(Boolean).join(" · ");
    const handoff = (h) => [h.from + t(" 转交给 ", " delegated to ") + h.to, formatTime(h.handed_at), h.note].join(" · ");
    if (run.revision_of) element(panel, "p", "review-revision",
      t("按退回意见重新提交 · 原申请 #", "Resubmitted from #") + run.revision_of);
    if (stages.length || handoffs.length) {
      const list = element(panel, "ol", "");
      (stages.length ? stages : [{}]).forEach((step, i) => {
        const votes = decisions.filter((d) => d.attempt === attempt && d.stage_index === i);
        const names = step.reviewers?.length ? [...step.reviewers] : step.reviewer ?
          [step.reviewer === "@manager" ? a.manager : step.reviewer] : [];
        const current = run.status === "waiting" && i === indexOf(run);
        const passed = votes.filter((v) => v.approve).length;
        const item = element(list, "li", current ? "current" : passed >= Math.max(names.length, 1) ? "passed" : "");
        if (current) item.setAttribute("aria-current", "step");
        element(item, "span", "", i + 1);
        const details = element(item, "div", "");
        element(details, "b", "", label(i) + (names.length > 1
          ? t(" · 会签 ", " · Signed ") + passed + "/" + names.length : ""));
        for (const h of handoffs.filter((h) => h.attempt === attempt && h.stage_index === i)) {
          element(details, "small", "delegation", handoff(h));
          names.splice(Math.max(names.indexOf(h.from), 0), 1, h.to);
        }
        for (const d of votes) element(details, "small", "", outcome(d));
        const waiting = names.filter((name) => !votes.some((v) => v.reviewer === name));
        if (!votes.length || waiting.length && current)
          element(details, "small", "", [current ? t("待审批", "Waiting") :
            run.status === "rejected" ? t("已终止", "Stopped") : t("待流转", "Up next"), waiting.join("、")].filter(Boolean).join(" · "));
      });
    }
    if (run.return_note) element(panel, "p", "review-revision", run.revision_id
      ? t("已重新提交，新申请 #", "Resubmitted as #") + run.revision_id
      : [t("已退回申请人修改", "Returned for changes"), run.return_note].join(" · "));
    if (run.external_reference)
      element(panel, "b", "", t("已核对原单 · ", "Verified externally · ") + run.external_reference);
    for (const row of recoveries) {
      const details = element(panel, "details", "");
      element(details, "summary", "", [t("第 " + row.attempt + " 次执行", "Attempt " + row.attempt),
        row.action === "record" ? t("核对原单", "External confirmation") : t("重新送审", "Reopened"),
        row.reviewer, formatTime(row.decided_at)].join(" · "));
      for (const h of handoffs.filter((h) => h.attempt === row.attempt))
        element(details, "div", "", label(h.stage_index) + " · " + handoff(h));
      for (const d of decisions.filter((d) => d.attempt === row.attempt))
        element(details, "div", "", label(d.stage_index) + " · " + outcome(d));
      if (row.error) element(details, "div", "", row.error);
      if (row.write_receipt?.idempotency_key) element(details, "code", "", row.write_receipt.idempotency_key);
      element(details, "div", "", row.note);
    }
    return panel;
  }

  // Keep the ordinary approve/reject controls as the default. Changing the
  // action replaces both controls and changes what the note is used for.
  function bindDecision(run, root, note, accept, decline) {
    root.querySelector(".fm-plan-confirm")?.remove();
    if (!run.can_decide) return;
    if (run.approval_stale) return;
    let consent;
    if (run.approval?.delivery?.steps?.length) {
      consent = document.createElement("label");
      consent.className = "fm-plan-confirm";
      const check = element(consent,"input","");
      check.type = "checkbox";
      check.name = "confirm_delivery";
      element(consent,"span","",t("我已核对主单和 "+run.approval.delivery.steps.length+" 项后续操作的执行条件、目标与内容，同意按下方分组、延时和办结规则执行。",
        "I verified the main request and all "+run.approval.delivery.steps.length+" actions. Follow the listed grouping and completion rules."));
      (note.closest(".field") || root.querySelector('label[for="note"]')).before(consent);
    }
    if (!run.can_return && !run.transfer_targets?.length) return;
    const panel = document.createElement("div");
    panel.className = "fm-review-options";
    panel.translate = false;
    const choice = element(panel, "select", "");
    choice.id = "reviewAction";
    choice.setAttribute("aria-label", t("处理方式", "Action"));
    element(choice, "option", "", t("直接审批", "Review myself")).value = "review";
    if (run.can_return)
      element(choice, "option", "", t("退回申请人修改", "Return for changes")).value = "return";
    const target = element(panel, "select", "");
    target.id = "transferTarget";
    target.setAttribute("aria-label", t("接手人", "Delegate"));
    if (run.transfer_targets?.length) {
      element(choice, "option", "", t("转交他人审批", "Delegate review")).value = "transfer";
      element(target, "option", "", t("选择接手人", "Choose a reviewer")).value = "";
      for (const name of run.transfer_targets) element(target, "option", "", name).value = name;
    }
    const tip = element(panel, "small", "");
    const caption = note.closest(".field")?.querySelector("span") || root.querySelector('label[for="note"]');
    const original = caption.textContent;
    choice.onchange = () => {
      const transfer = choice.value === "transfer", revise = choice.value === "return";
      if (consent) {
        consent.hidden = transfer || revise;
        consent.querySelector("input").checked = false;
      }
      target.disabled = target.hidden = !transfer;
      tip.hidden = !transfer && !revise;
      tip.textContent = transfer
        ? t("只转交你的审批资格，接手人不能再次转交。", "Only your review is delegated. No further delegation.")
        : t("以下意见会发给申请人。修改后须从第一级重新审批。", "The applicant will see your note. Review restarts from the first stage.");
      decline.hidden = transfer || revise;
      accept.textContent = transfer ? t("确认转交", "Delegate") : revise
        ? t("退回修改", "Return for changes") : approveLabel(run);
      caption.textContent = transfer ? t("转交理由（必填）", "Reason (required)") : revise
        ? t("请说明要修改的内容（申请人可见）", "Requested changes (visible to applicant)") : original;
    };
    // Never publish an internal note accidentally when switching modes.
    let prior = "review";
    const notes = {};
    choice.addEventListener("change", () => {
      notes[prior] = note.value;
      prior = choice.value;
      note.value = notes[prior] || "";
    });
    choice.onchange();
    (note.closest(".field") || caption).before(panel);
  }
  function decisionBody(run, root, yes, note) {
    const choice = root.querySelector("#reviewAction")?.value || "review";
    const body = { ...decisionKey(run), approve: yes && choice === "review", note: note.trim() };
    if (body.approve && run.approval?.delivery?.steps?.length) {
      const consent = root.querySelector('[name="confirm_delivery"]');
      if (!consent?.checked) {
        consent?.focus();
        throw Error(t("请核对审批后的操作并勾选同意。","Confirm the follow-up actions before approving."));
      }
      body.confirm_delivery = true;
    }
    if (choice !== "review") {
      if (!yes || !body.note) throw Error(t("请填写处理原因。", "Enter a reason."));
      if (choice === "transfer") {
        body.transfer_to = root.querySelector("#transferTarget").value;
        if (!body.transfer_to) throw Error(t("请选择接手人。", "Choose a reviewer."));
      } else body.return_for_changes = true;
    }
    return body;
  }
  function recoveryPanel(run, protectedReview) {
    if (!run.can_recover) return null;
    const panel = document.createElement("section");
    panel.className = "recovery";
    panel.translate = false;
    element(panel, "b", "", t("核对业务系统后继续", "Check the business system first"));
    element(panel, "div", "", t("先按请求号查原单。如果业务系统仍在处理或结果不确定，请关闭此页，稍后再核对。",
      "Check the original request. If the outcome is uncertain, close this view and check later."));
    const choice = element(panel, "select", "");
    choice.id = "recoveryChoice";
    choice.setAttribute("aria-label", t("核对结果", "Verification result"));
    element(choice, "option", "", t("请选择核对结果", "Choose the outcome")).value = "";
    element(choice, "option", "", t("已写入，登记原单号", "Written · record the reference")).value = "record";
    if (run.can_reopen)
      element(choice, "option", "", t("确定未写入，重新送审", "Not written · restart review")).value = "reopen";
    const field = (id, label, tag, max) => {
      const wrapper = element(panel, "label", "", label);
      const input = element(wrapper, tag, "");
      input.id = id;
      input.maxLength = max;
      input.autocomplete = "off";
      return input;
    };
    const reference = field("recoveryRef", t("原单号（申请人可见）", "Reference visible to applicant"), "input", 64);
    const confirm = field("recoveryConfirm", t("已核实原系统没有写入。沿用原请求，从第一级重新审批，当前不会执行。",
      "I verified no write occurred. Restart review from step one without sending a request now."), "input", 1);
    confirm.type = "checkbox";
    confirm.parentNode.prepend(confirm);
    const note = field("recoveryNote", t("核对依据（必填，仅内部可见）", "Evidence (required, internal)"), "textarea", 2000);
    note.rows = 2;
    if (protectedReview) field("recoveryKey", t("审批口令", "Review passphrase"), "input", 8192).type = "password";
    reference.parentNode.hidden = confirm.parentNode.hidden = true;
    return panel;
  }
  function bindRecovery(root) {
    const choice = root.querySelector("#recoveryChoice");
    if (!choice) return;
    choice.onchange = () => {
      root.querySelector("#recoveryRef").parentNode.hidden = choice.value !== "record";
      root.querySelector("#recoveryConfirm").parentNode.hidden = choice.value !== "reopen";
      root.querySelector("#recoveryConfirm").checked = false;
    };
  }
  function recoveryBody(run, root) {
    const action = root.querySelector("#recoveryChoice").value;
    if (!action) throw Error(t("请选择核对结果。", "Choose the outcome."));
    const note = root.querySelector("#recoveryNote").value.trim();
    const body = { action, attempt: attemptOf(run), note };
    if (action === "record") {
      body.reference = root.querySelector("#recoveryRef").value.trim();
      if (!body.reference) throw Error(t("请填写原单号。", "Enter the external reference."));
    } else {
      if (!root.querySelector("#recoveryConfirm").checked)
        throw Error(t("请先确认未写入。", "Confirm no write occurred."));
      body.confirmed_not_written = true;
    }
    if (!note) throw Error(t("请填写核对依据。", "Provide evidence of the verification."));
    const credential = root.querySelector("#recoveryKey");
    if (credential) {
      body.credential = credential.value;
      credential.value = "";
    }
    return body;
  }

  // The saved HTTP response and a subsequent workflow answer can differ.
  // Only highlight fields from the response, never from a generated answer.
  function receiptFields(output) {
    let body;
    try { body = JSON.parse(output); } catch { return []; }
    const labels = {
      number: "单号", reference: "参考编号", id: "编号", request_id: "请求编号", requestId: "请求编号",
      title: "标题", name: "名称", status: "状态", state: "状态", message: "消息",
    };
    const records = [body?.data, body?.result, body].filter((r) => r && typeof r === "object" && !Array.isArray(r));
    const field = (record, names) => names.find((key) => Number.isSafeInteger(record[key]) ||
      (typeof record[key] === "string" && record[key].trim() && record[key].length <= 160));
    const ids = ["number", "reference", "id", "request_id", "requestId"];
    const record = records.find((r) => field(r, ids)) || records[0];
    if (!record) return [];
    return [ids, ["title", "name"], ["status", "state", "message"]]
      .map((names) => field(record, names)).filter(Boolean).map((key) => [t(labels[key], key), record[key]]);
  }

  // Shared by the Studio and the reviewer portal. Use text nodes for every
  // value supplied by a tool or an applicant, including JSON and URLs.
  function writePanel(run, detailed = false) {
    const a = run.approval, tool = a?.tool, receipt = a?.write_receipt;
    if (!tool && run.flow?.workspace?.internal && run.flow.form) {
      const panel = document.createElement("section");
      panel.className="fm-write";
      element(panel,"b","",t("内部审批申请","Internal request"));
      const values = element(panel,"dl","write-values");
      for (const [k,v] of inputFields.summary(run.question,run.flow.form)||[]) {
        element(values,"dt","",k);
        element(values,"dd","",v).style.whiteSpace="pre-wrap";
      }
      element(panel,"small","",t("仅记录审核结果，不向外部系统发送数据。","Internal review only. No external writes."));
      return panel;
    }
    if (!tool || tool.mcp_tool || tool.method === "GET" ||
        /^https:\/\/(practice|dsh)\.forgemind\.invalid\//.test(tool.url)) return null;
    if (!receipt && run.status === "succeeded") return null; // Older runs have no separate receipt.
    const panel = document.createElement("section");
    panel.className = "fm-write";
    panel.translate = false;
    const waiting = run.status === "waiting";
    const title = run.external_reference ? t("已登记原单，以下为初次回执", "Verified externally. Original receipt below.") : {
      waiting: awaitingOthers(run) ? t("会签全员通过后才能继续", "All reviewers must sign off before proceeding") : forwards(run) ? t("本级通过后转交复核，暂不写入", "Approval forwards to the next reviewer. No write yet.") : t("审批通过后将发送写入请求", "Approval will send a write request"),
      rejected: run.return_note ? t("已退回，未发送写入请求", "Returned. No write was sent.") : t("已拒绝，未发送写入请求", "Rejected. No write was sent."),
      processing: t("正在执行，请勿重复提交", "Processing. Do not resubmit."),
      failed: t("执行失败，请先核对业务系统", "Run failed. Check the destination before retrying."),
      succeeded: accepted(run)
        ? t("请求已受理，最终结果请到业务系统查看", "Request accepted. Check the destination for the final result.")
        : t("工作流已完成", "Workflow completed"),
    }[run.status];
    const header = element(panel, "div", "write-title");
    element(header, "b", run.status === "failed" || run.delivery?.status === "check" ? "error" : "",
      run.delivery?.status ? workflowStatus(run) : title);
    if (receipt?.http_status) element(header, "span", "", "HTTP " + receipt.http_status);

    function pairs(rows, style = "") {
      const list = element(panel, "dl", style);
      for (const [label, value] of rows) {
        element(list, "dt", "", label);
        element(list, "dd", "", value);
      }
    }
    function raw(label, value, open = false) {
      const details = element(panel, "details", "");
      details.open = open;
      element(details, "summary", "", label);
      return element(details, "pre", "", value);
    }
    const output = receipt?.output;
    if (output) {
      const fields = receipt.truncated ? [] : receiptFields(output);
      if (fields.length) pairs(fields, "write-result");
      if (!fields.length && !receipt.truncated && output.length <= 160)
        pairs([[t("接口回执", "Receipt"), output]], "write-result");
      else raw(receipt.truncated ? t("接口回执（已截断）", "Receipt (truncated)") : t("接口回执原文", "Receipt text"), output);
    } else if (receipt && run.status !== "processing") {
      element(panel, "div", "write-note", receipt.http_status == null
        ? t("未收到 HTTP 状态，写入结果未知。请勿重复提交。", "No HTTP status received. The outcome is unknown. Do not resubmit.")
        : t("没有可展示的回执正文。", "No receipt text is available."));
    }
    if (run.answer && run.answer !== output && run.status === "succeeded")
      raw(t("流程输出", "Workflow output"), run.answer, run.answer.length <= 160);
    const rows = [
      [t("操作", "Action"), tool.name],
      [t("请求目标", "Destination"), a.preview?.split("\n", 1)[0] || tool.method + " " + tool.url],
      [t("接口授权", "Access"), tool.requires_token ? t("使用工具令牌", "Tool token") : t("不发送令牌", "No token")],
    ];
    if (receipt?.idempotency_key && (detailed || run.status === "failed"))
      rows.push([t("请求幂等键", "Idempotency key"), receipt.idempotency_key]);
    pairs(rows);
    if (detailed) {
      if (waiting) element(panel, "div", "write-note", a.prompt);
      const body = a.preview?.split("\n\n").slice(1).join("\n\n");
      const fields = waiting && body && inputFields.summary(body);
      if (fields) pairs(fields, "write-values");
      raw(t("请求预览", "Request preview"), a.preview || a.text, waiting && !fields).id = "requestPreview";
      if (run.flow?.form) {
        const form = inputFields.summary(run.question, run.flow.form);
        if (form?.length) {
          element(panel,"b","",t("申请人填写的内容（含仅供审批的补充信息）","Application including internal fields"));
          pairs(form, "write-values");
        }
      }
      raw(t("原始输入", "Original input"), run.question);
      if (!waiting) raw(t("审批说明", "Review instructions"), a.prompt);
    }
    if (a.delivery?.steps?.length) {
      const plan = element(panel, "section", "fm-approved-plan");
      element(plan,"strong","", t("建单后自动执行","After the main record is created"));
      element(plan,"small","", t("每项仅发送原单号 "+a.delivery.source_id+"、新业务单号和该项说明。未取得明确回执时会暂停。",
        "Each request sends the source "+a.delivery.source_id+", new record ID and its instruction. Missing receipts stop execution."));
      for (const [i, step] of a.delivery.steps.entries()) {
        const progress = run.delivery?.steps?.[i];
        const line = element(plan,"div","");
        element(line,"b","", (i+1)+" · "+step.name);
        if (step.branch) element(line,"b","",step.branch.matched?t("符合条件","Matches"):t("条件不符，跳过此项","Rule not met, skip this step"));
        const route=deliveryRules.ruleLabel(step);
        if(route) element(line,"div","",route);
        if(step.branch?.matched===false) {
          element(line,"small","",t("本次不发送该请求，其他任务照常办理。","No request will be sent for this step. Other tasks may proceed."));
          continue;
        }
        const rules = [step.parallel && t("与上一项并行","Runs in parallel"),
          step.confirm && t("须确认办结","Completion required"),
          step.timeout_minutes && t(step.timeout_minutes+" 分钟时限",step.timeout_minutes+" min deadline")].filter(Boolean);
        if (rules.length) element(line,"div","",rules.join(" · "));
        element(line,"div","",step.instruction);
        if(progress?.status==="scheduled")
          element(line,"div","",t("计划启动 ","Scheduled ")+new Date(progress.start_at*1000).toLocaleString());
        if (progress && ["confirm","overdue"].includes(progress.status))
          element(line,"div",progress.status==="overdue"?"error":"",progress.status==="overdue"?t("已超期","Overdue"):t("待办结","Awaiting completion"));
        element(line,"small","",step.url);
        if (progress && progress.status!=="scheduled") element(line,"div",progress.status === "check" ? "error" : "",
          progress.reference || ({running:t("执行中","Running"),check:t("请核对原单","Check destination"),pending:t("未开始","Pending")})[progress.status]);
      }
    }
    return panel;
  }

  // Use only the run number. Titles, inputs, people and internal URLs stay in the inbox.
  function reminder(item, actions, id) {
    const caption = t("催办文案", "Reminder");
    const toggle = element(actions, "button", "inbox-remind", caption);
    toggle.type = "button";
    toggle.setAttribute("aria-label", caption + " #" + id);
    toggle.setAttribute("aria-expanded", "false");
    const box = element(item, "div", "inbox-reminder");
    box.hidden = true;
    toggle.onclick = () => {
      box.hidden = !box.hidden;
      toggle.setAttribute("aria-expanded", String(!box.hidden));
      if (box.hidden || box.hasChildNodes()) return;
      const message = element(box, "textarea", "");
      message.readOnly = true;
      message.rows = 3;
      message.setAttribute("aria-label", caption + " #" + id);
      message.value = t(`您好，请在 ForgeMind 审批中心查看申请 #${id}，如需您审批，请核对后处理。若已处理，请忽略。谢谢！`,
        `Please check request #${id} in your ForgeMind approval inbox. If it’s assigned to you, please review it. If already handled, please disregard. Thank you!`);
      const copy = element(box, "button", "inbox-outline", t("复制文案", "Copy text"));
      copy.type = "button";
      const hint = element(box, "small", "", t("请核对当前审批人后自行发送。", "Check the current reviewer and send it yourself."));
      hint.setAttribute("role", "status");
      copy.onclick = async () => {
        try {
          await navigator.clipboard.writeText(message.value);
          hint.textContent = t("已复制，未发送。请核对当前审批人后自行发送。", "Copied. Nothing was sent. Check the reviewer before sending.");
        } catch {
          message.focus();
          message.select();
          hint.textContent = t("请按 Ctrl+C、⌘C 或长按复制，核对审批人后自行发送。",
            "Use Ctrl+C, ⌘C or touch and hold to copy. Check the reviewer before sending.");
        }
      };
    };
  }

  function createList(me, onOpen) {
    const views = [
      ["all", t("全部", "All"), () => true],
      ["todo", t("待我处理", "To do"), (r) => r.todo],
      ["exceptions", t("需核对", "Check"), (r) => r.exception || r.reconcile],
      ["receiving", t("待收货", "Inbound"), (r) => r.incoming],
      ...(me.role === "admin" ? [["sent", t("我发起的", "Submitted by me"), (r) => r.owner === me.name]] : []),
      ["pending", t("未办结", "Open"), (r) => r.active],
      ["closed", t("已办结", "Closed"), (r) => !r.active],
    ];
    const supportsWait = (id) => ["all", "todo", "pending", "sent"].includes(id);
    let rows = [], query = "", type = "all", view = "all", page = 0, hours = "";
    let root, tabs, search, source, age, basis, counter, list, pager, warning = "";

    function button(parent, label, command, style = "") {
      const control = element(parent, "button", style, label);
      control.type = "button";
      if (!onOpen) control.dataset.do = command;
      else if (command.startsWith("inbox:")) control.onclick = () => action(command);
      return control;
    }
    function row(r, now) {
      const item = element(list, "li", "inbox-entry");
      const text = element(item, "div", "inbox-subject");
      element(text, "span", "inbox-label", r.label);
      element(text, "b", "", r.title);
      const summary = element(text, "div", "inbox-excerpt", r.summary);
      summary.title = r.summary || "";
      const who = element(item, "div", "inbox-person");
      element(who, "span", "", r.owner);
      element(who, "small", "", formatTime(r.created));
      if (r.waiting) element(who, "small", "inbox-elapsed", waitLabel(waitSeconds(r, now)));
      const step = element(item, "div", "inbox-step");
      element(step, "span", r.late ? "failed" : r.todo ? "attention" : r.failed ? "failed" : "", r.status);
      if (r.next) element(step, "small", "", r.next);
      const number = element(item, "small", "inbox-number", r.number);
      number.title = r.number || "";
      const label = r.receipt ? t("验收入库", "Receive") : r.track ? t("跟进交期", "Follow up")
        : r.reconcile ? t("核对回执", "Check receipt")
        : r.todo ? t("审核", "Review") : r.active ? t("查看进度", "Progress") : t("查看详情", "Details");
      const command = r.type === "office" ? "business-order:" + encodeURIComponent(r.id) : "review:" + r.id;
      const actions = element(item, "div", "inbox-actions");
      const control = button(actions, label, command, r.todo ? "primary" : "inbox-outline");
      if (onOpen) control.onclick = () => onOpen(r, control);
      if (r.type === "workflow" && r.waiting && !r.reviewerUnavailable && Number.isSafeInteger(r.id) && r.id > 0)
        reminder(item, actions, r.id);
    }
    function draw() {
      if (!root?.isConnected) return;
      const hasOffice = rows.some((r) => r.type === "office");
      const hasShipping = rows.some((r) => r.type === "office" && r.shipping);
      const needsCheck = rows.some((r) => r.exception || r.reconcile);
      if (!needsCheck && view === "exceptions") view = "all";
      if (!hasShipping && view === "receiving") view = "all";
      if (!hasOffice && type === "office") source.value = type = "all";
      source.hidden = !hasOffice;
      const now = Math.floor(Date.now() / 1000);
      age.hidden = !supportsWait(view);
      if (age.hidden) age.value = hours = "";
      search.placeholder = hasShipping
        ? t("搜索商品、供应商、单号或申请人", "Search applicant, SKU, ID or workflow")
        : t("搜索工作流、申请内容、编号或申请人", "Search workflow, request, ID or applicant");
      search.setAttribute("aria-label", search.placeholder);
      const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const hits = rows.filter((r) => (type === "all" || r.type === type) &&
        tokens.every((term) => /^#\d+$/.test(term) ? r.number === term : r.index.includes(term)));
      const timed = hours === "" ? hits : hits.filter((r) => r.waiting &&
        (hours === "0" || waitSeconds(r, now) >= Number(hours) * 3600));
      if (hours !== "") timed.sort((a, b) => (waitSeconds(b, now) ?? -1) - (waitSeconds(a, now) ?? -1));
      let filtered;
      views.forEach(([id, title, match], i) => {
        const group = (supportsWait(id) ? timed : hits).filter(match);
        const control = tabs.children[i];
        control.hidden = (id === "receiving" && !hasShipping) || (id === "exceptions" && !needsCheck);
        control.textContent = title;
        element(control, "span", "inbox-count", group.length);
        control.setAttribute("aria-pressed", String(id === view));
        if (view === id) filtered = group;
      });
      basis.hidden = hours === "" && !filtered.some((r) => r.waiting);
      basis.textContent = (hours === "" ? "" : t("仅待审批，等待最久优先。", "Pending approvals only, oldest first. ")) +
        t("从申请创建起计时，含之前各级审批和转交。按设备时间计算，刷新可更新。",
          "Age starts at request creation and includes earlier steps and handoffs. Refresh to update using your device clock.");
      page = Math.max(0, Math.min(page, Math.ceil(filtered.length / pageSize) - 1));
      const from = page * pageSize;
      list.replaceChildren();
      pager.replaceChildren();
      counter.textContent = filtered.length
        ? t(`共 ${filtered.length} 项`, `${filtered.length} requests`)
        : t("共 0 项", "No requests");
      for (const r of filtered.slice(from, from + pageSize)) row(r, now);
      if (!filtered.length) {
        const empty = element(list, "li", "inbox-empty");
        const message = hours !== "" ? t("当前筛选范围内没有达到所选等待时长的待审批申请。", "No pending approvals match this wait time and your filters.")
          : type !== "all" || tokens.length
          ? t("没有匹配的申请。", "No matching requests.")
          : view === "todo" ? t("当前没有需要你处理的单据。", "Nothing needs your review right now.")
            : t("当前范围内暂无申请。", "No requests in this view.");
        element(empty, "span", "", message);
        if (view !== "all" || type !== "all" || query || hours !== "")
          button(empty, t("查看全部", "Show all"), "inbox:reset", "inbox-outline");
      }
      if (filtered.length > pageSize) {
        button(pager, t("上一页", "Previous"), "inbox:prev", "inbox-outline").disabled = !page;
        element(pager, "span", "", (page + 1) + " / " + Math.ceil(filtered.length / pageSize));
        button(pager, t("下一页", "Next"), "inbox:next", "inbox-outline").disabled = from + pageSize >= filtered.length;
      }
      root.querySelector(".inbox-hint").textContent = filtered.some((r) => r.type === "workflow")
        ? t("显示审批中、需核对、已核对的申请和最近 200 条其他已办结记录。", "Includes pending and reconciled requests plus 200 recent closed records.") : "";
      const alert = root.querySelector(".inbox-warning");
      alert.textContent = warning;
      alert.hidden = !warning;
    }
    function mount(container) {
      root = container;
      root.replaceChildren();
      root.classList.add("fm-inbox");
      root.setAttribute("translate", "no");
      tabs = element(root, "div", "inbox-tabs");
      for (const [id, label] of views) button(tabs, label, "inbox:view:" + id);
      const filters = element(root, "div", "inbox-filters");
      search = element(filters, "input", "");
      search.type = "search";
      search.value = query;
      source = element(filters, "select", "");
      source.setAttribute("aria-label", t("申请类型", "Request type"));
      for (const [key, title] of [["all", t("全部类型", "All types")],
        ["office", t("业务单据", "Business")], ["workflow", t("工作流", "Workflows")]])
        element(source, "option", "", title).value = key;
      source.value = type;
      age = element(filters, "select", "inbox-age");
      age.setAttribute("aria-label", t("审批时效", "Approval wait time"));
      for (const [key, title] of [["", t("审批时效 · 不限", "Any wait time")],
        ["0", t("待审批 · 等待最久优先", "Pending · Oldest first")],
        ...[1, 4, 24, 72].map((h) => [String(h), t(`待审批 ≥ ${h} 小时`, `Pending ≥ ${h}h`)])])
        element(age, "option", "", title).value = key;
      age.value = hours;
      counter = element(filters, "small", "");
      counter.setAttribute("role", "status");
      basis = element(filters, "small", "inbox-time-basis");
      search.oninput = source.onchange = age.onchange = () => {
        query = search.value;
        type = source.value;
        hours = age.value;
        page = 0;
        draw();
      };
      element(root, "div", "inbox-warning").setAttribute("role", "alert");
      const head = element(root, "div", "inbox-header");
      for (const title of [t("申请内容 / 请求号", "Request / ID"), t("申请人 / 时间", "Applicant / Time"),
        t("进度 / 回执", "Progress / Receipt"), t("操作", "Action")]) element(head, "span", "", title);
      list = element(root, "ul", "inbox-list");
      pager = element(root, "div", "inbox-pager");
      element(root, "small", "inbox-hint");
      draw();
    }
    function action(a) {
      if (!a.startsWith("inbox:")) return false;
      const [, name, id] = a.split(":");
      if (name === "reset") {
        search.value = query = "";
        age.value = hours = "";
        source.value = type = view = "all";
        page = 0;
      } else if (name === "view" && views.some(([key]) => key === id)) {
        view = id;
        page = 0;
      } else if (name === "next") page++;
      else if (name === "prev") page--;
      draw();
      if (name === "next" || name === "prev") tabs.scrollIntoView({ block: "nearest" });
      return true;
    }
    function update(runs, orders, error) {
      warning = error;
      rows = runs.map((r) => workflowRow(r, me)).concat(orders.map(officeRow));
      for (const r of rows) {
        r.index = [r.id, r.number, r.title, r.label, r.summary, r.owner, r.status, r.next, r.search].join(" ").toLowerCase();
      }
      rows.sort((a, b) => b.todo - a.todo || Number(!!b.late) - Number(!!a.late) || b.active - a.active || b.created - a.created);
      draw();
    }
    function select(scope) {
      if (!views.some(([id]) => id === scope)) return;
      view = scope;
      query = "";
      hours = "";
      type = "all";
      page = 0;
    }
    return { mount, update, action, select };
  }

  const enabled = (info) => info.connected && (info.demo ||
    (info.stockSource && !info.connectors?.some((c) => c.kind === "sqlite")));
  async function readQueue(request, info) {
    const [flows, office] = await Promise.allSettled([
      request("/runs?approvals=true"),
      (async () => {
        const service = info || await request("/dsh/state");
        if (service.configured && !service.connected) throw Error(service.error);
        if (!enabled(service)) return { items: [], service };
        const { items } = await request("/dsh/orders", "POST", {});
        return { items, service };
      })(),
    ]);
    const warnings = [];
    if (flows.status === "rejected") warnings.push(t("无法加载工作流审批。", "Workflow approvals unavailable."));
    if (office.status === "rejected") warnings.push(t("无法加载业务审批。", "Business approvals unavailable."));
    if (warnings.length) warnings.push(t("请刷新重试。", "Refresh to retry."));
    return { runs: flows.value, orders: office.value?.items, service: office.value?.service, warning: warnings.join(" ") };
  }

  // Reviewer portal has no Studio session variables or action dispatcher.
  function portal(me, request, open, root) {
    const view = createList(me, open);
    let mounted = false;
    let sequence = 0;
    return async () => {
      const current = ++sequence;
      if (!mounted) root.textContent = t("正在读取申请…", "Loading requests…");
      root.setAttribute("aria-busy", "true");
      const data = await readQueue(request);
      if (current !== sequence) return;
      view.update(data.runs || [], data.orders || [], data.warning);
      if (!mounted) {
        view.mount(root);
        mounted = true;
      }
      root.removeAttribute("aria-busy");
    };
  }

  let account, view, sequence = 0, businessCount = 0, revision;
  function setBusiness(summary) {
    businessCount = (state.me.role === "editor" ? summary?.pending : summary?.actionable) || 0;
  }
  const count = (waiting) => waiting + businessCount;
  function apply(data) {
    approvals = data.runs || [];
    if (data.runs) state.waiting = approvals.filter((r) => r.status === "waiting").length;
    if (data.orders) {
      businessCount = data.orders.filter((o) => state.me.role === "editor" ? pending(o) || actionable(o) : actionable(o)).length;
    }
    dshStudio.rememberCatalog(data.service);
    revision = data.service?.business?.revision;
    view.update(approvals, data.orders || [], data.warning);
  }
  async function load(scope) {
    const token = JSON.stringify(state.me);
    if (account !== token) {
      account = token;
      view = createList(state.me);
    }
    const current = ++sequence;
    const data = await readQueue(api);
    if (current === sequence) {
      view.select(scope);
      apply(data);
    }
  }
  async function poll(summary, blocked) {
    const current = sequence;
    const info = await api("/dsh/state").catch(() => null);
    if (blocked() || current !== sequence) return;
    const previous = businessCount;
    if (info && (!info.configured || info.connected)) setBusiness(info.business);
    if (tab === 7 && view && (
      summary.latest !== (approvals.find((r) => r.status === "waiting")?.id ?? null) ||
      summary.count !== approvals.filter((r) => r.status === "waiting").length ||
      summary.progress !== approvals.reduce((sum, r) => r.status !== "waiting" ? sum :
        sum + indexOf(r) + 5 * (attemptOf(r) - 1) + (r.decision_count || 0) + (r.handoff_count || 0), 0) ||
      approvals.some((r) => r.status === "processing" || r.can_recover) ||
      revision !== info?.business?.revision || previous !== businessCount ||
      (info && enabled(info) && revision == null)
    )) {
      const data = await readQueue(api, info);
      if (blocked() || tab !== 7 || current !== sequence) return;
      apply(data);
    }
    if (previous !== businessCount) nav();
  }

  return {
    decisionKey, decisionBody, bindDecision, changed, staleReason, approveLabel, progressPanel, recoveryPanel, bindRecovery, recoveryBody,
    load, poll, count, setBusiness, portal, status, accepted, workflowStatus, writePanel,
    officeName, officeSource, officeStatus, officeSummary, basisText, planningText, overdue, stage, formatTime,
    render: () => '<div class="page"><section id="business-inbox"></section></div>',
    bind: () => view.mount(document.getElementById("business-inbox")),
    action: (a) => view?.action(a) || false,
  };
})();
