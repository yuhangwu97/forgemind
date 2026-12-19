"use strict";

// The Studio and reviewer portal share this section, including the same
// confirmation and read-back rules. A portal may mount it inside its own form.
const purchaseDesk = (() => {
  const t = (zh, en) => window.fmLang === "en" ? en : zh;
  const units = n => t(n + " 件", n + (n === 1 ? " unit" : " units"));
  const at = ms => new Date(ms).toLocaleString(window.fmLang === "en" ? "en-GB" : "zh-CN", {
    timeZone: "Asia/Shanghai", hour12: false, year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", minute: "2-digit",
  });

  function add(parent, tag, text, cls) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    parent.append(el);
    return el;
  }
  function action(parent, title, onClick, primary = false) {
    const button = add(parent, "button", title, primary ? "primary" : "border");
    button.type = "button";
    button.onclick = onClick;
    return button;
  }
  function field(parent, title, value = "", type = "text") {
    const label = add(parent, "label", title);
    const el = add(label, type === "textarea" ? "textarea" : "input");
    if (type === "textarea") el.rows = 2;
    else el.type = type;
    el.autocomplete = "off";
    el.value = value;
    return el;
  }
  function focus(el) {
    el.tabIndex = -1;
    el.focus({ preventScroll: true });
    el.scrollIntoView({ block: "nearest" });
  }
  function row(parent, label, value) {
    const line = add(parent, "div", null, "po-row");
    add(line, "span", label, "po-muted");
    add(line, "b", value);
    return line;
  }
  const detailed = f => Array.isArray(f?.receipts) && Array.isArray(f?.updates);
  const hasRecord = (f, id) => detailed(f) && (f.receipts.some(r => r.requestId === id) ||
    f.updates.some(r => r.requestId === id));
  const quantity = input => {
    const value = input.value.trim();
    return /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : NaN;
  };

  function showRecords(parent, f) {
    const list = [...f.receipts, ...f.updates].sort((a, b) => b.at - a.at);
    if (!list.length) return;
    const latest = list[0];
    add(parent, "div", latest.deliveryNo
      ? t("最近收货", "Latest receipt") + " · " + latest.reference + " · " +
        t("东仓 ", "East ") + latest.before + " → " + latest.after
      : t("最近跟进", "Last update") + " · " + latest.user + " · " + at(latest.at), "po-muted");
    if (latest.rejected && f.remaining) add(parent, "div",
      t("本批拒收 ", "Rejected ") + units(latest.rejected) +
      t("，仍计入待收，请采购跟进补送。", " remain outstanding. Arrange replacements."), "po-muted");
    const history = add(parent, "details", null, "po-records");
    add(history, "summary", t("到货与跟进记录", "Deliveries and updates") + " (" + list.length + ")");
    for (const entry of list) {
      const line = add(history, "div", null, "po-event");
      if (entry.deliveryNo) {
        add(line, "b", t("送货单 ", "Delivery ") + entry.deliveryNo + " · " + entry.reference);
        add(line, "div", t("入库 ", "Accepted ") + entry.accepted + t(" · 拒收 ", " · Rejected ") +
          entry.rejected + t(" · 东仓 ", " · East ") + entry.before + " → " + entry.after);
      } else add(line, "b", t("预计到货 ", "Expected arrival ") + entry.expectedDate);
      if (entry.note) add(line, "div", entry.note, "po-note");
      add(line, "div", entry.user + " · " + at(entry.at), "po-muted");
      add(line, "div", t("请求号 ", "Request ID ") + entry.requestId, "po-muted");
    }
  }

  function mount(root, order, call, onUpdate) {
    root.replaceChildren();
    if (order?.scenario !== "purchase" || order.status !== "completed" || !order.fulfillment) return;
    const desk = add(root, "section", null, "po-desk");
    desk.translate = false;
    desk.setAttribute("aria-label", t("采购跟进与到货入库", "Purchasing and receiving"));
    desk.onkeydown = e => {
      if (e.key === "Enter" && !e.isComposing && e.target.tagName === "INPUT") e.preventDefault();
    };
    const key = "fm.po." + (order.source || "demo") + "." + order.runId;
    let pending, busy = false;
    try { pending = sessionStorage.getItem(key); } catch {}
    // Keep only an unresolved request ID. Never save business fields or
    // retry a write when the server may already have posted a receipt.
    function remember(id) {
      pending = id;
      try {
        if (id) sessionStorage.setItem(key, id);
        else sessionStorage.removeItem(key);
      } catch {}
    }
    function draw(error = "") {
      const f = order.fulfillment;
      if (pending && hasRecord(f, pending)) remember("");
      desk.replaceChildren();
      const header = add(desk, "div", null, "po-row");
      add(header, "b", t("采购进度", "Purchase progress"));
      if (f.remaining) add(header, "b", t("待收 ", "Outstanding ") + units(f.remaining), "po-state");
      else add(header, "b", t("已全部入库", "Fully received"), "po-state is-complete");
      const progress = add(desk, "progress");
      progress.max = order.quantity;
      progress.value = f.received;
      progress.setAttribute("aria-label", t("入库进度", "Receiving progress"));
      const amount = t("已入库 ", "Received ") + f.received + " / " + units(order.quantity);
      add(desk, "div", amount + (f.rejected ? t(" · 累计拒收 ", " · Total rejected ") + units(f.rejected) : ""), "po-muted");
      const delivery = add(desk, "div", null, "po-delivery");
      row(delivery, t("供应商", "Supplier"), f.supplier && f.supplier !== "待核实"
        ? f.supplier : t("待核实", "Unconfirmed"));
      const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
      const late = f.remaining && f.expectedDate && f.expectedDate < today;
      if (f.remaining) {
        const due = row(delivery, t("预计到货", "Expected arrival"),
          (f.expectedDate || t("待确认", "Unconfirmed")) + (late ? t(" · 已逾期", " · Overdue") : ""));
        if (late) due.classList.add("po-late");
      } else if (f.receipts?.length) {
        row(delivery, t("收齐时间", "Received in full"), at(f.receipts.at(-1).at));
      }

      if (error) add(desk, "div", error, "po-error").setAttribute("role", "alert");
      const work = add(desk, "div", null, "po-work");
      if (pending) {
        add(work, "div", t("提交结果待核对，请勿重复登记。请求号 ", "Unconfirmed. Do not retry. Request ID ") +
          pending, "po-error").setAttribute("role", "alert");
        action(work, t("查询原单", "Check original order"), () => post());
      } else if (!detailed(f)) {
        action(work, t("查看完整采购单", "Open purchase order"), () => post());
      } else if (f.remaining && (f.canTrack || f.canReceive)) {
        const buttons = add(work, "div", null, "po-actions");
        if (f.canTrack) action(buttons, t("跟进交期", "Update delivery"), () => edit(work, false), !f.canReceive);
        if (f.canReceive) action(buttons, t("到货入库", "Receive goods"), () => edit(work, true), true);
      } else if (f.remaining) {
        add(work, "div", t("等待仓管验收入库。", "Awaiting warehouse inspection."), "po-muted");
      }
      if (detailed(f)) showRecords(desk, f);
    }

    function edit(work, receive, values = {}) {
      const f = order.fulfillment;
      work.replaceChildren();
      add(work, "b", order.reference + " · " + order.sku + (receive ? t(" · 东仓", " · East") : ""));
      let delivery, accepted, rejected, eta;
      if (receive) {
        delivery = field(work, t("送货单号", "Delivery number"), values.deliveryNo);
        delivery.maxLength = 80;
        const quantities = add(work, "div", null, "po-quantities");
        accepted = field(quantities, t("合格入库（件）", "Accepted units"), values.accepted);
        rejected = field(quantities, t("拒收（件）", "Rejected units"), values.rejected ?? 0);
        accepted.inputMode = rejected.inputMode = "numeric";
        const tip = add(work, "div", null, "po-tip");
        const limit = t("本批最多 ", "Up to ") + units(f.remaining);
        const preview = add(tip, "span", limit, "po-muted");
        preview.setAttribute("aria-live", "polite");
        const fill = action(tip, t("按待收数填满本批", "Fill remaining"), () => {
          accepted.value = f.remaining - quantity(rejected);
          previewBatch();
        });
        function previewBatch() {
          const pass = quantity(accepted), fail = quantity(rejected);
          fill.disabled = !(fail <= f.remaining);
          preview.textContent = pass + fail <= f.remaining
            ? t("本批后仍待收 ", "Still outstanding ") + units(f.remaining - pass)
            : limit;
        }
        accepted.oninput = rejected.oninput = previewBatch;
        previewBatch();
      } else {
        eta = field(work, t("预计到货日期", "Expected arrival date"), values.expectedDate ?? f.expectedDate, "date");
      }
      const note = field(work, receive ? t("验收备注（拒收必填原因）", "Inspection note (required if rejecting)")
        : t("采购跟进备注", "Purchasing note"), values.note, "textarea");
      note.placeholder = receive ? t("如有拒收，请注明原因和补送安排", "Reason for rejection and replacement plans")
        : t("记录供应商反馈、物流单号或延期原因", "Supplier response, tracking number or reason for delay");
      note.maxLength = 500;
      const warning = add(work, "div", "", "po-error");
      warning.setAttribute("role", "alert");
      function invalid(input, message) {
        warning.textContent = message;
        input.focus();
      }
      function review() {
        const data = {runId:order.runId, version:f.version, note:note.value.trim()};
        if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(data.note))
          return invalid(note, t("请移除备注中的特殊控制字符。", "Remove control characters from the note."));
        if (receive) {
          data.deliveryNo = delivery.value.trim();
          if (!data.deliveryNo.normalize("NFKC").trim() || /[\x00-\x1f\x7f]/.test(data.deliveryNo))
            return invalid(delivery, t("请填写有效的送货单号。", "Enter a delivery number."));
          const normalized = v => v.normalize("NFKC").trim().toUpperCase();
          if (f.receipts.some(r => normalized(r.deliveryNo) === normalized(data.deliveryNo)))
            return invalid(delivery, t("这张送货单已登记，请核对到货记录。", "Already recorded. Check the delivery log."));
          data.accepted = quantity(accepted);
          data.rejected = quantity(rejected);
          if (Number.isNaN(data.accepted) || Number.isNaN(data.rejected))
            return invalid(Number.isNaN(data.accepted) ? accepted : rejected,
              t("请填写非负整数。", "Enter a non-negative whole number."));
          const count = data.accepted + data.rejected;
          if (count < 1 || count > f.remaining)
            return invalid(accepted, t(`合格与拒收之和须为 1 至 ${f.remaining} 件。`, `Enter 1–${f.remaining} units in total.`));
          if (data.rejected && !data.note) return invalid(note, t("请填写拒收原因。", "Explain the rejection."));
        } else {
          data.expectedDate = eta.value;
          if (!/^\d{4}-\d{2}-\d{2}$/.test(eta.value))
            return invalid(eta, t("请选择到货日期。", "Select an arrival date."));
          if (eta.value === f.expectedDate && !data.note)
            return invalid(note, t("请补充跟进备注或修改交期。", "Add a note or change the date."));
        }
        confirmChange(work, receive, data);
      }
      const buttons = add(work, "div", null, "po-actions");
      action(buttons, t("取消", "Cancel"), () => { draw(); focus(desk); });
      action(buttons, receive ? t("核对入库", "Review delivery") : t("核对交期", "Review date"), review, true);
      work.scrollIntoView({block:"nearest"});
      (delivery || eta).focus({ preventScroll:true });
    }

    function confirmChange(work, receive, data) {
      work.replaceChildren();
      const f = order.fulfillment;
      add(work, "b", order.reference + " · " + order.sku);
      if (receive) {
        row(work, t("送货单号", "Delivery number"), data.deliveryNo);
        row(work, t("东仓合格入库", "Accepted into East"), "+" + units(data.accepted));
        row(work, t("拒收待补送", "Rejected for replacement"), units(data.rejected));
        row(work, t("本批后仍待收", "Still outstanding"), units(f.remaining - data.accepted));
      } else {
        row(work, t("更新后交期", "New delivery date"), data.expectedDate);
      }
      if (data.note) add(work, "div", t("备注 · ", "Note · ") + data.note, "po-note");
      add(work, "div", order.source === "enterprise" ?
        t("确认后将写入企业系统。", "This will update the enterprise system.") :
        t("本次只更新演示数据。", "This updates demo data only."), "po-muted");
      const buttons = add(work, "div", null, "po-actions");
      action(buttons, t("返回修改", "Edit"), () => edit(work, receive, data));
      const title = receive ? (data.accepted ? t("确认入库", "Confirm receipt") : t("确认拒收", "Confirm rejection"))
        : t("确认跟进", "Save update");
      action(buttons, title, () => post(receive ? "dsh/receive" : "dsh/track", data), true);
      focus(work);
    }

    async function post(path, data) {
      if (busy || (path && pending)) return;
      busy = true;
      const {runId, reference} = order;
      const matches = fresh => fresh?.runId === runId && fresh.reference === reference && detailed(fresh.fulfillment);
      desk.querySelectorAll("button").forEach(button => { button.disabled = true; });
      const status = add(desk, "div", "", "po-muted");
      status.setAttribute("role", "status");
      let fresh, error = "";
      if (path) {
        // getRandomValues also works on the LAN portal served over HTTP.
        const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join("");
        remember(id);
        status.textContent = t("正在提交…", "Submitting…");
        try {
          fresh = await call(path, "POST", {...data, requestId:id});
        } catch (e) {
          if ([400, 401, 403, 404, 409, 422].includes(e.status)) {
            remember("");
            error = e.message || t("未能提交，请核对原单。", "Submission declined. Check the order.");
          }
        }
      }
      if (!matches(fresh) || !hasRecord(fresh.fulfillment, pending)) {
        status.textContent = t("正在核对原单…", "Checking the original order…");
        try { fresh = await call("dsh/order", "POST", {runId}); }
        catch { fresh = null; }
        if (!matches(fresh)) error ||= t("暂时无法读取采购单。", "Could not load the purchase order.");
      }
      busy = false;
      if (!root.contains(desk) || !desk.isConnected) return;
      if (matches(fresh)) order = fresh;
      draw(error);
      focus(desk);
      if (matches(fresh) && onUpdate) {
        try { await onUpdate(order, !pending && !error); }
        catch {
          add(desk, "div", t("列表刷新失败，请手动刷新。", "Refresh the list manually."), "po-error");
        }
      }
    }

    draw();
  }

  return { mount };
})();
