"use strict";
// Only the server-signed proposal for the current turn can be confirmed.
// Closing the dialog discards the conversation. Rewind never calls the model.
const workflowEdits = (() => {
  let session;
  const latest = () => session.turns.at(-1)?.result;
  const label = (op) =>
    ({
      add_node: ui("新增节点", "Add node"),
      delete_node: ui("删除节点", "Delete node"),
      rewire: ui("重新连线", "Reconnect"),
      mapping: ui("变量映射", "Variable mapping"),
      condition: ui("条件分支", "Condition"),
      threshold: ui("数值阈值", "Threshold"),
      compare: ui("比较方式", "Comparison"),
      notify: ui("审批通过后通知", "Notify on approval"),
      review: ui("审批说明", "Review instructions"),
      rename: ui("工作流名称", "Workflow name"),
      top_k: ui("检索条数", "Retrieval count"),
      temperature: ui("生成温度", "Temperature"),
    })[op];
  // Equivalent routes used by the server when a linear workflow receives
  // its first structural edit. Never mutate the saved workflow in place.
  function routes(flow) {
    if (flow.graph) return flow.graph;
    if (flow.steps.includes("plan")) return null;
    if (flow.steps.length === 1 && flow.steps[0] === "retrieve")
      return {
        start: "n1",
        nodes: [
          { id: "n1", kind: "retrieve", next: "n2" },
          {
            id: "n2",
            kind: "branch",
            op: "has_hits",
            next: "n3",
            otherwise: "n4",
          },
          { id: "n3", kind: "template", text: "{{context}}", next: "output" },
          {
            id: "n4",
            kind: "template",
            text: ui("未命中提示", "No matches message"),
            next: "output",
          },
        ],
      };
    return {
      start: "n1",
      nodes: flow.steps.map((kind, i) => ({
        id: "n" + (i + 1),
        kind,
        next: flow.steps[i + 1] ? "n" + (i + 2) : "output",
      })),
    };
  }
  const targets = (n) =>
    n.kind === "branch"
      ? `${ui("是", "Yes")} → ${n.next}\n${ui("否", "No")} → ${n.otherwise}`
      : "→ " + n.next;
  const kindName = (n) => fmText(nodes[n.kind][0]);
  const fieldsText = (fields) =>
    fields
      .map(
        (f) =>
          (f.pointer === "" ? "/" : (f.pointer ?? f.value)) + " → " + f.name,
      )
      .join("\n");
  const conditionText = (n) =>
    [
      {
        less_than: "<",
        greater_than: ">",
        contains: ui("包含", "Contains"),
        equals: "=",
        matches_field: ui("与查询字段一致", "Matches lookup field"),
        at_most_field: ui("金额不超过查询额度", "Amount ≤ lookup limit"),
        has_hits: ui("检索有结果", "Has matches"),
        not_empty: ui("非空", "Not empty"),
      }[n.op],
      n.value,
    ]
      .filter(Boolean)
      .join(" ");
  function detail(n) {
    if (n.kind === "branch") return conditionText(n);
    if (n.kind === "approval")
      return [n.prompt, fmBotName(n.notify)].filter(Boolean).join(" · ");
    if (n.tool_id)
      return (
        n.method +
        " · " +
        (registeredTool(n.tool_id)?.name || ui("工具缺失", "Missing tool"))
      );
    if (n.tool_ids)
      return n.tool_ids
        .map((id) => registeredTool(id)?.name || ui("工具缺失", "Missing tool"))
        .join(" · ");
    if (n.fields) return fieldsText(n.fields);
    return n.text || "";
  }
  function display(op, value) {
    if (op === "mapping") return fieldsText(value);
    if (op === "condition") return conditionText(value);
    if (op === "notify") return fmBotName(value) || ui("不通知", "Off");
    if (op === "compare")
      return value === "less_than"
        ? ui("小于", "Less than")
        : ui("大于", "Greater than");
    return String(value);
  }
  function title(item) {
    if (item.op === "rewire") {
      if (item.field === "otherwise") return ui("否分支", "No branch");
      if (
        routes(latest()?.flow || session.base)?.nodes.some(
          (n) => n.id === item.node_id && n.kind === "branch",
        )
      )
        return ui("是分支", "Yes branch");
    }
    if (
      item.op === "threshold" &&
      /available|stock|inventory/i.test(item.field)
    )
      return ui("库存阈值", "Stock threshold");
    return label(item.op);
  }
  const hasChanges = () => Boolean(latest()?.changes.length);
  function describe(flow) {
    const nodes = flow.graph?.nodes || [];
    const conditions = nodes.filter(
      (n) =>
        n.kind === "branch" && ["less_than", "greater_than"].includes(n.op),
    );
    const gate = nodes.find((n) => n.kind === "approval");
    const examples = [],
      settings = [];
    for (const n of conditions) {
      const pre = nodes.find((v) => v.next === n.id && v.kind === "template");
      const field = pre?.text.match(/^\s*\{\{vars\.(\w+)\}\}\s*$/)?.[1] || "";
      const item = { node_id: n.id, field, op: "threshold" };
      settings.push({ ...item, before: n.value });
      const num = Number(n.value) === 10 ? 15 : 10;
      const subject =
        conditions.length === 1 ? title(item) : n.id + " " + label("threshold");
      examples.push(
        ui(
          `把${subject}改成 ${num}`,
          `Change the ${subject[0].toLowerCase() + subject.slice(1)} to ${num}.`,
        ),
      );
    }
    if (gate) {
      settings.push(
        { node_id: gate.id, op: "notify", before: gate.notify },
        { node_id: gate.id, op: "review", before: gate.prompt },
      );
      examples.push(
        gate.notify
          ? ui("关闭审批通知", "Turn off approval notifications.")
          : ui("审批通过后通知飞书", "Notify Feishu after approval."),
      );
    }
    if (flowUses(flow, "retrieve")) {
      settings.push({ op: "top_k", before: flow.top_k });
      const k = flow.top_k === 5 ? 3 : 5;
      examples.push(ui(`把检索数量改成 ${k}`, `Set Top K to ${k}.`));
    }
    if (flowUses(flow, "generate")) {
      settings.push({ op: "temperature", before: flow.temperature });
      const temp = flow.temperature === 0.3 ? 0.5 : 0.3;
      examples.push(
        ui(`把生成温度改为 ${temp}`, `Set temperature to ${temp}.`),
      );
    }
    settings.push({ op: "rename", before: flow.name });
    if (gate)
      examples.push(
        ui(
          "把审批说明改成“请核对并确认本次操作”",
          'Change the approval prompt to "Please verify the request"',
        ),
      );
    examples.push(
      ui(
        "把工作流改名为“售后助手”",
        'Rename the workflow to "Support assistant"',
      ),
    );
    return { examples, settings, gate, conditions };
  }

  // Shortcuts only compose text. They cannot request or save a change.
  const templateAfter = (id) =>
    ui(
      `在 ${id} 后添加模板“结果：{{text}}”`,
      `Add template "Result: {{text}}" after ${id}`,
    );
  const deleteNode = (id) => ui(`删除节点 ${id}`, `Delete node ${id}`);
  const swap = (id) => ui(`交换 ${id} 的是和否分支`, `Swap branches of ${id}`);
  const approvalBefore = (id) =>
    ui(`在 ${id} 前增加人工审批`, `Add an approval before ${id}`);
  const toolAfter = (id, t) =>
    ui(`在 ${id} 后添加工具“${t.name}”`, `Add tool "${t.name}" after ${id}`);
  const hasStock = (n) =>
    n.fields?.some((f) => /stock|available|inventory/i.test(f.name)) ||
    registeredTool(n.tool_id)?.output_fields?.some((f) =>
      /stock|available|inventory/i.test(f),
    );
  const reviewStock = (id) =>
    ui(
      `在 ${id} 后添加条件，库存低于 10 时进入人工审批，否则直接输出`,
      `After ${id} add a condition: if stock is below 10 require approval, otherwise output.`,
    );
  function compose(text) {
    const box = $("edit-message");
    if (
      session.typed &&
      box.value.trim() &&
      box.value !== text &&
      !fmConfirm(
        ui("用示例替换未发送的修改要求？", "Replace your unsent instruction?"),
      )
    )
      return;
    session.typed = false;
    box.value = text;
    box.focus();
    buttons();
    message("");
  }
  function shortcuts(flow, examples) {
    const graph = routes(flow);
    $("edit-shortcuts").hidden = !graph;
    if (graph) {
      const list = graph.nodes;
      const added = latest()?.changes.findLast(
        (item) =>
          item.op === "add_node" &&
          (["generate", "retrieve"].includes(item.after.kind) ||
            (item.after.kind === "template" &&
              item.after.next === "output" &&
              item.after.text.includes("{{text}}"))),
      );
      const branch =
        list.find(
          (n) =>
            n.kind === "branch" &&
            n.next !== n.otherwise &&
            ["greater_than", "less_than"].includes(n.op),
        ) || list.find((n) => n.kind === "branch" && n.next !== n.otherwise);
      const terminal =
        list.find((n) => n.next === "output" && n.kind !== "branch") || list[0];
      const canReview = !list.some((n) => n.kind === "approval");
      const stock =
        canReview && list.find((n) => n.kind === "tool" && hasStock(n));
      const order = list.find(
        (n) => orderPractice.route(registeredTool(n.tool_id)) === "orders",
      );
      const lookup =
        order &&
        !list.some(hasStock) &&
        tools.find((t) => orderPractice.route(t) === "inventory");
      const suggested =
        added?.after || stock || (lookup && order) || branch || terminal;
      const current = list.find((n) => n.id === session.selected) || suggested;
      if (added) examples.unshift(deleteNode(added.node_id));
      else if (stock) examples.unshift(reviewStock(stock.id));
      else if (lookup) examples.unshift(toolAfter(order.id, lookup));
      else if (branch) examples.unshift(swap(branch.id));
      else examples.unshift(templateAfter(terminal.id));
      if (canReview && !added && !stock)
        examples.splice(1, 0, approvalBefore(terminal.id));
      $("edit-shortcuts").innerHTML =
        select(
          "edit-node",
          list.map((n) => [
            n.id,
            n.id + " · " + (registeredTool(n.tool_id)?.name || kindName(n)),
          ]),
          current.id,
        ) + '<div id="edit-operations"></div>';
      const control = $("edit-node");
      control.setAttribute(
        "aria-label",
        ui("选择要修改的节点", "Select a step"),
      );
      control.onchange = () => {
        session.selected = control.value;
        operations(graph);
      };
      operations(graph);
    }
    session.examples = examples.slice(0, 3);
    $("edit-suggestions").innerHTML = session.examples
      .map((ex, i) => btn(esc(ex), "", "edit-example:" + i, "blue"))
      .join("");
  }
  function operations(graph) {
    const list = graph.nodes,
      id = $("edit-node").value,
      n = list.find((v) => v.id === id);
    const branch = n.kind === "branch",
      gate = list.some((v) => v.kind === "approval");
    const inputs = (target) =>
      Number(target === graph.start) +
      list.reduce(
        (sum, v) =>
          sum + Number(v.next === target) + Number(v.otherwise === target),
        0,
      );
    const canDetach = (target) => target === "output" || inputs(target) > 1;
    const upstream = new Set([id]);
    for (let size = 0; size !== upstream.size; ) {
      size = upstream.size;
      for (const v of list)
        if (upstream.has(v.next) || upstream.has(v.otherwise))
          upstream.add(v.id);
    }
    const options = [];
    const add = (title, phrase) => options.push([title, phrase]);
    const reconnect = (dest, alt) =>
      ui(
        `将 ${id}${branch ? (alt ? " 的否分支" : " 的是分支") : ""} 连接到 ${dest}`,
        `Connect ${id}${alt ? " otherwise" : ""} to ${dest}`,
      );
    if (branch) {
      if (n.next !== n.otherwise)
        add(ui("交换是与否", "Swap branches"), swap(id));
      add(
        ui("否分支加模板", "Add template on No"),
        ui(
          `在 ${id} 的否分支添加模板“结果：{{text}}”`,
          `Add template "Result: {{text}}" on ${id} otherwise`,
        ),
      );
    }
    if (!gate && inputs(id) === 1)
      add(ui("前置人工审批", "Add review before"), approvalBefore(id));
    const guardsWrite =
      n.kind === "approval" && writesData(list.find((o) => o.id === n.next));
    if (!guardsWrite) {
      if (!gate && list.some((v) => upstream.has(v.id) && hasStock(v)))
        add(ui("库存不足时审批", "Review low stock"), reviewStock(id));
      if (n.next !== "output")
        add(
          ui("添加非空条件", "Check for empty text"),
          ui(
            `在 ${id} 后添加条件，当前文本非空时继续，否则到 output`,
            `After ${id} add a condition: if text is not empty continue, otherwise output.`,
          ),
        );
      add(ui("添加文本模板", "Add template"), templateAfter(id));
      add(
        ui("添加生成节点", "Add generation"),
        ui(`在 ${id} 后添加生成节点`, `Add a generate node after ${id}`),
      );
      add(
        ui("添加检索节点", "Add retrieval"),
        ui(`在 ${id} 后添加检索节点`, `Add a retrieval node after ${id}`),
      );
      for (const t of tools) {
        if ((gate && t.method !== "GET") || /[“”"\r\n]/.test(t.name)) continue;
        add(`+ ${t.method} · ${t.name}`, toolAfter(id, t));
      }
    }
    // Limit suggestions to destinations that are downstream or on a
    // parallel path. The server also checks reachability and data bindings.
    for (const alt of guardsWrite ? [] : branch ? [false, true] : [false]) {
      const port = alt ? n.otherwise : n.next;
      if (!canDetach(port)) continue;
      const label = branch
        ? alt
          ? ui("否", "No")
          : ui("是", "Yes")
        : ui("连接", "Connect");
      for (const dest of [...list, { id: "output" }]) {
        if (dest.id === port || writesData(dest) || upstream.has(dest.id))
          continue;
        add(label + " → " + dest.id, reconnect(dest.id, alt));
      }
    }
    if (list.length > 1 && !guardsWrite) {
      if (!branch) add(ui("删除节点", "Delete node"), deleteNode(id));
      else {
        if (canDetach(n.otherwise))
          add(
            ui("删除条件，保留是分支", "Delete and keep Yes"),
            ui(
              `删除节点 ${id}，保留是分支`,
              `Delete node ${id}, keep yes branch`,
            ),
          );
        if (canDetach(n.next))
          add(
            ui("删除条件，保留否分支", "Delete and keep No"),
            ui(
              `删除节点 ${id}，保留否分支`,
              `Delete node ${id}, keep no branch`,
            ),
          );
      }
    }
    if (n.kind === "approval")
      add(
        ui("修改通知", "Change notice"),
        n.notify
          ? ui("关闭审批通知", "Turn off approval notifications.")
          : ui("审批通过后通知飞书", "Notify Feishu after approval."),
      );
    $("edit-operations").innerHTML = select(
      "edit-operation",
      [
        ["", ui("选择修改方式…", "Choose edit…")],
        ...options.map(([label], i) => [String(i), label]),
      ],
      "",
    );
    const action = $("edit-operation");
    action.setAttribute("aria-label", ui("选择修改方式", "Choose an edit"));
    action.disabled = !options.length;
    action.onchange = () => {
      if (action.value !== "") compose(options[Number(action.value)][1]);
      action.value = "";
    };
  }

  function open(planner = "ai") {
    if (dirty)
      throw Error(
        ui(
          "请先保存当前画布或 YAML 的修改。",
          "Save the current canvas or YAML edits first.",
        ),
      );
    session = {
      id: entry.id,
      version: entry.version,
      base: entry.flow,
      turns: [],
      published: entry.published,
      controller: null,
      saving: false,
    };
    showDialog(
      I("spark", "blue") + ui("AI 修改工作流", "Edit workflow with AI"),
      `
    <div id="edit-layout" translate="no">
      <section class="edit-conversation">
        <div class="edit-context">${I("workflow", "blue")}<strong>${esc(entry.flow.name)}</strong><span>v${entry.version}</span></div>
        <div id="edit-chat" role="log" aria-live="polite"></div>
        <div id="edit-shortcuts"></div>
        <div id="edit-suggestions"></div>
        <div id="edit-compose">
          <textarea id="edit-message" aria-label="${ui("修改要求", "Edit instruction")}" rows="3" maxlength="1000" placeholder="${ui("描述你想修改的内容…", "What would you like to change?")}"></textarea>
          <div class="spread">${select(
            "edit-mode",
            [
              ["ai", "AI · " + state.provider.model],
              ["local", ui("本地规则", "Local rules")],
            ],
            planner,
          )}${btn(ui("预览修改", "Preview edit"), "spark", "edit-send", "primary")}</div>
        </div>
        <small id="edit-privacy"></small>
      </section>
      <section class="edit-inspect" aria-live="polite" id="edit-inspect"></section>
    </div>`,
      `<span id="edit-status" role="status"></span>` +
        btn(ui("撤销上轮", "Undo last"), "undo-2", "edit-undo", "border") +
        btn(
          ui("确认并保存", "Confirm & save"),
          "check",
          "edit-confirm",
          "primary",
        ),
    );
    $("edit-mode").setAttribute("aria-label", ui("修改方式", "Planner"));
    $("edit-mode").addEventListener("change", privacy);
    $("edit-message").addEventListener("input", () => {
      session.typed = true;
      message("");
      buttons();
    });
    $("edit-message").addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        if (e.currentTarget.value.trim()) dispatch("edit-send");
      }
    });
    render();
    privacy();
    $("edit-message").focus();
  }
  function privacy() {
    $("edit-privacy").textContent =
      $("edit-mode").value === "ai"
        ? ui(
            "指令、节点类型、条件、变量名及通知设置会发送到 ",
            "Instructions, step types, conditions, variable names and notice settings go to ",
          ) + state.provider.base
        : ui(
            "使用本地规则解析指令，不会请求模型。",
            "Parses instructions locally without calling the model.",
          );
  }
  function buttons() {
    const pending = session.saving || Boolean(session.controller);
    const unsent = Boolean($("edit-message").value.trim());
    $("edit-message").readOnly = pending;
    $("edit-mode").disabled = pending;
    q("[data-do=edit-send]").disabled = pending || !unsent;
    q("[data-do=edit-undo]").disabled = pending || !session.turns.length;
    q("[data-do=edit-confirm]").disabled = pending || unsent || !hasChanges();
    q("#dialog [data-do=close]").disabled = session.saving;
    $("edit-suggestions").inert = pending;
    $("edit-shortcuts").inert = pending;
  }
  function message(text, error = false) {
    const el = $("edit-status");
    el.textContent =
      text ||
      ui("确认前不会改动工作流。", "Nothing changes until you confirm.");
    el.classList.toggle("error", error);
  }
  function changeBrief(item) {
    const node = item.after || item.before;
    const prefix = item.node_id ? esc(item.node_id) + " · " : "";
    const name = prefix + esc(title(item));
    if (["add_node", "delete_node"].includes(item.op))
      return `${name}　<b>${esc(kindName(node))}</b> ${esc(targets(node).replace("\n", " · "))}`;
    if (item.op === "mapping")
      return `${name}　<b>${esc(fieldsText(item.after))}</b>`;
    return `${name}　${esc(display(item.op, item.before))} → <b>${esc(display(item.op, item.after))}</b>`;
  }
  // Summarize generated helpers in the conversation. The diff still shows
  // every node, field and endpoint, including the exact request template.
  function describeTurn(changes) {
    const added = changes
      .filter((c) => c.op === "add_node")
      .map((c) => c.after);
    const tool = added.find((n) => n.kind === "tool");
    const test = added.find(
      (n) =>
        n.kind === "branch" && ["less_than", "greater_than"].includes(n.op),
    );
    const gate = added.find((n) => n.kind === "approval");
    const mapped = added
      .filter((n) => n.kind === "map")
      .flatMap((n) => n.fields)
      .concat(
        changes
          .filter((c) => c.op === "mapping")
          .flatMap((c) =>
            c.after.filter((f) => !c.before.some((x) => x.name === f.name)),
          ),
      );
    if (tool || test) {
      const lines = [];
      if (tool) lines.push(ui("新增工具 ", "Add tool ") + esc(detail(tool)));
      if (test)
        lines.push(
          esc(test.id) +
            " · <b>" +
            esc(conditionText(test)) +
            "</b>　" +
            esc(targets(test).replace("\n", " · ")),
        );
      if (mapped.length)
        lines.push(esc(fieldsText(mapped)).replaceAll("\n", "<br>"));
      if (gate)
        lines.push(esc(gate.id) + " · " + ui("人工审批", "Human approval"));
      return lines.map((line) => "<div>" + line + "</div>").join("");
    }
    return changes
      .map((item) => "<div>" + changeBrief(item) + "</div>")
      .join("");
  }
  function routeList(flow, saved) {
    const graph = routes(flow);
    if (!graph) return "";
    const affected = new Set(latest()?.changes.map((c) => c.node_id));
    const byID = new Map(graph.nodes.map((n) => [n.id, n]));
    const ordered = [];
    // The storage order is not execution order after inserting a node.
    function visit(id) {
      const n = byID.get(id);
      if (!n) return;
      byID.delete(id);
      ordered.push(n);
      visit(n.next);
      if (n.otherwise) visit(n.otherwise);
    }
    visit(graph.start);
    return `<div class="edit-routes" data-routes="${saved ? "saved" : "draft"}">
      <div class="edit-route-key"><span>${ui("节点编号", "Step ID")}</span><span>${ui("类型与配置", "Type & settings")}</span><span>${ui("下一步", "Next")}</span></div>
      ${[{ id: "input", kind: "input", next: graph.start }, ...ordered]
        .map((n) => {
          const content =
            n.kind === "retrieve"
              ? "Top K · " + flow.top_k
              : n.kind === "generate"
                ? state.provider.model +
                  " · " +
                  ui("温度 ", "Temperature ") +
                  flow.temperature
                : detail(n);
          const [name, icon] = nodes[n.kind];
          const interactive = !saved && n.id !== "input";
          const row = `<code>${esc(n.id)}</code><span><b>${I(icon)} ${esc(fmText(name))}</b>${content ? `<small>${esc(content)}</small>` : ""}</span><span class="edit-dest">${esc(targets(n))}</span>`;
          const attrs = `class="edit-route${affected.has(n.id) ? " modified" : ""}" data-node="${esc(n.id)}"`;
          return interactive
            ? `<button ${attrs} data-do="edit-select:${esc(n.id)}">${row}</button>`
            : `<div ${attrs}>${row}</div>`;
        })
        .join("")}
      ${!flow.graph ? `<p>${ui("首次修改连线或节点时，固定流程将转换成可编辑的节点图。", "The first structural edit converts this fixed workflow into an editable graph.")}</p>` : ""}
    </div>`;
  }
  function switchView(view) {
    for (const tab of all("#edit-inspect [data-do^='edit-view:']"))
      tab.setAttribute(
        "aria-pressed",
        String(tab.dataset.do === "edit-view:" + view),
      );
    for (const pane of all("#edit-inspect [data-pane]"))
      pane.hidden = pane.dataset.pane !== view;
    $("edit-inspect").scrollTop = 0;
  }
  function changeRow(item) {
    const label = `<th>${esc(title(item))}${locationLabel(item)}</th>`;
    if (["add_node", "delete_node"].includes(item.op)) {
      const n = item.after || item.before;
      const tag = item.after ? "ins" : "del";
      const data = detail(n);
      return `<tr data-op="${item.op}">${label}<td colspan="2"><${tag}>${esc(kindName(n))}</${tag}><span class="edit-route-target">${esc(targets(n).replace("\n", " · "))}</span>${data ? `<small>${esc(data)}</small>` : ""}</td></tr>`;
    }
    return `<tr data-op="${item.op}">${label}<td><del>${esc(display(item.op, item.before))}</del></td><td><ins>${esc(display(item.op, item.after))}</ins></td></tr>`;
  }
  function changeTable(list) {
    return `<table id="edit-diff"><thead><tr><th>${ui("设置", "Setting")}</th><th>${ui("原值", "Before")}</th><th>${ui("修改后", "After")}</th></tr></thead><tbody>${list.map(changeRow).join("")}</tbody></table>`;
  }
  function locationLabel(item) {
    return item.node_id
      ? `<small>${esc(item.node_id)}${item.field && ["threshold", "compare"].includes(item.op) ? " · " + esc(item.field) : ""}</small>`
      : "";
  }
  // Compare only the outgoing paths. No step or tool is executed.
  function comparePaths(change, flow) {
    const current = flow.graph.nodes.find((n) => n.id === change.node_id);
    const baseline = routes(session.base);
    const before =
      change.op === "add_node"
        ? null
        : baseline.nodes.find((n) => n.id === change.node_id);
    const a = Number(before?.value),
      b = Number(current.value);
    const middle = a / 2 + b / 2;
    const sample = !before
      ? b +
        (current.op === "less_than" ? -1 : 1) *
          Math.max(1, Math.round(Math.abs(b) / 5))
      : a === b
        ? a + 1
        : Number.isInteger(a) && Number.isInteger(b) && Math.abs(a - b) > 1
          ? Math.round(middle)
          : +middle.toPrecision(10);
    const source =
      flow.graph.nodes.find(
        (n) => n.kind === "template" && n.next === change.node_id,
      )?.text || "";
    const title = /stock|inventory|available/i.test(change.field + " " + source)
      ? ui("试填库存", "Stock level")
      : ui("试填数值", "Test value");
    const input = document.createElement("div");
    input.className = "edit-compare";
    input.innerHTML = `<label>${title}<input type="number" step="any" value="${sample}" aria-label="${title}"></label><output aria-live="polite"></output>`;
    function path(graph, node, value) {
      const yes =
        node.op === "less_than"
          ? value < Number(node.value)
          : value > Number(node.value);
      let next = yes ? node.next : node.otherwise;
      while (next !== "output") {
        const dest = graph.nodes.find((n) => n.id === next);
        if (!dest || !["map", "template", "json"].includes(dest.kind)) {
          if (dest?.kind === "approval") return ui("进入审批", "Review");
          return ui("转到 ", "Go to ") + next;
        }
        next = dest.next;
      }
      return ui("返回结果", "Return result");
    }
    const field = input.querySelector("input"),
      output = input.querySelector("output");
    field.oninput = () => {
      const value = field.valueAsNumber;
      if (!Number.isFinite(value)) {
        output.textContent = ui("请填写数字", "Enter a number");
        return;
      }
      if (!before) {
        output.textContent =
          current.id +
          " · " +
          conditionText(current) +
          "　→　" +
          path(flow.graph, current, value);
        return;
      }
      const original = path(baseline, before, value),
        modified = path(flow.graph, current, value);
      output.innerHTML = `<span>${ui("原流程", "Before")} · ${esc(original)}</span><b>${ui("修改后", "After")} · ${esc(modified)}</b>`;
    };
    field.oninput();
    return input;
  }
  function render() {
    const previous = latest(),
      flow = previous?.flow || session.base;
    const { examples, settings, conditions, gate } = describe(flow);

    const intro = ui("想修改哪一步？", "What needs to change?");
    $("edit-chat").innerHTML = session.turns.length
      ? session.turns
          .map(
            ({ text, result: r }) =>
              `<div class="edit-user">${esc(text)}</div><div class="edit-reply">${I("spark", "blue")}<div>${describeTurn(r.last_changes)}
        <small>${r.source === "ai" ? "AI" : ui("本地规则", "Local rules")} · ${ui("第 " + r.turn + " 轮", "Turn " + r.turn)}</small></div></div>`,
          )
          .join("")
      : `<h3>${intro}</h3><p>${ui("说出节点编号和修改要求，或选择下方操作填入示例。可多轮预览，最后一次确认保存。", "Use a step ID or choose an edit below. Preview each turn and save all changes together.")}</p>`;
    $("edit-chat").scrollTop = $("edit-chat").scrollHeight;
    shortcuts(flow, examples);
    const changed = hasChanges();
    const graph = routes(flow);
    const views = [];
    if (changed) views.push(["diff", ui("待确认的修改", "Changes")]);
    if (graph)
      views.push([
        "routes",
        changed ? ui("修改后", "Preview") : ui("节点与连线", "Steps & routes"),
      ]);
    if (graph && changed) views.push(["saved", ui("原流程", "Original")]);
    if (!changed) views.push(["settings", ui("当前设置", "Settings")]);
    let info = `<div class="edit-view">
      ${views.map(([key, label]) => btn(label, "", "edit-view:" + key)).join("")}
      <small>v${session.version}${changed ? " → v" + (session.version + 1) : ""}</small></div>`;
    if (graph)
      info += `<div data-pane="routes">${routeList(flow, false)}</div>`;
    if (graph && changed)
      info += `<div data-pane="saved">${routeList(session.base, true)}</div>`;
    info += `<div data-pane="${changed ? "diff" : "settings"}">`;
    if (changed) {
      const write = graph?.nodes.find(writesData);
      const structural = previous.changes.some((c) =>
        ["add_node", "delete_node", "rewire", "condition", "mapping"].includes(
          c.op,
        ),
      );
      if (write && structural)
        info += `<p class="edit-risk">${I("circle-check")}<span>${esc(detail(write))} · ${ui("写入前需人工审批。请核对分支与请求参数。", "Requires review before writing. Check paths and input fields.")}</span></p>`;
      info += changeTable(previous.changes);
    } else {
      info += `<dl class="edit-baseline">${settings.map((item) => `<div><dt>${esc(title(item))}${locationLabel(item)}</dt><dd>${esc(display(item.op, item.before))}</dd></div>`).join("")}</dl>`;
      if (!conditions.length && !gate && !previous)
        info += `<div class="edit-tip">${ui("要体验库存阈值和审批通知，先用订单示例生成一份草稿。", "For thresholds and approval notices, create an order flow first.")}${btn(ui("打开生成器", "Open designer"), "chevron-right", "edit-designer", "blue")}</div>`;
    }
    info += "</div>";
    if (!changed && !graph)
      info += `<p class="edit-tip">${ui("带检索决策的固定流程只支持修改设置。", "Retrieval decision workflows support settings edits only.")}</p>`;
    if (previous?.notification) {
      const { channel, ready } = previous.notification;
      info += `<div class="edit-notice ${ready ? "" : "edit-warning"}"><b>${fmBotName(channel)} · ${ready ? ui("机器人已配置", "Bot configured") : ui("机器人未配置", "Bot not configured")}</b>
        <p>${ready ? ui("审批人通过后会发送真实群消息，练习流程也会发送。", "Approval sends a real group message, including on practice flows.") : ui("可保存设置。配置机器人并重启后，新提交的审批才能发送通知。", "You can save now. Configure the bot and restart before submitting new approvals.")}</p>
        ${ready ? "" : `<code>FORGEMIND_${channel.toUpperCase()}_WEBHOOK</code>`}
        <small>${ui("仅发送审批状态与运行编号。拒绝时不通知。", "Only approval status and the run ID are sent. No notice on rejection.")}</small></div>`;
    }
    if (changed && previous.pending_approvals)
      info += `<p class="edit-warning">${ui("当前草稿有 " + previous.pending_approvals + " 条待审申请，保存后这些申请无法通过。", "Saving invalidates " + previous.pending_approvals + " pending draft approval(s).")}</p>`;
    if (changed)
      info += `<div class="edit-impact">${I("layers")}<span>${ui("保存为同一工作流的新草稿版本，不会运行或发布。", "Save a new draft version of this workflow. No execution or publication.")}${session.published ? ui(" 已发布的 v" + session.published + " 保持不变。", " Published v" + session.published + " stays live.") : ""}</span></div>`;
    $("edit-inspect").innerHTML = info;
    switchView(views[0][0]);
    if (changed) {
      const seen = new Set();
      let anchor = $("edit-diff");
      for (const item of previous.changes) {
        if (
          item.op === "add_node" &&
          item.after.kind === "branch" &&
          ["less_than", "greater_than"].includes(item.after.op)
        ) {
          $("edit-diff").before(comparePaths(item, flow));
          continue;
        }
        if (
          !["threshold", "compare", "rewire", "condition"].includes(item.op) ||
          seen.has(item.node_id) ||
          ![routes(session.base), graph].every((g) =>
            g?.nodes.some(
              (n) =>
                n.id === item.node_id &&
                n.kind === "branch" &&
                ["less_than", "greater_than"].includes(n.op),
            ),
          )
        )
          continue;
        seen.add(item.node_id);
        const card = comparePaths(item, flow);
        anchor.after(card);
        anchor = card;
      }
    }
    message(
      changed
        ? ui(
            "共 " + previous.changes.length + " 项修改，尚未保存。",
            previous.changes.length +
              (previous.changes.length === 1
                ? " unsaved change."
                : " unsaved changes."),
          )
        : previous
          ? ui("已恢复原值，无需保存。", "Back to the original values.")
          : "",
    );
    buttons();
  }
  function hasUnsavedChanges() {
    return Boolean(
      session && (hasChanges() || $("edit-message")?.value.trim()),
    );
  }
  function close() {
    if (!session) return true;
    if (session.saving) return false;
    if (
      hasUnsavedChanges() &&
      !fmConfirm(
        ui(
          "关闭将放弃本次对话和未保存的修改，确定关闭？",
          "Discard this conversation and all unsaved edits?",
        ),
      )
    )
      return false;
    session.controller?.abort();
    session = null;
    $("dialog").close();
    return true;
  }
  async function send() {
    const s = session,
      box = $("edit-message"),
      text = box.value.trim();
    if (!text || s.saving || s.controller) return;
    if (
      ["撤销", "撤回", "撤销上轮", "undo", "undo last"].includes(
        text.toLowerCase(),
      ) &&
      s.turns.length
    ) {
      box.value = "";
      undo();
      return;
    }
    s.controller = new AbortController();
    message(ui("正在核对修改目标与新值…", "Checking targets and new values…"));
    buttons();
    try {
      const result = await api(
        `/flows/${s.id}/edits/preview`,
        "POST",
        {
          instruction: text,
          version: s.version,
          mode: $("edit-mode").value,
          expected_provider: state.provider,
          proposal: latest()?.proposal,
        },
        s.controller.signal,
      );
      if (session !== s) return;
      s.turns.push({ text, result });
      s.selected = null;
      s.typed = false;
      box.value = "";
      render();
      if (innerWidth <= 760)
        $("edit-inspect").scrollIntoView({ block: "start" });
      else box.focus();
    } catch (e) {
      if (session === s) message(fmText(e.message), true);
    } finally {
      s.controller = null;
      if (session === s) buttons();
    }
  }
  function undo() {
    if (!session.turns.length) return;
    session.turns.pop();
    session.selected = null;
    render();
  }
  async function save() {
    const s = session;
    if (
      !hasChanges() ||
      s.controller ||
      s.saving ||
      $("edit-message").value.trim()
    )
      return;
    s.saving = true;
    buttons();
    message(ui("正在保存…", "Saving…"));
    let saved;
    try {
      saved = await api(`/flows/${s.id}/edits/confirm`, "POST", {
        version: s.version,
        proposal: latest().proposal,
        confirm: true,
      });
    } catch (e) {
      s.saving = false;
      buttons();
      message(fmText(e.message), true);
      return;
    }
    session = null;
    $("dialog").close();
    mode = "graph";
    await refresh(saved.id);
    await navigate(1);
    focusStart();
    notify(ui("修改已保存到草稿 v", "Saved draft v") + saved.version);
  }
  document.getElementById("dialog").addEventListener("cancel", (event) => {
    if (!session) return;
    event.preventDefault();
    close();
  });
  return {
    close,
    hasUnsavedChanges,
    async action(a, planner) {
      if (a === "edit-flow") {
        open(planner);
        return true;
      }
      if (!session) return false;
      const [key, arg] = a.split(":");
      switch (key) {
        case "close":
          close();
          break;
        case "edit-view":
          switchView(arg);
          break;
        case "edit-select":
          $("edit-node").value = arg;
          $("edit-node").dispatchEvent(new Event("change"));
          $("edit-operation").focus();
          break;
        case "edit-example":
          compose(session.examples[Number(arg)]);
          break;
        case "edit-send":
          await send();
          break;
        case "edit-undo":
          undo();
          break;
        case "edit-confirm":
          await save();
          break;
        case "edit-designer":
          close();
          if (!session) await designerAction("designer");
          break;
        default:
          return false;
      }
      return true;
    },
  };
})();
