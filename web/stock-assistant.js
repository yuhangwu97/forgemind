"use strict";

// Browsing stock never creates requests. Exact proposals are issued on review
// and can only be submitted from the confirmation for that product.
const stockAssistant = (() => {
  const post = (path, data = {}) => api("/dsh/" + path, "POST", data);
  const root = () => $("stock-assistant");
  const money = (n) => "¥" + (n / 100).toFixed(2);
  const units = (n) => ui(n + " 件", n + " units");
  const time = (seconds) => new Date(seconds * 1000).toLocaleTimeString(
    fmLang === "en" ? "en-GB" : "zh-CN", { hour12:false, hour:"2-digit", minute:"2-digit" });
  const stateOf = (item) => {
    if (item.method === "pending") return "open";
    if (item.method === "ordered") return "ordered";
    if (item.method === "sufficient") return "ok";
    return "need";
  };
  const method = (item) => ({
    transfer:ui("调拨", "Transfer"), purchase:ui("采购", "Purchase"),
    pending:ui("办理中", "In review"), ordered:businessInbox.overdue(item.fulfillment) ? ui("已逾期","Overdue")
      : item.fulfillment?.rejected ? ui("待补送","Replacement") : item.fulfillment?.received ? ui("部分入库","Partial") : ui("待入库", "On order"),
    sufficient:ui("充足", "In stock"), stock:ui("库存不足", "Low"),
    blocked:ui("需核对", "Check"),
  })[item.method];
  function risk(item) {
    const p = item.planning;
    if (!p?.sold || !["purchase","ordered"].includes(item.method)) return;
    const eta = item.method === "ordered" ? item.expectedDate : null;
    const days = eta ? (Date.parse(eta) - Date.parse(new Date(Date.now() + 8 * 3600000).toISOString().slice(0,10))) / 86400000
      : item.method === "purchase" ? p.leadDays : null;
    if (days == null || days <= 0 || item.east >= days * p.sold / p.days) return;
    return {days, cover: Math.floor(item.east * p.days / p.sold)};
  }
  const byGap = (a, b) => Number(businessInbox.overdue(b.fulfillment)) - Number(businessInbox.overdue(a.fulfillment)) ||
    Number(!!risk(b)) - Number(!!risk(a)) || b.gap / (b.minimum || 1) - a.gap / (a.minimum || 1);
  let info, account, overview, answer, view, selected, confirmed, lastSku, draft, warning;
  let busy, unresolved, recovered, updated, page;
  const size = 8;
  function reset() {
    info = account = overview = answer = selected = confirmed = recovered = lastSku = null;
    draft = warning = busy = unresolved = "";
    view = "need";
    page = updated = 0;
  }
  function remember(requestId) {
    unresolved = requestId;
    try {
      if (requestId) sessionStorage.setItem(account, requestId);
      else sessionStorage.removeItem(account);
    } catch {}
  }
  const rows = () => answer ? answer.items : (overview?.items ?? []).filter(
    (row) => view === "all" || stateOf(row) === view);
  function choose(item) {
    selected = item;
    confirmed = null;
  }
  function showList(key, keepSku) {
    answer = lastSku = null;
    draft = "";
    view = key;
    const list = rows();
    choose(list.find((item) => item.sku === keepSku) || list[0]);
    page = Math.max(0, Math.floor(list.indexOf(selected) / size));
  }
  async function load(catalog, keepSku) {
    const id = "fm.stock." + JSON.stringify([state.me.team,state.me.name,state.me.role,catalog.demo,catalog.stockSource]);
    if (id !== account) {
      reset();
      account = id;
      try { unresolved = sessionStorage.getItem(id) || ""; } catch {}
    }
    info = catalog;
    warning = draft = "";
    answer = overview = selected = confirmed = recovered = lastSku = null;
    updated = page = 0;
    try {
      overview = await post("overview");
      updated = Date.now() / 1000;
      overview.items.sort(byGap);
      const keep = overview.items.find((row) => row.sku === keepSku);
      const next = ["need","open","ordered"].find((key) => overview.items.some((r) => stateOf(r) === key));
      showList(keep ? "all" : next || "all", keep?.sku);
    } catch (e) { warning = e.message; }
  }
  const latest = (sku, catalog) => load(catalog, sku);
  function toolbar() {
    return `<span class="stock-source" translate="no">${esc(info.stockSource)}${overview?.writable === false ? ui(" · 只读", " · Read only") : ""}</span>
      ${btn(ui("刷新","Refresh"),"refresh-cw","stock:refresh","border")}`;
  }
  function questionBox() {
    return `<div class="stock-search">
      <div class="stock-input">${I("search")}
        <input id="stock-question" type="text" maxlength="500" autocomplete="off"
          aria-label="${ui("查询库存或补货建议","Ask about stock or restocking")}"
          placeholder="${ui("查商品，或问「哪些要采购？」","Search by SKU or ask which items need restocking")}"
          value="${esc(draft)}">
        ${state.provider?.model ? `<details class="stock-model">
          <summary title="${ui("模型选项","Model options")}" aria-label="${ui("模型选项","Model options")}">${I("spark")}</summary>
          <label><input id="stock-model" type="checkbox" autocomplete="off">${ui("本次用模型理解问题","Use model once")}
          <small>${ui("将原话发给 ","Send your question to ")}${esc(state.provider.model)}${ui("，可能收费。"," (possible charges).")}</small></label>
        </details>` : ""}
        ${btn(ui("查询","Ask"), "", "stock:ask", "stock-go")}
      </div>
    </div>`;
  }
  function filters() {
    if (answer) return `<div class="stock-filters"><strong>${ui("查询结果","Results")} · ${answer.items.length}</strong>
      ${btn(ui("返回库存清单","Back to inventory"),"undo","stock:reset","blue")}</div>`;
    const groups = [
      ["need",ui("待补货","To restock")], ["open",ui("办理中","In progress")],
      ["ordered",ui("待入库","On order")], ["all",ui("全部","All")],
    ];
    return `<div class="stock-filters">${groups.map(([key,label]) => {
      const count = overview.items.filter((row) => key === "all" || stateOf(row) === key).length;
      return `<button data-do="stock:filter:${key}" aria-pressed="${view === key}">${label}<span>${count}</span></button>`;
    }).join("")}</div>`;
  }
  function line(item, i) {
    const { name, sku, east, minimum, gap } = item;
    const urgent = risk(item);
    const title = name === sku ? "" : name.replace(sku + " ", "");
    const fill = Math.min(100, Math.floor(east * 100 / (minimum || 1)));
    return `<button class="stock-row stock-columns" data-do="stock:choose:${i}" aria-pressed="${selected === item}">
      <span><b>${esc(sku)}</b><small>${esc(title)}${urgent ? `<span class="stock-urgent">${ui("断货风险","At risk")}</span>` : ""}</small></span>
      <span class="stock-level"><span><b>${east}</b> / ${minimum}</span>
        <span class="stock-track"><span style="width:${fill}%"></span></span></span>
      <b class="${gap ? "stock-gap" : ""}">${gap || "—"}</b>
      <span class="stock-method">${method(item)}${I("chevron-right")}</span></button>`;
  }
  function listView() {
    const list = rows();
    const start = page * size;
    const empty = view === "need" ? ui("当前没有需要补货的商品。","No items need restocking.")
      : view === "open" ? ui("没有正在办理的申请。","No requests in progress.")
      : view === "ordered" ? ui("没有等待入库的采购单。","No outstanding purchases.")
      : ui("当前可见范围内没有库存记录。","No inventory in scope.");
    return `<section class="stock-list">${filters()}
      ${answer?.message ? `<p class="stock-caption">${esc(answer.message)}</p>` : ""}
      ${list.length ? `<div class="stock-columns stock-labels">
        <span>${ui("商品","Item")}</span><span>${ui("东仓 / 目标","East / Target")}</span>
        <span>${ui("缺口","Gap")}</span><span>${ui("建议 / 状态","Plan / State")}</span>
      </div>
      ${list.slice(start,start + size).map((r,i) => line(r,start+i)).join("")}` :
        answer ? "" : `<div class="stock-empty">${I("circle-check")}${empty}</div>`}
      ${list.length > size ? `<div class="stock-pager">
        <button data-do="stock:prev" ${!page ? "disabled" : ""}>${ui("上一页","Previous")}</button>
        ${page + 1} / ${Math.ceil(list.length / size)}
        <button data-do="stock:next" ${start + size >= list.length ? "disabled" : ""}>${ui("下一页","Next")}</button>
      </div>` : ""}</section>`;
  }
  const link = (runId, title = ui("查看审批与回执","Review and receipt"), style = "border") =>
    runId ? btn(title,"arrow-up-right","business-order:" + encodeURIComponent(runId),style) : "";
  function followUp() {
    if (unresolved) return `<div class="dsh-warning" role="alert">
      <b>${ui("提交结果待核对，请勿重复提交","Submission unconfirmed. Do not resubmit.")}</b>
      <code>${esc(unresolved)}</code><div class="flex">
      ${btn(ui("查询原单","Check original"),"refresh-cw","stock:recover","border")}
      ${btn(ui("已与管理员核对","Verified with administrator"),"","stock:verified")}</div></div>`;
    if (!recovered) return "";
    return `<div class="stock-success" role="status">${I("circle-check")}
      <div><b>${esc(recovered.sku)} · ${esc(businessInbox.officeStatus(recovered))}</b>
        <small>${ui("申请编号","Request")} · ${esc(recovered.requestId)}</small></div>${link(recovered.runId)}</div>`;
  }
  function route(item) {
    if (!item.stages.length) return "";
    return `<div class="stock-route">${I("circle-check")}${item.stages.map(businessInbox.stage).join(I("chevron-right"))}</div>`;
  }
  function next(item) {
    if (item.method === "ordered") {
      const f = item.fulfillment;
      if (f?.canReceive) return link(item.runId, ui("验收入库","Receive goods"), "primary");
      if (f?.canTrack) return link(item.runId, ui("跟进交期","Follow up"), "primary");
      return link(item.runId, ui("查看采购单","View order"));
    }
    if (item.method === "sufficient" && item.lastRunId) return link(item.lastRunId, ui("查看补货记录","View history"));
    if (item.runId) return item.runId === recovered?.runId ? "" : link(item.runId);
    if (item.method === "stock") return btn(ui("生成补货建议","Get suggestion"),"spark","stock:suggest","primary");
    if (!item.stages.length || unresolved) return "";
    if (confirmed !== item)
      return btn(ui("核对并提交","Review request"), "file-text","stock:review","primary");
    const action = item.method === "purchase" ? ui("采购入东仓","Purchase for East") : ui("西仓调往东仓","West to East");
    return `<div class="stock-confirm">
      <b>${esc(item.sku)} · ${action} ${units(item.quantity)}${item.totalCents != null ? " · " + money(item.totalCents) : ""}</b>
      <small>${info.demo ? ui("仅模拟申请。","Simulation only. ") : ui("将提交到企业系统。","Sends a business request. ")}
        ${ui("请在 ","Confirm before ")}${time(item.expiresAt)}${ui(" 前确认。",".")}</small>
      <div>${btn(ui("取消","Cancel"),"","stock:cancel","border")}${btn(ui("确认提交审批","Submit for approval"),"check","stock:send","primary")}</div>
    </div>`;
  }
  function detail(item) {
    if (!item) return "";
    const {sku,east,west,minimum,reserve,quantity,method:kind,totalCents,availableToTransfer} = item;
    const transfer = kind === "transfer", buy = kind === "purchase";
    const action = transfer ? ui("建议调拨","Transfer") : ui("建议采购","Purchase");
    const f = item.fulfillment;
    const urgent = risk(item);
    const incoming = kind === "ordered" && item.inbound > 0;
    const title = incoming ? ui("待收 ","Outstanding ") + units(item.inbound) :
      transfer || buy ? action + " " + units(quantity) : method(item);
    const metric = (label,value) => `<div><small>${label}</small><strong>${value}</strong></div>`;
    const explanation = incoming && f
      ? [f.supplier, f.expectedDate && ui("预计 ","Due ") + f.expectedDate, businessInbox.overdue(f) && ui("已逾期","Overdue"),
          ui("已入库 ","Received ") + units(f.received), f.rejected > 0 && ui("累计拒收 ","Rejected ") + units(f.rejected)].filter(Boolean).join(" · ")
      : transfer
      ? ui(`西仓保留 ${reserve} 件后可调 ${availableToTransfer} 件，足够补齐东仓缺口。`,
        `West can spare ${availableToTransfer} units after reserving ${reserve}, enough to cover the gap.`)
      : buy ? ui(`西仓需保留 ${reserve} 件，只能调出 ${availableToTransfer} 件。按每件 ${money(totalCents / quantity)} 采购 ${quantity} 件，补齐东仓缺口。`,
        `West can spare only ${availableToTransfer} units. Purchase the full gap at ${money(totalCents / quantity)} each.`) : item.reason;
    return `<aside class="stock-plan" id="stock-plan" tabindex="-1">
      <div class="stock-product">${I("box")}${esc(sku)}</div>
      <div class="stock-title"><strong>${title}</strong>${buy ? `<b>${money(totalCents)}</b>` : ""}</div>
      ${urgent ? `<div class="stock-risk">${ui(
        `按近期日均销量，现货能支撑 ${urgent.cover} 个整天，预计 ${urgent.days} 天后到货。建议联系供应商提前送一批。`,
        `Current stock covers ${urgent.cover} full days at recent sales rates. Delivery is ${urgent.days} days away. Ask for an earlier first shipment.`)}</div>` : ""}
      <p>${esc(explanation)}</p>
      <div class="stock-impact">
        ${incoming ? metric(ui("东仓现有","East now"),east) + metric(ui("全部收齐后","After receipt"), east + item.inbound) :
          transfer ? metric(ui("西仓调出后","West after transfer"),west + " → " + (west - quantity)) +
          metric(ui("东仓调入后","East after transfer"),east + " → " + (east + quantity)) :
          metric(ui("西仓现有","West now"),west) + metric(buy ? ui("东仓到货后","East on arrival") :
            ui("东仓 / 目标","East / Target"), buy ? east + " → " + (east + quantity) : east + " / " + minimum)}
      </div>
      ${item.planning && (buy || transfer || kind === "stock") ? `<details class="stock-basis">
        <summary>${ui("补货依据","Basis")} · ${buy ? esc(item.planning.supplier) + " · " : ""}${ui("目标 ","Target ")}${units(minimum)}</summary>
        <div>${esc(businessInbox.planningText(item.planning, buy))}</div>
      </details>` : ""}
      ${route(item)}
      ${overview.writable ? "" : `<small>${ui("库存快照只读，不能提交申请。","Read-only snapshot. Requests disabled.")}</small>`}
      ${next(item)}
    </aside>`;
  }

  function render() {
    const late = overview?.items.filter((r) => businessInbox.overdue(r.fulfillment)).length;
    const need = overview?.items.filter((r) => stateOf(r) === "need").length;
    const title = need ? ui(`东仓有 ${need} 种商品需要补货`, `${need} items need replenishment in East`)
      : ui("东仓暂无新增补货需求", "No new replenishment needs in East");
    const list = rows();
    return `<section id="stock-assistant" aria-busy="${!!busy}">
      ${overview ? `<div class="stock-heading"><div><h2>${title}</h2>
        <small>${late ? `<button class="stock-late" data-do="stock:filter:ordered">${ui(`${late} 种商品到货逾期`, `${late} overdue`)}</button> · ` : ""}${ui(`共 ${overview.items.length} 种商品 · ${time(updated)} 更新`,
          `${overview.items.length} items · Updated ${time(updated)}`)}</small></div>
        ${questionBox()}</div>` : ""}
      ${busy ? `<p class="stock-progress" role="status">${busy}</p>` : ""}
      ${warning ? `<div class="error" role="alert">${esc(warning)}</div>` : ""}
      ${followUp()}
      ${overview ? `<div class="stock-layout${list.length ? "" : " empty"}">${listView()}${detail(selected)}</div>` : ""}
    </section>`;
  }
  function bind() {
    const input = $("stock-question");
    if (!input) return;
    input.oninput = () => {
      draft = input.value;
      if (confirmed) {
        confirmed = null;
        $("stock-plan").outerHTML = detail(selected);
      }
    };
    input.onkeydown = (event) => {
      if (event.key !== "Enter" || event.isComposing) return;
      event.preventDefault();
      dispatch("stock:ask");
    };
    if (busy) root().querySelectorAll("button,input").forEach((b) => { b.disabled = true; });
  }
  function redraw(target) {
    if (!root()) return;
    root().outerHTML = render();
    bind();
    const node = target && root().querySelector(target);
    if (node) {
      node.focus({preventScroll:true});
      node.scrollIntoView({block:"nearest"});
    }
  }
  function progress(message) {
    busy = message;
    redraw();
  }
  async function ask(useModel) {
    const q = draft.trim();
    if (!q) throw Error(ui("请输入商品名称、SKU 或库存问题。","Enter an item, SKU or stock question."));
    const follow = /^(?:请|再|帮我|给我|对此|给它|为它|生成|给出|提供|智能|一下|的|该|要不要|需要|\s)*(?:补货建议|补货方案|补货|补多少|怎么补|采购吗|调拨吗|补货吗)[？。！?]*$/;
    const submit = /^(?:请|帮我|把这条|这笔|再|直接|\s)*(?:提交审批|发起审批|提审|提交申请)[。！!]*$/;
    const review = !useModel && lastSku && submit.test(q);
    const question = !useModel && lastSku && (review || follow.test(q)) ? lastSku + " " + q : q;
    if (question.length > 500) throw Error(ui("问题不能超过 500 字。","Limit your question to 500 characters."));
    progress(ui("正在查询库存…","Checking inventory…"));
    confirmed = null;
    const data = await post("advise", { question, useModel });
    recovered = null;
    draft = question;
    answer = data;
    page = 0;
    choose(answer.items[0]);
    lastSku = answer.items.length === 1 ? selected.sku : null;
    // A sentence can open a confirmation. Only the confirm button can write.
    if (review && selected?.proposalId && lastSku && !unresolved) confirmed = selected;
  }
  async function review(openConfirmation) {
    if (!selected || (unresolved && openConfirmation)) return;
    const sku = selected.sku;
    progress(ui("正在核对最新库存与报价…","Checking stock and price…"));
    const data = await post("advise",{exactSku:sku});
    const item = data.items[0];
    if (!item || item.sku !== sku) throw Error(ui("商品已变化，请刷新清单。","Item changed. Refresh the list."));
    if (answer) {
      answer.items = answer.items.map((r) => r.sku === sku ? item : r);
      answer.message = data.message;
    }
    overview.items = overview.items.map((r) => r.sku === sku ? item : r);
    if (!answer && view !== "all" && stateOf(item) !== view) showList("all", sku);
    choose(item);
    lastSku = sku;
    if (openConfirmation && item.proposalId) confirmed = item;
  }
  async function send() {
    if (!selected || selected !== confirmed || !selected.proposalId || unresolved) return;
    if (!crypto.randomUUID) throw Error(ui("请使用 HTTPS 或 localhost。","Use HTTPS or localhost."));
    const item = confirmed;
    confirmed = null;
    if (item.expiresAt * 1000 <= Date.now()) throw Error(ui("建议已过期，请重新核对。","Expired. Review the item again."));
    const requestId = crypto.randomUUID();
    remember(requestId);
    progress(ui("正在提交审批…","Submitting…"));
    try {
      const order = await post("submit-proposal", {proposalId:item.proposalId,requestId});
      remember("");
      await load(info);
      recovered = order;
    } catch (e) {
      if (e.status >= 400 && e.status < 500 && e.status !== 408) remember("");
      throw e;
    }
  }
  async function action(value) {
    if (!value.startsWith("stock:")) return false;
    if (!root() || busy) return true;
    const [,verb,raw] = value.split(":");
    warning = "";
    let target;
    try {
      if (verb === "ask") {
        await ask(!!$("stock-model")?.checked);
        target = confirmed ? "#stock-plan" : ".stock-list";
      } else if (verb === "refresh" || verb === "reset") {
        progress(ui("正在刷新库存…","Refreshing inventory…"));
        await load(info);
      } else if (verb === "filter") {
        recovered = null;
        showList(raw);
      } else if (verb === "choose") {
        choose(rows()[Number(raw)]);
        lastSku = selected?.sku;
        target = "#stock-plan";
      } else if (verb === "prev" || verb === "next") {
        page += verb === "prev" ? -1 : 1;
        choose(rows()[page * size]);
        lastSku = null;
        target = ".stock-list";
      } else if (verb === "review" || verb === "suggest") {
        await review(verb === "review");
        target = "#stock-plan";
      } else if (verb === "cancel") {
        confirmed = null;
        target = "#stock-plan";
      } else if (verb === "send") {
        await send();
        target = ".stock-success";
      } else if (verb === "recover" && unresolved) {
        const original = await post("order", {requestId:unresolved});
        if (original.requestId !== unresolved || original.owner !== state.me.name)
          throw Error(ui("请凭原请求号联系管理员核对。","Verify the request ID with an administrator."));
        remember("");
        await load(info);
        recovered = original;
      } else if (verb === "verified" && unresolved &&
        fmConfirm(ui("确认已与管理员核对原单结果？","Have you verified the result with an administrator?"))) {
        remember("");
        await load(info);
      }
    } catch (e) {
      confirmed = null;
      warning = e.message || ui("请刷新清单再试。","Refresh and retry.");
    } finally {
      busy = "";
      redraw(warning ? '[role="alert"]' : target);
    }
    return true;
  }
  return {load,latest,toolbar,render,bind,action,reset};
})();
