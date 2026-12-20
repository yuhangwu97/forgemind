"use strict";

// Registered HTTP tools are local resources. Do not embed credentials, URLs
// or descriptions in YAML; graphs only reference a tool ID and its method.
const isToolNode = (n) =>
  n.kind === "tool" || n.kind === "agent_tool" || n.kind === "agent";
const writesData = (n) => n?.kind === "tool" && n.method !== "GET";
const registeredTool = (id) => tools.find((t) => t.id === id);
// Match the reserved routes and request shapes in src/dsh.rs, not tool names.
function dshTool(t) {
  if (!t || t.requires_token || t.mcp_tool || t.request_schema || t.path_param ||
      t.body_template || t.result_pointer) return;
  const route = /^https:\/\/dsh\.forgemind\.invalid\/(?:stock\/(transfer|purchase|lost-reply)|apps\/([\w-]{1,64})\/([1-9]\d*))$/.exec(t.url);
  if (!route) return;
  const [, scenario, appId, revision] = route;
  if (scenario && t.method === "GET" && t.input_field === "sku") {
    const name = {
      transfer: ui("跨仓调拨", "Stock transfer"),
      purchase: ui("采购补货", "Purchase order"),
      "lost-reply": ui("调拨回执丢失", "Lost transfer receipt"),
    }[scenario];
    return { scenario, label: ui("DSH 本地模拟 ERP", "DSH local ERP simulation") + " · " + name };
  }
  if (appId && t.method === "POST" && t.input_field === "input")
    return { appId, label: ui("DSH 应用 ", "DSH app ") + appId + " · v" + revision };
}
const toolTarget = (t) => dshTool(t)?.label ?? t.url;
const toolMethod = (t) =>
  t.mcp_tool ? "MCP · " + (t.method === "GET" ? "只读" : "需审批") : t.method;
