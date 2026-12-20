"use strict";

const appMarket = (() => {
  const icons = { stock: "box", expense: "file-text", leave: "timer", discount: "activity", ticket: "wrench", purchase: "layers" };
  const names = { stock: "Inventory assistant", expense: "Expense claim", leave: "Leave request",
    discount: "Sales discount", ticket: "Service ticket", purchase: "Purchase request" };
  const categoriesEn = { 库存: "Inventory", 采购: "Procurement", 财务: "Finance", 人事: "HR", 销售: "Sales", 客服: "Support" };
  const descriptions = {
    stock: "Check stock, review transfer or purchase recommendations and request approval for each item.",
    expense: "Record the expense category, date and amount for reimbursement.",
    leave: "Choose leave dates and share a handover plan for approval.",
    discount: "Submit a customer quote and explain the proposed discount.",
    ticket: "Describe a customer issue and request approval for the proposed resolution.",
    purchase: "List the goods and total budget so a reviewer can assess the purchase.",
  };
  const labels = {
    物料及规格: "Item and specifications", 采购数量: "Quantity (units)", "预算总额（元）": "Total budget (CNY)", 用途: "Purpose",
    费用项目: "Expense category", 发生日期: "Date incurred", "金额（元）": "Amount (CNY)", 说明: "Reason and receipt reference",
    假期类型: "Leave type", 开始日期: "Start date", 结束日期: "End date", 工作交接: "Handover plan",
    客户编号: "Customer ID", "原价（元）": "Original price (CNY)", "优惠价（元）": "Discounted price (CNY)", 折扣原因: "Discount reason",
    订单号: "Order number", 客户问题: "Customer issue", 处理方案: "Proposed resolution",
  };
  const categoryName = (c) => ui(c, categoriesEn[c] || c);
  const description = (item) => ui(item.description, descriptions[item.id] || item.description);
  const fieldName = (label) => ui(label, labels[label] || label);
  const name = (item) => ui(item.name, names[item.id] || item.name);
  let stockSource, connected;
  const ready = (item) => item.id === "stock" ? !!stockSource : !!item.workflowId;
  let items = [], query = "", category = "", installed = false, form;

  async function load() {
    const [catalog, service] = await Promise.all([api("/market"), api("/dsh/state").catch(() => null)]);
    dshStudio.rememberCatalog(service);
    if (service?.connected) businessInbox.setBusiness(service.business);
    // An inventory source adds one optional app. Keep the other workflows
    // discoverable even in a new workspace without any integrations.
    const order = ["expense", "leave", "discount", "ticket", "purchase", "stock"];
    items = catalog.items.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    connected = service?.connected;
    stockSource = connected && service.stockSource;
    if (!items.some((item) => item.category === category)) category = "";
    form = null;
  }
  function card(item) {
    const { id, workflowId, modified } = item;
    const stock = id === "stock";
    const opening = workflowId ? btn(ui("打开工作流", "Open workflow"), "workflow", "pick:" + workflowId, modified ? "border" : "blue") : "";
    let status = "", controls = "";
    if (stock) {
      status = tag(stockSource ? esc(stockSource) : ui("未接入库存", "No inventory source"));
      controls = stockSource ? btn(ui("打开库存补货", "Replenishment"), "arrow-up-right", "nav:12", "border")
        : state.me.role === "admin" ? btn(ui("查看接入方式", "Setup guide"), "plug", connected ? "dsh-open:connections" : "nav:12", "border")
          : `<small>${ui("请联系管理员接入", "Ask an admin to connect")}</small>`;
    } else if (workflowId) {
      status = tag(modified ? ui("已自定义", "Customized") : ui("已安装", "Installed"), !modified);
      controls = opening + (modified ? "" : btn(ui("发起申请", "Start request"), "plus", "market:open:" + id, "primary"));
    } else if (state.me.role === "admin") {
      controls = btn(ui("安装到工作区", "Install"), "plus", "market:install:" + id, "border");
    } else {
      controls = `<small>${ui("请联系管理员安装", "Ask an admin to install")}</small>`;
    }
    return `<article class="market-app">
      <div class="market-icon market-${esc(id)}">${I(icons[id] || "blocks")}</div>
      <div>
        <div class="spread"><h3>${esc(name(item))}</h3>${status}</div>
        <p>${esc(modified ? ui("流程定义已调整，请在工作流中核对节点后办理。",
          "The draft has changed. Review the workflow before running it.") : description(item))}</p>
      </div>
      <div class="spread market-open">
        <small>${esc(categoryName(item.category))}${workflowId ? " · v" + esc(item.version) : ""}</small>
        <div class="flex">${controls}</div>
      </div>
    </article>`;
  }

  function cards() {
    const term = query.trim().toLowerCase();
    const found = items.filter((item) => (!installed || ready(item)) && (!category || item.category === category)
      && [name(item), item.name, categoryName(item.category), description(item)].some((value) => value.toLowerCase().includes(term)));
    return found.length ? found.map(card).join("")
      : `<div class="market-empty">${ui("没有符合条件的应用", "No matching applications")}
        ${btn(ui("清空筛选", "Clear filters"), "rotate-ccw", "market:reset", "blue")}</div>`;
  }

  function launchpad() {
    const first = quickStart.firstVisit();
    const order = state.me.role === "admin" || orderPractice.select(tools);
    const shortcut = (action, icon, title, detail) =>
      `<button class="market-shortcut" data-do="${action}">${I(icon, "blue")}<b>${title}</b>
        <span class="trunc">${detail}</span>${I("chevron-right")}</button>`;
    return `<header class="market-launch">
      <div>
        <h2>${ui("创建工作流", "Create a workflow")}</h2>
        <p>${ui("说清楚从哪里查、交给谁审批、最后要办什么。可以继续对话修改，确认后再交给团队用。",
          "Describe the source, reviewers and action. Refine the plan together before sharing it.")}</p>
        <div class="flex">
          ${btn(ui("对话创建", "Design in chat"), "spark", "designer", "primary")}
          ${btn(ui("从模板开始", "Use a template"), "layers", "templates", "border")}
        </div>
      </div>
      <div class="market-shortcuts">
        ${shortcut("nav:6", "plug", ui("连接器中心", "Connectors"), ui("选择系统与操作", "Choose actions"))}
        ${first ? "" : shortcut("nav:1", "workflow", ui("继续编辑", "Resume"), esc(entry.flow.name))}
        ${shortcut("nav:11", "play", order ? ui("试跑订单", "Try an order") : ui("查看示例", "View example"),
          ui("本地示例，无需模型", "No model required"))}
        ${shortcut("nav:7", "circle-check", ui("查看待办", "Open inbox"), ui("审批与申请进度", "Review requests"))}
      </div>
    </header>`;
  }

  function publishedApps() {
    const published = state.flows.filter((flow) => flow.published);
    if (!published.length) return "";
    return '<section class="market-published"><h2>' + ui("团队已发布", "Published by your team") +
      '</h2><div>' + published.map((flow) =>
        '<a href="/app/' + flow.id + '">' + I("workflow", "blue") +
        '<b>' + esc(flow.published_name || flow.flow.name) + '</b><small>v' + flow.published +
        '</small>' + I("arrow-up-right") + '</a>').join("") + '</div></section>';
  }
  function render() {
    const categories = [...new Set(items.map((i) => i.category))];
    return `<div class="page" id="app-market" translate="no">
      ${launchpad()}
      ${publishedApps()}
      <div class="market-filter">
        <h2>${ui("业务模板", "Templates")}</h2>
        <div class="market-switch">${[false, true].map((enabled) =>
          `<button aria-pressed="${installed === enabled}" data-do="market:${enabled ? "available" : "all"}">
            ${enabled ? ui("可使用", "Available") : ui("全部", "All")}
            <span>${enabled ? items.filter(ready).length : items.length}</span></button>`).join("")}</div>
        <label class="market-search">${I("search")}
          <input id="market-query" type="search" aria-label="${ui("搜索应用", "Search apps")}"
            value="${esc(query)}" placeholder="${ui("搜索应用", "Search apps")}"></label>
        <select id="market-category" aria-label="${ui("应用分类", "Category")}">
          <option value="">${ui("全部分类", "All categories")}</option>
          ${categories.map((c) => `<option value="${esc(c)}" ${category === c ? "selected" : ""}>${esc(categoryName(c))}</option>`).join("")}
        </select>
      </div>
      <div id="market-list" aria-live="polite">${cards()}</div>
    </div>`;
  }
  function bind() {
    $("market-query").oninput = (e) => {
      query = e.target.value;
      $("market-list").innerHTML = cards();
    };
    $("market-category").onchange = (e) => {
      category = e.target.value;
      $("market-list").innerHTML = cards();
    };
  }
  const internal = () => `<p class="market-scope">${I("circle-check")}
    ${ui("仅提交工作区内部审批。审批人需另行确认，不调用模型，不向外部系统写入。",
      "Internal approval only. A reviewer must act separately. No model calls or external updates.")}</p>`;
  const cancel = () => btn(ui("取消", "Cancel"), "", "close", "border");
  function edit(item, values = []) {
    form = null;
    const inputs = item.fields.map(({label, placeholder, type}, n) => {
      const kind = ["number", "date"].includes(type) ? type : "text";
      const rules = kind !== "number" ? 'maxlength="500"' : label === "采购数量"
        ? 'step="1" min="1" inputmode="numeric"' : 'step="0.01" min="0.01" inputmode="decimal"';
      return field(esc(fieldName(label)), `<input type="${kind}" value="${esc(values[n] || "")}" required ${rules}
        autocomplete="off" placeholder="${esc(ui(placeholder || "", ""))}">`);
    }).join("");
    showDialog(esc(name(item)), `<div id="market-fields" translate="no">${internal()}${inputs}</div>`,
      cancel() + btn(ui("核对申请", "Review details"), "chevron-right", "market:check:" + item.id, "primary"));
    q("#market-fields input")?.focus();
  }
  function check(item) {
    const inputs = all("#market-fields input");
    if (inputs.length !== item.fields.length) return;
    const values = inputs.map((input) => input.value.trim());
    for (const [index, input] of inputs.entries()) {
      const value = values[index];
      if (!input.reportValidity()) return;
      if (!value || /[\p{Cc}\u2028\u2029]/u.test(value) ||
        (input.type === "number" && (!Number.isFinite(Number(value)) || Number(value) <= 0))) {
        input.focus();
        throw Error(input.type === "number" ? ui("请输入大于零的数值。", "Enter a positive number.")
          : ui("请填写完整的申请信息。", "Fill in every field."));
      }
    }
    if (item.id === "leave" && inputs[2].valueAsNumber < inputs[1].valueAsNumber) {
      inputs[2].focus();
      throw Error(ui("结束日期不能早于开始日期。", "The end date must be on or after the start date."));
    }
    if (item.id === "discount" && inputs[2].valueAsNumber >= inputs[1].valueAsNumber) {
      inputs[2].focus();
      throw Error(ui("优惠价应低于原价。", "The discounted price must be lower than the original price."));
    }
    const question = item.fields.map((field, i) => field.label + "　" + values[i]).join("\n");
    if (question.length > 4000) throw Error(ui("内容过长，请精简后提交。", "Shorten the request to 4,000 characters."));
    form = { item, values, question };
    showDialog(ui("确认申请 · ", "Confirm request · ") + esc(name(item)),
      `<div id="market-check" translate="no">${internal()}<dl>${item.fields.map((f, i) =>
        `<dt>${esc(fieldName(f.label))}</dt><dd>${esc(values[i])}</dd>`).join("")}</dl>
        <small>${ui("提交人", "Requester")} · ${esc(state.me.name)}　v${esc(item.version)}</small></div>`,
      btn(ui("返回修改", "Back"), "", "market:back", "border") +
      btn(ui("确认提交审批", "Submit request"), "send", "market:submit", "primary"));
  }

  // Avoid sending a second request for an identical pending draft. Compare full
  // text when the run list contains only an excerpt. Never put form data in URLs.
  async function pendingRequest({ item, question }) {
    const list = await api("/runs?status=waiting&workflow=" + item.workflowId);
    for (const row of list) {
      if (row.source !== "studio" || row.version !== item.version || row.owner !== state.me.name ||
          !question.startsWith(row.question)) continue;
      const existing = await api("/runs/" + row.id);
      if (existing.status === "waiting" && existing.question === question) return row.id;
    }
  }
  async function submit() {
    const modal = $("market-check");
    if (!modal || !form) return;
    const { item, question } = form;
    const button = q('[data-do="market:submit"]');
    button.disabled = true;
    let sent = false;
    try {
      const prior = await pendingRequest(form);
      if (modal !== $("market-check")) return;
      let run = { id: prior, status: "waiting" };
      if (!prior) {
        sent = true;
        run = await api("/flows/" + item.workflowId + "/run", "POST", { version: item.version, question });
      }
      form = null;
      if (run.status !== "waiting") throw Error(run.error || ui("未进入审批，请查看运行记录。", "Check the run history."));
      if (modal !== $("market-check")) return;
      showDialog(prior ? ui("已有相同申请待审批", "Identical request pending") : ui("已提交审批", "Submitted for approval"),
        `<p class="market-done">${I("circle-check", "ok")} ${esc(name(item))} · #${esc(run.id)}</p>
        <p>${ui("请在待办中跟进审批进度。", "Track this request in the inbox.")}</p>`,
        btn(ui("完成", "Done"), "", "close", "border") +
        btn(ui("查看申请", "Open request"), "arrow-up-right", "review:" + run.id, "primary"));
      api("/approvals/waiting").then(({count}) => { state.waiting = count; nav(); }).catch(() => {});
    } catch (e) {
      if (modal !== $("market-check")) return;
      if (sent && (!e.status || e.status >= 500 || e.status === 408)) {
        form = null;
        showDialog(ui("请先核对申请", "Verify the request"),
          ui("没有收到待审批回执，请先检查待办及运行记录，避免重复提交。", "No approval receipt. Check the inbox and run history before resubmitting."),
          cancel() + btn(ui("查看运行记录", "Run history"), "activity", "nav:5", "primary"));
        return;
      }
      button.disabled = false;
      throw e;
    }
  }
  async function action(a) {
    if (!a.startsWith("market:")) return false;
    const [, verb, id] = a.split(":");
    const item = items.find((it) => it.id === id);
    if (["all", "available", "reset"].includes(verb)) {
      installed = verb === "available";
      if (verb === "reset") category = query = "";
      $("app-market").outerHTML = render();
      bind();
    } else if (verb === "install" && item && state.me.role === "admin") {
      await api("/market/" + encodeURIComponent(id), "POST", {});
      await refresh();
      await navigate(13);
      notify(ui("已安装到工作区，可发起申请或打开工作流。", "Installed. Start a request or open the workflow."));
    } else if (verb === "open" && item?.workflowId && !item.modified) edit(item);
    else if (verb === "check" && item?.workflowId && !item.modified) check(item);
    else if (verb === "back" && form) edit(form.item, form.values);
    else if (verb === "submit") await submit();
    return true;
  }
  return { load, render, bind, action };
})();
