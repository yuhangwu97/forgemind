"use strict";

// Registered HTTP tools are local resources. Do not embed credentials, URLs
// or descriptions in YAML; graphs only reference a tool ID and its method.
const isToolNode = (n) =>
  n.kind === "tool" || n.kind === "agent_tool" || n.kind === "agent";
const writesData = (n) => n?.kind === "tool" && n.method !== "GET";
const registeredTool = (id) => tools.find((t) => t.id === id);
const toolMethod = (t) =>
  t.mcp_tool ? "MCP · " + (t.method === "GET" ? "只读" : "需审批") : t.method;
const toolLabel = (t) => toolMethod(t) + " · " + t.name;
const toolAuth = (t) =>
  t.requires_token ? (t.has_token ? "已授权" : "待授权") : "无需令牌";
const toolPrompt = (t) =>
  window.fmLang === "en"
    ? "Review the request for “" + t.name + "” before running it."
    : "请核对提交给「" + t.name + "」的请求内容，确认后再执行。";
const reviewLabels = {
  waiting: "待审批",
  processing: "处理中",
  rejected: "已拒绝",
  succeeded: "已完成",
  failed: "执行失败",
};

// Both the importer and the registered-tool inspector show the sample built
// by the runtime. Only tool schemas are displayed, never a saved user input.
function mappingInfo(schema, example) {
  const groups = {
    path: "路径参数",
    query: "查询参数",
    body: "JSON 请求体",
  };
  const fields = (s, path = "", required = true) => {
    const label = required ? "必填" : "可选";
    const type = s.type + (s.nullable ? " | null" : "");
    const row = path
      ? "<small><code>" + esc(path) + "</code> · " + esc(type) + " · " + label + "</small>"
      : "";
    if (s.type === "array") return row + fields(s.items, path + "[]", required);
    if (s.type !== "object") return row;
    return row + Object.entries(s.properties).map(([k, child]) =>
      fields(child, path ? path + "." + k : k, s.required?.includes(k) || false),
    ).join("");
  };
  const parts = Object.entries(schema).map(([key, group]) =>
    "<p><b>" + groups[key] + "</b></p>" +
      fields(key === "path" ? { ...group, required: Object.keys(group.properties) } : group),
  );
  return '<div class="tool-info"><b>多参数映射</b>' +
    '<p class="sm">按样例传入 JSON 文本。仅发送已声明的字段，缺省值会自动补齐。</p>' +
    (parts.length > 1
      ? '<p class="sm">按 path、query、body 分组。字段名不重复时也可直接传入各字段。</p>'
      : "") +
    '<p>输入样例</p><pre class="mapped-example">' + esc(example) + "</pre>" +
    "<details><summary>查看字段与类型</summary>" + parts.join("") +
    '<details><summary>查看完整映射</summary><pre>' +
    esc(JSON.stringify(schema, null, 2)) + "</pre></details></details></div>";
}
function toolInfo(t, preview = false) {
  if (!t) return '<p class="error">找不到绑定的工具，请选择已注册工具。</p>';
  const request = t.request_schema
    ? "多参数映射"
    : t.body_template
      ? "多字段 JSON 模板"
      : (t.mcp_tool
        ? "调用参数 "
        : t.path_param
          ? "路径参数 "
          : t.method === "GET"
            ? "查询参数 "
            : "JSON 字段 ") + esc(t.input_field);
  return `<div class="tool-info">
  <p><code>${esc(toolMethod(t))}</code>　${esc(t.url)}</p>
  ${t.mcp_tool ? "<small>远端工具名　<code>" + esc(t.mcp_tool) + "</code></small>" : ""}
  <small>${request} · ${t.result_pointer ? "提取 " + esc(t.result_pointer) : "返回全文"}</small>
  ${t.body_template && !preview ? `<pre>${esc(t.body_template)}</pre>` : ""}
  ${t.request_schema && !preview ? mappingInfo(t.request_schema, t.input_example) : ""}
  <small translate="no">${esc(t.description)}</small>
  ${t.requires_token && !t.has_token ? '<small class="error">尚未授权，请先在工具管理中设置令牌。</small>' : ""}</div>`;
}
function toolsPage() {
  return page(
    "业务工具",
    "接入可信的 HTTP 接口或 MCP 服务。只读工具可供 Agent 查询，写入工具必须经人工审批。",
    `<details ${tools.length ? "" : "open"} class="practice-api"><summary>${I("chevron-right", "chev")} 从一份示例接口文档开始</summary>
    <p>在项目目录执行 <code>python3 -B examples/business-api.py</code>。示例服务只在本机运行，停止后会清空练习工单。</p>
    <p>导入示例中的三个操作，保留完整响应。打开「工作流 → 模板」，选择「订单库存回执」，依次绑定订单与库存查询，发送预填的 FM1024。无需配置模型。</p>
    ${btn("载入示例 OpenAPI", "file-text", "demoSpec", "border")}
    <p>练习多参数和嵌套数组时，导入 <code>examples/parameters.yaml</code>，创建工作流后可修改预填的 JSON 样例。</p>
    <p>也可以连接示例 MCP 服务 <code>http://127.0.0.1:18793/mcp</code>，使用 stock_lookup 查询 SKU-7 的库存。</p>
    </details>` +
      (tools.length
        ? tools
            .map(
              (t) => `<div class="tool-line">
      <span class="tool-method">${t.mcp_tool ? "MCP" : esc(t.method)}</span>
      <div class="grow"><div class="flex"><b translate="no">${esc(t.name)}</b>${tag(toolAuth(t), t.has_token)}</div>
      <p class="muted" translate="no">${esc(t.description)}</p>
      <code>${esc(t.url)}</code>
      ${t.mcp_tool ? '<small class="mcp-policy">' + (t.method === "GET" ? "只读" : "需审批") + " · " + esc(t.mcp_tool) + "</small>" : ""}
      <details><summary>接入参数</summary>${toolInfo(t)}<small>工具 ID　<code>${esc(t.id)}</code></small></details></div>
      <div class="tool-actions">${btn("创建工作流", "workflow", "toolFlow:" + t.id, "border")}${t.method === "GET" ? btn("Agent 调用", "bot", "agentFlow:" + t.id, "border", "由模型决定是否查询，创建独立工作流") : ""}
      ${t.requires_token ? btn(t.has_token ? "更新令牌" : "设置令牌", "", "toolToken:" + t.id, "blue") : ""}
      ${btn("删除", "", "deleteTool:" + t.id, "error")}</div>
    </div>`,
            )
            .join("")
        : `<p class="empty">还没有工具。注册可信服务后，可以从这里创建工作流，也可以在画布中插入工具节点。</p>`),
    '<div class="connector-actions">' +
      btn("导入 OpenAPI", "import", "openApi", "border") +
      btn("接入 MCP", "plug", "mcpConnect", "border") +
      btn("注册 HTTP 工具", "plus", "newTool", "primary") +
      "</div>",
  );
}
function tokenInput() {
  return field(
    "Bearer 令牌",
    '<input type="password" id="toolToken" autocomplete="new-password" spellcheck="false" placeholder="只填写令牌本身">',
    "令牌仅保存在运行时内存中，重启后需要重新设置。",
  );
}
function registerDialog() {
  showDialog(
    "注册 HTTP 工具",
    field(
      "工具名称",
      '<input id="toolName" maxlength="64" placeholder="例如，订单查询">',
    ) +
      field(
        "用途说明",
        '<textarea id="toolDescription" rows="2" maxlength="1000" placeholder="说明何时使用、需要什么输入"></textarea>',
        "Agent 根据这段说明决定是否查询。",
      ) +
      field(
        "固定地址",
        '<input id="toolUrl" type="url" spellcheck="false" placeholder="https://example.com/api/orders">',
        "使用 HTTPS 或本机回环 HTTP。禁止携带账号、查询参数或片段。",
      ) +
      `<div class="tool-pair">${field(
        "请求方法",
        select(
          "toolMethod",
          ["GET", "POST", "PUT", "PATCH"].map((v) => [v, v]),
          "GET",
        ),
      )}${field("输入字段名", '<input id="toolInput" value="q" spellcheck="false">')}</div>` +
      '<label class="tool-check"><input type="checkbox" id="toolMapped">按 JSON 字段映射多个参数</label>' +
      '<div id="toolMapping" hidden>' +
      field(
        "参数映射",
        '<textarea id="toolSchema" rows="8" class="mono" spellcheck="false"></textarea>',
        "按 path、query、body 声明字段类型和必填项。路径使用独立的 {字段名} 段，GET 不可包含 body。请勿填写密钥。",
      ) +
      btn("填入映射示例", "file-text", "mappingExample", "border") +
      "</div>" +
      '<label class="tool-check" id="toolPathChoice"><input type="checkbox" id="toolPath">把输入放在 URL 路径中</label>' +
      '<p class="sm" id="toolHint">GET 将当前文本作为一个查询参数发送。</p>' +
      '<details id="toolBodyEditor" hidden><summary>多字段 JSON 模板（可选）</summary>' +
      field(
        "请求体",
        `<textarea id="toolBody" rows="5" spellcheck="false" placeholder='${esc('{"project":"ops","title":"售后 · {{input}}","priority":2}')}'></textarea>`,
        "模板优先，留空时使用上方单字段。请填写 JSON 对象，在字符串值中用 {{input}} 插入当前文本，最多 8 处。其他内容仅填常量，请勿填写密钥。",
      ) +
      "</details>" +
      field(
        "响应提取位置（可选）",
        '<input id="toolPointer" placeholder="/data/result" spellcheck="false">',
        "使用 JSON Pointer。留空时返回响应全文。",
      ) +
      '<label class="tool-check"><input id="requiresToken" type="checkbox">需要 Bearer 令牌</label><div id="tokenField" hidden>' +
      tokenInput() +
      "</div>",
    btn("取消", "", "close", "border") +
      btn("注册工具", "check", "saveTool", "primary"),
  );
}
async function registerTool() {
  const method = $("toolMethod").value;
  const mapped = $("toolMapped").checked;
  const body_template = mapped || method === "GET" ? "" : $("toolBody").value.trim();
  const record = {
    name: $("toolName").value.trim(),
    description: $("toolDescription").value.trim(),
    url: $("toolUrl").value.trim(),
    method,
    path_param: !mapped && method === "GET" && $("toolPath").checked,
    body_template,
    input_field: mapped || body_template ? "" : $("toolInput").value.trim(),
    result_pointer: $("toolPointer").value.trim(),
    requires_token: $("requiresToken").checked,
  };
  if (mapped) {
    try {
      record.request_schema = JSON.parse($("toolSchema").value);
      if (!record.request_schema || typeof record.request_schema !== "object" || Array.isArray(record.request_schema))
        throw Error();
    } catch {
      throw Error("参数映射应为 JSON 对象。可先填入示例再修改。");
    }
  }
  if (!record.name || !record.url || (!mapped && !record.input_field && !body_template))
    throw Error("请填写名称、地址和输入字段名。");
  if (record.requires_token && $("toolToken").value.trim())
    record.token = $("toolToken").value.trim();
  await api("/tools", "POST", record);
  $("dialog").close();
  await navigate(6);
  notify("已注册工具。选择创建工作流开始使用。");
}
async function useTool(t, agent) {
  if (agent && t.method !== "GET") throw Error("Agent 仅可调用只读工具。");
  const write = t.method !== "GET";
  const steps = [
    {
      id: "request",
      kind: agent ? "agent_tool" : "tool",
      method: t.method,
      tool_id: t.id,
      next: "output",
    },
  ];
  if (write)
    steps.unshift({
      id: "review",
      kind: "approval",
      prompt: toolPrompt(t),
      next: "request",
    });
  const flow = {
    name: [...((agent ? "Agent · " : "") + t.name)].slice(0, 64).join(""),
    steps: [],
    graph: { start: steps[0].id, nodes: steps },
    top_k: 3,
    retrieval: "keyword",
    document_ids: [],
    temperature: 0.1,
    prompt: "根据当前文本回答问题。",
  };
  const sample = !agent && t.input_example?.length <= 4000 ? t.input_example : "";
  if (!canReplaceInput(sample)) return;
  const saved = await api("/flows", "POST", { flow });
  mode = "graph";
  setTestInput(sample);
  await refresh(saved.id);
  await navigate(1);
  notify(
    write
      ? "已创建带审批的工作流。试运行时需先核对并批准请求。"
      : agent
        ? "已创建 Agent 工作流，请使用支持工具调用的模型。"
        : "已创建工具工作流。试运行会发送真实请求。",
  );
}