const toolLabel = (t) => toolMethod(t) + " · " + t.name;
function toolAuth(t) {
  const dsh = dshTool(t);
  if (dsh?.scenario) return ui("本地只读", "Local read only");
  if (dsh?.appId) return ui("按申请人授权", "Requester access");
  if (t.connection) return ({
    ready: ui("已授权 · 自动续期", "Auto-renew on"),
    due: ui("下次调用自动续期", "Renew on next call"),
    refreshing: ui("正在续期", "Renewing"),
    error: ui("授权异常 · 请重新连接", "Reconnect required"),
  })[t.connection.state] || ui("待核实", "Check access");
  return t.requires_token ? (t.has_token ? ui("已设令牌", "Token set") : "待授权") : "无需令牌";
}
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
  <p><code>${esc(toolMethod(t))}</code>　${esc(toolTarget(t))}</p>
  ${dshTool(t)?.appId ? `<small>${ui("批准后以申请人身份调用应用，可能写入外部业务系统。", "Approval calls this app as the requester and may write to external systems.")}</small>` : ""}
  ${t.mcp_tool ? "<small>远端工具名　<code>" + esc(t.mcp_tool) + "</code></small>" : ""}
  <small>${request} · ${t.preset ? ui("仅返回预置业务字段", "Only preset business fields") : t.result_pointer ? "提取 " + esc(t.result_pointer) : "返回全文"}</small>
  ${t.body_template && !preview ? `<pre>${esc(t.body_template)}</pre>` : ""}
  ${t.request_schema && !preview ? mappingInfo(t.request_schema, t.input_example) : ""}
  <small translate="no">${esc(t.description)}</small>
  ${t.requires_token && !t.has_token ? '<small class="error">请联系管理员在连接器中心设置令牌。</small>' : ""}</div>`;
}
function toolsPage() {
  const admin = state.me.role === "admin";
  const examples = `<details class="practice-api"><summary>${I("chevron-right", "chev")} 从一份示例接口文档开始</summary>
    <p>在项目目录执行 <code>python3 -B examples/business-api.py</code>。示例服务只在本机运行，停止后会清空练习工单。</p>
    <p>导入示例中的三个操作，保留完整响应。打开「工作流 → 模板」，选择「订单库存回执」，依次绑定订单与库存查询，发送预填的 FM1024。无需配置模型。</p>
    ${btn("载入示例 OpenAPI", "file-text", "demoSpec", "border")}
    <p>练习多参数和嵌套数组时，导入 <code>examples/parameters.yaml</code>，创建工作流后可修改预填的 JSON 样例。</p>
    <p>也可以连接示例 MCP 服务 <code>http://127.0.0.1:18793/mcp</code>，使用 stock_lookup 查询 SKU-7 的库存。</p>
    </details>`;
  return page(
    ui("连接器中心", "Connectors"),
    ui("从不同系统勾选查询和写入操作，再用对话设计流程。写入前须经人工审批。",
      "Combine lookups and a write across systems, then describe your workflow. Writes require approval."),
    connectorHub.render() + (admin ? examples : ""),
    !admin ? "" : '<div class="connector-actions">' +
      btn("导入 OpenAPI", "import", "openApi", "border") +
      btn("接入 MCP", "plug", "mcpConnect", "border") +
      btn("注册 HTTP 工具", "plus", "newTool", "border") +
      "</div>",
  );
}
function tokenInput(tool) {
  return field(
    tool?.preset === "instance" ? ui("钉钉应用令牌", "DingTalk app access token")
      : ["department","wecom_member"].includes(tool?.preset) ? ui("企业微信应用令牌", "WeCom access token")
      : ["approval", "task", "create_task", "feishu_department"].includes(tool?.preset) ? ui("飞书租户令牌", "Feishu tenant access token")
      : "Bearer 令牌",
    '<input type="password" id="toolToken" autocomplete="new-password" spellcheck="false" placeholder="只填写令牌本身">',
    ["department","wecom_member"].includes(tool?.preset)
      ? ui("仅在发往企业微信官方地址的查询串中加入此令牌，重启后需重新设置。", "Sent as a query parameter to WeCom only. Set again after restart.")
      : "令牌仅保存在运行时内存中，重启后需要重新设置。",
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
  connectorHub.resetFilter();
  $("dialog").close();
  await navigate(6);
  notify(ui("已注册操作。勾选后即可设计流程。", "Action registered. Select it to design a workflow."));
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
  const sample = !agent && dshTool(t)?.scenario ? "USB-C"
    : !agent && t.input_example?.length <= 4000 ? t.input_example : "";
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
        : orderPractice.isDemo(t) || dshTool(t)?.scenario
          ? ui("已创建本地练习工作流。试运行使用模拟数据。", "Practice workflow created. Runs use simulated data.")
          : "已创建工具工作流。试运行会发送真实请求。",
  );
}

function reviewSource(run) {
  return [
    run.source === "api" ? ui("已发布", "Published") : ui("试运行", "Trial run"),
    ui("工作流 #", "Workflow #") + esc(run.workflow),
    ui("运行 #", "Run #") + esc(run.id),
    run.owner && ui("申请人 ", "Applicant ") + esc(run.owner),
  ].filter(Boolean).join(" · ");
}
function updateReviewedRun(run) {
  syncChatRun(run);
  if (last?.id === run.id && !dirty) {
    last = run;
    if (side === "chat" || side === "trace") showSide();
  }
}

let displayedReview;
async function openReview(id) {
  const r = await api("/runs/" + id);
  const a = r.approval;
  if (!a) throw Error("本次运行没有审批请求。");
  updateReviewedRun(r);
  const waiting = r.status === "waiting";
  const canDecide = waiting && (r.can_decide || r.can_cancel);
  const progress = businessInbox.progressPanel(r);
  const recovery = businessInbox.recoveryPanel(r, state.approver_protected);
  const receipt = practiceReceipt(r, true);
  const write = businessInbox.writePanel(r, true);
  const edge = `${esc(a.node_id)} → ${esc(a.next)}`;
  const notice = fmApprovalNotice(a, id);
  // Only relabel the exact adapter endpoint. Never rewrite the submitted body.
  const target = dshTool(a.tool);
  const preview = target && a.preview?.startsWith(a.tool.method + " " + a.tool.url)
    ? a.preview.replace(a.tool.url, () => target.label)
    : a.preview;
  const request = write ? write.outerHTML +
    `<details><summary>${I("chevron-right", "chev")}${ui("工具与节点信息", "Tool and node details")}</summary>
    <small translate="no">${edge}</small>${toolInfo(a.tool, true)}</details>` : `${receipt}
  <h3>审批说明</h3><p class="story" translate="no">${esc(a.prompt)}</p>
  ${receipt ? "" : `<h3>原始问题</h3><p class="story" translate="no">${esc(r.question)}</p>`}
  ${receipt ? `<details><summary>${I("chevron-right", "chev")}${ui("核对模拟请求与工具", "Inspect simulated request and tool")}</summary><small>${edge}</small>` : ""}
  ${a.tool ? `<h3>目标工具 · <span translate="no">${esc(a.tool.name)}</span></h3>${toolInfo(a.tool, true)}` : ""}
  ${preview ? `<h3>请求预览</h3><pre id="requestPreview">${esc(preview)}</pre>` : ""}
  ${receipt ? "</details>" : ""}`;
  const details = `<div class="review-detail"><div class="spread"><b translate="no">${esc(r.flow.name)} · v${r.version}</b>${runTag(r)}</div>
  <p class="sm" translate="no">${reviewSource(r)}${receipt || write ? "" : " · " + edge}</p>
  ${progress?.outerHTML || ""}
  ${waiting && !canDecide ? `<p class="review-readonly">${ui("请等待当前审批人处理。你可以随时回到这里查看进度。", "Waiting for the current reviewer. Check back here for updates.")}</p>` : ""}
  ${r.can_decide && r.approval_stale ? `<p class="error">${esc(businessInbox.staleReason())}</p>` : ""}
  ${r.can_cancel ? `<p class="error">${ui("申请权限、流程或审批人已变更。请填写原因终止申请，不会发送业务请求。", "A reviewer is unavailable. Explain why you are closing this request. No write will be sent.")}</p>` : ""}
  ${request}
  ${notice ? `<h3>${esc(notice.title)}</h3><p class="${notice.warning ? "error" : "story"}">${esc(notice.label)}</p>${notice.text ? `<pre id="approvalMessage" translate="no">${esc(notice.text)}</pre>` : ""}` : ""}
  ${!a.preview ? `<h3>当前文本</h3><pre>${esc(a.text)}</pre>` : ""}
  ${
    canDecide
      ? field(
          r.can_cancel ? ui("终止原因（必填）", "Reason (required)") : "审批备注（可选）",
          '<textarea id="approvalNote" rows="2" maxlength="2000"></textarea>',
        ) +
        (state.approver_protected
          ? field(
              "审批口令",
              '<input id="approvalCredential" type="password" autocomplete="new-password">',
              "仅随本次审批请求提交。",
            )
          : "")
      : waiting ? "" : `${a.stages?.length ? "" : `<h3 translate="no">${[a.decision == null ? ui("审批状态", "Review status") : a.decision ? ui("已通过", "Approved") : businessInbox.workflowStatus(r),
          esc(r.reviewer || ""), a.decided_at && date(a.decided_at)].filter(Boolean).join(" · ")}</h3>
    ${a.note ? `<p class="story" translate="no">${esc(a.note)}</p>` : '<p class="story">无备注</p>'}`}
    ${r.status === "processing" ? '<p class="error">正在执行。若服务曾中断，请先核对外部系统的实际结果，系统不会自动重试。</p>' : ""}
    ${r.error ? `<p class="error">${esc(r.error)}</p>` : ""}
    ${r.answer && !receipt && !write ? `<h3>运行结果</h3><pre>${esc(r.answer)}</pre>` : ""}`
  }
  ${recovery?.outerHTML || ""}
  </div>`;
  displayedReview = r;
  showDialog(
    canDecide ? "审核请求" : waiting ? ui("审批进度", "Approval progress") : "审批详情",
    details,
    canDecide
      ? r.can_cancel ? btn(ui("终止申请", "Close request"), "x", "reject:" + id, "border error")
        : btn("拒绝", "x", "reject:" + id, "border error") +
          (r.approval_stale ? "" : btn(businessInbox.approveLabel(r), "check", "approve:" + id, "primary"))
      : btn("关闭", "", "close", "border") +
        (recovery ? btn(ui("确认核对结果", "Confirm outcome"), "check", "resolveRun:" + id, "primary") : ""),
  );
  businessInbox.bindRecovery($("dialog"));
  if (r.can_decide) businessInbox.bindDecision(r, $("dialog"), $("approvalNote"),
    q("#dialog .panelfoot [data-do^='approve:']"), q("#dialog .panelfoot [data-do^='reject:']"));
}
async function decide(id, approve, recovery = false) {
  if (state.me.role === "editor") throw Error("当前角色没有此权限");
  const run = displayedReview;
  if (run?.id !== id) throw Error(ui("请重新打开申请。", "Reopen the request."));
  const body = recovery ? businessInbox.recoveryBody(run, $("dialog"))
    : businessInbox.decisionBody(run, $("dialog"), approve, $("approvalNote").value);
  if (!recovery && state.approver_protected) {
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
  const control = buttons[recovery || approve ? 1 : 0];
  const title = control.textContent;
  control.textContent = ui("提交中…", "Submitting…");
  let result;
  try {
    result = await api("/runs/" + id + (recovery ? "/recovery" : "/decision"), "POST", body);
  } catch (e) {
    // Never retry a write after a transport error. A concurrent decision or
    // dropped connection may mean that the request already took effect.
    const current = await api("/runs/" + id).catch(() => null);
    if (businessInbox.changed(run, current)) {
      result = current;
    } else {
      buttons.forEach((b) => (b.disabled = false));
      control.textContent = title;
      throw e;
    }
  }
  if (displayedReview !== run || !dialog.open) return;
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
  if (tab === 7 || ["waiting", "processing", "failed"].includes(result.status))
    await openReview(id);
  else {
    const notice = fmApprovalNotice(result.approval, id);
    const status = businessInbox.workflowStatus(result);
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
        `<b translate="no">${esc(t.name)}</b>${toolInfo(t)}` +
          (t.connection ? `<p class="story">${ui("本操作当前使用企业应用授权。切换手动令牌或清空授权后，本操作将停止自动续期。共用授权的其他操作不受影响。", "Replacing or clearing this grant stops auto-renew for this action only.")}</p>` : "") + tokenInput(t),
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
      $("toolToken").value = "";
      await api("/tools/" + id + "/token", "PUT", { token });
      connectorHub.resetFilter();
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
    case "resolveRun":
      await decide(+id, false, true);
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
