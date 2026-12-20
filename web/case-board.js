"use strict";

// These are confirmations against the local service, separate from approval
// decisions. Keep search terms and unfinished notes inside this dialog only.
const caseBoard = (() => {
  const path = "/scenarios/records";
  const kinds = {
    tickets: ui("客户服务", "Customer service"),
    claims: ui("费用报销", "Expenses"),
    onboardings: ui("员工入职", "Onboarding"),
  };
  // Role hints are guidance. They do not assign a task or grant access.
  const guidance = {
    handle: [ui("完成服务处理", "Resolve the request"), ui("服务工程师", "Service team"),
      ui("例如，改约时间已确认，处理记录 S-219", "Example: Visit rescheduled, work log S-219")],
    followup: [ui("确认客户回访", "Confirm follow-up"), ui("客服专员", "Customer support"),
      ui("例如，客户已确认处理结果，回访记录 F-812", "Example: Outcome confirmed in follow-up F-812")],
    verify: [ui("确认财务复核", "Confirm finance review"), ui("费用会计", "Expense accountant"),
      ui("例如，票面金额与报销单一致，复核单 R-216", "Example: Amounts matched, review R-216")],
    reconcile: [ui("核对入账记录", "Reconcile the entry"), ui("总账会计", "Ledger accountant"),
      ui("例如，已核对记账凭证 V-081", "Example: Ledger entry V-081 verified")],
    account: [ui("确认工作账号", "Confirm account setup"), ui("IT 服务台", "IT help desk"),
      ui("例如，已收到账号开通回执 IT-071，不要填写密码", "Example: Setup confirmed in IT-071. Never include passwords.")],
    equipment: [ui("确认设备交付", "Confirm equipment handoff"), ui("行政资产专员", "Office administration"),
      ui("例如，设备已签收，领用记录 A-016", "Example: Equipment handed over, receipt A-016")],
    training: [ui("确认培训完成", "Confirm training"), ui("入职导师", "Onboarding mentor"),
      ui("例如，入职培训已完成，记录 TR-092", "Example: Training completed, record TR-092")],
  };
  const next = row => row.tasks.find(task => !task.done);
  const label = task => guidance[task.key]?.[0] || task.label;
  const owner = task => guidance[task.key]?.[1] || ui("业务经办人", "Case owner");
  const command = (title, icon, action, style = "border") => btn(title, icon, "case-board:" + action, style);
  const time = value => new Date(value).toLocaleString(fmLang === "en" ? "en-GB" : "zh-CN", {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  });
  const status = [
    ["all", ui("全部", "All")],
    ["open", ui("进行中", "In progress")],
    ["done", ui("已办结", "Completed")],
  ];
  let view;

  function shell() {
    return `<section id="case-board" translate="no">
      <div class="cb-intro">
        <p><b>${ui("演练台账", "Sandbox ledger")}</b>${ui("只登记已在线下完成的事项，不会联系客户、付款或开通账号。",
          "Record work already done offline. No customers are contacted, funds transferred or accounts created.")}</p>
        ${command(ui("刷新", "Refresh"), "refresh-cw", "refresh")}
      </div>
      <p id="cb-feedback" role="status" hidden></p>
      <div class="cb-panes">
        <section class="cb-index">
          <div class="cb-filters">
            <label>${select("cb-kind", [["all", ui("所有场景", "All workflows")], ...Object.entries(kinds)], "all")}</label>
            <input id="cb-search" type="search" maxlength="100" autocomplete="off" placeholder="${ui("查原单、业务单号或摘要", "Find ID or summary")}">
          </div>
          <div id="cb-scopes" role="group" aria-label="${ui("办理状态", "Status")}"></div>
          <div id="cb-list"></div>
          <small class="cb-limit">${ui("最多显示 100 笔，优先列出未办结单据", "Up to 100 records, open cases first")}</small>
        </section>
        <section class="cb-detail" id="cb-detail"></section>
      </div>
    </section>`;
  }

  function feedback(text, error = false) {
    const box = $("cb-feedback");
    box.hidden = !text;
    box.classList.toggle("cb-error", error);
    box.textContent = text;
  }

  function renderList() {
    const term = $("cb-search").value.trim().toLowerCase();
    const kind = $("cb-kind").value;
    const rows = view.rows.filter(row => (kind === "all" || row.kind === kind)
      && [row.id, row.source, row.summary, kinds[row.kind]].join(" ").toLowerCase().includes(term));
    const visible = scope => scope === "all" ? rows : rows.filter(row => row.status === scope);
    $("cb-scopes").innerHTML = status.map(([scope, name]) =>
      `<button data-do="case-board:filter:${scope}" aria-pressed="${view.scope === scope}">${name} ${visible(scope).length}</button>`).join("");
    const matches = visible(view.scope);
    if (!matches.some(row => row.id === view.id)) {
      view.id = matches[0]?.id;
      view.root.classList.remove("cb-show");
    }
    $("cb-list").innerHTML = matches.map(row => {
      const task = next(row);
      const count = row.tasks.filter(t => t.done).length;
      return `<button class="cb-row" data-do="case-board:select:${esc(row.id)}" aria-current="${view.id === row.id}">
        <span class="cb-line"><b>${esc(kinds[row.kind])} · ${esc(row.source)}</b>
          <small>${count} / ${row.tasks.length}</small></span>
        <span class="cb-line"><span class="${task ? "" : "ok"}">${task ? esc(label(task)) : ui("已办结", "Completed")}</span>
          <small>${esc(row.id)}</small></span>
      </button>`;
    }).join("") || `<p class="cb-empty">${view.rows.length
      ? ui("没有匹配的单据。", "No matching records.")
      : ui("还没有业务单。请先在演练应用中提交一笔申请并完成审批。", "No records yet. Submit a sandbox request and complete its review.")}</p>`;
  }

  function renderDetail() {
    const row = view.rows.find(row => row.id === view.id);
    const detail = $("cb-detail");
    detail.scrollTop = 0;
    if (!row) {
      detail.innerHTML = `<p class="cb-empty">${ui("选择一笔业务，查看待办和处理记录。", "Select a record to see tasks and notes.")}</p>`;
      return;
    }
    const task = next(row);
    detail.innerHTML = `${command(ui("返回列表", "Back to list"), "", "back", "cb-back blue")}
      <div class="cb-line">
        <h3>${esc(kinds[row.kind])} · ${esc(row.source)}</h3>
        ${tag(task ? ui("进行中", "In progress") : ui("已办结", "Completed"), !task)}
      </div>
      <small>${esc(row.id)} · ${esc(time(row.created_at))}</small>
      <p class="cb-summary">${esc(row.summary)}</p>
      <ol>${row.tasks.map((t, i) => `<li class="${t.done ? "cb-done" : t === task ? "cb-current" : ""}">
        <span class="cb-mark">${t.done ? "✓" : i + 1}</span>
        <div><b>${esc(label(t))}</b>
          ${t.done ? `<small>${esc(time(t.completed_at))}</small><p>${esc(t.note)}</p>`
            : `<small>${t === task ? ui("下一步", "Next") : ui("后续", "Later")} · ${ui("建议由", "Suggested owner")} ${esc(owner(t))}${ui(" 处理","")}</small>`}
        </div></li>`).join("")}</ol>
      ${task ? `<div class="cb-confirm">
        <label for="cb-note">${ui("处理依据", "Completion note")} · ${esc(label(task))}</label>
        <textarea id="cb-note" maxlength="400" rows="2" required placeholder="${esc(guidance[task.key]?.[2] || "")}"></textarea>
        <small>${ui("登记后保留处理人、时间和备注。请勿填写密钥或个人隐私。", "Your name, time and note will be recorded. Omit secrets and personal data.")}</small>
        <div class="cb-commit">${command(ui("登记此项已完成", "Record completion"), "check", "complete", "primary")}</div>
      </div>` : `<p class="cb-finished">${ui("所有事项已登记完成。", "All tasks have been confirmed.")}</p>`}`;
    if (task) {
      const note = $("cb-note");
      note.value = view.notes.get(row.id + ":" + row.revision) || "";
      note.oninput = () => {
        view.notes.set(row.id + ":" + row.revision, note.value);
        updateButton();
      };
      updateButton();
    }
  }

  function updateButton() {
    const submit = q("#cb-detail .cb-commit button");
    if (submit) submit.disabled = view.stale || !$("cb-note").value.trim();
  }
  function render() {
    renderList();
    renderDetail();
  }

  function current(s) {
    return view === s && s.root.isConnected && $("dialog").open;
  }

  async function reload(s) {
    s.root.inert = true;
    feedback(ui("正在读取演练台账…", "Loading sandbox records…"));
    try {
      const { records } = await api(path);
      if (!current(s)) return;
      if (!Array.isArray(records) || !records.every(row => /^[TCN]-[a-f0-9]{12}$/.test(row.id)
          && Object.hasOwn(kinds, row.kind) && Array.isArray(row.tasks) && row.tasks.length)) throw Error();
      s.rows = records;
      s.stale = false;
      render();
      feedback("");
    } catch {
      if (!current(s)) return;
      s.stale = true;
      updateButton();
      feedback(ui("台账暂时无法刷新。请检查演练服务和管理员授权后再刷新。", "Cannot refresh. Check the sandbox service and admin access, then refresh."), true);
    } finally {
      s.root.inert = false;
    }
  }

  async function complete(s) {
    const row = s.rows.find(row => row.id === s.id);
    const task = row && next(row);
    const note = $("cb-note")?.value.trim();
    if (s.stale || !task || !note || [...note].length > 400) return;
    s.root.inert = true;
    feedback(ui("正在登记…", "Recording completion…"));
    try {
      const updated = await api(path + "/" + row.id + "/complete", "POST", {
        revision: row.revision, key: task.key, note,
      });
      if (!current(s)) return;
      if (updated.id !== row.id || updated.revision !== row.revision + 1 ||
          !updated.tasks.some(t => t.key === task.key && t.done)) throw Error();
      s.notes.delete(row.id + ":" + row.revision);
      Object.assign(row, updated);
      if (row.status === "done" && s.scope === "open") s.scope = "all";
      s.rows.sort((a,b) => Number(a.status === "done") - Number(b.status === "done"));
      render();
      feedback(row.source + " · " + label(task) + ui(" 已登记。", " recorded. ") +
        (next(row) ? ui("下一步，", "Next, ") + label(next(row)) : ui("此单已办结。", "Case completed.")));
      q('.cb-row[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
    } catch (error) {
      if (!current(s)) return;
      // Do not silently resubmit against a new revision, even after a timeout.
      s.stale = true;
      updateButton();
      feedback(error.status === 409
        ? ui("其他人已更新记录。请刷新，核对最新的任务和备注后继续。", "This record changed. Refresh and check the latest tasks and notes.")
        : ui("登记结果尚未确认。请先刷新并核对处理记录，避免重复登记。", "Result unconfirmed. Refresh and check the record before trying again."), true);
    } finally {
      s.root.inert = false;
    }
  }

  function open() {
    showDialog(ui("跟进业务办理", "Track fulfillment"), shell());
    const s = view = { root: $("case-board"), rows: [], scope: "all", notes: new Map() };
    const search = $("cb-search");
    search.setAttribute("aria-label", search.placeholder);
    function filter() {
      if (!s.stale) feedback("");
      $("cb-list").scrollTop = 0;
      render();
    }
    search.oninput = filter;
    $("cb-kind").setAttribute("aria-label", ui("业务场景", "Workflow"));
    $("cb-kind").onchange = filter;
    $("dialog").addEventListener("close", () => {
      s.notes.clear();
      if (view === s) view = null;
    }, { once: true });
    return reload(s);
  }

  async function action(a) {
    const [name, op, value] = a.split(":");
    if (name !== "case-board") return false;
    if (state.me.role !== "admin") throw Error(ui("请联系演练管理员。", "Contact the sandbox administrator."));
    if (!op) return open();
    if (!view || !current(view) || view.root.inert) return;
    if (op === "refresh") return reload(view);
    if (op === "complete") return complete(view);
    if (op === "back") {
      view.root.classList.remove("cb-show");
      q('.cb-row[aria-current="true"]')?.focus();
      return;
    }
    if (!view.stale) feedback("");
    if (op === "filter") {
      view.scope = value;
      $("cb-list").scrollTop = 0;
    }
    if (op === "select") {
      view.id = value;
      view.root.classList.add("cb-show");
    }
    render();
    if (op === "filter") q('#cb-scopes [aria-pressed="true"]')?.focus();
    if (op === "select") {
      q('.cb-row[aria-current="true"]')?.focus({ preventScroll:true });
      q(".cb-back")?.focus({ preventScroll:true });
    }
  }

  return { action };
})();
