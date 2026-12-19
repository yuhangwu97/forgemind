"use strict";

// The server owns stock, proposals and approvals. A question is always read-only.
const stockAssistant = (() => {
  const post = (action, data) => api("/dsh/" + action, "POST", data);
  const root = () => $("stock-assistant");
  const clock = (seconds) => new Date(seconds * 1000).toLocaleTimeString(
    fmLang === "en" ? "en-GB" : "zh-CN", { hour12: false },
  );
  const quantity = (n) => ui(`${n} 件`, `${n} units`);
  const money = (n) => "¥" + (n / 100).toFixed(2);
  function stage(id) {
    switch (id) {
      case "keeper": return ui("仓管审批", "Warehouse review");
      case "buyer": return ui("采购初审", "Purchasing review");
      case "finance": return ui("财务复核", "Finance review");
      default: return ui("人工审批", "Review");
    }
  }
  function status(o) {
    switch (o.status) {
      case "pending_approval": return ui("待", "Awaiting ") + stage(o.stage);
      case "completed": return o.scenario === "purchase"
        ? ui("已下采购单，等待入库", "Purchase ordered, awaiting delivery")
        : ui("已完成", "Completed");
      case "rejected": return ui("已拒绝", "Rejected");
      case "withdrawn": return ui("已撤回", "Withdrawn");
      case "failed": return ui("处理失败", "Failed");
      default: return ui("处理中", "Processing");
    }
  }

  let info, account, draft, result, confirmIndex, warning, unresolved, recovered, busy;
  let generation = 0, lastSku;
  function reset() {
    generation++;
    lastSku = null;
    info = account = result = recovered = null;
    confirmIndex = -1;
    draft = warning = unresolved = busy = "";
  }
  // Only the request ID survives reload. Never persist questions, stock or credentials.
  function remember(requestId) {
    unresolved = requestId;
    try {
      if (requestId) sessionStorage.setItem(account, requestId);
      else sessionStorage.removeItem(account);
    } catch {}
  }
  function samples() {
    const first = ui("帮我看看哪些商品库存不足，生成补货建议", "Which items are low on stock? Suggest replenishment");
    return info.demo ? [
      first,
      ui("查 USB-C 东仓库存", "Check stock for USB-C"),
      ui("HDMI-2M 需要采购吗", "Does HDMI-2M need purchasing?"),
    ] : [first];
  }
  function composer() {
    const placeholder = ui("输入商品名称、SKU，或直接问哪些商品需要补货", "Ask about a product, SKU or low stock");
    return `<div class="spread">
      <h3>${I("spark")}<label for="stock-question">${ui("库存助手", "Inventory assistant")}</label></h3>
      <small class="sa-source">${I("plug")}${esc(info.stockSource || ui("库存服务", "Inventory service"))}
        ${info.demo ? tag(ui("模拟数据", "Simulation")) : ""}</small>
    </div>
    <div class="sa-compose">
      <textarea rows="2" id="stock-question" maxlength="500" placeholder="${placeholder}"
        autocomplete="off" aria-describedby="sa-hint" ${busy ? "disabled" : ""}>${esc(draft)}</textarea>
      <div class="spread">
        <div class="sa-options">
          ${state.provider?.model ? `<label>
            <input type="checkbox" id="stock-model" autocomplete="off" ${busy ? "disabled" : ""}>
            ${ui("用模型理解问题", "Use model for this question")}
            <small>${ui("本次发送会将原话交给", "Send your question to")} ${esc(state.provider.model)}${ui("，可能收费", ". Charges may apply.")}</small>
          </label>` : ""}
          <small id="sa-hint">${ui("默认用本地规则查询，补货须逐笔确认后提交审批。", "Uses local rules by default. Confirm each request before submission.")}</small>
        </div>
        <button class="primary" data-do="stock:ask" ${busy ? "disabled" : ""}>
          ${I("send")}${busy === "ask" ? ui("正在查库存…", "Checking…") : ui("发送", "Send")}</button>
      </div>
    </div>
    <div class="sa-examples" ${result ? "hidden" : ""}>
      <small>${ui("点选问题，直接查询", "Choose a question to get started")}</small>
      ${samples().map((question, i) => btn(esc(question) + I("arrow-up-right"),
        ["layers", "search", "box"][i], "stock:example:" + i, "sa-example")).join("")}
    </div>`;
  }
  function orderLink(runId) {
    return runId ? btn(ui("查看审批与回执", "Review and receipt"), "arrow-up-right",
      "business-order:" + encodeURIComponent(runId), "blue") : "";
  }
  function orderView(o) {
    return `<div class="sa-order" role="status">
      <div class="spread"><b>${esc(o.sku)} · ${status(o)}</b>${orderLink(o.runId)}</div>
      <small>${o.reference ? ui("回执", "Receipt") + " " + esc(o.reference) + " · " : ""}
        ${ui("申请编号", "Request")} <code>${esc(o.runId || o.requestId)}</code></small>
    </div>`;
  }
  function unresolvedView() {
    if (busy === "submit") return `<p role="status">${ui("正在提交审批…", "Submitting request…")}</p>`;
    if (!unresolved) return recovered ? orderView(recovered) : "";
    return `<div class="dsh-warning" role="alert">
      <strong>${ui("申请结果待确认，请勿重复提交", "Submission unconfirmed. Do not resubmit.")}</strong>
      <code>${esc(unresolved)}</code>
      <div class="flex">${btn(ui("查询原单", "Check original"), "refresh-cw", "stock:recover", "border")}
        ${btn(ui("已与管理员核对", "Verified with administrator"), "", "stock:verified")}</div>
    </div>`;
  }

  const expired = (item) => item.stale || (item.expiresAt && Date.now() >= item.expiresAt * 1000);
  const canReview = (item) => item.proposalId && item.quantity > 0 &&
    ["transfer", "purchase"].includes(item.method) && !item.order && !item.runId;
  function nextStep(item, index) {
    if (item.order) return orderView(item.order);
    if (item.runId) return orderLink(item.runId);
    if (item.method === "stock" && item.quantity > 0)
      return btn(ui("生成补货建议", "Suggest restocking"), "spark", "stock:suggest:" + index, "border");
    if (!canReview(item) || unresolved) return "";
    if (expired(item)) return `<div class="flex"><span class="dsh-low">${ui("建议已失效", "Proposal expired")}</span>
      ${btn(ui("重新查询", "Check again"), "refresh-cw", "stock:refresh", "border")}</div>`;
    if (confirmIndex !== index)
      return btn(ui("核对并提交", "Review request"), "file-text", "stock:review:" + index, "primary");
    const action = item.method === "purchase"
      ? ui("采购入东仓", "Purchase for East")
      : ui("西仓调往东仓", "West → East");
    return `<div class="sa-confirm">
      <b>${esc(item.sku)} · ${action} ${esc(quantity(item.quantity))}
        ${item.totalCents != null ? " · " + money(item.totalCents) : ""}</b>
      <p>${result.source === "demo" ? ui("仅提交模拟申请。", "Simulation only.")
        : ui("将向业务系统提交申请。", "This submits a business request.")}
        ${item.expiresAt ? ui("请在 " + clock(item.expiresAt) + " 前确认。", "Confirm before " + clock(item.expiresAt) + ".") : ""}</p>
      <div class="flex">${btn(ui("取消", "Cancel"), "", "stock:cancel", "border")}
        ${btn(ui("确认提交审批", "Send for approval"), "check", "stock:send:" + index, "primary")}</div>
    </div>`;
  }
  function plan(item) {
    if (item.order) return ui("申请进度", "Request status");
    switch (item.method) {
      case "transfer": return ui("建议调拨 ", "Transfer ") + quantity(item.quantity);
      case "purchase": return ui("建议采购 ", "Purchase ") + quantity(item.quantity);
      case "pending": return ui("已有申请处理中", "Request in progress");
      case "ordered": return ui("已下采购单，等待入库", "On order, awaiting delivery");
      case "blocked": return ui("暂时无法发起补货", "Restock unavailable");
      case "sufficient": return ui("库存充足", "Stock sufficient");
      default: return ui("库存查询", "Stock check");
    }
  }
  function stockRow(item, index) {
    const numbers = [
      [ui("东仓", "East"), item.east],
      [ui("安全库存", "Safety stock"), item.minimum],
      [ui("西仓", "West"), item.west],
      [ui("可调拨", "Transferable"), item.availableToTransfer],
    ];
    const shortage = item.minimum - item.east;
    const purchase = item.scenario === "purchase";
    return `<article class="sa-row" id="sa-row-${index}" tabindex="-1">
      <div class="sa-stock">
        <div class="flex"><strong>${esc(item.sku)}</strong>
          ${item.name && item.sku !== item.name ? esc(item.name) : ""}
          ${info.demo && purchase ? tag(ui("采购场景", "Purchase scenario")) : ""}
        </div>
        <div class="sa-numbers">${numbers.map(([name, value]) => `<div><small>${name}</small>
          <b>${esc(value ?? "—")}</b></div>`).join("")}</div>
        <p class="${shortage > 0 ? "dsh-low" : "ok"}">${shortage > 0
          ? ui(`东仓缺 ${shortage} 件`, `East needs ${shortage} more`)
          : ui("东仓达到安全库存", "East meets its target")}</p>
      </div>
      <div class="sa-plan">
        <div class="spread"><b>${esc(plan(item))}</b>
          ${item.totalCents != null ? `<strong>${money(item.totalCents)}</strong>` : ""}</div>
        ${item.reason && !item.order ? `<p>${esc(item.reason)}</p>` : ""}
        ${item.stages?.length && !item.order ? `<div class="sa-stages">${item.stages.map(stage).join(I("chevron-right"))}</div>` : ""}
        ${nextStep(item, index)}
      </div>
    </article>`;
  }
  function results() {
    if (!result) return "";
    const sent = result.items.filter((item) => item.sent).length;
    const summary = sent ? ui(`本次已提交 ${sent} 笔申请，以下为查询时的库存。`,
      `Submitted ${sent} request(s). Showing stock at query time.`) : result.message;
    return `<section class="sa-results" id="stock-results" tabindex="-1">
      <div class="spread"><h3>${esc(summary || ui("查询结果", "Results"))}</h3>
        <div class="flex"><small>${ui("查询于", "Checked at")} ${clock(result.at)}</small>
          ${btn(ui("刷新库存", "Refresh stock"), "refresh-cw", "stock:refresh", "blue")}</div></div>
      ${result.items.slice(0, result.limit).map(stockRow).join("")}
      ${result.limit < result.items.length ? btn(ui("显示更多", "Show more") + " · " + result.limit + "/" + result.items.length,
        "plus", "stock:more", "blue") : ""}
    </section>`;
  }

  function html() {
    return `<section id="stock-assistant" aria-busy="${!!busy}">
      ${composer()}
      ${warning ? `<p class="error" role="alert">${esc(warning)}</p>` : ""}
      ${unresolvedView()}
      <div id="sa-results" aria-live="polite">${results()}</div>
    </section>`;
  }

  function render(catalog) {
    const id = "fm.stock." + JSON.stringify([state.me.team, state.me.name, state.me.role, catalog.demo, catalog.stockSource]);
    if (id !== account) {
      reset();
      account = id;
      try { unresolved = sessionStorage.getItem(account) || ""; } catch {}
    }
    info = catalog;
    confirmIndex = -1;
    return html();
  }
  function redraw(target) {
    if (!root()) return;
    root().outerHTML = html();
    wire();
    if (target) {
      const field = root().querySelector(target);
      field?.focus({ preventScroll: true });
      field?.scrollIntoView({ block: "nearest" });
    }
  }
  function wire() {
    const input = $("stock-question");
    input.oninput = () => {
      draft = input.value;
      confirmIndex = -1;
      result = null;
      $("sa-results").replaceChildren();
      root().querySelector(".sa-examples").hidden = false;
    };
    input.onkeydown = (event) => {
      if (event.key !== "Enter" || event.isComposing || event.shiftKey) return;
      event.preventDefault();
      dispatch("stock:ask");
    };
    if (busy) root().querySelectorAll("button").forEach((b) => { b.disabled = true; });
  }
  function bind() {
    if (!root()) return;
    wire();
    // Returning from the review queue must not leave an obsolete status on screen.
    if (!result?.items.some((item) => item.order || item.runId) || busy) return;
    const panel = root();
    const original = result;
    post("orders", {}).then(({ items }) => {
      if (panel !== root() || original !== result || busy) return;
      for (const item of result.items) {
        const id = item.order?.runId || item.runId;
        if (id) item.order = items.find((o) => o.runId === id) || item.order;
      }
      redraw();
    }).catch(() => {
      if (panel === root() && original === result && !busy) {
        warning = ui("状态刷新失败，请打开原单核对。", "Could not refresh. Check the original request.");
        redraw();
      }
    });
  }

  async function ask(question, version, useModel) {
    if (!question.trim() || question.length > 500)
      throw Error(ui("请输入 1 至 500 个字。", "Enter 1 to 500 characters."));
    const followUp = /^(?:请|再|帮我|给我|对此|给它|为它|生成|给出|提供|智能|一下|的|该|要不要|需要|\s)*(?:补货建议|补货方案|补货|补多少|怎么补|采购吗|调拨吗|补货吗)[？。！?]*$/;
    const submitIntent = /^(?:请|帮我|把这条|这笔|再|直接|\s)*(?:提交审批|发起审批|提审|提交申请)[。！!]*$/;
    const review = !useModel && lastSku && submitIntent.test(question.trim());
    draft = !useModel && lastSku && (review || followUp.test(question.trim())) ? lastSku + " " + question.trim() : question.trim();
    if (draft.length > 500) throw Error(ui("请缩短问题。", "Please shorten the question."));
    lastSku = null;
    confirmIndex = -1;
    busy = "ask";
    result = null;
    redraw();
    const answer = await post("advise", { question: draft, useModel });
    if (version === generation) {
      result = { ...answer, at: Date.now() / 1000, limit: 6 };
      if (answer.items.length === 1) {
        lastSku = answer.items[0].sku;
        // A text request can only open a freshly checked proposal for human confirmation.
        if (review && !unresolved && canReview(answer.items[0])) confirmIndex = 0;
      }
    }
  }
  async function send(item, index, version) {
    if (!item || !canReview(item) || index !== confirmIndex || unresolved || expired(item)) return;
    if (!crypto.randomUUID)
      throw Error(ui("请使用 HTTPS 或 localhost 生成申请编号。", "Use HTTPS or localhost for request IDs."));
    const requestId = crypto.randomUUID();
    confirmIndex = -1;
    busy = "submit";
    remember(requestId);
    redraw();
    try {
      const order = await post("submit-proposal", { proposalId: item.proposalId, requestId });
      if (version !== generation) return;
      item.order = order;
      item.sent = true;
      remember("");
    } catch (e) {
      if (version === generation && e.status >= 400 && e.status < 500 && e.status !== 408) {
        remember("");
        if (e.status === 409 || e.status === 410) item.stale = true;
      }
      throw e;
    }
  }
  async function action(value) {
    if (!value.startsWith("stock:")) return false;
    if (!root() || busy) return true;
    const [, verb, raw] = value.split(":");
    const index = Number(raw);
    const item = result?.items[index];
    const version = generation;
    warning = "";
    let target;
    try {
      if (["ask", "example", "suggest", "refresh"].includes(verb)) {
        let question = draft;
        if (verb === "example") question = samples()[index];
        if (verb === "suggest" && item) question = info.demo && item.scenario === "purchase"
          ? ui(`为 ${item.sku} 生成采购补货建议`, `Does ${item.sku} need purchasing?`)
          : ui(`为 ${item.sku} 生成补货建议`, `Suggest replenishment for ${item.sku}`);
        // Only an explicit send uses the current, one-shot model consent.
        await ask(question, version, verb === "ask" && !!$("stock-model")?.checked);
        target = "#stock-results";
      } else if (verb === "recover" && unresolved) {
        busy = "recover";
        redraw();
        const original = await post("order", { requestId: unresolved });
        if (version !== generation) return true;
        if (original.requestId !== unresolved || original.owner !== state.me.name)
          throw Error(ui("尚未查到申请。请凭请求号联系管理员核实。", "No request found yet. Ask an administrator to verify the request ID."));
        const row = result?.items.find((i) => i.sku === original.sku && i.scenario === original.scenario);
        if (row) { row.order = original; row.sent = true; }
        else recovered = original;
        remember("");
      } else if (verb === "verified" && unresolved) {
        if (fmConfirm(ui("确认已核对原单结果并解除提交限制？", "Have you verified the original outcome and want to allow new submissions?"))) {
          remember("");
          result = null;
        }
      } else if (verb === "more" && result) {
        target = `#sa-row-${result.limit}`;
        result.limit += 6;
      } else if (item && verb === "review" && canReview(item) && !expired(item)) {
        confirmIndex = index;
        target = `#sa-row-${index}`;
      } else if (verb === "cancel") {
        target = `#sa-row-${confirmIndex}`;
        confirmIndex = -1;
      } else if (item && verb === "send") {
        await send(item, index, version);
        target = `#sa-row-${index}`;
      }
    } catch (e) {
      if (version !== generation) return true;
      warning = e.message === "Failed to fetch" ? ui("服务连接中断，请检查连接。", "Connection lost. Check the server.") : e.message;
      target = '[role="alert"]';
    } finally {
      if (version === generation) {
        busy = "";
        redraw(target);
      }
    }
    return true;
  }
  async function latest(sku, catalog) {
    render(catalog);
    try {
      await ask(ui(`查询 ${sku} 库存`, `Check stock for ${sku}`), generation, false);
    } finally {
      busy = "";
    }
  }
  return { render, bind, action, reset, latest };
})();
