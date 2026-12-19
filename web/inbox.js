"use strict";

// The Studio and the reviewer portal share one list and filters. Detail dialogs
// re-read the authoritative record and enforce the permissions of that page.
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
  const pending = (o) => o.status === "pending_approval" || o.status === "running" || o.fulfillment?.remaining > 0;
  const actionable = (o) => !!(o.canReview || o.canReconcile ||
    (o.fulfillment?.remaining && (o.fulfillment.canTrack || o.fulfillment.canReceive)));

  // An HTTP 202 finishes the workflow, but the destination may still be working.
  const accepted = (run) => run.status === "succeeded" &&
    (run.approval?.write_receipt?.http_status ?? run.write_http_status) === 202;
  const workflowStatus = (run) => accepted(run) ? t("已受理", "Accepted") : status(run.status);

  function workflowRow(run, me) {
    const todo = run.status === "waiting" && me.role !== "editor";
    return {
      type: "workflow", id: run.id, todo, active: ["waiting", "processing"].includes(run.status),
      title: run.name, label: t("工作流", "Workflow"), number: "#" + run.id,
      summary: run.question, owner: run.owner, created: run.created, status: workflowStatus(run),
      next: run.status === "waiting"
        ? todo ? t("核对请求后决定", "Check the request") : t("等待审批人处理", "Awaiting a reviewer")
        : run.status === "processing" ? t("请勿重复提交", "Do not resubmit")
          : accepted(run) ? t("请到业务系统查进度", "Check the destination for progress")
            : run.reviewer || (run.source === "api" ? t("已发布", "Published") : t("试运行", "Trial run")),
      failed: run.status === "failed", search: run.reviewer,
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
    if (!tool || tool.mcp_tool || tool.method === "GET" ||
        /^https:\/\/(practice|dsh)\.forgemind\.invalid\//.test(tool.url)) return null;
    if (!receipt && run.status === "succeeded") return null; // Older runs have no separate receipt.
    const panel = document.createElement("section");
    panel.className = "fm-write";
    panel.translate = false;
    const waiting = run.status === "waiting";
    const title = {
      waiting: t("审批通过后将发送写入请求", "Approval will send a write request"),
      rejected: t("已拒绝，未发送写入请求", "Rejected. No write was sent."),
      processing: t("正在执行，请勿重复提交", "Processing. Do not resubmit."),
      failed: t("执行失败，请先核对业务系统", "Run failed. Check the destination before retrying."),
      succeeded: accepted(run)
        ? t("请求已受理，最终结果请到业务系统查看", "Request accepted. Check the destination for the final result.")
        : t("工作流已完成", "Workflow completed"),
    }[run.status];
    const header = element(panel, "div", "write-title");
    element(header, "b", run.status === "failed" ? "error" : "", title);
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
      raw(t("原始输入", "Original input"), run.question);
      if (!waiting) raw(t("审批说明", "Review instructions"), a.prompt);
    }
    return panel;
  }

  function createList(me, onOpen) {
    const views = [
      ["all", t("全部", "All"), () => true],
      ["todo", t("待我处理", "To do"), (r) => r.todo],
      ["receiving", t("待收货", "Inbound"), (r) => r.incoming],
      ...(me.role === "admin" ? [["sent", t("我发起的", "Submitted by me"), (r) => r.owner === me.name]] : []),
      ["pending", t("未办结", "Open"), (r) => r.active],
      ["closed", t("已办结", "Closed"), (r) => !r.active],
    ];
    let rows = [], query = "", type = "all", view = "all", page = 0;
    let root, tabs, search, source, counter, list, pager, warning = "";

    function button(parent, label, command, style = "") {
      const control = element(parent, "button", style, label);
      control.type = "button";
      if (!onOpen) control.dataset.do = command;
      else if (command.startsWith("inbox:")) control.onclick = () => action(command);
      return control;
    }
    function row(r) {
      const item = element(list, "li", "inbox-entry");
      const text = element(item, "div", "inbox-subject");
      element(text, "span", "inbox-label", r.label);
      element(text, "b", "", r.title);
      const summary = element(text, "div", "inbox-excerpt", r.summary);
      summary.title = r.summary || "";
      const who = element(item, "div", "inbox-person");
      element(who, "span", "", r.owner);
      element(who, "small", "", formatTime(r.created));
      const step = element(item, "div", "inbox-step");
      element(step, "span", r.late ? "failed" : r.todo ? "attention" : r.failed ? "failed" : "", r.status);
      if (r.next) element(step, "small", "", r.next);
      const number = element(item, "small", "inbox-number", r.number);
      number.title = r.number || "";
      const label = r.receipt ? t("验收入库", "Receive") : r.track ? t("跟进交期", "Follow up")
        : r.reconcile ? t("核对回执", "Check receipt")
        : r.todo ? t("审核", "Review") : r.active ? t("查看进度", "Progress") : t("查看详情", "Details");
      const command = r.type === "office" ? "business-order:" + encodeURIComponent(r.id) : "review:" + r.id;
      const control = button(item, label, command, r.todo ? "primary" : "inbox-outline");
      if (onOpen) control.onclick = () => onOpen(r, control);
    }
    function draw() {
      if (!root?.isConnected) return;
      const hasOffice = rows.some((r) => r.type === "office");
      const hasShipping = rows.some((r) => r.type === "office" && r.shipping);
      if (!hasShipping && view === "receiving") view = "all";
      if (!hasOffice && type === "office") source.value = type = "all";
      source.hidden = !hasOffice;
      search.placeholder = hasShipping
        ? t("搜索商品、供应商、单号或申请人", "Search applicant, SKU, ID or workflow")
        : t("搜索工作流、申请内容、编号或申请人", "Search workflow, request, ID or applicant");
      search.setAttribute("aria-label", search.placeholder);
      const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const hits = rows.filter((r) => (type === "all" || r.type === type) &&
        tokens.every((term) => r.index.includes(term)));
      let filtered;
      views.forEach(([id, title, match], i) => {
        const group = hits.filter(match);
        const control = tabs.children[i];
        control.hidden = id === "receiving" && !hasShipping;
        control.textContent = title;
        element(control, "span", "inbox-count", group.length);
        control.setAttribute("aria-pressed", String(id === view));
        if (view === id) filtered = group;
      });
      page = Math.max(0, Math.min(page, Math.ceil(filtered.length / pageSize) - 1));
      const from = page * pageSize;
      list.replaceChildren();
      pager.replaceChildren();
      counter.textContent = filtered.length
        ? t(`共 ${filtered.length} 项`, `${filtered.length} requests`)
        : t("共 0 项", "No requests");
      for (const r of filtered.slice(from, from + pageSize)) row(r);
      if (!filtered.length) {
        const empty = element(list, "li", "inbox-empty");
        const message = type !== "all" || tokens.length
          ? t("没有匹配的申请。", "No matching requests.")
          : view === "todo" ? t("当前没有需要你处理的单据。", "Nothing needs your review right now.")
            : t("当前范围内暂无申请。", "No requests in this view.");
        element(empty, "span", "", message);
        if (view !== "all" || type !== "all" || query)
          button(empty, t("查看全部", "Show all"), "inbox:reset", "inbox-outline");
      }
      if (filtered.length > pageSize) {
        button(pager, t("上一页", "Previous"), "inbox:prev", "inbox-outline").disabled = !page;
        element(pager, "span", "", (page + 1) + " / " + Math.ceil(filtered.length / pageSize));
        button(pager, t("下一页", "Next"), "inbox:next", "inbox-outline").disabled = from + pageSize >= filtered.length;
      }
      root.querySelector(".inbox-hint").textContent = filtered.some((r) => r.type === "workflow")
        ? t("工作流包含全部未办结和最近 200 条已办结记录。", "Workflows include all open requests and the last 200 closed ones.") : "";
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
      counter = element(filters, "small", "");
      counter.setAttribute("role", "status");
      search.oninput = source.onchange = () => {
        query = search.value;
        type = source.value;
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
      approvals.some((r) => r.status === "processing") ||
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
    load, poll, count, setBusiness, portal, status, accepted, workflowStatus, writePanel,
    officeName, officeSource, officeStatus, officeSummary, basisText, planningText, overdue, stage, formatTime,
    render: () => '<div class="page"><section id="business-inbox"></section></div>',
    bind: () => view.mount(document.getElementById("business-inbox")),
    action: (a) => view?.action(a) || false,
  };
})();
