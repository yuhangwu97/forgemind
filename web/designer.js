"use strict";
// Kept separate from the open workflow. Only Save creates a new entry.
const designerAction = (() => {
  let session, paused;
  const demo = orderPractice.isDemo;
  const live = (t) => !demo(t) && !dshTool(t)?.scenario;
  const ready = (t) => !t.requires_token || t.has_token;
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
      `<p>${ui("仅勾选这次允许使用的操作，最多选一个写入目标。", "Select only allowed operations and at most one write target.")}</p>` +
      tools
        .map(
          (
            t,
          ) => `<div class="design-tool"><label><input type="checkbox" name="candidate" value="${t.id}" ${ids.includes(t.id) && ready(t) ? "checked" : ""} ${ready(t) ? "" : "disabled"}>
    <span class="design-method">${esc(t.method)}</span><span>${esc(name(t))}<small>${demo(t) ? ui("本地练习", "Practice") : esc(toolTarget(t))} · ${esc(input(t))}</small>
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
      ? choices.map(name).join(" · ") : ui("未选择接口，可使用知识库或添加业务系统。", "Select tools, connect a system or search your knowledge base.");
    $("design-explain").textContent = local
      ? ui(
          "按工具名称和字段匹配，生成时不访问模型。",
          "Matches names and fields without contacting a model.",
        )
      : ui(
          "需求、所选工具的名称、说明、方法和字段将发送至 ",
          "The request and selected tool names, descriptions, methods and fields go to ",
        ) +
        state.provider.base +
        ui(
          "。请勿填写密钥或客户隐私。",
          ". Omit credentials and private data.",
        );
  }
  function invalidate(event) {
    if (event && event.target.id !== "design-mode" && session.example) {
      session.example = undefined;
      $("design-help").textContent = "";
    }
    session.preview = null;
    $("design-result").replaceChildren();
    $("design-layout").classList.remove("has-preview");
    q('[data-do="design-save"]').hidden = true;
    q('[data-do="design-preview"]').className = "primary";
    q('[data-do="design-preview"]').innerHTML =
      I("spark") + ui("生成预览", "Generate preview");
    updateScope();
  }
  function hasCustomInput() {
    const request = $("design-request")?.value.trim();
    return (
      (request && request !== examples()[session.example]) ||
      session.name !== undefined ||
      session.sample !== undefined ||
      all("#design-list input[type=text]").some((e) => e.value.trim())
    );
  }
  function hasUnsavedChanges() {
    return Boolean(paused?.request ||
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
  async function open() {
    if (dirty)
      throw Error(ui("请先保存当前编辑内容。", "Save current changes first."));
    tools = await api("/tools");
    const defaults = defaultTools();
    // Never silently grant a draft access to other newly registered tools.
    const singleWrite = defaults.filter((op) => op.method !== "GET").length === 1;
    const ids = paused ? paused.ids : defaults.filter((t) =>
      t.method === "GET" || singleWrite).map((t) => t.id);
    const admin = state.me.role === "admin";
    const practice = admin || orderPractice.select(tools);
    const starter = practice || orderPractice.select(tools, true);
    showDialog(
      I("spark", "blue") + " " + ui("AI 生成工作流", "AI workflow designer"),
      `
      <div id="design-layout" translate="no">
      <section id="design-form">
        <label for="design-request">${ui("你想自动完成什么？", "What should this workflow do?")}</label>
        <textarea id="design-request" rows="3" maxlength="1000" placeholder="${esc(ui("例如，按客户编号查询客户资料，补充跟进事项，审批通过后创建工单并返回单号。", "Find a customer by ID, add a follow-up note, and create a ticket after approval."))}"></textarea>
        <div class="design-examples">
          <span id="design-linked">${btn(ui("用所选接口起草", "Draft from selected tools"), "plug", "design-linked", "blue")}</span>
          ${starter ? btn(ui("试用对话修改", "Try AI editing"), "spark", "design-starter", "blue") : ""}
          ${practice ? btn(ui("试用订单流程", "Try order flow"), "play", "design-practice", "blue") : ""}
          ${btn(ui("知识库问答", "Knowledge base"), "book-open", "design-search", "blue")}
        </div>
        <small id="design-help">${admin && !tools.some(demo) && !defaults.length ? ui("试用订单会添加 3 个本地模拟工具。", "The order example adds three simulated tools.") : ""}</small>
        <div class="spread design-connect"><b>${ui("业务系统", "Business systems")}</b>
        ${btn(ui("连接与授权", "Manage connections"), "plug", "design-connect", "blue")}</div>
        <small id="design-selection"></small>
        <details id="design-tools" ${paused || tools.length > ids.length && defaults.length ? "open" : ""}><summary>${ui("选择接口", "Select tools")} <span id="design-count"></span></summary><div id="design-list">${toolRows(ids)}</div></details>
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
    session = {};
    if (paused) {
      $("design-request").value = paused.request;
      $("design-mode").value = paused.mode;
      session.name = paused.name;
      session.sample = paused.sample;
      for (const [id, value] of paused.paths) {
        if ($(id)) $(id).value = value;
      }
      paused = null;
    }
    invalidate();
    $("design-form").addEventListener("input", invalidate);
    $("design-form").addEventListener("change", invalidate);
    // Keep user overrides through invalidation and retries, never in storage.
    $("design-result").addEventListener("input", ({ target }) => {
      const { flow, sample } = session.preview;
      if (target.id === "design-name")
        session.name = target.value === flow.name ? undefined : target.value;
      if (target.id === "design-sample")
        session.sample = target.value === sample ? undefined : target.value;
    });
    $("design-request").focus();
  }
  function showStatus() {
    $("design-status").textContent = ui(
      "生成不执行接口，保存不发布。",
      "Preview only. Saving won't publish or run.",
    );
  }
  function setExample(kind, items) {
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
    const ops = { equals: "=", less_than: "<", greater_than: ">" };
    const list = plan.flow.graph.nodes,
      lookup = new Map(list.map((n) => [n.id, n]));
    const records = [];
    let active = lookup.get(plan.flow.graph.start),
      previous = "";
    const formatField = (f) => f.name + " ← " + f.value;
    while (active) {
      const n = active,
        tool = n.tool_id && pick(n.tool_id);
      active = lookup.get(n.next);
      const details = [],
        heading = tool ? esc(name(tool)) : labels[n.kind];
      let note = "";
      if (tool) {
        note = esc(input(tool)) + " ← " + esc(previous || ui("运行输入", "Run input"));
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
          note += `<span class="design-vars">${mapped.map(esc).join(" · ")}</span>`;
          active = lookup.get(active.next);
        }
      } else if (n.kind === "map") {
        note = esc(plan.input_fields.map(runForm.label).join(" · "));
        details.push(...n.fields.map((m) => m.pointer + " → " + m.name));
      } else if (n.kind === "template" && active?.kind === "branch") {
        const branch = active,
          other = lookup.get(branch.otherwise);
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
        note = esc(n.fields.map((f) => f.name).join(", "));
        details.push(...n.fields.map(formatField));
        previous = "JSON";
      } else if (n.kind === "approval") {
        note = esc(n.prompt);
      } else if (n.kind === "generate") {
        note = esc(plan.flow.prompt);
      } else if (n.kind === "retrieve") {
        note = ui("全部文档", "All documents") + " · Top " + plan.flow.top_k;
      }
      records.push(row(n.kind, heading, note, details, tool?.method));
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
    const form = runForm.supported(plan, plan.flow);
    $("design-layout").classList.add("has-preview");
    const count = plan.flow.graph.nodes.length;
    const source =
      plan.source === "ai"
        ? `AI${plan.tokens ? " · " + plan.tokens + " tokens" : ""}`
        : ui("本地规则", "Local rules");
    $("design-result").innerHTML =
      `<div class="spread"><b>${ui("流程预览", "Preview")} · ${count} ${ui("个节点", "nodes")}</b><small>${source}</small></div>
    ${plan.warnings.map((w) => `<p class="design-warn">${esc(w)}</p>`).join("")}
    ${timeline(plan)}
    <div class="design-values"><label>${ui("工作流名称", "Workflow name")}<input id="design-name" maxlength="64" value="${esc(session.name ?? plan.flow.name)}"></label>
    ${form ? `<small>${ui("保存后填写", "Fill in after saving")}<br>${esc(plan.input_fields.map(runForm.label).join(" · "))}</small>`
      : `<label>${ui("试运行输入", "Test input")}<textarea id="design-sample" rows="1" maxlength="4000" placeholder="${ui("可稍后填写", "Optional")}">${esc(session.sample ?? plan.sample)}</textarea></label>`}</div>`;
    q('[data-do="design-save"]').hidden = false;
    $("design-result").scrollIntoView({ block: "nearest" });
  }
  function preview(requirement, ids, mode, pointers, signal) {
    return api(
      "/designer/preview",
      "POST",
      {
        requirement,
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
      ids = selected();
    const requirement = $("design-request").value.trim();
    if (ids.map(pick).filter((t) => t.method !== "GET").length > 1) {
      $("design-tools").open = true;
      throw Error(ui("请选择一个写入目标，避免把数据提交到错误的系统。", "Select one write destination."));
    }
    if (!requirement) {
      $("design-request").focus();
      throw Error(ui("请先描述业务需求。", "Describe your task first."));
    }
    const pointers = {};
    for (const id of ids) {
      const path = $("design-path-" + id)?.value.trim();
      if (path) pointers[id] = path;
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
        $("design-mode").value,
        pointers,
        s.controller.signal,
      );
      if (session === s && $("dialog").open && layout.isConnected) {
        if (starter) result.sample = orderPractice.orders.normal.id;
        render(result);
        q('[data-do="design-save"]').textContent = starter
          ? ui("保存草稿并开始对话", "Save draft & start editing")
          : runForm.supported(result, result.flow) ? ui("保存并填写参数", "Save & fill in") : ui("保存草稿并打开画布", "Save draft & edit");
      }
    } catch (error) {
      if (session === s && layout.isConnected && $("dialog").open) {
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
        q('[data-do="design-save"]').disabled = false;
        go.disabled = false;
        if (s.preview) {
          go.className = "border";
          go.textContent = ui("重新生成", "Regenerate");
        } else invalidate();
        showStatus();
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
        request: $("design-request").value, mode: $("design-mode").value,
        name: session.name, sample: session.sample, ids: selected(),
        paths: all("#design-list input[type=text]").map((el) => [el.id, el.value]),
      };
      session = null;
      $("dialog").close();
      await navigate(6);
    }
    if (action === "design-preview") await design();
    if (action === "design-save") await save();
    return true;
  }
  return Object.assign(handle, {
    close,
    connecting: () => Boolean(paused),
    hasUnsavedChanges,
    practicePlan: (ids) => preview(examples().practice, ids, "local"),
  });
})();
