"use strict";
// Kept separate from the open workflow. Only Save creates a new entry.
const designerAction = (() => {
  let session, paused;
  const demo = orderPractice.isDemo;
  const live = (t) => !demo(t) && !dshTool(t)?.scenario;
  const ready = (t) => !t.requires_token || (t.has_token && t.connection?.state!=="error");
  // Match the preview endpoint's default scope. Never combine practice tools
  // and a live catalog in a preselected example.
  function defaultTools() {
    return tools.filter((t) => live(t) && ready(t)).slice(0, 64);
  }
  const examples = () => ({
    practice: ui(
      "输入订单号，查订单，再按商品编号查库存。库存低于 5 时，经人工审批创建客服工单，否则返回库存。",
      "Look up the order, then check stock using its SKU. If stock is below 5, create a support ticket after human approval. Otherwise return the stock level.",
    ),
    starter: ui("输入订单号，查询订单。", "Look up an order by order number."),
    search: ui(
      "检索知识库，提炼与问题相关的资料并总结答案，交给人工审核。",
      "Search the knowledge base, summarize the answer and request human review.",
    ),
  });
  const name = (t) =>
    demo(t) && fmLang === "en"
      ? {
          order: "Order lookup",
          sku: "Check stock",
          text: "Create support ticket",
        }[t.input_field] || t.name
      : t.name;
  const pick = registeredTool;
  const operation = (t) => t.system_name ? t.system_name + " · " + name(t) : name(t);
  const input = (t) =>
    t.request_schema
      ? Object.values(t.request_schema)
          .flatMap((g) => Object.keys(g.properties || {}))
          .join(", ")
      : t.input_field || "input";
  function toolRows(ids) {
    if (!tools.length)
      return "";
    return (
      `<p>${ui("勾选允许使用的操作。有多个写入目标时，生成前会请你选定一个。", "Choose allowed operations. If multiple write targets are selected, confirm one before previewing.")}</p>` +
      tools
        .map(
          (
            t,
          ) => `<div class="design-tool"><label><input type="checkbox" name="candidate" value="${t.id}" ${ids.includes(t.id) && ready(t) ? "checked" : ""} ${ready(t) ? "" : "disabled"}>
    <span class="design-method">${esc(t.method)}</span><span>${esc(operation(t))}<small>${demo(t) ? ui("本地练习", "Practice") : esc(toolTarget(t))} · ${esc(input(t))}</small>
    ${ready(t) ? "" : '<small class="error">' + ui("待授权，请先设置令牌", "Credentials required") + '</small>'}</span></label>
    ${t.method === "GET" ? `<details><summary>${ui("取值路径", "Pointer")}</summary><input type="text" aria-label="${esc(name(t))} JSON Pointer" placeholder="/data/id" id="design-path-${t.id}" maxlength="512" spellcheck="false"></details>` : ""}</div>`,
        )
        .join("")
    );
  }
  function selected() {
    return all('[name="candidate"]:checked').map((e) => e.value);
  }
  function updateScope() {
    const ids = selected(),
      practice = ids.some((id) => demo(pick(id)));
    $("design-count").textContent =
      `${ids.length} / ${tools.length}` +
      (practice ? ui(" · 本地练习", " · Practice") : "");
    const local = $("design-mode").value === "local";
    const choices = ids.map(pick);
    const read = choices.filter((t) => t.method === "GET");
    const write = choices.filter((t) => t.method !== "GET");
    $("design-linked").hidden = practice || read.length !== 1 || write.length !== 1;
    $("design-selection").textContent = choices.length
      ? choices.map(operation).join(" / ") : ui("未选择接口，可使用知识库或添加业务系统。", "Select tools, connect a system or search your knowledge base.");
    $("design-explain").textContent = local
      ? ui(
          "按工具名称和字段匹配，生成时不访问模型。",
          "Matches names and fields without contacting a model.",
        )
      : ui(
          "合并后的需求、所选操作的名称、说明、方法和字段将发送至 ",
          "The revised request and selected operation names, descriptions, methods and fields go to ",
        ) +
        state.provider.base +
        ui(
          "。请勿填写密钥或客户隐私。",
          ". Omit credentials and private data.",
        );
  }
  function options() {
    const ids = selected(), pointers = {};
    for (const id of ids) {
      const path = $("design-path-" + id)?.value.trim();
      if (path) pointers[id] = path;
    }
    return { ids, mode: $("design-mode").value, pointers };
  }
  function restoreOptions({ ids, mode, pointers }) {
    $("design-mode").value = mode;
    $("design-list").innerHTML = toolRows(ids);
    for (const [id, value] of Object.entries(pointers)) {
      const path = $("design-path-" + id);
      if (path) path.value = value;
    }
    updateScope();
  }
  const current = () => session.turns.at(-1);
  const review = (plan) => plan?.flow.graph.nodes.find((n) => n.kind === "approval");
  function pendingChanges() {
    return session.question || $("design-request").value.trim() || session.replacing ||
      JSON.stringify(options()) !== JSON.stringify(current()?.options);
  }
  function invalidate(event) {
    if (event && session.question && event.target.id !== "design-mode") dismissQuestion();
    if (event && !session.preview && event.target.id !== "design-mode" && session.example) {
      session.example = undefined;
      $("design-help").textContent = "";
    }
    const preview = Boolean(session.preview);
    const changed = preview && pendingChanges();
    const asking = !!session.question;
    const save = q('[data-do="design-save"]');
    const go = q('[data-do="design-preview"]');
    save.hidden = !preview || !!changed;
    save.disabled = Boolean(changed);
    const advice=q('[data-do="design-advise"]');
    advice.hidden=preview || asking;
    go.className = !advice.hidden ? "border" : changed || !preview ? "primary" : "border";
    go.hidden = asking && session.question.blocked;
    go.innerHTML = asking ? I("send") + ui("确认并继续", "Confirm & continue")
      : !preview ? I("spark") + ui("生成预览", "Generate preview")
      : changed ? I("send") + ui("更新预览", "Update preview") : ui("重新生成", "Regenerate");
    if (preview && !asking) {
      $("design-cancel").hidden = !changed;
      $("design-stale").hidden = !changed;
      if (changed) $("design-route").replaceChildren();
      else if (!$("design-route").childElementCount) $("design-route").innerHTML = timeline(session.preview);
      $("design-prompt").textContent = session.replacing
        ? ui("编辑完整需求", "Edit the request")
        : ui("接下来想怎么改？", "What would you change?");
    }
    showStatus();
    updateScope();
  }
  function hasCustomInput() {
    const request = $("design-request")?.value.trim();
    return (
      session.question || (request && request !== examples()[session.example]) ||
      session.name !== undefined ||
      session.sample !== undefined ||
      all("#design-list input[type=text]").some((e) => e.value.trim())
    );
  }
  function hasUnsavedChanges() {
    return Boolean(paused?.request || paused?.session.preview ||
      session && (session.preview || session.controller || hasCustomInput()),
    );
  }
  function close() {
    if (!session) return true;
    if (session.saving) return false;
    if (
      hasUnsavedChanges() &&
      !fmConfirm(
        ui(
          "关闭将放弃本次输入和预览，确定关闭？",
          "Discard your input and preview?",
        ),
      )
    )
      return false;
    session.controller?.abort();
    session = null;
    $("dialog").close();
    return true;
  }
  document.getElementById("dialog").addEventListener("cancel", (event) => {
    if (!session) return;
    event.preventDefault();
    close();
  });
  async function open(confirmedIds) {
    if (dirty)
      throw Error(ui("请先保存当前编辑内容。", "Save current changes first."));
    tools = await api("/tools");
    const defaults = defaultTools();
    // Never silently grant a draft access to other newly registered tools.
    const ids = confirmedIds ?? paused?.settings.ids ?? defaults.map((t) => t.id);
    if (confirmedIds && ((!ids.length && !paused) || ids.length > 64 || ids.some((id) => !pick(id) || !ready(pick(id)))))
      throw Error(ui("所选操作不可用，请检查连接和授权。", "Check the selected operations and their credentials."));
    const admin = state.me.role === "admin";
    const practice = admin || orderPractice.select(tools);
    const starter = practice || orderPractice.select(tools, true);
    showDialog(
      I("spark", "blue") + " " + ui("流程顾问", "Workflow advisor"),
      `
      <div id="design-layout" translate="no">
      <section id="design-form">
        <div id="design-chat"></div>
        <label for="design-request" id="design-prompt">${ui("你想自动完成什么？", "What should this workflow do?")}</label>
        <textarea id="design-request" rows="3" maxlength="1000" placeholder="${esc(ui("例如，按客户编号查询客户资料，补充跟进事项，审批通过后创建工单并返回单号。", "Find a customer by ID, add a follow-up note, and create a ticket after approval."))}"></textarea>
        <div id="design-actions" class="design-examples"></div>
        <div class="design-examples" id="design-examples">
          ${btn(ui("按步骤搭建", "Step by step"), "list-tree", "design-guide", "blue")}
          <span id="design-linked">${btn(ui("用所选接口起草", "Draft from selected tools"), "plug", "design-linked", "blue")}</span>
          ${starter ? btn(ui("试用对话修改", "Try AI editing"), "spark", "design-starter", "blue") : ""}
          ${practice ? btn(ui("试用订单流程", "Try order flow"), "play", "design-practice", "blue") : ""}
          ${btn(ui("知识库问答", "Knowledge base"), "book-open", "design-search", "blue")}
        </div>
        <small id="design-help">${admin && !tools.some(demo) && !defaults.length ? ui("试用订单会添加 3 个本地模拟工具。", "The order example adds three simulated tools.") : ""}</small>
        <div class="spread design-connect"><b>${ui("业务系统", "Business systems")}</b>
        ${btn(ui("连接与授权", "Manage connections"), "plug", "design-connect", "blue")}</div>
        <small id="design-selection"></small>
        <details id="design-tools" ${paused ? "open" : ""}><summary>${ui("调整可用操作", "Choose operations")} <span id="design-count"></span></summary><div id="design-list">${toolRows(ids)}</div></details>
        <div class="design-mode"><label for="design-mode">${ui("生成方式", "Planner")}</label>${select(
          "design-mode",
          [
            ["ai", "AI · " + state.provider.model],
            ["local", ui("本地规则 · 不调用模型", "Local rules · no model")],
          ],
          "ai",
        )}</div>
        <small id="design-explain"></small>
      </section>
      <section id="design-result" aria-live="polite"></section></div>`,
      `<span id="design-status" class="grow" role="status"></span>` +
        btn(ui("帮我梳理", "Advise me"),"spark","design-advise","primary") +
        btn(
          ui("生成预览", "Generate preview"),
          "spark",
          "design-preview",
          "primary",
        ) +
        btn(
          ui("保存草稿并打开画布", "Save draft & edit"),
          "workflow",
          "design-save",
          "primary",
        ),
    );
    session = paused?.session ?? { turns: [], redo: [] };
    if (paused) {
      if (!ids.length) $("design-tools").open = true;
      $("design-request").value = paused.request;
      restoreOptions({ ...paused.settings, ids });
      if (session.preview) render(session.preview);
      if (session.question && ids.join() === paused.settings.ids.join()) showQuestion();
      else session.question = undefined;
      paused = null;
    }
    invalidate();
    $("design-form").addEventListener("input", invalidate);
    $("design-form").addEventListener("change", invalidate);
    $("design-result").addEventListener("change",({target})=>{
      const w=session?.question;
      if(w?.kind!=="conditions" || !target.id.startsWith("design-rule-"))return;
      const i=Number(target.id.split("-").at(-1));
      const next=comparesFields($("design-rule-op-"+i)?.value);
      if(next || $("design-compare-"+i)){
        const filter=readFilter(w,false);
        if(next)filter.any=false;
        w.answers.filter=filter;
        showQuestion();
        $(target.id)?.focus();
      }
    });
    // Keep user overrides through invalidation and retries, never in storage.
    $("design-result").addEventListener("input", ({ target }) => {
      const { flow, sample } = session.preview || {};
      if (target.closest("#advisor-try")) $("try-outcome").replaceChildren();
      if (target.id === "design-name")
        session.name = target.value === flow.name ? undefined : target.value;
      if (target.id === "design-sample")
        session.sample = target.value === sample ? undefined : target.value;
      if (target.closest("#design-reviews")) {
        if (target.matches(".design-stage select")) {
          const block = target.closest(".design-stage").querySelector(".design-joint");
          if (block) block.hidden = target.value !== "@joint";
        }
        if (session.question) session.question.stages = readStages();
        else {
          review(session.preview).stages = readStages();
          session.redo = [];
          conversation();
        }
        stageAdvice();
      }
    });
    $("design-request").focus();
  }
  function showStatus() {
    $("design-status").textContent = session.question
      ? ui("确认后只生成预览，不会提交业务数据。", "Preview only. No records will be submitted.")
      : session.preview && pendingChanges()
      ? ui("有未应用的改动，请先更新预览。", "Update the preview to apply your changes.") : ui(
      "生成不执行接口，保存不发布。",
      "Preview only. Saving won't publish or run.",
    );
  }
  function setExample(kind, items) {
    dismissQuestion();
    session.example = kind;
    session.name = session.sample = undefined;
    if (kind === "practice" || kind === "starter")
      $("design-mode").value = "local";
    const ids = items?.map((t) => t.id);
    if (ids) $("design-list").innerHTML = toolRows(ids);
    const { low, normal, high } = orderPractice.orders;
    $("design-help").textContent =
      kind === "practice"
        ? ui(
            `默认用本地规则，可切换到 AI。${low.id} 的模拟库存为 ${low.stock}，${normal.id} 为 ${normal.stock}，${high.id} 为 ${high.stock}。`,
            `Starts with local rules. You can switch to AI. ${low.id} has ${low.stock} simulated units, ${normal.id} has ${normal.stock}, ${high.id} has ${high.stock}.`,
          )
        : kind === "search"
          ? ui(
              "将使用知识库。运行前可以在画布指定文档范围。",
              "Choose document scope on the canvas before running.",
            )
          : "";
    $("design-request").value = examples()[kind];
    invalidate();
    $("design-request").focus();
  }
  const reviewHint = () => ui(
    "先由客户经理初审，再由交付负责人复核",
    "Approval order: Account manager → Delivery lead",
  );
  function describe(plan) {
    const nodes = plan.flow.graph.nodes;
    const fields = plan.input_fields.map(runForm.label);
    const approvals = review(plan);
    const stages = approvals?.stages?.map((s) => s.label + (s.reviewers?.length
      ? " · " + ui("会签 ", "All of ") + s.reviewers.join(" + ")
      : s.reviewer === "@manager" ? " · " + ui("直属上级", "Line manager")
        : s.reviewer ? " · " + s.reviewer : ""));
    return [
      [ui("业务操作", "Operations"), nodes.filter(isToolNode).map((n) =>
        pick(n.tool_id) ? operation(pick(n.tool_id)) : ui("缺少连接", "Missing connection")).join(" → ")],
      [ui("填写", "Collect"), fields.join(" · ")],
      [ui("带入", "Carry over"), (plan.guide?.fields || []).filter((f) => f.source)
        .map((f) => runForm.label({name:f.field}) + " ← " + sourceLabel(f.source)).join(" · ")],
      [ui("条件", "Rule"), plan.answers?.filter ? conditionText(plan.answers.filter) : nodes.filter((n) => ["less_than", "greater_than"].includes(n.op))
        .map((n) => (n.op === "less_than" ? ui("低于 ", "Below ") : ui("高于 ", "Above ")) + n.value).join(", ")],
      [ui("审批", "Review"), stages?.length ? stages.join(" → ") :
        approvals ? ui("人工审批", "Human approval") : ""],
      [ui("处理", "Steps"), nodes.filter((n) => ["retrieve", "generate"].includes(n.kind))
        .map((n) => n.kind === "retrieve" ? ui("检索知识库", "Search knowledge") : ui("生成回答", "Generate answer")).join(" → ")],
    ];
  }
  function difference(plan, prior) {
    const old = prior && describe(prior);
    const changes = describe(plan).map(([key, value], i) => {
      const before = old?.[i][1] || "";
      if (before === value) return "";
      const now = value || ui("取消", "Removed");
      return `<div><span>${esc(key)}</span> ${before ? "<s>" + esc(before) + "</s> → " : ""}${esc(now)}</div>`;
    }).join("");
    return changes || (JSON.stringify(plan.flow) === JSON.stringify(prior?.flow)
      ? ui("流程没有变化。可以点「改原文」写明要调整的操作。", "No change. Edit the request to clarify the operation.")
      : ui("节点配置有调整，请展开预览核对。", "Check the updated node settings in the preview."));
  }
  function conversation() {
    const { turns, redo } = session;
    const transcript = turns.map((t, index) =>
      `<div class="design-message">${esc(t.message)}</div>
       <div class="design-reply">${difference(t.plan, turns[index - 1]?.plan)}</div>`).join("");
    $("design-chat").innerHTML =
      `<div class="spread"><b>${ui("本次对话", "Conversation")}</b><div>
        <button data-do="design-undo" ${turns.length < 2 ? "disabled" : ""}>${I("rotate-ccw")}${ui("撤销上轮", "Undo turn")}</button>
        <button data-do="design-redo" ${!redo.length ? "disabled" : ""}>${ui("重做", "Redo")}</button>
      </div></div><div id="design-turns" role="log">${transcript}</div>`;
    $("design-turns").scrollTop = $("design-turns").scrollHeight;
    $("design-actions").innerHTML =
      btn(ui("两级审批", "Two reviews"), "flag", "design-review-example", "blue") +
      (!current().plan.answers?.filter && current().plan.flow.graph.nodes.some((n) => ["less_than", "greater_than"].includes(n.op))
        ? btn(ui("调整门槛", "Change limit"), "", "design-limit", "blue") : "") +
      btn(ui("改原文", "Edit request"), "", "design-replace", "blue") +
      `<button id="design-cancel" data-do="design-cancel">${ui("放弃修改", "Discard changes")}</button>`;
    $("design-request").placeholder = ui("例如，" + reviewHint(), "Try “" + reviewHint() + "”");
    $("design-request").rows = 2;
    $("design-examples").hidden = true;
    $("design-help").textContent = "";
    $("design-cancel").hidden = !pendingChanges();
  }
  function goBack(direction) {
    session.question = undefined;
    const { turns, redo } = session;
    if (direction === "design-undo" && turns.length > 1) redo.push(turns.pop());
    if (direction === "design-redo" && redo.length) turns.push(redo.pop());
    $("design-request").value = "";
    session.replacing = false;
    const t = current();
    restoreOptions(t.options);
    render(t.plan);
    invalidate();
  }
  const defaultStage = () => ({ label: ui("人工审批", "Human approval") });
  function stageEditor(node) {
    const stages = node.stages?.length ? node.stages : [defaultStage()];
    const team = state.me.team;
    const labels = state.reviewers || [];
    return `<div id="design-reviews">
      <div class="spread"><b>${ui("审批顺序", "Review order")}</b>
        ${stages.length < 5 ? btn(ui("加一级", "Add stage"), "plus", "design-add", "blue") : ""}
      </div>
      ${stages.map((s, i) => {
        const label = ui(`第 ${i + 1} 级`, `Stage ${i + 1}`);
        const joint = !!s.reviewers;
        const members = [...new Set([...labels, ...(s.reviewers || []), ...(s.reviewer && s.reviewer !== "@manager" ? [s.reviewer] : [])])];
        const choices = [
          ["", ui("任一审批员", "Any reviewer")],
          ["@manager", ui("申请人直属上级", "Line manager")],
          ["@joint", ui("多人会签", "All must approve")],
          ...members.map((m) => [m, m]),
        ];
        return `<div class="design-stage">
          <span>${i + 1}</span>
          <input aria-label="${label} ${ui("名称", "name")}" value="${esc(s.label)}" maxlength="48">
          ${team ? `<label><span class="design-reader">${label} ${ui("审批人", "reviewer")}</span>${select("design-reviewer-" + i, choices, joint ? "@joint" : s.reviewer || "")}</label>` : ""}
          ${i ? ib("arrow-up", "design-up:" + i, label + ui("上移", " up")) : "<span></span>"}
          ${stages.length > 1 ? ib("x", "design-remove:" + i, ui("移除", "Remove ") + label) : ""}
          ${team ? `<div class="design-joint" ${joint ? "" : "hidden"}>
            <small>${ui("选择 2 至 8 位成员，全部同意才通过。", "Pick 2–8 members. All must approve.")}</small>
            ${members.map((m) => `<label><input type="checkbox" value="${esc(m)}" ${s.reviewers?.includes(m) ? "checked" : ""}> ${esc(m)}</label>`).join("")}
          </div>` : ""}
        </div>`;
      }).join("")}
      <small id="design-advice"></small>
    </div>`;
  }
  function readStages() {
    return all("#design-reviews .design-stage").map((row) => {
      const reviewer = row.querySelector("select")?.value;
      const label = row.querySelector("input").value.trim();
      return reviewer === "@joint"
        ? { label, reviewers: [...row.querySelectorAll('input[type=checkbox]:checked')].map((el) => el.value) }
        : { label, ...(reviewer ? { reviewer } : {}) };
    });
  }
  function stageAdvice(validate = false) {
    if (!$("design-reviews")) return;
    const stages = readStages();
    const assigned = stages.flatMap((s) => s.reviewers || (s.reviewer ? [s.reviewer] : []));
    const el = $("design-advice");
    const invalid = stages.some((s) => !s.label)
      ? ui("请填写每一级名称。", "Name each stage.")
      : stages.some((s) => s.reviewers && (s.reviewers.length < 2 || s.reviewers.length > 8))
        ? ui("会签需选择 2 至 8 位审批人。", "Select 2–8 reviewers for joint approval.")
      : assigned.length !== new Set(assigned).size
        ? ui("不同级次需要不同的审批人。", "Assign different reviewers to each stage.")
        : assigned.some((m) => m !== "@manager" && !state.reviewers?.includes(m))
          ? ui("有成员不再可用，请重新选择。", "Reselect unavailable reviewers.") : "";
    el.classList.toggle("error", !!invalid);
    el.textContent = invalid || (state.me.team
      ? stages.reduce((n,s) => n + (s.reviewers?.length || 1), 0) > (state.reviewers?.length || 0)
        ? ui("可用审批人数不足，请联系管理员添加审批员。", "Ask an admin to add more reviewers.")
        : stages.length > 1
          ? ui("可指定成员。各级由不同的人依次通过，申请人不能自批。", "Choose reviewers. Stages require different people, excluding the applicant.")
          : ui("可指定审批人或增加级次。", "Assign a reviewer or add more stages.")
      : stages.length > 1
        ? ui("个人工作区可逐级确认。要分配给不同成员，请使用团队工作区。", "Personal mode confirms in sequence. Use a team workspace to assign people.")
        : ui("可增加到 5 级，全部通过才继续。", "Add up to five stages. All must approve to continue."));
    if (invalid && validate) throw Error(invalid);
  }
  function changeStage(action) {
    const stages = readStages();
    const [op, index] = action.split(":");
    const i = Number(index);
    if (op === "design-add" && stages.length < 5)
      stages.push({ label: ui(`第 ${stages.length + 1} 级审批`, `Review ${stages.length + 1}`) });
    if (op === "design-up" && i > 0) [stages[i - 1], stages[i]] = [stages[i], stages[i - 1]];
    if (op === "design-remove" && stages.length > 1) stages.splice(i, 1);
    const node = session.question || review(session.preview);
    node.stages = stages;
    if (!session.question) {
      session.redo = [];
      conversation();
    }
    $("design-reviews").outerHTML = stageEditor(node);
    stageAdvice();
    if (op === "design-add") all(".design-stage > input").at(-1).select();
  }
  // Questions belong to the unsaved turn. The last complete plan stays
  // untouched until every answer passes the current server-side catalog.
  const maxRules = 5;
  const comparesFields = (op) => op === "matches_field" || op === "at_most_field";
  const amountHelp = () => ui(
    "金额和额度须用同一币种。接口可返回整数元或最多两位小数的文本（如 120.50），整数部分最多 12 位，不可为负。",
    "Use a single currency. Return whole units or decimal text such as 120.50, with up to 12 integer and 2 decimal digits. No negative amounts.",
  );
  const comparisons = () => [
    ["matches_field",ui("与另一字段相同","matches field")],
    ["at_most_field",ui("金额不超过另一字段","amount ≤ other field")],
    ["equals", ui("等于", "equals")], ["contains", ui("包含", "contains")],
    ["greater_than", ui("高于", "above")], ["less_than", ui("低于", "below")],
  ];
  const fieldName = (name, tool) => {
    if (name === "available" && tool) {
      if (/预算|成本中心|budget|cost.center/i.test(operation(tool) + " " + input(tool))) return ui("可用预算", "Available budget");
      return /库存|stock|inventory|sku/i.test(operation(tool) + " " + input(tool)) ? ui("可用库存", "Available stock") : ui("可用量", "Available");
    }
    const labels = {decision:"审批结论", found:"是否找到", sku:"商品编号"};
    return Object.hasOwn(labels,name) ? ui(labels[name],name) : runForm.label({name});
  };
  const sourceLabel = (s) => {
    const tool = pick(s.tool_id);
    const path = s.pointer.split("/").slice(1).map((name) =>
      fieldName(name.replaceAll("~1", "/").replaceAll("~0", "~"), tool));
    return (tool ? name(tool) : ui("原查询", "Original query")) + " · " + path.join(" / ");
  };
  const conditionText = (filter) => filter.rules.map((r) =>
    r.op === "at_most_field" ? sourceLabel(r.source) + " ≤ " + sourceLabel(r.compare) : r.compare
      ? ui(sourceLabel(r.source) + " 与 " + sourceLabel(r.compare) + " 一致",
           sourceLabel(r.source) + " matches " + sourceLabel(r.compare))
      : [sourceLabel(r.source), comparisons().find(([op]) => op === r.op)?.[1], r.value].join(" ")
  ).join(filter.any ? ui(" 或 ", " OR ") : ui(" 且 ", " AND "));
  const sourceIndex = (sources, item) => sources.findIndex((s) =>
    item && s.tool_id === item.tool_id && s.pointer === item.pointer);
  const fieldOptions = (sources) => sources.map((s, i) => [i, sourceLabel(s)]);
  function readOperations() {
    return [...all(".design-read select").map((el) => el.value), $("design-write")?.value].filter(Boolean);
  }
  const decisionNotes = () => ({
    no_match:ui("现有操作还不能覆盖需求。选择可用操作，或请管理员接入系统。","Choose available operations or connect the missing system."),
    multiple:ui("可能有多个写入目标。先选当前步骤，其他操作可在发布时接续办理。","Choose one write here and link the next application when publishing."),
    destination:ui("还缺少匹配的写入目标，先确认最终应在哪个系统建单。","Confirm the destination before continuing."),
    confirm_write:ui("下面是候选操作。请核对是否确实需要写入。","Confirm whether this request should change business data."),
    condition:ui("继续后请核对办理条件，尤其是例外情况。","Confirm the conditions and exceptions in the next steps."),
    approval:ui("写入前需要审批。下一步可以指定主管或安排会签。","Choose reviewers before any write."),
    readonly:ui("已按原文限制为只读。","Restricted to reads by your brief."),
  });
  function recommendation(advice) {
    if (!advice) return "";
    const review = advice.operations.map(pick).filter(Boolean);
    const names = review.map(t=>name(t));
    if (review.some(t=>t.method!=="GET")) names.splice(names.length-1,0,ui("审批","Review"));
    const missing=advice.missing_systems.length ? ui("确认是否需要连接 ","Check connections for ")+advice.missing_systems.join(" · ") : "";
    const links=[...new Set(advice.links.map(item=>fieldName(item.field)))];
    const notes=[missing,...advice.checks.map(v=>decisionNotes()[v])].filter(Boolean);
    if(advice.ambiguous.length) notes.push(ui("有多个来源，请指定 ","Select the source of ")+advice.ambiguous.map(fieldName).join(" · "));
    const source=advice.source==="ai" ? ui("AI 建议","AI suggestion") : ui("本地规则建议","Local suggestion");
    const line=(text,cls="")=>text?'<p class="'+cls+'">'+esc(text)+'</p>':"";
    return '<section class="advisor-summary"><strong>'+I("spark")+" "+source+'</strong>'+
      line(names.join(" → "),"suggested-path")+
      (links.length?line(ui("可自动带入 ","Can carry ")+links.join("、")):"")+
      line(advice.risk ? ui("留意 · ","Check · ")+advice.risk:"")+
      notes.map(n=>line(n,"advisor-attention")).join("")+
      '<label for="advisor-detail">'+esc(advice.question||ui("还要补充哪些办理要求？","Any further requirements?"))+'</label>'+
      '<div class="advisor-reply"><input id="advisor-detail" maxlength="300" placeholder="'+ui("可补充条件和审批要求","Add rules or reviewers")+'">'+
      btn(ui("补充并更新","Refine"),"rotate-ccw","design-refine","border")+'</div></section>';
  }
  async function consult(refine) {
    const s=session, layout=$("design-layout");
    const request=$("design-request"), extra=$("advisor-detail")?.value.trim();
    if (refine && !extra) return $("advisor-detail").focus();
    if (refine) {
      const revised=request.value.trim()+"\n"+extra;
      if (revised.length>1000) throw Error(ui("请把需求精简到 1000 字以内。","Limit the brief to 1,000 characters."));
      request.value=revised;
    }
    const requirement=request.value.trim();
    if(!requirement) { request.focus(); throw Error(ui("先说说你想解决的问题。","Describe what you need.")); }
    const {ids,mode}=options();
    if (/^(?:仅审批|只审批|仅审核|只需要主管审批|仅需主管审批|review only)|(?:知识库|knowledge base)/i.test(requirement) && !/创建|提交到|写入|登记|新增|更新|同步|create|update|write/i.test(requirement)) {
      restoreOptions({ids:[],mode:"local",pointers:{}});
      dismissQuestion();
      await design(); return;
    }
    dismissQuestion();
    const controller=new AbortController();
    s.controller=controller;
    layout.inert=true;
    all("#dialog .panelfoot button").forEach(b=>b.disabled=true);
    $("design-status").textContent=ui("正在梳理目标、可用操作与例外情况…","Reviewing the goal, available steps and exceptions…");
    try {
      const advice=await api("/designer/advice","POST",{requirement,mode,tool_ids:ids,language:fmLang,
        expected_provider:mode==="ai"?state.provider:undefined},controller.signal);
      if(!layout.isConnected || session!==s) return;
      const hasRead=advice.operations.some(id=>pick(id)?.method==="GET");
      s.question={kind:"operations",advice,answers:{advised:true,operations:advice.operations.length ? advice.operations:undefined},
        needs_write:advice.needs_write,no_write:advice.no_write};
      // Unclear write destinations must stay unselected.
      if(!hasRead && !advice.operations.length) s.question.answers.operations=[];
      showQuestion();
      $("design-tools").open=false;
    } catch(err) {
      if(session===s && layout.isConnected) {
        $("design-help").textContent=ui("可调整操作或切换到本地规则后再梳理。","Adjust the selection or use local rules.");
        throw err;
      }
    } finally {
      if(session===s && layout.isConnected){
        layout.inert=false;
        s.controller=null;
        all("#dialog .panelfoot button").forEach(b=>b.disabled=false);
        invalidate();
      }
    }
  }
  function rehearsal(plan) {
    const filter=plan.answers?.filter;
    if(!filter?.rules.length) return "";
    const sources=[];
    for (const rule of filter.rules) for(const source of [rule.source,rule.compare]) if (source && sourceIndex(sources,source)<0) sources.push(source);
    const amount = filter.rules.some(r => r.op === "at_most_field");
    return '<details id="advisor-try"><summary>'+ui("试算办理条件","Try the conditions")+'</summary><small>'+
      ui("假设查询返回以下内容。不会访问外部系统、创建申请或写入。","Use hypothetical values. No external calls, requests or writes.")+
      (amount ? " " + amountHelp() : "")+
      '</small>'+sources.map((s,i)=>'<label>'+esc(sourceLabel(s))+'<input maxlength="256" id="try-'+i+'"></label>').join("")+
      btn(ui("查看会走哪条路","See outcome"),"play","design-try","border")+'<div aria-live="polite" id="try-outcome"></div></details>';
  }
  async function tryValues(){
    const filter=session.preview.answers.filter, result=$("try-outcome"), items=all("#advisor-try input");
    const values=items.map(e=>e.value);
    if (values.some(v=>!v.trim())) throw Error(ui("请填入每个假设值。","Enter each hypothetical value."));
    const check=await api("/designer/rehearse","POST",{filter,values});
    if (!result.isConnected || items.some((e,i)=>e.value!==values[i])) return;
    result.innerHTML=check.matches.map((ok,i)=>{
      const rule = filter.rules[i];
      const title = ok ? ui("符合", "Pass") : ui("未满足", "Fail");
      const explanation = rule.op === "at_most_field"
        ? conditionText({rules:[rule]}) + (ok ? "" : ui(" · 请核对金额格式与可用额度", " · Check both formats and the available balance"))
        : rule.compare
        ? sourceLabel(rule.source) + ui(" 与 ", " and ") + sourceLabel(rule.compare)
          + (ok ? ui(" 一致", " match") : ui(" 不一致", " differ"))
        : conditionText({rules:[rule]});
      return '<p><b class="'+(ok?"try-met":"try-unmet")+'">'+title+'</b>'+esc(explanation)+'</p>';
    }).join("")+
      '<strong>'+esc(check.passes?ui("满足条件，将继续后续步骤。","Passes. The workflow continues.") : ui("到此结束 · ","Stops here · ")+filter.otherwise)+'</strong>';
  }
  function operationQuestion(w) {
    const available = selected().map(pick).filter(ready);
    const reads = available.filter((t) => t.method === "GET");
    const writes = w.no_write ? [] : available.filter((t) => t.method !== "GET");
    const chosen = w.answers.operations;
    const order = chosen ? chosen.filter((id) => !id || pick(id)?.method === "GET")
      : reads.length ? [reads.length === 1 ? reads[0].id : ""] : [];
    const write = chosen ? chosen.find((id) => id && pick(id)?.method !== "GET")
      : w.needs_write && writes.length === 1 ? writes[0].id : "";
    const choices = (list) => list.map((t) => [t.id, operation(t)]);
    const missing = !reads.length && !writes.length || w.needs_write && !writes.length;
    w.blocked = missing;
    const why = w.reason?.split(" / ");
    const reason = why?.[fmLang === "en" ? 1 : 0] || why?.[0] || "";
    return recommendation(w.advice)+`<b>${ui("先查什么，最后要做什么？", "What should happen, in order?")}</b>
      <small>${esc(reason || ui("按办理顺序选择，系统只会使用你确认的操作。", "Choose the operations in order. Only confirmed steps will be used."))}</small>
      ${order.map((id,i) => `<div class="design-read">
        <label>${ui("查询 ", "Read ")}${i + 1}
          ${select("design-read-" + i, [["",ui("请选择查询操作","Choose a read")],...choices(reads)],id)}</label>
        ${ib("x","design-drop-read:"+i,ui("移除查询","Remove read"))}</div>`).join("")}
      ${order.length < reads.length ? btn(ui("增加查询", "Add a read"), "plus", "design-more-read", "blue") : ""}
      ${writes.length ? `<label>${ui("审批通过后", "After approval")}
        ${select("design-write", [["", w.needs_write ? ui("请选择写入目标","Choose one destination") :
          ui("仅返回查询结果，不写入", "Read only · return the result")], ...choices(writes)], write)}
      </label>` : ""}
      ${writes.length > 1 ? `<small>${ui("本次选择一个写入目标。要衔接另一张表单，可在发布时设置「办完后继续办理」。", "Choose one write destination. To connect a second form, set Next application when publishing.")}</small>` : ""}
      ${missing ? `<p class="design-warn">${ui("还没有合适的操作。请勾选需要的接口，或接入系统后继续。", "Select the required tools or connect another system to continue.")}</p>` : ""}
      ${btn(ui("添加或授权操作", "Connect or authorize"), "plug", "design-connect", "blue")}`;
  }
  // Only prefill unambiguous, literal descriptions. Suggestions stay in
  // visible controls until the designer confirms them.
  function suggestedFilter(sources) {
    const text = $("design-request").value.trim() || session.preview?.effective_requirement || "";
    const any = /或者|或|\bor\b/i.test(text);
    if (any && /并且|且|\band\b/i.test(text)) return;
    const ops = {等于:"equals",包含:"contains",低于:"less_than",小于:"less_than",
      高于:"greater_than",大于:"greater_than",超过:"greater_than",
      equals:"equals",contains:"contains",below:"less_than",above:"greater_than"};
    const rules = [];
    for (const part of text.split(/[，,；;。\n]|并且|且|或者|或|\band\b|\bor\b/i)) {
      // Never prefill just one half of a compound business rule.
      const clause = part.trim().replace(/(?:时)?才(?:继续)?(?:办理|执行|提交|审批)$/, "").trim();
      if (/^(?:发票(?:与|和)预算(?:的)?)?部门(?:一致|相同)$|^same department$/i.test(clause)) {
        const departments = sources.filter(s=>s.pointer==="/department");
        const match = commonId(departments);
        if (any || departments.length !== 2 || !match) return;
        rules.push(match);
        continue;
      }
      if (/^(?:(?:发票|报销)?金额\s*(?:不超过|≤|<=)\s*(?:可用)?(?:预算|额度)|(?:invoice )?amount\s*(?:at most|does not exceed|≤|<=)\s*(?:available )?budget)$/i.test(clause)) {
        const limit = amountPair(sources);
        if (any || !limit) return;
        rules.push(limit);
        continue;
      }
      const comparisons = clause.match(/等于|包含|低于|小于|高于|大于|超过|至少|至多|不小于|不大于|[<>=≥≤]|equals|contains|below|above/gi);
      if (comparisons && (comparisons.length !== 1 || /不(?:包含|等于|超过|大于|小于|低于|高于)/.test(clause))) return;
      const m = clause.match(/^(.+?)\s*(等于|包含|低于|小于|高于|大于|超过|equals|contains|below|above)\s*(?:[「『“"']([^」』”"']+)[」』”"']|([\w.\-]+|[\u4e00-\u9fff]+?)(?:\s*时)?$)/i);
      if (!m && comparisons) return;
      if (!m) continue;
      const field = m[1].trim().toLowerCase();
      const matches = sources.filter((s) => {
        const name = s.pointer.split("/").at(-1);
        return name && [fieldName(name, pick(s.tool_id)),name].some((label) => field.endsWith(label.toLowerCase()));
      });
      if (matches.length !== 1) return;
      rules.push({source:matches[0], op:ops[m[2].toLowerCase()], value:m[3] || m[4]});
    }
    if (rules.length && rules.length <= maxRules) return {any,rules};
  }
  function filterQuestion(w) {
    const {sources, can_filter} = w.guide;
    const filter = w.answers.filter || suggestedFilter(sources);
    if (!can_filter) {
      w.blocked = true;
      return `<b>${ui("用哪个查询结果判断？", "Which query should provide the condition?")}</b>
        <p>${ui("需要一项声明了返回字段的查询，以及满足时的操作，例如提交审批。请调整需求，或补充系统操作。", "Choose a read with declared outputs and a follow-up action, such as review. Revise the request or connect the missing operation.")}</p>
        ${btn(ui("连接与授权", "Manage connections"), "plug", "design-connect", "blue")}`;
    }
    const rules = filter?.rules || [{op:"equals", value:""}];
    const matchable=new Set(sources.map(s=>s.tool_id)).size>1;
    const pair=matchable && commonId(sources);
    const limit=matchable && amountPair(sources);
    const matching=rules.some(r=>comparesFields(r.op));
    const canAdd = (suggestion) => suggestion && rules.length < maxRules && !rules.some(r =>
      r.op === suggestion.op && sourceIndex(sources, r.source) === sourceIndex(sources, suggestion.source)
      && sourceIndex(sources, r.compare) === sourceIndex(sources, suggestion.compare));
    return `<b>${ui("什么情况下才继续？", "When should the workflow continue?")}</b>
      <small>${ui("最多设置 5 个条件。未满足时提前结束，不提交审批，也不写入。", "Set up to 5 conditions. If they fail, the flow stops before review and writing.")}</small>
      ${w.optional && !matching ? btn(ui("不设筛选，所有申请都继续","Continue all requests"),"","design-all","border") : ""}
      ${!filter && !w.answers.filter ? `<small>${ui("未自动填入条件。请对照需求添加每一项，再选择全部或任一满足。","Add each rule from the request, then choose all or any.")}</small>` : ""}
      ${filter && !w.answers.filter ? `<small>${ui("已按原文预填部分内容，请逐项核对并补全。", "Some details were filled from your request. Review and complete every condition.")}</small>` : ""}
      ${w.external_approval ? `<p class="design-warn">${ui("请按原系统返回的状态或审批结论判断，填写准确的原值。满足后仍要完成本流程的人工审批。", "Use the exact status or decision from the original system. This workflow still requires human approval.")}</p>` : ""}
      <label>${ui("继续办理的条件", "Continue when")}
        ${select("design-condition-join", [["all",ui("全部满足","All match")],...matching?[]:[["any",ui("任一满足","Any match")]]],!matching && filter?.any ? "any" : "all")}</label>
      ${matching ? '<small>'+ui("跨系统核对时，每个条件都必须满足。","Cross-system checks require all conditions to pass.")+'</small>' : ""}
      ${rules.some(r=>r.op==="at_most_field") ? '<small>'+amountHelp()+'</small>' : ""}
      ${canAdd(pair) ? btn(ui("增加核对 · ","Verify ")+esc(fieldName(pair.source.pointer.slice(1)))+ui("必须一致"," across both systems"),"plus","design-match","blue") : ""}
      ${canAdd(limit) ? btn(ui("增加核对 · 金额不超过可用额度","Check amount against available funds"),"plus","design-match:amount","blue") : ""}
      ${rules.map((rule,i) => `<div class="design-rule">
        <label>${ui("判断字段 ", "Field ")}${i + 1}${select("design-rule-source-" + i,
          [[-1,ui("选择查询结果中的字段", "Choose a query field")], ...fieldOptions(sources)],sourceIndex(sources,rule.source))}</label>
        <label><span class="design-reader">${ui("比较方式", "Comparison")}</span>${select("design-rule-op-" + i,comparisons().filter(([op])=>matchable||!comparesFields(op)),rule.op)}</label>
        ${comparesFields(rule.op)? '<label><span class="design-reader">'+ui("另一系统的字段","Other field")+'</span>'+select("design-compare-"+i,[[-1,ui("选择另一查询的字段","Select another field")],...fieldOptions(sources).filter(([j])=>sources[j].tool_id!==rule.source?.tool_id)],sourceIndex(sources,rule.compare))+'</label>':
          '<input aria-label="'+ui("条件值","Value")+'" id="design-rule-value-'+i+'" maxlength="128" value="'+esc(rule.value)+'" placeholder="'+ui("填写条件值","Enter a value")+'">'}
        ${rules.length > 1 ? ib("x","design-drop-rule:"+i,ui("移除条件","Remove condition")) : ""}
      </div>`).join("")}
      ${rules.length < maxRules ? btn(ui("增加条件", "Add condition"),"plus","design-more-rule","blue") : ""}
      <label>${ui("未满足时给申请人的提示", "Message if conditions fail")}
        <input id="design-otherwise" maxlength="200" value="${esc(filter?.otherwise ?? ui("未满足办理条件，本次未提交。","Conditions not met. Nothing was submitted."))}">
      </label>`;
  }
  function commonId(sources) {
    for (const source of sources) {
      if(!/^\/(?:(?:project|customer|order|account|contract|client|supplier|member|employee)_?id|department)$/i.test(source.pointer))continue;
      const compare=sources.find(s=>s.tool_id!==source.tool_id && s.pointer===source.pointer);
      if(compare) return {op:"matches_field",source,compare,value:""};
    }
  }
  function amountPair(sources) {
    const amounts = sources.filter(s=>s.pointer==="/amount");
    const limits = sources.filter(s=>s.pointer==="/available");
    if(amounts.length===1 && limits.length===1 && amounts[0].tool_id!==limits[0].tool_id)
      return {op:"at_most_field",source:amounts[0],compare:limits[0],value:""};
  }
  function readFilter(w, validate) {
    const rules = all(".design-rule").map((el,i) => {
      const source = w.guide.sources[$("design-rule-source-" + i).value];
      const op = $("design-rule-op-" + i).value;
      if (comparesFields(op)) {
        const compare=w.guide.sources[$("design-compare-"+i)?.value];
        if(validate && (!source||!compare||compare.tool_id===source.tool_id)) throw Error(ui("请选择两个不同查询的字段。","Choose fields from different reads."));
        return {source,op,compare,value:""};
      }
      const value = $("design-rule-value-" + i)?.value.trim()||"";
      if (validate && (!source || !value)) throw Error(ui("请为每个条件选择字段并填写条件值。", "Choose a field and enter a value for each condition."));
      if (validate && ["less_than","greater_than"].includes(op) && !Number.isFinite(Number(value)))
        throw Error(ui("高于或低于需要填写数字。", "Enter a number for above or below."));
      return {source,op,value};
    });
    const otherwise = $("design-otherwise").value.trim();
    if (validate && !otherwise) throw Error(ui("请填写条件不满足时的提示。", "Enter the fallback message."));
    return { any:$("design-condition-join").value === "any", rules, otherwise };
  }
  function bindingQuestion(w) {
    const {fields, sources, operations} = w.guide;
    return `<b>${ui("哪些信息可以直接带入？", "Where should each field come from?")}</b>
      <small>${ui("选择上游查询的结果，或交给申请人填写。请核对字段含义和格式。", "Use an earlier result or ask the applicant. Check the meaning and format of each field.")}</small>
      ${fields.map((field,i) => {
        const target = pick(field.target);
        const allowed = sources.filter((s) => operations.indexOf(s.tool_id)<operations.indexOf(field.target));
        const chosen = w.answers.bindings?.[i] || field;
        return `<label>${esc(name(target) + " · " + runForm.label({name:field.field}))}
          ${select("design-binding-" + i, [[-1, ui("申请人填写", "Ask the applicant")],
            ...fieldOptions(allowed)], sourceIndex(allowed, chosen.source))}</label>`;
      }).join("")}`;
  }
  function reviewQuestion(w) {
    if ((w.joint || w.manager) && !state.me.team) {
      w.blocked = true;
      return `<b>${ui("需要团队工作区", "Team workspace required")}</b>
        <p>${ui("会签和直属上级需要真实的团队成员。请在团队工作区设置，或把原文改为本地逐级审批。", "Joint or manager reviews require a team workspace. Switch workspace or change the request to sequential local reviews.")}</p>`;
    }
    if (!w.stages.length) w.stages = [defaultStage()];
    while (w.stages.length < w.levels) {
      const level = w.stages.length + 1;
      w.stages.push({label:ui(`第 ${level} 级复核`,`Review ${level}`)});
    }
    if (w.manager && !w.stages.some((s) => s.reviewer === "@manager")) {
      const manager = {label:ui("直属上级审批","Manager review"),reviewer:"@manager"};
      if (!w.stages[0].reviewer && !w.stages[0].reviewers) w.stages[0] = manager;
      else w.stages.unshift(manager);
    }
    if (w.joint && !w.stages.some((s) => s.reviewers)) {
      const joint = {label:ui("多人会签","Joint review"),reviewers:[]};
      if (!w.stages.at(-1).reviewer) w.stages[w.stages.length-1] = joint;
      else w.stages.push(joint);
    }
    return `<b>${ui("提交给谁确认？", "Who should approve?")}</b>
      <small>${ui("写入需要人工确认。可以修改名称、增减级次，团队还能指定成员。", "Writes require approval. Name, add or remove stages. Teams can also assign members.")}</small>
      ${stageEditor(w)}`;
  }
  function dismissQuestion() {
    if (!session.question) return;
    session.question = undefined;
    if (session.preview) render(session.preview);
    else {
      $("design-result").replaceChildren();
      $("design-layout").classList.remove("has-preview");
    }
  }
  function showQuestion() {
    const w = session.question;
    w.blocked = false;
    const body = {operations:operationQuestion, review:reviewQuestion,
      conditions:filterQuestion, bindings:bindingQuestion}[w.kind](w);
    $("design-layout").classList.add("has-preview");
    $("design-result").innerHTML = `<div id="design-question">
      <div class="spread"><span>${I("spark")} ${ui("确认需求","Clarify request")}</span>
        ${btn(w.previous ? ui("上一步","Back") : ui("返回修改","Go back"),"rotate-ccw","design-back","blue")}</div>
      ${w.guide?.operations?.length ? `<small>${esc(w.guide.operations.map(pick).filter(Boolean).map(operation).join(" → "))}</small>` : ""}
      ${body}</div>`;
    stageAdvice();
    $("design-result").scrollIntoView({block:"start"});
  }
  function answer(w) {
    const answers = structuredClone(w.answers);
    if (w.kind === "operations") {
      if ($("advisor-detail")?.value.trim()) throw Error(ui("还有补充内容，请先点「补充并更新」。","Apply your additional requirements first."));
      const operations = readOperations();
      if (!operations.length || all(".design-read select").some((el) => !el.value))
        throw Error(ui("请选择每步操作，或移除多余的查询。", "Choose each operation or remove unused reads."));
      if (w.needs_write && !$("design-write")?.value)
        throw Error(ui("请选择审批后写入的系统。", "Choose a write destination."));
      if (new Set(operations).size !== operations.length)
        throw Error(ui("请勿重复选择同一操作。", "Choose each operation only once."));
      answers.operations = operations;
      delete answers.bindings;
      delete answers.all_requests;
    }
    if (w.kind === "review") {
      stageAdvice(true);
      w.stages = readStages();
      answers.review_confirmed = true;
    }
    if (w.kind === "conditions") {
      if (w.all && w.optional) { delete answers.filter; answers.all_requests=true; }
      else { answers.filter = readFilter(w,true); delete answers.all_requests; }
    }
    if (w.kind === "bindings") {
      answers.bindings = w.guide.fields.map((f,i) => ({
        ...f, source: w.guide.sources[$("design-binding-"+i).value] || null,
      }));
    }
    return answers;
  }
  function adjustQuestion(action) {
    const w = session.question;
    const [cmd, arg] = action.split(":");
    if (cmd==="design-match") {
      const match=(arg==="amount"?amountPair:commonId)(w.guide.sources), filter=readFilter(w,false);
      if(!match||filter.rules.length>=maxRules)return;
      if(filter.rules.length===1 && !filter.rules[0].source && !filter.rules[0].value)filter.rules.length=0;
      filter.rules.push(match); filter.any=false; w.answers.filter=filter;
    } else if (cmd === "design-back") {
      if (w.previous) session.question = w.previous;
      else dismissQuestion();
    } else if (cmd.endsWith("read")) {
      const reads = all(".design-read select").map((el) => el.value);
      if (cmd === "design-more-read") reads.push("");
      else reads.splice(Number(arg),1);
      w.answers.operations = [...reads, ...($("design-write")?.value ? [$("design-write").value] : [])];
    } else {
      const filter = readFilter(w,false);
      if (cmd === "design-more-rule") {
        if(filter.rules.length>=maxRules)return;
        filter.rules.push({op:"equals",value:""});
      }
      else filter.rules.splice(Number(arg),1);
      w.answers.filter = filter;
    }
    if (session.question) showQuestion();
    invalidate();
  }

  function timeline(plan) {
    const labels = {
      map: ui("填写运行参数", "Supply inputs"),
      template: ui("准备输入", "Prepare input"),
      json: ui("整理字段", "Prepare fields"),
      approval: ui("人工审批", "Human approval"),
      generate: ui("生成回答", "Generate answer"),
      retrieve: ui("检索知识库", "Knowledge search"),
      branch: ui("条件分支", "Condition"),
    };
    const ops = { equals: "=", contains: ui("包含","contains"), less_than: "<", greater_than: ">", matches_field: "=", at_most_field:"≤" };
    let shownFilter = false;
    const list = plan.flow.graph.nodes,
      lookup = new Map(list.map((n) => [n.id, n]));
    const simple = runForm.supported(plan, plan.flow);
    const records = [];
    let active = lookup.get(plan.flow.graph.start),
      previous = "";
    const formatField = (f) => f.name + " ← " + f.value;
    while (active) {
      const n = active,
        tool = n.tool_id && pick(n.tool_id);
      active = lookup.get(n.next);
      const details = [],
        heading = tool ? esc(operation(tool)) : labels[n.kind] || ui("连接不可用", "Missing connection");
      let note = "";
      if (tool) {
        note = esc(input(tool)) + " ← " + esc(previous || ui("运行输入", "Run input"));
        if (simple) {
          const fields = plan.input_fields.filter((f) => f.tool_id === tool.id).map(runForm.label);
          note = fields.length ? ui("填写 ", "Enter ") + esc(fields.join(" · ")) :
            ui("使用上一步的结果", "Uses the previous result");
          if (writesData(n)) note = ui("审批通过后执行", "Runs after approval") + " · " + note;
        }
        details.push(
          tool.method +
            " " +
            (demo(tool) ? ui("本地模拟", "Local simulation") : toolTarget(tool)),
        );
        if (tool.mcp_tool) details.push("MCP · " + tool.mcp_tool);
        if (tool.result_pointer) details.push("→ " + tool.result_pointer);
        previous = ui("接口响应", "response");
        if (active?.kind === "map") {
          const mapped = active.fields.map((m) => m.pointer + " → " + m.name);
          details.push(...mapped);
          if (!simple) note += `<span class="design-vars">${mapped.map(esc).join(" · ")}</span>`;
          active = lookup.get(active.next);
        }
      } else if (n.kind === "map") {
        note = esc(plan.input_fields.map(runForm.label).join(" · "));
        details.push(...n.fields.map((m) => m.pointer + " → " + m.name));
      } else if (n.kind === "template" && active?.kind === "branch") {
        const branch = active,
          other = lookup.get(branch.otherwise);
        const filter = plan.answers?.filter;
        if (filter && (!branch.otherwise.startsWith("exit") || other.text === filter.otherwise)) {
          if (!shownFilter) records.push(row("branch", esc(conditionText(filter)),
            ui("否则结束并提示　","Otherwise stop and show ") + esc(filter.otherwise), []));
          shownFilter = true;
          active = lookup.get(branch.next);
          previous = n.text;
          continue;
        }
        const field = n.text.replace(/^\{\{vars\.(\w+)\}\}$/, "$1");
        const condition = field.endsWith("_found")
          ? ui("已找到记录", "Record found")
          : field.endsWith("_available")
            ? ui("可用库存", "Available stock")
            : field;
        note = esc(condition + " " + ops[branch.op] + " " + branch.value);
        details.push(n.text + " " + ops[branch.op] + " " + branch.value);
        details.push(
          ui("否则 → ", "Otherwise → ") +
            (other.text || other.fields.map(formatField).join("\n")),
        );
        records.push(
          row(
            "branch",
            labels.branch + "　" + note,
            ui("否则 → ", "Otherwise → ") +
              esc(other.text || other.fields.map((f) => f.name).join(", ")),
            details,
          ),
        );
        active = lookup.get(branch.next);
        previous = n.text;
        continue;
      } else if (n.kind === "template") {
        previous = n.text;
        if (active?.kind === "tool") {
          if (n.text.startsWith("{{vars.input_")) previous = ui("运行输入", "Run input");
          continue;
        }
        if (
          active?.kind === "approval" &&
          lookup.get(active.next)?.kind === "tool"
        ) {
          previous = ui("已审批的内容", "Approved request");
          details.push(n.text);
          note = ui("输入及映射字段", "Input and mapped fields");
          records.push(row(n.kind, heading, note, details));
          continue;
        }
        note = esc(n.text);
      } else if (n.kind === "json") {
        const target = active?.kind === "approval" ? lookup.get(active.next) : active;
        const fields = simple && target?.kind === "tool"
          ? n.fields.filter((f) => !f.value.startsWith("{{vars.input_")) : n.fields;
        note = esc(fields.map(runForm.label).join(" · "));
        if (simple && target?.kind === "tool") {
          if (fields.length) note = ui("自动带入 ", "Carry over ") + note;
          else note = ui("只传入本步需要的字段", "Send only the required inputs");
        }
        details.push(...n.fields.map(formatField));
        previous = "JSON";
      } else if (n.kind === "approval") {
        note = esc(n.prompt);
      } else if (n.kind === "generate") {
        note = esc(plan.flow.prompt);
      } else if (n.kind === "retrieve") {
        note = ui("全部文档", "All documents") + " · Top " + plan.flow.top_k;
      }
      const title = simple && n.kind === "json" && n.next === "output"
        ? ui("返回执行结果", "Return the result") : heading;
      const method = simple && tool ? writesData(n) ? ui("写入", "Write") : ui("查询", "Read") : tool?.method;
      records.push(row(n.kind, title, note, details, method));
    }
    function row(kind, title, note, lines, method) {
      const icon = {
        map: "list-tree",
        tool: "wrench",
        approval: "flag",
        branch: "workflow",
        template: "braces",
        json: "braces",
        retrieve: "book-open",
        generate: "spark",
      }[kind];
      const content = `<strong>${method ? `<span class="design-method">${esc(method)}</span> ` : ""}${title}</strong><small>${note}</small>`;
      return `<li class="ds-${kind}"><span>${I(icon)}</span>${lines.length ? `<details><summary>${content}</summary><pre>${esc(lines.join("\n"))}</pre></details>` : `<div>${content}</div>`}</li>`;
    }
    return `<ol class="design-steps">${records.join("")}</ol>`;
  }
  function render(plan) {
    session.preview = plan;
    conversation();
    const form = runForm.supported(plan, plan.flow);
    $("design-layout").classList.add("has-preview");
    const count = plan.flow.graph.nodes.length;
    const source =
      plan.source === "ai"
        ? `AI${plan.tokens ? " · " + plan.tokens + " tokens" : ""}`
        : ui("本地规则", "Local rules");
    $("design-result").innerHTML =
      `<div class="spread"><b>${ui("流程预览", "Preview")} · ${count} ${ui("个节点", "nodes")}</b><small>${source}</small></div>
    <p id="design-stale" class="design-warn" hidden>${ui("这是上次预览。更新后才能保存。", "Last preview. Apply changes before saving.")}</p>
    ${plan.warnings.map((w) => `<p class="design-warn">${esc(w)}</p>`).join("")}
    ${(plan.read_groups||[]).map(group=>'<p class="advisor-parallel">'+ui("可同时查询 · ","Concurrent lookups · ")+esc(group.map(id=>{const node=plan.flow.graph.nodes.find(n=>n.id===id);return pick(node?.tool_id)?.name||id;}).join(" + "))+'</p>').join("")}
    ${rehearsal(plan)}
    <div id="design-tune" class="design-examples">
      ${plan.guide?.can_filter ? btn(ui("办理条件", "Conditions"), "workflow", "design-tune:conditions", "blue") : ""}
      ${plan.guide?.fields?.length ? btn(ui("字段来源", "Field sources"), "list-tree", "design-tune:bindings", "blue") : ""}
      ${plan.guide?.operations?.length ? btn(ui("调整操作", "Operations"), "plug", "design-tune:operations", "blue") : ""}
    </div>
    ${review(plan) ? stageEditor(review(plan)) : ""}
    <div id="design-route">${timeline(plan)}</div>
    <div class="design-values"><label>${ui("工作流名称", "Workflow name")}<input id="design-name" maxlength="64" value="${esc(session.name ?? plan.flow.name)}"></label>
    ${form ? `<small>${ui("保存后填写", "Fill in after saving")}<br>${esc(plan.input_fields.map(runForm.label).join(" · "))}</small>`
      : `<label>${ui("试运行输入", "Test input")}<textarea id="design-sample" rows="1" maxlength="4000" placeholder="${ui("可稍后填写", "Optional")}">${esc(session.sample ?? plan.sample)}</textarea></label>`}</div>`;
    stageAdvice();
    q('[data-do="design-save"]').textContent = session.example === "starter"
      ? ui("保存草稿并开始对话", "Save draft & start editing")
      : form ? ui("保存并填写参数", "Save & fill in") : ui("保存草稿并打开画布", "Save draft & edit");
    $("design-result").scrollIntoView({ block: "start" });
  }
  function preview(requirement, ids, mode, pointers, signal, previous, stages, answers) {
    return api(
      "/designer/preview",
      "POST",
      {
        requirement,
        previous_requirement: previous,
        stages,
        guided: !!answers,
        answers,
        mode,
        language: fmLang,
        expected_provider: mode === "ai" ? state.provider : undefined,
        tool_ids: ids,
        pointers,
      },
      signal,
    );
  }

  async function design() {
    const s = session,
      starter = s.example === "starter",
      layout = $("design-layout"),
      settings = options(),
      {ids, pointers, mode} = settings;
    const message = $("design-request").value.trim();
    const previous = s.preview?.effective_requirement;
    const requirement = message || (!s.replacing && previous);
    // A pasted, revised copy of the original request is not a second action.
    const full = s.replacing || message === previous ||
      (previous?.length >= 20 && message.startsWith(previous.slice(0, 16)));
    if (!requirement) {
      $("design-request").focus();
      throw Error(ui("请先描述业务需求。", "Describe your task first."));
    }
    stageAdvice(true);
    const w = s.question;
    const changedTools = ids.join() !== current()?.options.ids.join() ||
      JSON.stringify(pointers) !== JSON.stringify(current()?.options.pointers);
    if (!w && (full || changedTools) && (s.preview?.answers.filter || s.preview?.answers.bindings) &&
      !fmConfirm(ui("替换原文或变更接口后，将按新需求重新核对字段和条件。继续吗？",
        "Replacing the request or tool selection resets field and condition choices. Continue?"))) return;
    const answers = w ? answer(w) : !full && !changedTools && s.preview?.answers
      ? structuredClone(s.preview.answers) : {};
    if (message && !w) delete answers.review_confirmed;
    if (message && !w && answers.filter && /门槛|条件|阈值|低于|高于|等于|包含|大于|小于|threshold|limit|condition|above|below/i.test(message)) {
      // A free-form change must not silently leave earlier comparisons in place.
      s.question = {kind:"conditions", guide:s.preview.guide, answers,
        stages:structuredClone(review(s.preview)?.stages || [])};
      showQuestion();
      invalidate();
      return;
    }
    // Keep the last valid preview available if regenerating fails.
    s.controller = new AbortController();
    layout.inert = true;
    q('[data-do="design-save"]').disabled = true;
    const go = q('[data-do="design-preview"]');
    go.disabled = true;
    go.textContent = ui("生成中…", "Designing…");
    $("design-status").textContent = ui(
      "正在匹配接口、检查字段与审批路径…",
      "Checking tools, fields and approval paths…",
    );
    try {
      const result = await preview(
        requirement,
        ids,
        mode,
        pointers,
        s.controller.signal,
        message && !full ? previous : undefined,
        w?.stages || review(s.preview)?.stages,
        answers,
      );
      if (session === s && $("dialog").open && layout.isConnected) {
        if (result.clarification) {
          if (w) w.answers = structuredClone(answers);
          const {guide, stages, clarification} = result;
          if (guide?.operations.length) answers.operations = guide.operations;
          if (stages?.length && clarification.kind !== "review") answers.review_confirmed = true;
          s.question = {...clarification, guide, stages, answers, previous:w};
          showQuestion();
          return;
        }
        result.answers = answers;
        s.question = undefined;
        if (starter) result.sample = orderPractice.orders.normal.id;
        s.turns.push({ plan: result, message: message || (w ? ui("确认办理规则", "Confirmed rules") : ui("重新生成", "Regenerate")), options: settings });
        if (s.turns.length > 12) s.turns.shift();
        s.redo = [];
        s.replacing = false;
        $("design-request").value = "";
        $("design-tools").open = false;
        render(result);
      }
    } catch (error) {
      if (session === s && layout.isConnected && $("dialog").open) {
        if (/接口|工具|credentials|tool|connect an API/i.test(error.message)) {
          $("design-tools").open = true;
          $("design-help").textContent = ui("检查下方已选操作，或点「连接与授权」补充系统。回来可继续这段对话。", "Check selected operations or manage connections, then resume this conversation.");
        }
        if (
          $("design-mode").value === "ai" &&
          /Failed to fetch|模型|model|连接|请求失败/i.test(error.message)
        )
          throw Error(
            error.message +
              " " +
              ui(
                "请检查模型服务，或切换到本地规则。",
                "Check your model service or switch to Local rules.",
              ),
          );
        throw error;
      }
    } finally {
      s.controller = null;
      if (session === s && layout.isConnected) {
        layout.inert = false;
        go.disabled = false;
        invalidate();
      }
    }
  }
  function setSaving(saving) {
    session.saving = saving;
    $("design-layout").inert = saving;
    for (const button of all(
      "#dialog .panelhead button, #dialog .panelfoot button",
    ))
      button.disabled = saving;
    if (saving)
      $("design-status").textContent = ui("正在保存草稿…", "Saving draft…");
    else showStatus();
  }
  async function save() {
    const { preview, example } = session;
    if (!preview || session.saving || session.controller) return;
    if (pendingChanges()) throw Error(ui("请先更新预览。", "Update the preview first."));
    stageAdvice(true);
    const flow = structuredClone(preview.flow),
      sample = $("design-sample")?.value.trim() || "";
    flow.name = $("design-name").value.trim();
    if (!flow.name)
      throw Error(ui("请填写工作流名称。", "Enter a workflow name."));
    if (!canReplaceInput(sample)) return;
    setSaving(true);
    let saved;
    try {
      saved = await api("/flows", "POST", { flow });
    } catch (error) {
      setSaving(false);
      throw error;
    }
    const sampleEdited = session.sample !== undefined;
    session = null;
    $("dialog").close();
    setTestInput(sample, sampleEdited);
    mode = "graph";
    await refresh(saved.id);
    await navigate(1);
    focusStart();
    if (example === "starter") {
      await workflowEdits.action("edit-flow", preview.source);
      return;
    }
    if (innerWidth <= 880) showSide("chat");
    if (runForm.available()) {
      await runForm.open();
      return;
    }
    notify(
      ui(
        "草稿已保存。检查节点后，发送输入即可试运行。",
        "Draft saved. Review the nodes, then send the test input.",
      ),
    );
  }
  async function handle(action) {
    if (action === "close" && session) {
      close();
      return true;
    }
    if (action !== "designer" && !action.startsWith("design-")) return false;
    if (
      [
        "design-practice",
        "design-starter",
        "design-search",
        "design-linked",
      ].includes(action) &&
      hasCustomInput() &&
      !fmConfirm(
        ui(
          "使用示例将替换当前输入和预览，继续吗？",
          "Replace your input and preview with this example?",
        ),
      )
    )
      return true;
    q("#dialog .dialogError")?.remove();
    if (action === "design-advise" || action === "design-refine") { await consult(action==="design-refine"); return true; }
    if (action === "design-all" && session.question?.optional) {
      const question=session.question;
      question.all=true;
      try { await design(); } finally { question.all=false; }
      return true;
    }
    if (action === "design-try") { await tryValues(); return true; }
    if (action === "design-guide") {
      $("design-mode").value = "local";
      const request = $("design-request");
      if (!request.value.trim()) request.value = ui("按我选择的业务步骤办理。", "Follow the business steps I choose.");
      session.example = undefined;
      session.question = {kind:"operations", answers:{}};
      showQuestion();
      invalidate();
    }
    if (action.startsWith("design-tune:")) {
      if (pendingChanges()) throw Error(ui("请先更新预览或放弃修改。", "Apply or discard the pending changes first."));
      stageAdvice(true);
      const {preview} = session;
      const answers = structuredClone(preview.answers);
      answers.operations = preview.guide.operations;
      session.question = { kind:action.split(":")[1], guide:preview.guide, answers,
        stages:structuredClone(review(preview)?.stages || []) };
      showQuestion();
      invalidate();
    }
    if (/^design-(back|match|more-rule|more-read|drop-rule:|drop-read:)/.test(action)) adjustQuestion(action);
    if (action === "designer") {
      await open();
      showStatus();
    }
    if (action === "design-practice" || action === "design-starter") {
      const s = session;
      const starter = action === "design-starter";
      const layout = $("design-layout");
      layout.inert = true;
      let selection;
      try {
        selection = await orderPractice.prepare({ starter, withCatalog: true });
        if (session !== s) return true;
      } finally {
        layout.inert = false;
      }
      tools = selection.catalog;
      setExample(starter ? "starter" : "practice", selection.items);
      if (starter) {
        $("design-help").textContent = ui(
          "默认用本地规则，可切换到 AI。保存后继续对话，添加库存查询和低库存审批。",
          "Starts with local rules. You can switch to AI. Save to add a stock check and approval in conversation.",
        );
        await design();
      }
    }
    if (action === "design-search") setExample("search", []);
    if (action === "design-linked") {
      const chosen = selected().map(pick);
      const read = chosen.find((t) => t.method === "GET");
      const write = chosen.find((t) => t.method !== "GET");
      if (!read || !write) return true;
      $("design-request").value = ui(
        `先用「${read.name}」查询记录，沿用匹配的字段，补充必填信息，人工审批通过后用「${write.name}」创建或更新记录并返回执行结果。`,
        `Use “${read.name}” to look up the record, reuse matching fields and collect missing inputs. After human approval, write to “${write.name}” and return the result.`);
      invalidate({target:$("design-request")});
      $("design-request").focus();
    }
    if (action === "design-connect") {
      paused = {
        request: $("design-request").value, settings: options(), session,
      };
      Object.freeze(paused.settings.ids);
      session = null;
      $("dialog").close();
      await navigate(6);
    }
    if (["design-undo", "design-redo", "design-cancel"].includes(action)) {
      if (action !== "design-cancel" && pendingChanges() &&
        !fmConfirm(ui("放弃未应用的改动并切换预览？", "Discard unapplied changes and switch previews?"))) return true;
      goBack(action);
    }
    if (["design-replace", "design-review-example", "design-limit"].includes(action)) {
      const el = $("design-request");
      if (el.value.trim() && !fmConfirm(ui("替换这条未发送的消息？", "Replace the unsent message?"))) return true;
      dismissQuestion();
      session.replacing = action === "design-replace";
      el.value = session.replacing ? session.preview.effective_requirement :
        action === "design-limit" ? ui("把门槛改为 10", "Change the threshold to 10") : reviewHint();
      invalidate();
      el.focus();
      if (action === "design-limit") el.setSelectionRange(el.value.length - 2, el.value.length);
    }
    if (/^design-(add|up:|remove:)/.test(action)) changeStage(action);
    if (action === "design-preview") await design();
    if (action === "design-save") await save();
    return true;
  }
  return Object.assign(handle, {
    close,
    connecting: () => Boolean(paused),
    connectionScope: () => paused?.settings.ids ?? null,
    openWithTools: (ids) => open(ids),
    hasUnsavedChanges,
    practicePlan: (ids) => preview(examples().practice, ids, "local"),
  });
})();
