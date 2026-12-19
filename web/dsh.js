"use strict";

const dshStudio = (() => {
  const sku = "USB-C";
  const orderId = "SO-8";
  const post = (action, data = {}) => api("/dsh/" + action, "POST", data);
  const admin = () => state.me.role === "admin";
  const scenarioName = (id) => {
    switch (id) {
      case "transfer": return ui("跨仓调拨", "Stock transfer");
      case "purchase": return ui("采购补货", "Purchase order");
      case "lost-reply": return ui("调拨回执丢失", "Lost transfer receipt");
      case "refund": return ui("退货退款", "Return and refund");
      default: return id;
    }
  };
  const stageName = (stage) => {
    switch (stage) {
      case "keeper": return ui("仓管审批", "Warehouse review");
      case "buyer": return ui("采购初审", "Purchasing review");
      case "finance": return ui("财务复核", "Finance review");
      default: return ui("人工审批", "Manual review");
    }
  };
  const pendingOrder = (o) =>
    o.status === "pending_approval" || o.status === "running" || o.canReconcile;

  let info, account, area = "assistant", error = "";
  let scenario = "transfer", stock, orders = [], selected, comments = "", decision;
  const isRefund = () => scenario === "refund";
  let appId, input = "", result, grants;
  let source, query = "", hits;
  let uncertain = {};

  // Keep only unresolved request IDs across reloads, never the form data or responses.
  function remember(key, id) {
    if (id) uncertain[key] = id;
    else delete uncertain[key];
    try {
      sessionStorage.setItem(account, JSON.stringify(uncertain));
    } catch {}
  }
  function resetReview(order) {
    selected = order;
    decision = null;
    comments = "";
  }
  function resetApp(id) {
    appId = id;
    result = grants = null;
    input = "";
  }
  const app = () => info.apps.find((a) => a.id === appId);
  const matchLegacy = o => o.scenario === scenario && (scenario === "refund" || o.sku === sku);
  const currentOrder = () => orders.find((o) => matchLegacy(o) && pendingOrder(o))
    || orders.find(matchLegacy);
  let customerId = "", customer, connectionStatus;
  async function refreshCount() {
    try {
      const state = await api("/dsh/state");
      if (state.connected) {
        businessInbox.setBusiness(state.business);
        nav();
      }
    } catch {}
  }

  function available(key) {
    if (!info) return false;
    if (!info.connected) return false;
    if (key === "assistant") return !!info.stockSource;
    if (key === "inventory") return info.demo;
    if (key === "connections") return admin() || info.connectors?.length > 0;
    if (key === "knowledge") return info.sources.length > 0;
    if (key === "apps") return info.apps.length > 0;
    return key === "analytics" || key === "detail";
  }
  async function catalog(initial) {
    info = initial || await api("/dsh/state");
    if (!info.connected) return;
    businessInbox.setBusiness(info.business);
    if (!available(area)) area = ["assistant", "apps", "knowledge", "connections", "analytics"].find(available);
    if (!info.sources.some((s) => s.id === source)) {
      source = info.sources[0]?.id;
      hits = null;
    }
    if (!app()) resetApp(info.apps.find((a) => a.enabled)?.id ?? info.apps[0]?.id);
    if (app()?.revision !== grants?.revision) grants = null;
  }
  async function readOrders() {
    orders = (await post("orders")).items;
    const found = orders.find((o) => o.requestId &&
      (o.requestId === uncertain.replenish || o.requestId === uncertain.refund));
    if (found) {
      remember(found.scenario === "refund" ? "refund" : "replenish");
      if (scenario !== found.scenario) stock = null;
      scenario = found.scenario;
    }
    const order = found || orders.find((o) => o.runId === selected?.runId) || currentOrder();
    if (selected?.runId !== order?.runId || selected?.stage !== order?.stage) resetReview(order);
    else selected = order;
  }
  async function readStock() {
    stock = null;
    stock = isRefund() ? await post("sale", { orderId }) : await post("stock", { scenario, sku });
  }
  async function load(openScenario) {
    const user = "fm.dsh." + JSON.stringify([state.me.name, state.me.role, state.me.team]);
    if (user !== account) {
      account = user;
      stockAssistant.reset();
      customerId = "";
      customer = connectionStatus = null;
      area = "assistant";
      scenario = "transfer";
      query = "";
      orders = [];
      resetApp();
      resetReview();
      uncertain = {};
      try {
        uncertain = JSON.parse(sessionStorage.getItem(account)) || {};
      } catch {}
    }
    if (["inventory","analytics","apps","knowledge","connections","assistant"].includes(openScenario)) area = openScenario;
    else if (area === "detail" && !openScenario?.runId) area = "assistant";
    if (area === "connections") customer = connectionStatus = null;
    info = hits = result = stock = decision = null;
    error = "";
    try {
      await catalog(openScenario?.catalog);
      if (info.connected && openScenario?.runId) {
        area = "detail";
        resetReview();
        const order = await post("order", { runId: openScenario.runId });
        scenario = order.scenario;
        resetReview(order);
        if (order.runId === uncertain.decision) remember("decision");
        return;
      }
      const open = info.demo && ["transfer", "purchase", "lost-reply"].includes(openScenario);
      if (open) {
        area = "inventory";
        scenario = openScenario;
        resetReview();
      }
      if (info.connected && area === "assistant") await stockAssistant.load(info);
      if (info.connected && area === "inventory") await readOrders();
      if (open) await readStock();
    } catch (e) {
      error = e.message;
    }
  }
  function unavailable() {
    const offline = info?.configured;
    if (!admin()) return `<section class="dsh-panel"><p>${ui("DSH 服务未连接，请联系管理员。", "DSH is offline. Contact your administrator.")}</p>${btn(ui("重新连接", "Reconnect"), "refresh-cw", "dsh:refresh", "border")}</section>`;
    return `<section class="dsh-panel">
      <h3>${I("plug")}${offline ? ui("无法连接 DSH 服务", "DSH service unavailable") : ui("启动 DSH 服务", "Start DSH")}</h3>
      <p>${ui("请先停止当前 ForgeMind，安装 Node.js 24.9 或更高版本，再从项目根目录启动。", "Stop ForgeMind first. Install Node.js 24.9 or later and run this from the project root.")}</p>
      <pre>./scripts/start-dsh.sh</pre>
      <p>${ui("保留终端窗口，通过终端显示的地址访问 ForgeMind。", "Keep the terminal open and use the ForgeMind URL printed there.")}</p>
      ${info?.error ? `<p class="error">${esc(info.error)}</p>` : ""}
      <div>${btn(ui("重新连接", "Reconnect"), "refresh-cw", "dsh:refresh", "border")}</div>
    </section>`;
  }
  function badge(o) {
    if (o.scenario === "purchase" && o.status === "completed")
      return tag(esc(businessInbox.officeStatus(o)), o.fulfillment?.remaining === 0);
    const labels = {
      pending_approval: ui("待", "Pending · ") + stageName(o.stage),
      completed: ui("已完成", "Completed"),
      rejected: ui("已拒绝", "Rejected"),
      withdrawn: ui("已撤回", "Withdrawn"),
      running: ui("处理中", "In progress"),
      failed: ui("失败", "Failed"),
      sufficient: ui("库存充足", "Sufficient stock"),
    };
    if (o.canReconcile) return tag(ui("待核对回执", "Check receipt"));
    return tag(esc(Object.hasOwn(labels, o.status) ? labels[o.status] : o.status), o.status === "completed");
  }
  const metric = (name, value, style = "") =>
    `<div><small>${name}</small><strong class="${style}">${esc(value)}</strong></div>`;
  const money = (cents) => cents == null ? null : "¥ " + (cents / 100).toFixed(2);
  function refundView() {
    if (!stock) return `<p class="desc">${ui("查询这笔演示订单，核对商品和金额后申请整单退货退款。", "Check the demo order and amount before requesting a full return.")}</p>`;
    const pending = orders.some((o) => matchLegacy(o) && pendingOrder(o));
    const delivered = stock.status === "已签收";
    const status = delivered ? ui("已签收", "Delivered")
      : stock.status === "退货退款申请已受理" ? ui("退货退款申请已受理", "Return request accepted") : stock.status;
    return facts([
      [ui("订单状态", "Order status"), status],
      ["SKU", stock.sku],
      [ui("商品数量", "Quantity"), stock.quantity],
      [ui("订单金额", "Order amount"), money(stock.totalCents)],
    ]) + (delivered && !pending && !uncertain.refund && !uncertain.decision
      ? `<div>${btn(ui("申请退货退款", "Request return"), "send", "dsh:refund", "primary")}</div>` : "");
  }
  function stockView() {
    if (!stock) return `<p class="desc">${ui("查询东、西两仓的可用库存，确认缺口后发起补货。", "Check both warehouses before requesting more stock.")}</p>`;
    const gap = Math.max(0, stock.minimum - stock.east);
    const waiting = orders.some((o) => matchLegacy(o) && pendingOrder(o));
    const purchased = scenario === "purchase" && orders.some((o) =>
      matchLegacy(o) && o.status === "completed" && o.fulfillment?.remaining !== 0);
    const blocked = waiting || purchased || uncertain.replenish || uncertain.decision;
    const label = !gap ? ui("东仓库存充足", "East stock meets target")
      : waiting ? ui("已有补货单处理中", "Request in progress")
      : purchased ? ui("已下采购单，等待入库", "Purchase ordered, awaiting delivery")
      : ui(`东仓缺 ${gap} 件`, `East needs ${gap} more`);
    return `<div class="dsh-metrics">
        ${metric(ui("东仓", "East"), stock.east, gap ? "dsh-low" : "ok")}
        ${metric(ui("西仓", "West"), stock.west)}
        ${metric(ui("目标库存", "Stock target"), stock.minimum)}
      </div>
      <div class="spread">
        <b class="${gap ? "dsh-low" : "ok"}">${label}</b>
        ${gap && !blocked ? btn(ui("发起智能补货", "Request restock"), "send", "dsh:replenish", "primary") : ""}
      </div>`;
  }
  function uncertainView(key) {
    const id = uncertain[key];
    if (!id) return "";
    const order = key !== "run";
    return `<div class="dsh-warning">
      <strong>${ui("结果待确认，请勿重复提交", "Outcome unknown. Do not resubmit.")}</strong>
      <code>${esc(id)}</code>
      <p>${order ? ui("请先按原单查询状态。", "Check the original request first.") : ui("请联系目标系统管理员核对请求号。", "Check this ID with the target system administrator.")}</p>
      <div class="flex">
        ${order ? btn(ui("查询原单", "Check original"), "refresh-cw", key === "decision" ? "dsh:recover" : "dsh:orders", "border") : ""}
        ${btn(ui("已人工核对", "Verified manually"), "", "dsh:verified:" + key, "border")}
      </div></div>`;
  }
  function review(o) {
    if (uncertain.decision || !o.runId) return "";
    if (o.canReconcile)
      return `<div>${btn(ui("核对业务回执", "Check receipt"), "refresh-cw", "dsh:decision:reconcile", "primary")}</div>`;
    if (o.status !== "pending_approval") return "";
    const choices = {
      approve: ui("通过", "Approve"),
      reject: ui("拒绝", "Reject"),
      withdraw: ui("撤回申请", "Withdraw"),
    };
    const note = o.source === "enterprise" ? ui("此操作将提交到企业系统，请核对商品、数量和金额。", "This acts on the enterprise system. Check the item, quantity and amount.")
      : !state.me.team
      ? ui("单机演示，每一级都需要手动确认。", "Local demo. Confirm each review step separately.")
      : ui("申请人不能自批，采购与财务由不同人员审批。", "Requesters cannot approve. Purchasing and finance require different reviewers.");
    if (!o.canReview && !o.canWithdraw) return `<p class="desc">${note}</p>`;
    return `<p class="desc">${note}</p>
      ${o.canReview && decision !== "withdraw" ? `<label class="field"><span>${ui("审批意见（选填）", "Comment (optional)")}</span>
        <input id="dsh-comment" maxlength="500" value="${esc(comments)}">
      </label>` : ""}
      ${decision ? `<div class="dsh-confirm">
        <b>${stageName(o.stage)} · ${choices[decision]}</b>
        <div class="flex">${btn(ui("取消", "Cancel"), "", "dsh:cancel", "border")}
          ${btn(ui("确认" + choices[decision], "Confirm"), "check", "dsh:commit", "primary")}</div>
        </div>` : `<div class="flex">
        ${o.canReview ? btn(choices.approve, "check", "dsh:decision:approve", "primary") + btn(choices.reject, "x", "dsh:decision:reject", "border") : ""}
        ${o.canWithdraw ? btn(choices.withdraw, "", "dsh:decision:withdraw", "border") : ""}
        </div>`}`;
  }
  const facts = (pairs) => `<dl>${pairs.filter(([, value]) => value != null && value !== "")
    .map(([key, value]) => `<dt>${key}</dt><dd>${esc(value)}</dd>`).join("")}</dl>`;
  function reviewHistory(o) {
    const verbs = {
      approve: ui("通过", "Approved"), reject: ui("拒绝", "Rejected"),
      assign: ui("分配", "Assigned"), withdraw: ui("撤回", "Withdrawn"),
      reconcile: ui("核对回执", "Receipt checked"),
    };
    return (o.history || []).map((event) => {
      const verb = Object.hasOwn(verbs, event.action) ? verbs[event.action] : event.action;
      const note = event.comment ? "<br>" + esc(event.comment) : "";
      const role = event.role ? " · " + stageName(event.role) : "";
      return `<p><b>${esc(event.user || "—")}</b>${role} · ${esc(verb)} · ${date(event.at / 1000)}${note}</p>`;
    }).join("");
  }
  function receipt() {
    const o = selected;
    const purchase = scenario === "purchase";
    if (o?.fulfillment) {
      return `<div class="spread"><h3>${I("box")}${ui("采购单", "Purchase order")} · ${esc(o.reference)}</h3>
        <span id="po-status">${badge(o)}</span></div>
        <strong>${esc(o.sku)} × ${o.quantity} · ${money(o.totalCents)}</strong>
        <div id="po-panel"></div>
        <details><summary>${I("chevron-right","chev")}${ui("申请与审批记录", "Request and approvals")}</summary>
          ${facts([[ui("申请人", "Requester"), o.owner],[ui("申请时间", "Created"), date(o.created)],
            [ui("请求号","Request ID"),o.requestId],[ui("运行编号","Run ID"),o.runId]])}
          <p>${esc(businessInbox.basisText(o) || "")}</p>${reviewHistory(o)}</details>
        ${area === "inventory" ? `<div>${btn(ui("刷新采购单","Refresh order"),"refresh-cw","dsh:order","blue")}</div>` : ""}`;
    }
    const steps = isRefund() ? [stageName("finance"), ui("受理申请", "Accept request")] : purchase
      ? [stageName("buyer"), stageName("finance"), ui("创建采购单", "Place order"), ui("到货入库","Receive goods")]
      : [stageName("keeper"), ui("西仓调往东仓", "West to East")];
    if (scenario === "lost-reply") steps.push(ui("按原单查回执", "Recover receipt"));
    const path = steps.map((step) => `<span class="${o?.stage && step === stageName(o.stage) ? "blue" : ""}">${step}</span>`).join(I("chevron-right"));
    const title = isRefund() ? ui("退货退款审批", "Return review") : ui("补货审批", "Restock review");
    const head = `<div class="spread"><h3>${I("circle-check")}${title}</h3>${o ? badge(o) : ""}</div>
      <div class="dsh-path">${path}</div>
      ${isRefund() ? `<p class="desc">${ui("仅模拟受理退货退款申请，不会实际退款或划款。", "This demo only records a return request. No money will be transferred.")}</p>` : ""}`;
    if (!o) return head + `<p class="desc">${ui("此场景暂无申请。提交后，在这里跟进审批和业务回执。", "No requests in this scenario. Track reviews and receipts here after submission.")}</p>`;
    return head + `${facts([
        [ui("商品", "SKU"), o.sku],
        [ui("申请人", "Requester"), o.owner],
        [ui("订单号", "Order"), o.orderId],
        [ui("申请数量", "Quantity"), o.quantity],
        [ui("申请金额", "Amount"), money(o.totalCents)],
        [ui("业务回执", "Receipt"), o.reference],
      ])}
      ${o.message && o.status !== "completed" ? `<p>${esc(businessInbox.basisText(o))}</p>` : ""}
      ${o.reference && purchase ? `<p class="desc">${ui("采购单已生成。请在企业系统核对到货与入库进度。", "Check receiving progress in your ERP.")}</p>` : ""}
      ${review(o)}
      <details><summary>${I("chevron-right", "chev")}${ui("原单信息与审批记录", "Request details and review history")}</summary>
        ${facts([
          [ui("申请时间", "Created"), o.created ? date(o.created) : ""],
          [ui("请求号", "Request ID"), o.requestId],
          [ui("运行编号", "Run ID"), o.runId],
          [ui("写入次数", "Write calls"), o.writeCalls],
          [ui("回执查询", "Receipt lookups"), o.receiptQueries],
        ])}${o.basis ? `<p>${esc(o.message)}</p>` : ""}${reviewHistory(o)}</details>
      ${o.runId ? `<div>${btn(ui("查询原单", "Refresh request"), "refresh-cw", "dsh:order", "blue")}</div>` : ""}`;
  }

  function inventory() {
    const choices = ["transfer", "purchase", "lost-reply", "refund"].map((id) => [id, scenarioName(id)]);
    const label = isRefund() ? ui("查询订单", "Check order") : ui("查询库存", "Check stock");
    return `${uncertainView("replenish")}${uncertainView("refund")}${uncertainView("decision")}
      <div class="dsh-grid">
        <section class="dsh-panel">
          <div class="spread"><h3>${I("box")}${isRefund() ? ui("销售订单", "Sales order") : ui("库存查询", "Inventory")}</h3>
            <code>${isRefund() ? orderId : "SKU · " + sku}</code></div>
          <div class="dsh-search">
            <label class="field"><span>${ui("演示场景", "Scenario")}</span>
              ${select("dsh-scenario", choices, scenario)}
            </label>
            ${btn(label, "search", "dsh:stock", stock ? "border" : "primary")}
          </div>
          ${isRefund() ? refundView() : stockView()}
          ${isRefund() || !admin() ? "" : `<div class="dsh-foot">
            ${btn(ui("创建只读查询工作流", "Create read-only workflow"), "workflow", "dsh-flow:" + esc(scenario), "blue")}
          </div>`}
        </section>
        <section class="dsh-panel" id="dsh-review" tabindex="-1">${receipt()}</section>
      </div>
      <section class="dsh-list">
        <div class="spread">
          <h3>${ui("申请记录", "Requests")} ${tag(orders.length)}</h3>
          ${btn(ui("刷新列表", "Refresh list"), "refresh-cw", "dsh:orders", "border")}
        </div>
        ${orders.length ? table(
          [ui("场景", "Scenario"), ui("状态", "Status"), ui("操作", "Action"),
            ui("回执", "Receipt"), ui("申请人", "Requester"), ui("申请时间", "Created")],
          orders.map((o, index) => [
            esc(o.sku + " · " + scenarioName(o.scenario)), badge(o),
            btn(selected?.runId === o.runId ? ui("当前单据", "Viewing") : ui("查看原单", "Open"),
              "arrow-up-right", "dsh:order:" + index, "blue"),
            esc(o.reference || "—"), esc(o.owner), date(o.created),
          ]),
        ) : `<p class="desc">${ui("暂无可查看的申请记录。", "No requests to show yet.")}</p>`}
      </section>`;
  }
  function knowledge() {
    if (!info.sources.length) return `<p class="empty">${ui("暂无可访问的知识库，请联系管理员确认数据源和权限。", "No available sources. Ask an administrator to check your access.")}</p>`;
    const options = info.sources.map((s) => [s.id, s.name + " · " + s.kind]);
    return `<section class="dsh-panel">
        <div class="dsh-search dsh-sources">
          <label class="field"><span>${ui("知识库", "Source")}</span>${select("dsh-source", options, source)}</label>
          <label class="field"><span>${ui("关键词", "Keywords")}</span>
            <input id="dsh-query" type="search" maxlength="1000" value="${esc(query)}" placeholder="${info.demo && source === "handbook" ? ui("试试「补货」「采购」或「退款」", "Try 补货, 采购 or 退款") : ui("输入检索词", "What are you looking for?")}">
          </label>
          ${btn(ui("检索", "Search"), "search", "dsh:search", "primary")}
        </div>
        <p class="desc">${ui("只显示当前账号有权访问的内容。", "Only content accessible to your account is shown.")}</p>
      </section>
      <section id="dsh-hits" aria-live="polite">
        ${!hits ? "" : hits.length ? hits.map((hit) => `<article>
          <h3>${I("file-text")}${esc(hit.title)}</h3>
          <small>${esc(hit.id)}${hit.revision != null ? " · v" + esc(hit.revision) : ""}</small>
          <p class="story">${esc(hit.text)}</p>
        </article>`).join("") : `<p class="empty">${ui("没有匹配的可见内容。请换个关键词或知识库。", "No accessible matches. Try another keyword or source.")}</p>`}
      </section>`;
  }
  function canPublish(a) {
    const users = grants?.users ?? [];
    return users.length > 0 && (!a.enabled || users.length !== a.users.length ||
      users.some((name) => !a.users.includes(name)));
  }
  function publish(a) {
    const users = grants?.users ?? a.users ?? [];
    return `<section class="dsh-panel">
      <h3>${I("upload")}${ui("发布管理", "Publication")}</h3>
      <p class="desc">${ui("发布后仅选中的账号可运行此应用。", "Only selected accounts can run this application once published.")}</p>
      <div class="dsh-users">${(a.people ?? info.people).map((name) => `<label>
        <input type="checkbox" name="dsh-users" value="${esc(name)}" ${users.includes(name) ? "checked" : ""}>
        ${esc(name)}</label>`).join("") || ui("暂无可授权账号。", "No eligible accounts.")}</div>
      <div class="flex">
        <button class="border" data-do="dsh:publish" ${canPublish(a) ? "" : "disabled"}>
          ${I("upload")}${a.enabled ? ui("保存授权", "Save access") : ui("发布应用", "Publish")}
        </button>
        ${a.enabled ? btn(ui("取消发布", "Unpublish"), "", "dsh:unpublish", "border") : ""}
      </div>
      ${a.enabled ? `<small>${ui("修改授权会更新应用版本。已关联的工作流需重新核对版本。", "Changing access updates the application version. Check any linked workflows.")}</small>` : ""}
    </section>`;
  }
  function applications() {
    const a = app();
    if (!a) return uncertainView("run") + `<p class="empty">${ui("暂无可使用的应用，请联系管理员确认发布和授权范围。", "No applications available. Ask an administrator to check publication and access.")}</p>`;
    const options = info.apps.map((item) => [item.id, item.name]);
    const allowed = a.enabled && (!admin() || a.users?.includes(state.me.name));
    const card = result && info.demo && a.id === "inventory" && dshStockCard(result.output, {
      label: ui("DSH 本地模拟 ERP · 跨仓调拨", "DSH local ERP simulation · Stock transfer"), scenario: "transfer",
    });
    const display = (data) => typeof data === "string" ? data : JSON.stringify(data, null, 2);
    return `${uncertainView("run")}
      <div class="dsh-grid">
        <section class="dsh-panel">
          <div class="spread"><h3>${I("blocks")}${ui("选择应用", "Application")}</h3>
            ${tag((a.enabled ? ui("已发布", "Published") : ui("未发布", "Unpublished")) + " · v" + esc(a.revision), a.enabled)}
          </div>
          <label>${select("dsh-app", options, a.id)}<small>${esc(a.id)} · ${info.demo && a.id === "inventory" ? ui("本地模拟 ERP", "Local simulated ERP") : ui("外部应用", "External application")}</small></label>
          <p>${esc(a.description || "")}</p>
          ${admin() ? `<div>${btn(ui("检测连接", "Check connection"), "plug", "dsh:check", "border")}</div>` : ""}
          ${allowed ? `<label class="field">
              <span>${ui("输入内容", "Input")}</span>
              <textarea id="dsh-input" rows="4" maxlength="2000" placeholder="${ui("不要输入密码、密钥等敏感信息", "Keep passwords and keys out of your input")}">${esc(input)}</textarea>
            </label>
            <div class="flex"><button class="primary" data-do="dsh:run" ${uncertain.run ? "disabled" : ""}>${I("play")}${ui("运行应用", "Run application")}</button>
              ${admin() ? btn(ui("创建工作流", "Create workflow"), "workflow", "dsh-app-flow:" + esc(a.id), "border") : ""}</div>`
            : `<p class="desc">${ui("发布并授权给当前账号后可运行。", "Publish and grant access to this account to run the application.")}</p>`}
        </section>
        ${admin() ? publish(a) : ""}
      </div>
      <section id="dsh-output" aria-live="polite">${result ? `<h3>${ui("运行结果", "Result")} · v${esc(result.revision)}</h3>
        ${facts([
          [ui("请求号", "Request ID"), result.requestId],
          [ui("上游版本", "Upstream version"), result.upstreamRevision],
          [ui("审批编号", "Approval ID"), result.approvalId],
          [ui("业务回执", "Receipt"), display(result.businessReceipt)],
        ])}
        ${card || `<pre>${esc(display(result.output))}</pre>`}` : ""}</section>`;
  }
  function analytics() {
    const stats = info.stats || [];
    if (!stats.length) return `<p class="empty">${ui("本账号暂无可见统计。完成一次查询后再查看。", "No statistics available. Try running a query first.")}</p>`;
    const sum = (key) => stats.reduce((n, r) => n + r[key], 0);
    const total = sum("total"), failed = sum("failed");
    const names = {
      overview: ui("库存清单","Stock list"), track: ui("跟进交期","Delivery update"), receive: ui("到货入库","Receive goods"),
      advise: ui("库存咨询", "Inventory question"), "submit-proposal": ui("提交建议", "Submit proposal"),
      "connector-check": ui("连接器检测", "Connector check"), customer: ui("客户查询", "Customer lookup"),
      stock: ui("库存查询", "Stock check"), replenish: ui("发起补货", "Restock request"),
      orders: ui("申请记录", "Request history"), order: ui("原单查询", "Request lookup"),
      sale: ui("订单查询", "Order lookup"), refund: ui("退货退款", "Return and refund"),
      decision: ui("处理审批", "Review"), knowledge: ui("知识检索", "Search"),
      check: ui("检测连接", "Connection check"), run: ui("应用运行", "Application run"), publish: ui("发布管理", "Publication"),
    };
    const summary = info.business;
    return `${summary ? `<h3>${ui("业务单据", "Business requests")}</h3>
      <div class="dsh-metrics">
        ${metric(ui("未办结单据", "Open"), summary.pending)}
        ${metric(ui("待收采购单", "Inbound orders"), summary.outstanding)}
        ${metric(ui("逾期未收齐", "Overdue"), summary.overdue, summary.overdue ? "dsh-low" : "")}
        ${metric(ui("待收件数", "Outstanding units"), summary.inboundUnits)}
        ${metric(ui("累计入库 / 拒收", "Received / Rejected"), summary.receivedUnits + " / " + summary.rejectedUnits)}
        ${metric(ui("已下采购单金额", "Purchase orders"), money(summary.purchasedCents))}
      </div>` : ""}
      <p class="dsh-demo">${admin()
        ? ui("统计当前工作区的接口调用，含列表刷新与原单查询。", "Workspace API calls, including list refreshes and request lookups.")
        : ui("统计本人的接口调用，含列表刷新与原单查询。", "Your API calls, including list refreshes and request lookups.")}</p>
      <div class="dsh-metrics">
        ${metric(ui("调用总数", "Calls"), total)}
        ${metric(ui("失败次数", "Failed"), failed, failed ? "dsh-low" : "")}
        ${metric(ui("调用成功率", "Success rate"), total ? ((total - failed) * 100 / total).toFixed(1) + "%" : "—")}
      </div>
      ${table(
        [ui("操作", "Operation"), ui("调用次数", "Calls"), ui("失败", "Failed"), ui("平均耗时", "Mean duration")],
        stats.map((s) => [esc(Object.hasOwn(names, s.action) ? names[s.action] : s.action), esc(s.total), esc(s.failed), s.avgMs == null ? "—" : time(Math.round(s.avgMs))]),
      )}`;
  }
  function detail() {
    return `<div class="spread" style="margin-bottom:16px">
      ${btn(ui("审批与收货", "Reviews & receiving"), "chevron-left", "nav:7", "border")}
      ${selected && !isRefund() ? btn(ui("查询最新库存", "Check stock"), "search", "dsh:latest", "blue") : ""}</div>
      ${selected ? `<p class="dsh-demo">${esc(selected.connector || ui("本地模拟 ERP", "Local simulated ERP"))} · ${esc(selected.fulfillment ? ui("申请人 ","Applicant ") + selected.owner : selected.requestId)}</p>
        ${uncertainView("decision")}<section class="dsh-panel" id="dsh-review">${receipt()}</section>` : ""}`;
  }
  function setupLinks(links) {
    if (!admin()) return "";
    const available = info.feishuConfigured;
    const examples = [
      ["erp", ui("ERP 库存与采购", "ERP inventory and purchasing"),
        ui("读库存、生成建议、提交申请和核对回执。需对接审批网关。", "Inventory, requests and receipts require an approval gateway."),
        { id:"warehouse", kind:"erp", name:"ERP", baseURL:"https://erp.example.org/forge", keys:{ local:"ERP_LOCAL_KEY" } }],
      ["sqlite", ui("只读库存快照", "Read-only inventory snapshot"),
        ui("只读取 forgemind_stock 表。可以核对缺口，不能提交审批。", "Read the forgemind_stock snapshot without submitting requests."),
        { id:"stock", kind:"sqlite", name:"Stock", path:"/srv/inventory/stock.sqlite3", readers:["local"] }],
      ["crm", ui("CRM 客户查询", "CRM lookup"),
        ui("按客户编号查询名称、状态和负责人。", "Find a customer by ID and check the owner and status."),
        { id:"accounts", kind:"crm", name:"CRM", baseURL:"https://crm.example.org/forge", keys:{ local:"CRM_LOCAL_KEY" } }],
    ];
    const cards = examples.filter(([kind]) => !links.some((link) => link.kind === kind))
      .map(([,title,description,spec]) => `<section class="dsh-panel">
        <h3>${I("plug")}${title}</h3><p class="desc">${description}</p>
        <details><summary>${ui("查看配置示例", "View sample settings")}</summary>
          <pre>${esc(JSON.stringify({tenant:"shop",connectors:[spec]}, null, 2))}</pre>
        </details></section>`).join("");
    return `${cards}<section class="dsh-panel">
      <div class="spread"><h3>${I("send")}${ui("飞书群通知", "Feishu notifications")}</h3>
        ${tag(available ? ui("已配置", "Configured") : ui("未配置", "Not configured"), available)}</div>
      <p class="desc">${ui("工作流审批和自动化支持飞书机器人通知。库存助手不会自动发群消息。",
        "Workflow approvals and automations support Feishu. The inventory assistant never messages a group automatically.")}</p>
      ${available ? "" : "<code>FORGEMIND_FEISHU_WEBHOOK</code>"}
      <div>${btn(ui("查看自动化", "Open automations"), "arrow-up-right", "nav:8", "border")}</div>
    </section>`;
  }
  function connections() {
    const links = info.connectors ?? [];
    return `<div class="dsh-grid">${links.map((link) => `<section class="dsh-panel">
      <div class="spread"><h3>${I("plug")}${esc(link.name)}</h3>${tag(esc(link.kind.toUpperCase()))}</div>
      <p class="desc">${esc(link.description || (link.kind === "sqlite" ? ui("只读库存快照", "Read-only inventory") : ""))}</p>
      <div>${btn(ui("检测连接", "Check connection"), "refresh-cw", "dsh:probe:" + link.id, "border")}</div>
      ${link.id === connectionStatus ? `<strong class="ok">${ui("连接正常", "Connected")}</strong>` : ""}
      ${link.kind === "crm" ? `<div class="dsh-search">
        <label class="field">${ui("客户编号", "Customer ID")}<input id="customer-id" maxlength="64" value="${esc(customerId)}"></label>
        ${btn(ui("查询客户", "Find customer"), "search", "dsh:customer", "primary")}</div>
        ${customer ? facts([[ui("编号","ID"),customer.id],[ui("客户","Name"),customer.name],[ui("状态","Status"),customer.status],[ui("负责人","Owner"),customer.owner]]) : ""}`
        : `<div>${btn(ui("打开库存补货", "Replenishment"), "box", "dsh:tab:assistant", "blue")}</div>`}
      </section>`).join("")}${setupLinks(links)}</div>
      ${admin() ? `<p class="desc">${ui("将配置合并到服务器上的 FORGEMIND_DSH_CONFIG 文件后重启。ERP 和 SQLite 二选一，启用前请关闭模拟 ERP。密钥只填环境变量名，团队按成员分别授权。详见 docs/connectors.md。",
        "Merge settings into FORGEMIND_DSH_CONFIG and restart. Use ERP or SQLite with simulation disabled. Map each member to a credential environment variable. See docs/connectors.md.")}</p>` : ""}`;
  }
  function render() {
    const sections = { assistant:stockAssistant.render, inventory, knowledge, apps:applications, analytics, connections, detail };
    const online = info?.connected;
    return `<div class="page" id="dsh" translate="no">
      ${error ? `<div role="alert" class="error">${esc(error)}</div>` : ""}
      ${online && area === "inventory" && info.demo ? `<p class="dsh-demo">${I("plug")}${ui("本地模拟 ERP · 跨仓调拨与库存助手共用 USB-C 库存，其他场景独立。", "The transfer exercise shares USB-C stock with the assistant. Other exercises are independent.")}</p>` : ""}
      ${online ? sections[area]() : unavailable()}
    </div>`;
  }

  function bind() {
    const root = $("dsh");
    if ($("stock-assistant")) stockAssistant.bind();
    const panel = $("po-panel");
    if (panel) purchaseDesk.mount(panel, selected, (path, method, body) => api("/" + path, method, body), (fresh, confirmed) => {
      if (panel !== $("po-panel") || selected?.runId !== fresh.runId) return;
      resetReview(fresh);
      orders = orders.map((o) => o.runId === fresh.runId ? fresh : o);
      $("po-status").innerHTML = badge(fresh);
      refreshCount();
      if (confirmed && area === "inventory") {
        readStock().then(() => {
          if (panel !== $("po-panel")) return;
          root.outerHTML = render();
          bind();
        }).catch(() => { stock = null; });
      }
    });
    root.onchange = (e) => {
      const el = e.target;
      if (el.id === "dsh-scenario") dispatch("dsh:scenario:" + el.value);
      if (el.id === "dsh-app") dispatch("dsh:app");
      if (el.id === "dsh-source") {
        source = el.value;
        hits = null;
        root.outerHTML = render();
        bind();
      }
      if (el.name === "dsh-users") {
        grants = {
          revision: app().revision,
          users: Array.from(root.querySelectorAll('[name="dsh-users"]:checked'), (el) => el.value),
        };
        root.querySelector('[data-do="dsh:publish"]').disabled = !canPublish(app());
      }
    };
    root.oninput = (e) => {
      const el = e.target;
      if (el.id === "dsh-comment") comments = el.value;
      if (el.id === "dsh-query") {
        query = el.value;
        hits = null;
        $("dsh-hits").replaceChildren();
      }
      if (el.id === "dsh-input") {
        input = el.value;
        result = null;
        $("dsh-output").replaceChildren();
      }
    };
    root.onkeydown = (e) => {
      if (e.target.id === "dsh-query" && e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        dispatch("dsh:search");
      }
    };
  }

  async function submit(key, payload) {
    if (uncertain[key]) throw Error(ui("请先核对原请求。", "Check the original request first."));
    if (key !== "decision") {
      if (!crypto.randomUUID)
        throw Error(ui("请通过 HTTPS 或 localhost 访问，以生成请求号。", "Use HTTPS or localhost to generate request IDs."));
      payload.requestId = crypto.randomUUID();
    }
    remember(key, payload.runId || payload.requestId);
    try {
      const response = await post(key, payload);
      remember(key);
      return response;
    } catch (e) {
      // A remote app may have completed before its publication revision changed.
      const uncertainRun = key === "run" && e.status === 409;
      if (!uncertainRun && e.status >= 400 && e.status < 500 && e.status !== 408) remember(key);
      throw e;
    }
  }
  async function showOrder(order) {
    if (order.runId === uncertain.decision) remember("decision");
    scenario = order.scenario;
    resetReview(order);
    if (order.runId) {
      const index = orders.findIndex((o) => o.runId === order.runId);
      if (index < 0) orders.unshift(order);
      else orders[index] = order;
    }
    if (area === "inventory" && matchLegacy(order)) await readStock();
    else area = "detail";
  }
  async function changePublication(enabled) {
    const a = app();
    if (enabled && !canPublish(a)) return;
    const users = enabled ? grants.users : [];
    if (!enabled && !fmConfirm(ui(`确认取消发布「${a.name}」？`, `Unpublish “${a.name}”?`))) return;
    await post("publish", { appId, enabled, users, revision: a.revision });
    result = grants = null;
    await catalog();
    notify(enabled ? ui("应用授权已保存", "Access saved") : ui("已取消发布", "Application unpublished"));
  }
  async function perform(key, value) {
    switch (key) {
      case "refresh": return load();
      case "latest":
        if (info.demo && (scenario === "lost-reply" || (scenario === "purchase" && selected.sku === "USB-C"))) {
          area = "inventory";
          await readOrders();
          return readStock();
        }
        area = "assistant";
        await stockAssistant.latest(selected.sku, info);
        return;
      case "probe":
        connectionStatus = null;
        await post("connector-check", { id: value });
        connectionStatus = value;
        return;
      case "customer":
        customerId = $("customer-id").value.trim();
        customer = null;
        if (!customerId) throw Error(ui("请填写客户编号", "Enter a customer ID"));
        customer = await post("customer", { customerId });
        return;
      case "tab":
        if (value === area) return;
        area = value;
        return load();
      case "scenario":
        scenario = value;
        stock = null;
        return resetReview(currentOrder());
      case "stock":
      case "orders":
        await readOrders();
        return readStock();
      case "order":
      case "recover": {
        const runId = key === "recover" ? uncertain.decision : (value == null ? selected : orders[value]).runId;
        return showOrder(await post("order", { runId }));
      }
      case "replenish":
        return showOrder(await submit("replenish", { scenario, sku }));
      case "refund":
        return showOrder(await submit("refund", { orderId }));
      case "cancel":
        decision = null;
        return;
      case "decision":
        if (value === "reconcile")
          return showOrder(await submit("decision", { runId: selected.runId, stage: selected.stage, decision: value }));
        decision = value;
        return;
      case "commit": {
        if (!decision) return;
        const { runId, stage } = selected;
        const data = { runId, stage, decision, comment: decision === "withdraw" ? "" : comments.trim() };
        decision = null;
        return showOrder(await submit("decision", data));
      }
      case "verified":
        if (fmConfirm(ui("已核实原请求的处理结果，可以解除提交限制？", "Have you verified the original outcome and want to allow new submissions?")))
          remember(value);
        return;
      case "search":
        if (!query.trim()) throw Error(ui("请输入检索词。", "Enter a search term."));
        hits = null;
        hits = (await post("knowledge", { source, query: query.trim() })).items;
        return;
      case "app": return resetApp($("dsh-app").value);
      case "check": {
        const check = await post("check", { appId });
        notify(check.local ? ui("已读取模拟 ERP 库存", "Local ERP inventory is reachable")
          : ui("发布服务可达，尚未验证成员权限。", "Server reachable. Member access has not been checked."));
        return;
      }
      case "run":
        if (!result && !(info.demo && appId === "inventory") && input.trim() &&
          !fmConfirm(app().name + "\n" + ui("将以你的权限调用外部应用，可能产生费用或实际业务写入。确认运行？", "Run this external app as you? This may incur charges or change business records."))) return;
        if (result && !fmConfirm(ui("上一次已返回结果。确认使用相同内容发起新的请求？", "The previous request returned a result. Send a new request with the same input?"))) return;
        if (!input.trim() && !(info.demo && appId === "inventory"))
          throw Error(ui("请输入应用需要的内容。", "Enter application input."));
        result = null;
        result = await submit("run", { appId, input: input.trim(), revision: app().revision });
        return;
      case "publish":
      case "unpublish": return changePublication(key === "publish");
    }
  }
  async function action(a) {
    if (!a.startsWith("dsh:")) return false;
    const [, key, value] = a.split(":");
    const root = $("dsh");
    if (!root) return true;
    error = "";
    const focus = document.activeElement;
    root.setAttribute("aria-busy", "true");
    for (const el of root.querySelectorAll("input, button, textarea, select")) {
      el.disabled = true;
      if (el.dataset.do === a && key !== "tab") el.textContent = ui("处理中…", "Working…");
    }
    try {
      await perform(key, value);
      if (["replenish", "refund", "commit", "decision"].includes(key)) await refreshCount();
    } catch (e) {
      error = e.message;
      if ([403, 404, 409].includes(e.status)) {
        decision = null;
        try {
          if (area === "inventory") await readOrders();
          if (area === "detail" && selected) resetReview(await post("order", { runId:selected.runId }));
          if (area === "apps") await catalog();
        } catch {}
      }
    }
    if ($("dsh") === root) {
      root.outerHTML = render();
      bind();
      head();
      nav();
      if (root.contains(focus)) {
        const next = focus.id ? $(focus.id)
          : Array.from($("dsh").querySelectorAll("[data-do]")).find((el) => el.dataset.do === a);
        next?.focus({ preventScroll: true });
      }
      if (error) $("dsh").querySelector('[role="alert"]').scrollIntoView({ block: "nearest" });
      else if (["replenish", "refund", "order", "recover", "decision", "commit"].includes(key))
        $("dsh-review").scrollIntoView({ block: "nearest" });
      else if (key === "run") $("dsh-output").scrollIntoView({ block: "nearest" });
    }
    return true;
  }
  return {
    load, render, bind, action, refreshCount, available,
    hasStock: () => !!info?.connected && !!info.stockSource,
    section: () => area,
    // A direct link to the market or inbox may precede the first inventory visit.
    rememberCatalog: (catalog) => { if (catalog && tab !== 12) info = catalog; },
    refreshScope: () => area === "detail" && selected ? { runId:selected.runId } : area,
  };
})();