// Only summarize a fully local order exercise. A removed binding, mixed graph,
// or explicit notification must keep the ordinary result and request preview.
function practiceOrder(run) {
  const graph = run.flow?.graph;
  if (!graph || run.approval?.notify) return false;
  const base = "https://practice.forgemind.invalid/";
  let startsWithOrder = false;
  for (const node of graph.nodes) {
    if (node.notify) return false;
    if (["approval", "map", "template", "branch", "json"].includes(node.kind))
      continue;
    if (node.kind !== "tool") return false;
    const tool = registeredTool(node.tool_id);
    if (!tool || tool.method !== node.method || tool.mcp_tool) return false;
    const order = tool.url === base + "orders" && node.method === "GET";
    if (node.id === graph.start) startsWithOrder = order;
    if (
      !order &&
      !(tool.url === base + "inventory" && node.method === "GET") &&
      !(tool.url === base + "tickets" && node.method === "POST")
    ) return false;
  }
  const a = run.approval;
  if (!a) return startsWithOrder;
  return (
    startsWithOrder &&
    a.tool?.url === base + "tickets" &&
    a.tool.method === "POST" &&
    graph.nodes.some((n) => n.id === a.next && n.tool_id === a.tool.id)
  );
}

function practiceReceipt(r, inReview = false) {
  if (!practiceOrder(r)) return "";
  const waiting = r.status === "waiting";
  const rejected = r.status === "rejected";
  const output = r.structured_output;
  const fields = [[ui("订单号", "Order"), r.question]];
  let title, hint, raw;
  if (waiting || rejected) {
    if (!r.approval) return "";
    // Use the saved variable map, never the current inventory or a guessed threshold.
    const nodes = r.flow.graph.nodes;
    const inventory = nodes.find((node) =>
      node.kind === "tool" &&
      registeredTool(node.tool_id)?.url === "https://practice.forgemind.invalid/inventory",
    );
    const map = nodes.find((n) => n.id === inventory?.next && n.kind === "map");
    const value = (path) => r.approval.vars?.[map?.fields.find((f) => f.pointer === path)?.name];
    const sku = value("/sku");
    const available = value("/available");
    if (typeof sku === "string") fields.push([ui("商品编号", "SKU"), sku]);
    if (Number.isInteger(available)) fields.push([ui("可用库存", "Available"), available]);
    title = rejected
      ? ui("申请已拒绝，未创建模拟工单", "Request rejected. No simulated ticket was created.")
      : ui("创建模拟工单前需要审批", "Approval needed for a simulated ticket");
    hint = rejected
      ? ui("可在审批详情查看备注。", "Check the review details for notes.")
      : state.me.role === "editor"
        ? ui("等待管理员或审批员处理。", "Waiting for an admin or reviewer.")
        : ui("通过后仅在本地生成工单编号。", "Approval creates a ticket ID locally.");
  } else if (
    r.status === "succeeded" && output?.found === true &&
    output.input === r.question && typeof output.sku === "string"
  ) {
    const stocked = Number.isInteger(output.available);
    const ticket = r.approval?.decision === true && output.id === "DEMO-" + r.id;
    if (r.approval && !ticket) return "";
    fields.push([ui("商品编号", "SKU"), output.sku]);
    if (stocked) fields.push([ui("可用库存", "Available"), output.available]);
    if (ticket) fields.push([ui("模拟工单", "Simulated ticket"), output.id]);
    title = ticket
      ? ui("已创建模拟工单", "Simulated ticket created")
      : stocked
        ? ui("已查到库存", "Stock checked")
        : ui("已找到订单", "Order found");
    hint = ticket
      ? ui("可在审批详情查看提交内容。", "See the submitted request in review details.")
      : ui("可在运行轨迹查看经过的节点。", "Open the trace to inspect the path taken.");
    raw = JSON.stringify(output, null, 2);
  } else if (r.status === "succeeded" && !r.approval && !output &&
             (r.answer === "没有找到记录，已停止后续操作。输入为 " + r.question ||
              r.answer === "No record found for " + r.question + ".")) {
    title = ui("未找到模拟订单", "Practice order not found");
    hint = ui("换用 FM4096 查看已有订单。", "Try FM4096 to check an existing order.");
    raw = r.answer;
  } else return "";

  return `<section class="order-receipt" translate="no">
    <small>${ui("本地练习", "Local practice")}</small>
    <strong>${title}</strong>
    <dl>${fields.map(([label, value]) =>
      `<dt>${label}</dt><dd>${esc(value)}</dd>`).join("")}</dl>
    ${!inReview || (waiting && state.me.role !== "editor") ? `<p>${hint}</p>` : ""}
    ${raw ? `<details><summary>${I("chevron-right", "chev")}${output ? ui("原始 JSON", "Raw JSON") : ui("原始结果", "Raw result")}</summary><pre>${esc(raw)}</pre></details>` : ""}
  </section>`;
}

