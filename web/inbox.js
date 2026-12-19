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
  const officeStatus = (order) => order.status === "pending_approval"
    ? t("待", "Pending · ") + stage(order.stage)
    : status(order.status);
  const officeSummary = (order) => [
    [order.sku, order.quantity].filter((v) => v != null).join(" × "),
    order.orderId,
    order.totalCents == null ? "" : "¥" + (order.totalCents / 100).toFixed(2),
  ].filter(Boolean).join(" · ");
  function basisText(order) {
    if (!order.basis) return order.message;
    const { east, west, minimum, reserve, unitCents } = order.basis;
    const gap = minimum - east;
    const available = Math.max(0, west - reserve);
    const price = "¥" + (unitCents / 100).toFixed(2);
    return t(`申请时东仓有 ${east} 件，安全库存 ${minimum} 件，缺 ${gap} 件。西仓有 ${west} 件，保留 ${reserve} 件后可调 ${available} 件。`,
      `At submission East had ${east} units against a target of ${minimum}, a gap of ${gap}. West had ${west} and can spare ${available} after reserving ${reserve}. `) +
      (order.scenario === "purchase"
        ? t(`可调数量不足，按每件 ${price} 采购 ${gap} 件。`, `Transfer insufficient. Purchase ${gap} at ${price} each.`)
        : t(`按申请调拨后，东仓 ${minimum} 件，西仓 ${west - gap} 件。`, `After transfer East will have ${minimum} and West ${west - gap}.`));
  }
  const officeSource = (order) => order.source === "enterprise"
    ? order.connector || t("企业 ERP", "Enterprise ERP")
    : t("模拟 ERP", "Demo ERP");
  const formatTime = (seconds) => seconds
    ? new Date(seconds * 1000).toLocaleString(window.fmLang === "en" ? "en-GB" : "zh-CN", {
        year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
      })
    : "";
  const pending = (o) => o.status === "pending_approval" || o.status === "running";

  function workflowRow(run, me) {
    const todo = run.status === "waiting" && me.role !== "editor";
    return {
      type: "workflow", id: run.id, todo, active: ["waiting", "processing"].includes(run.status),
      title: run.name, label: t("工作流", "Workflow"), number: "#" + run.id,
      summary: run.question, owner: run.owner, created: run.created, status: status(run.status),
      next: run.status === "waiting"
        ? todo ? t("核对请求后决定", "Check the request") : t("等待审批人处理", "Awaiting a reviewer")
        : run.status === "processing" ? t("请勿重复提交", "Do not resubmit")
          : run.reviewer || (run.source === "api" ? t("已发布", "Published") : t("试运行", "Trial run")),
      failed: run.status === "failed", search: run.reviewer,
    };
  }
  function officeRow(o) {
    const todo = !!(o.canReview || o.canReconcile);
    return {
      type: "office", id: o.runId, todo, active: pending(o), reconcile: o.canReconcile,
      title: officeName(o), label: officeSource(o), number: o.requestId,
      summary: officeSummary(o), owner: o.owner, created: o.created, status: officeStatus(o),
      next: o.reference || (o.canReconcile ? t("只查原单", "Check original only")
        : o.canReview ? t("核对单据后决定", "Check the request")
          : pending(o) ? t("等待其他审批人", "Another reviewer needed") : ""),
      failed: o.status === "failed",
      search: [o.reference, o.name, o.orderId, o.scenario, o.message].join(" "),
    };
  }

  function element(parent, tag, className, value) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value != null) node.textContent = value;
    parent.append(node);
    return node;
  }

  function createList(me, onOpen) {
    const editor = me.role === "editor";
    const views = [
      ["all", t("全部", "All"), () => true],
      ...(!editor ? [["todo", t("待我审批", "To review"), (r) => r.todo]] : []),
      ...(me.role === "admin" ? [["sent", t("我发起的", "Submitted by me"), (r) => r.owner === me.name]] : []),
      ["pending", editor ? t("我发起的待办", "My open requests") : t("未办结", "Open"), (r) => r.active],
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
      element(step, "span", r.todo ? "attention" : r.failed ? "failed" : "", r.status);
      if (r.next) element(step, "small", "", r.next);
      const number = element(item, "small", "inbox-number", r.number);
      number.title = r.number || "";
      const label = r.reconcile ? t("核对回执", "Check receipt")
        : r.todo ? t("审核", "Review") : r.active ? t("查看进度", "Progress") : t("查看详情", "Details");
      const command = r.type === "office" ? "business-order:" + encodeURIComponent(r.id) : "review:" + r.id;
      const control = button(item, label, command, r.todo ? "primary" : "inbox-outline");
      if (onOpen) control.onclick = () => onOpen(r, control);
    }
    function draw() {
      if (!root?.isConnected) return;
      const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const hits = rows.filter((r) => (type === "all" || r.type === type) &&
        tokens.every((term) => r.index.includes(term)));
      let filtered;
      views.forEach(([id, title, match], i) => {
        const group = hits.filter(match);
        const control = tabs.children[i];
        control.textContent = title + " · " + group.length;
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
          : view === "todo" ? t("当前没有需要你审批的申请。", "Nothing needs your review right now.")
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
      search.placeholder = t("搜索申请人、商品、单号或工作流", "Search applicant, SKU, ID or workflow");
      search.setAttribute("aria-label", search.placeholder);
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
      element(root, "small", "inbox-hint", t("优先显示需要你处理的申请。工作流包含全部未办结和最近 200 条已办结记录。",
        "Your reviews come first. Workflows include all open requests and the last 200 closed ones."));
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
      rows.sort((a, b) => b.todo - a.todo || b.active - a.active || b.created - a.created);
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
      businessCount = data.orders.filter((o) => state.me.role === "editor" ? pending(o) : o.canReview || o.canReconcile).length;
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
    load, poll, count, setBusiness, portal, status, officeName, officeSource, officeStatus, officeSummary, basisText, stage, formatTime,
    render: () => '<div class="page"><section id="business-inbox"></section></div>',
    bind: () => view.mount(document.getElementById("business-inbox")),
    action: (a) => view?.action(a) || false,
  };
})();