function reviewSource(run) {
  return (
    (run.source === "api" ? "已发布" : "试运行") +
    " · 工作流 #" +
    esc(run.workflow)
  );
}
function updateReviewedRun(run) {
  syncChatRun(run);
  if (last?.id === run.id && !dirty) {
    last = run;
    if (side === "chat" || side === "trace") showSide();
  }
}
function approvalsPage() {
  const waiting = approvals.filter((r) => r.status === "waiting");
  const others = approvals.filter((r) => r.status !== "waiting");
  function rows(list) {
    return list
      .map(
        (r) => `<div class="review-line">
      ${tag(reviewLabels[r.status] || "未知状态", r.status === "succeeded")}
      <div class="grow"><b translate="no">${esc(r.name)}</b><p class="muted trunc" translate="no">${esc(r.question)}</p>
      <small>${reviewSource(r)} · v${r.version} · 运行 #${r.id} · ${date(r.created)}</small></div>
      ${btn(r.status === "waiting" ? "审核" : "详情", "chevron-right", "review:" + r.id, r.status === "waiting" ? "border" : "")}
    </div>`,
      )
      .join("");
  }
  return page(
    "审批队列",
    "请核对工作流、请求目标和实际内容。通过后立即继续执行，拒绝则结束本次运行。",
    `<h3>待审批 · ${waiting.length}</h3>${rows(waiting) || '<p class="empty">目前没有待审批的请求。</p>'}` +
      (others.length ? `<h3>其他审批记录</h3>${rows(others)}` : ""),
  );
}
async function openReview(id) {
  const r = await api("/runs/" + id);
  const a = r.approval;
  if (!a) throw Error("本次运行没有审批请求。");
  updateReviewedRun(r);
  const waiting = r.status === "waiting";
  const canDecide = waiting && state.me.role !== "editor";
  const receipt = practiceReceipt(r, true);
  const edge = `${esc(a.node_id)} → ${esc(a.next)}`;
  const status = reviewLabels[r.status];
  const notice = fmApprovalNotice(a, id);
  const details = `<div class="review-detail"><div class="spread"><b translate="no">${esc(r.flow.name)} · v${r.version}</b>${tag(status, r.status === "succeeded")}</div>
  <p class="sm">${reviewSource(r)} · 运行 #${id}${receipt ? "" : " · " + edge}</p>
  ${waiting && !canDecide ? `<p class="review-readonly">${ui("你是编辑，只能查看进度。管理员或审批员处理后，可回到运行记录查看结果。", "Editors can view progress only. Check the run history after an admin or reviewer acts.")}</p>` : ""}
  ${receipt}
  <h3>审批说明</h3><p class="story" translate="no">${esc(a.prompt)}</p>
  ${receipt ? "" : `<h3>原始问题</h3><p class="story" translate="no">${esc(r.question)}</p>`}
  ${receipt ? `<details><summary>${I("chevron-right", "chev")}${ui("核对模拟请求与工具", "Inspect simulated request and tool")}</summary><small>${edge}</small>` : ""}
  ${a.tool ? `<h3>目标工具 · <span translate="no">${esc(a.tool.name)}</span></h3>${toolInfo(a.tool, true)}` : ""}
  ${a.preview ? `<h3>请求预览</h3><pre id="requestPreview">${esc(a.preview)}</pre>` : ""}
  ${receipt ? "</details>" : ""}
  ${notice ? `<h3>${esc(notice.title)}</h3><p class="${notice.warning ? "error" : "story"}">${esc(notice.label)}</p>${notice.text ? `<pre id="approvalMessage" translate="no">${esc(notice.text)}</pre>` : ""}` : ""}
  ${!a.preview ? `<h3>当前文本</h3><pre>${esc(a.text)}</pre>` : ""}
  ${
    canDecide
      ? field(
          "审批备注（可选）",
          '<textarea id="approvalNote" rows="2" maxlength="2000"></textarea>',
        ) +
        (state.approver_protected
          ? field(
              "审批口令",
              '<input id="approvalCredential" type="password" autocomplete="new-password">',
              "仅随本次审批请求提交。",
            )
          : "")
      : waiting ? "" : `<h3>${a.decision == null ? "审批状态" : a.decision ? "已通过" : "已拒绝"}${a.decided_at ? " · " + date(a.decided_at) : ""}</h3>
    ${a.note ? `<p class="story" translate="no">${esc(a.note)}</p>` : '<p class="story">无备注</p>'}
    ${r.status === "processing" ? '<p class="error">正在执行。若服务曾中断，请先核对外部系统的实际结果，系统不会自动重试。</p>' : ""}
    ${r.error ? `<p class="error">${esc(r.error)}</p>` : ""}
    ${r.answer && !receipt ? `<h3>运行结果</h3><pre>${esc(r.answer)}</pre>` : ""}`
  }
  </div>`;
  showDialog(
    canDecide ? "审核请求" : waiting ? ui("审批进度", "Approval progress") : "审批详情",
    details,
    canDecide
      ? btn("拒绝", "x", "reject:" + id, "border error") +
          btn("通过并执行", "check", "approve:" + id, "primary")
      : btn("关闭", "", "close", "border"),
  );
}
async function decide(id, approve) {
  if (state.me.role === "editor") throw Error("当前角色没有此权限");
  const body = { approve, note: $("approvalNote").value.trim() };
  if (state.approver_protected) {
    body.credential = $("approvalCredential").value;
    $("approvalCredential").value = "";
    if (!body.credential) {
      $("approvalCredential").focus();
      throw Error("请填写审批口令。");
    }
  }
  const dialog = $("dialog");
  const buttons = all("#dialog .panelfoot button");
  buttons.forEach((b) => (b.disabled = true));
  buttons[+approve].textContent = approve ? "正在执行…" : "正在拒绝…";
  let result;
  try {
    result = await api("/runs/" + id + "/decision", "POST", body);
  } catch (e) {
    // Never retry a write after a transport error. A concurrent decision or
    // dropped connection may mean that the request already took effect.
    const current = await api("/runs/" + id).catch(() => null);
    if (current && current.status !== "waiting") {
      result = current;
    } else {
      buttons.forEach((b) => (b.disabled = false));
      buttons[+approve].textContent = approve ? "通过并执行" : "拒绝";
      throw e;
    }
  }
  dialog.close();
  updateReviewedRun(result);
  if (tab === 7 || inspectingRun()) {
    const reopen = inspectingRun() && last?.id === id;
    await navigate(tab);
    if (reopen) {
      last = result;
      showSide("chat");
    }
  }
  if (tab === 7 || result.status === "processing" || result.status === "failed")
    await openReview(id);
  else {
    const notice = fmApprovalNotice(result.approval, id);
    const status = fmText(reviewLabels[result.status] || "审批已更新");
    notify(notice ? status + " · " + notice.title + " · " + notice.label : status);
  }
}

async function toolAction(action) {
  const [key, id] = action.split(":");
  const t = registeredTool(id);
  switch (key) {
    case "addField":
    case "dropField":
      GraphCanvas.editFields(key === "addField" ? null : +id);
      break;
    case "newTool":
      registerDialog();
      break;
    case "saveTool":
      await registerTool();
      break;
    case "mappingExample": {
      const schema = $("toolSchema");
      if (schema.value.trim() && !confirm("用示例替换当前映射？")) break;
      const query = { type: "object", properties: {
        city: { type: "string" }, days: { type: "integer", default: 3 },
      }, required: ["city"] };
      const body = { type: "object", properties: {
        items: { type: "array", items: { type: "object", properties: {
          sku: { type: "string" }, quantity: { type: "integer", minimum: 1 },
        }, required: ["sku", "quantity"] } },
      }, required: ["items"] };
      schema.value = JSON.stringify($("toolMethod").value === "GET" ? { query } : { body }, null, 2);
      break;
    }
    case "toolToken":
      showDialog(
        "设置令牌",
        `<b translate="no">${esc(t.name)}</b>${toolInfo(t)}` + tokenInput(),
        (t.has_token ? btn("清空令牌", "", "clearToken:" + id, "error") : "") +
          btn("取消", "", "close", "border") +
          btn("更新令牌", "check", "commitToken:" + id, "primary"),
      );
      break;
    case "clearToken":
    case "commitToken": {
      const clear = key === "clearToken";
      const token = clear ? "" : $("toolToken").value.trim();
      if (!clear && !token) throw Error("请输入令牌。");
      if (
        clear &&
        !confirm("清空令牌后，调用此工具前需要重新设置令牌。确定清空？")
      )
        break;
      await api("/tools/" + id + "/token", "PUT", { token });
      $("dialog").close();
      await navigate(6);
      notify(clear ? "令牌已清空" : "令牌已更新");
      break;
    }
    case "deleteTool":
      if (
        confirm("删除工具「" + t.name + "」？请先确认没有工作流依赖此工具。")
      ) {
        await api("/tools/" + id, "DELETE");
        await navigate(6);
        notify("工具已删除");
      }
      break;
    case "toolFlow":
    case "agentFlow":
      await useTool(t, key === "agentFlow");
      break;
    case "bindTool":
      insertNode(insertToolType, t);
      break;
    case "review":
      await openReview(+id);
      break;
    case "approve":
    case "reject":
      await decide(+id, key === "approve");
      break;
    default:
      return connectorAction(key, id);
  }
  return true;
}
document.addEventListener("input", (e) => {
  if (e.target.id === "requiresToken") {
    $("tokenField").hidden = !e.target.checked;
    if (e.target.checked) $("toolToken").focus();
    else $("toolToken").value = "";
  }
  if (["toolMethod", "toolBody", "toolPath", "toolMapped"].includes(e.target.id)) {
    const get = $("toolMethod").value === "GET";
    const mapped = $("toolMapped").checked;
    const template = !get && !!$("toolBody").value.trim();
    $("toolBodyEditor").hidden = get || mapped;
    $("toolPathChoice").hidden = !get || mapped;
    $("toolInput").disabled = template || mapped;
    $("toolMapping").hidden = !mapped;
    $("toolHint").textContent = mapped
      ? "试运行时传入 JSON 文本，写入请求需人工审批。"
      : get
      ? $("toolPath").checked
        ? "在路径中放置一段 {字段名}，名称须与输入字段一致。例如 /orders/{id} 使用 id。"
        : "GET 将当前文本作为一个查询参数发送。"
      : template
        ? "已启用 JSON 模板，将忽略输入字段名。写入前必须人工审批。"
        : "当前文本将通过单字段 JSON 发送。写入前必须人工审批。";
  }
});
