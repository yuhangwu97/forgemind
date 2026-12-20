"use strict";

// Keep the import draft with this particular dialog. In particular, never
// copy a discovery token into generated HTML or a saved document.
window.connectorAction = (() => {
  const drafts = new WeakMap();
  const maxSpec = 1024 * 1024;
  const back = (key) => btn("返回", "", key, "border");
  const cancel = () => btn("取消", "", "close", "border");
  const startActions = (mcp) =>
    cancel() +
    (mcp
      ? btn("发现工具", "search", "discoverMcp", "primary")
      : btn("预览操作", "file-text", "previewApi", "primary"));
  const input = (attrs, value = "") =>
    "<input " + attrs + ' value="' + esc(value) + '">';
  const picker = (attrs, label, checked = false) =>
    '<label class="tool-check"><input type="checkbox" ' +
    attrs +
    (checked ? " checked" : "") +
    ">" +
    label +
    "</label>";

  function start(mcp) {
    const body = mcp
      ? field(
          "Streamable HTTP 地址",
          input(
            'id="mcpUrl" type="url" spellcheck="false" placeholder="https://example.com/mcp"',
          ),
          "仅连接可信的 HTTPS 或本机回环 HTTP 服务。",
        ) +
        field(
          "Bearer 令牌（可选）",
          '<input id="mcpToken" type="password" autocomplete="new-password" spellcheck="false">',
          "用于发现和调用工具。令牌只保留在内存中，重启后需重新设置。",
        ) +
        '<p class="story">发现工具会向该地址请求工具清单。选择并注册后才能在工作流中使用。</p>'
      : field(
          "选择接口文档",
          '<input type="file" id="specFile" accept=".json,.yaml,.yml">',
          "支持 OpenAPI 3.x 或 Swagger 2.0 的 JSON、YAML 文件，最大 1 MiB。",
        ) +
        field(
          "也可直接粘贴文档",
          '<textarea id="specText" rows="7" class="mono" spellcheck="false" placeholder="openapi: 3.0.3"></textarea>',
        ) +
        field(
          "服务器前缀（可选）",
          input(
            'id="specBase" type="url" spellcheck="false" placeholder="https://example.com/api"',
          ),
          "填写后覆盖文档中的服务器地址。预览只解析文档，不调用业务接口。",
        );
    showDialog(
      mcp ? "接入 MCP 服务" : "导入 OpenAPI / Swagger",
      '<div id="connectorSource">' +
        body +
        '</div><div id="connectorChoices" hidden></div><div id="connectorEdit" hidden></div>',
      startActions(mcp),
    );
  }

  function stage(id, footer) {
    q("#dialog .dialogError")?.remove();
    for (const name of ["connectorSource", "connectorChoices", "connectorEdit"])
      $(name).hidden = name !== id;
    q("#dialog .panelfoot").innerHTML = footer;
    q("#dialog .scroll").scrollTop = 0;
  }
  async function request(label, path, body) {
    const button = q("#dialog .panelfoot .primary");
    const content = button.innerHTML;
    const fields = all("#dialog input:enabled, #dialog textarea:enabled");
    fields.forEach((el) => (el.disabled = true));
    button.disabled = true;
    button.textContent = label;
    try {
      return await api(path, "POST", body);
    } finally {
      fields.forEach((el) => (el.disabled = false));
      button.disabled = false;
      button.innerHTML = content;
    }
  }
  async function previewApi() {
    const root = $("connectorSource");
    const file = $("specFile").files[0];
    let spec = $("specText").value;
    if (file && spec.trim())
      throw Error("请选择文件或粘贴文档，不能同时使用两种方式。");
    if (file) {
      if (file.size > maxSpec) throw Error("文件超过 1 MiB。");
      try {
        spec = new TextDecoder("utf-8", { fatal: true }).decode(
          await file.arrayBuffer(),
        );
      } catch {
        throw Error("无法读取文件，请使用 UTF-8 编码。");
      }
    }
    if (!root.isConnected) return;
    if (!spec.trim()) throw Error("请选择或粘贴接口文档。");
    if (new TextEncoder().encode(spec).length > maxSpec)
      throw Error("文档超过 1 MiB。");
    const base_url = $("specBase").value.trim();
    const data = await request(
      "解析中…",
      "/openapi/preview",
      base_url ? { spec, base_url } : { spec },
    );
    if (!root.isConnected || !$("dialog").open) return;
    drafts.set(root, data);
    const supported = data.operations.filter(
      (op) => op.registration && !op.reason,
    ).length;
    $("connectorChoices").innerHTML =
      '<p class="story">共 ' +
      data.operations.length +
      " 个操作，可导入 " +
      supported +
      " 个。每次最多选择 50 个。</p>" +
      (data.base_url
        ? '<p class="sm">服务器前缀　<code>' +
          esc(data.base_url) +
          "</code></p>"
        : "") +
      '<p class="sm">请逐项核对地址和参数。勾选后可以修改工具设置，导入后可为同一系统的操作批量设置令牌。</p>' +
      data.operations.map(operationRow).join("");
    stage(
      "connectorChoices",
      back("backApi") +
        (supported ? btn("导入所选工具", "", "importApi", "primary") : ""),
    );
  }
  function operationRow(op, i) {
    const reg = op.registration;
    const title =
      '<span><b translate="no">' +
      esc(op.name) +
      "</b><code>" +
      esc(op.method) +
      "　" +
      esc(reg?.url || op.path) +
      "</code></span>";
    if (!reg || op.reason)
      return (
        '<div class="api-row unavailable">' +
        title +
        '<p class="error">' +
        esc(op.reason || "此操作暂不支持导入。") +
        "</p></div>"
      );
    const fields = reg.request_schema
      ? mappingInfo(reg.request_schema, op.input_example)
      : reg.body_template
      ? field(
          "JSON 模板",
          '<textarea class="api-body mono" spellcheck="false" rows="4">' +
            esc(reg.body_template) +
            "</textarea>",
          "保持 JSON 对象结构，使用 {{input}} 引入当前文本，勿填密钥。",
        )
      : field(
          reg.path_param
            ? "路径参数"
            : reg.method === "GET"
              ? "查询参数"
              : "JSON 字段",
          input('class="api-input" spellcheck="false"', reg.input_field),
          reg.path_param ? "修改时自动同步路径占位符。" : "",
        );
    return (
      '<div class="api-row">' +
      picker('class="api-pick" value="' + i + '"', title) +
      '<div class="api-settings" hidden>' +
      '<div class="tool-pair">' +
      field("工具名称", input('class="api-name" maxlength="64"', reg.name)) +
      field(
        "响应提取位置",
        input(
          'class="api-pointer" spellcheck="false" placeholder="/data/result"',
          reg.result_pointer || "",
        ),
      ) +
      "</div>" +
      fields +
      field(
        "用途说明",
        '<textarea class="api-description" rows="2" maxlength="1000">' +
          esc(reg.description || "") +
          "</textarea>",
      ) +
      picker('class="api-auth"', "需要 Bearer 令牌", reg.requires_token) +
      "</div></div>"
    );
  }
  function mappedUrl(reg, field) {
    return reg.path_param
      ? reg.url.replace("{" + reg.input_field + "}", () => "{" + field + "}")
      : reg.url;
  }
  async function importApi() {
    const checked = all("#connectorChoices .api-pick:checked");
    if (!checked.length || checked.length > 50)
      throw Error("请勾选 1 到 50 个操作。");
    const draft = drafts.get($("connectorSource"));
    const batch = checked.map((box, i) => {
      const row = box.closest(".api-row");
      const value = (name) =>
        row.querySelector(".api-" + name)?.value.trim() || "";
      const reg = draft.operations[+box.value].registration;
      const name = value("name"),
        input_field = value("input"),
        body_template = value("body");
      if (!name || (!input_field && !body_template && !reg.request_schema))
        throw Error("第 " + (i + 1) + " 项缺少名称、输入字段或请求模板。");
      return {
        name,
        url: mappedUrl(reg, input_field),
        method: reg.method,
        description: value("description"),
        input_field,
        body_template,
        request_schema: reg.request_schema,
        output_fields: reg.output_fields,
        path_param: reg.path_param,
        result_pointer: value("pointer"),
        requires_token: row.querySelector(".api-auth").checked,
      };
    });
    const saved = await request("导入中…", "/tools/import", { tools: batch });
    connectorHub.resetFilter();
    $("dialog").close();
    await navigate(6);
    notify(
      "已导入 " +
        saved.length +
        " 个工具。" +
        (saved.some((t) => t.requires_token)
          ? "请为需要鉴权的工具设置令牌。"
          : ""),
    );
  }

  async function discoverMcp() {
    const root = $("connectorSource");
    const url = $("mcpUrl").value.trim(),
      token = $("mcpToken").value.trim();
    if (!url) throw Error("请输入 MCP 服务地址。");
    const data = await request(
      "发现中…",
      "/mcp/discover",
      token ? { url, token } : { url },
    );
    if (!root.isConnected || !$("dialog").open) return;
    if (!data.tools.length) throw Error("此 MCP 服务未返回可用工具。");
    drafts.set(root, data);
    $("connectorChoices").innerHTML =
      '<p class="story">已发现 ' +
      data.tools.length +
      " 个工具。请选择一个并核对参数与权限。</p><code>" +
      esc(data.url) +
      "</code>" +
      data.tools
        .map((t, i) =>
          item(
            '<span translate="no">' + esc(t.name) + "</span>",
            t.description ? '<span translate="no">' + esc(t.description) + "</span>" : "无说明",
            "plug",
            "chooseMcp:" + i,
          ),
        )
        .join("");
    stage("connectorChoices", back("backMcp"));
  }
  function chooseMcp(index) {
    const draft = drafts.get($("connectorSource"));
    const t = draft.tools[index];
    draft.choice = index;
    const schema = t.inputSchema || {};
    const first =
      schema.required?.[0] || Object.keys(schema.properties || {})[0] || "";
    $("connectorEdit").innerHTML =
      '<h3 translate="no">' +
      esc(t.name) +
      "</h3><code>" +
      esc(draft.url) +
      "</code>" +
      picker('id="mcpReadonly"', "我已确认工具只读，允许免审批及 Agent 查询") +
      '<p class="sm">' +
      (t.readOnlyHint ? "此服务声明该工具只读，请自行核实。" : "") +
      "默认每次调用前都需审批。</p>" +
      "<details open><summary>" +
      I("chevron-right", "chev") +
      " 参数定义</summary><pre>" +
      esc(JSON.stringify(schema, null, 2)) +
      "</pre></details>" +
      '<div class="tool-pair">' +
      field(
        "本机工具名称",
        input('id="mcpName" maxlength="64"', [...t.name].slice(0, 64).join("")),
      ) +
      field(
        "参数名",
        input('id="mcpInput" spellcheck="false" placeholder="query"', first),
      ) +
      "</div>" +
      field(
        "用途说明",
        '<textarea id="mcpDescription" maxlength="1000" rows="2">' +
          esc([...(t.description || "")].slice(0, 1000).join("")) +
          "</textarea>",
      ) +
      field(
        "多字段 JSON 模板（可选）",
        '<textarea id="mcpBody" class="mono" rows="3" spellcheck="false" placeholder=\'{"query":"{{input}}","limit":10}\'></textarea>',
        "模板优先，留空时按上方参数名传递当前文本。请按参数定义填写，使用 {{input}} 表示当前文本，勿填密钥。",
      ) +
      field(
        "响应提取位置（可选）",
        input('id="mcpPointer" placeholder="/data/result" spellcheck="false"'),
        "优先返回 structuredContent，否则用换行拼接文本块。可用 JSON Pointer 提取字段。",
      );
    stage(
      "connectorEdit",
      back("mcpList") + btn("注册工具", "check", "saveMcp", "primary"),
    );
  }
  async function saveMcp() {
    const draft = drafts.get($("connectorSource"));
    const tool = draft.tools[draft.choice];
    const token = $("mcpToken").value.trim();
    const body_template = $("mcpBody").value.trim();
    const reg = {
      name: $("mcpName").value.trim(),
      description: $("mcpDescription").value.trim(),
      url: draft.url,
      mcp_tool: tool.name,
      method: $("mcpReadonly").checked ? "GET" : "POST",
      input_field: body_template ? "" : $("mcpInput").value.trim(),
      body_template,
      result_pointer: $("mcpPointer").value.trim(),
      requires_token: !!token,
    };
    if (!reg.name || (!reg.input_field && !body_template))
      throw Error("请填写工具名称和参数名或 JSON 模板。");
    if (token) reg.token = token;
    await request("注册中…", "/tools", reg);
    connectorHub.resetFilter();
    $("dialog").close();
    await navigate(6);
    notify(
      reg.method === "GET"
        ? "已注册只读 MCP 工具。"
        : "已注册 MCP 工具。调用前需要人工审批。",
    );
  }

  document.addEventListener("input", (e) => {
    const el = e.target;
    if (!el.closest("#connectorSource, #connectorChoices, #connectorEdit"))
      return;
    q("#dialog .dialogError")?.remove();
    if (el.id === "mcpUrl") $("mcpToken").value = "";
    if (el.id === "mcpBody") $("mcpInput").disabled = !!el.value.trim();
    if (el.classList.contains("api-pick")) {
      el.closest(".api-row").querySelector(".api-settings").hidden =
        !el.checked;
      const count = all(".api-pick:checked").length;
      q('[data-do="importApi"]').textContent =
        "导入所选工具" + (count ? "（" + count + "）" : "");
      for (const box of all(".api-pick"))
        box.disabled = count >= 50 && !box.checked;
    }
    if (el.classList.contains("api-input")) {
      const row = el.closest(".api-row");
      const op = drafts.get($("connectorSource")).operations[
        +row.querySelector(".api-pick").value
      ];
      row.querySelector("code").textContent =
        op.method + "　" + mappedUrl(op.registration, el.value.trim());
    }
  });
  return async function connectorAction(key, id) {
    switch (key) {
      case "openApi":
        start(false);
        break;
      case "mcpConnect":
        start(true);
        break;
      case "previewApi":
        await previewApi();
        break;
      case "importApi":
        await importApi();
        break;
      case "backApi":
      case "backMcp":
        stage("connectorSource", startActions(key === "backMcp"));
        break;
      case "discoverMcp":
        await discoverMcp();
        break;
      case "chooseMcp":
        chooseMcp(+id);
        break;
      case "mcpList":
        stage("connectorChoices", back("backMcp"));
        break;
      case "saveMcp":
        await saveMcp();
        break;
      default:
        return connectorHub.action(key, id);
    }
    return true;
  };
})();

// Labels are for people. Grants and workflow bindings always use immutable
// operation IDs, and the server rechecks every target independently.
const connectorHub = (() => {
  const admin = () => state.me.role === "admin";
  const available = (t) => !t.requires_token || (t.has_token && t.connection?.state !== "error");
  const read = (t) => t.method === "GET";
  const demo = (t) => orderPractice.isDemo(t) || !!dshTool(t)?.scenario;
  const reserved = (t) => demo(t) || !!dshTool(t);
  const origin = (t) => new URL(t.url).origin;
  const key = (t) => t.gateway ? "business:" + t.gateway.base_url
    : dshTool(t)?.scenario ? "dsh-demo"
    : ["department","wecom_member"].includes(t.preset) ? origin(t) + " · WeCom"
    : t.preset === "instance" ? origin(t) + " · DingTalk"
    : ["feishu_department", "approval", "task", "create_task","bitable_get","bitable_create"].includes(t.preset) ? origin(t) + " · Feishu" : origin(t);
  const canProbe = (t) => !reserved(t) && read(t) && !t.mcp_tool;
  const checks = new Map();
  let selection = new Set(), previousScope, term = "", filter = "";
  const resetFilter = () => { term = ""; filter = ""; };

  function presets() {
    return {
      feishu: {
        name: ui("飞书", "Feishu"), icon: "send",
        caption: ui("多维表格 · 部门 · 审批 · 任务", "Base · Departments · Approvals · Tasks"),
        grant: ui("飞书租户令牌", "Feishu tenant access token"),
        help: ui("使用本企业应用的 tenant_access_token，按所选操作分别授权。", "Use a tenant_access_token with the required scopes."),
        actions: ["feishu_department", "approval", "task", "create_task","bitable_get","bitable_create"],
      },
      dingtalk: {
        name: ui("钉钉", "DingTalk"), icon: "circle-check",
        caption: ui("查审批进度与结论", "Approval decisions"),
        grant: ui("钉钉应用令牌", "DingTalk app access token"),
        help: ui("使用开通审批查询权限的企业应用 accessToken。", "Use an enterprise app accessToken with permission to read approvals."),
        actions: ["instance"],
      },
      wecom: {
        name: ui("企业微信", "WeCom"), icon: "workflow",
        caption: ui("部门 · 成员激活状态", "Departments · Member status"),
        grant: ui("企业微信应用令牌", "WeCom access token"),
        help: ui("使用可访问所选通讯录范围的应用 access_token。仅在发往企业微信官方地址时加入查询串。", "Use an access_token with the required directory access. Sent as a query parameter to WeCom only."),
        actions: ["department", "wecom_member"],
      },
      register: {
        name: ui("客户需求台账", "Client requests"), icon: "file-text",
        caption: ui("按编号查项目和标题", "Look up a request"),
        grant: ui("台账服务令牌", "Register token"),
        help: ui("使用已启动的只读客户台账服务的独立密钥。", "Use the dedicated key from the running read-only register service."),
        actions: ["request"],
      },
      loopforge: {
        name: "LoopForge", icon: "layers",
        caption: ui("查项目知识、建交付单", "Knowledge and delivery"),
        grant: ui("项目工作区令牌", "Workspace token"),
        help: ui("使用已连接项目的工作区令牌，建议先用沙箱项目。", "Use a connected project's workspace token. Start in a sandbox."),
        actions: ["knowledge", "delivery"],
      },
      followup: {
        name: ui("客户回访台账", "Follow-ups"), icon: "workflow",
        caption: ui("按交付单登记回访", "Plan a follow-up"),
        grant: ui("回访台账令牌", "Follow-up service token"),
        help: ui("使用客户回访服务的独立密钥。", "Use the dedicated token for the follow-up service."),
        actions: ["contact"],
      },
    };
  }
  const presetFamily = (op) => op.preset && Object.values(presets()).find((s) => s.actions.includes(op.preset));
  function presetCards() {
    return nativeMarketplace.cards(presets(), available) + `<section class="gw-launch">
      <div><b>${ui("业务网关","Business gateway")}</b><small>${ui("按场景接入客户服务、费用报销和员工入职，先验证查询，再搭建应用。","Connect customer service, expenses or onboarding. Check the lookups before building an app.")}</small></div>
      ${btn(ui("接入业务网关","Connect gateway"),"plug","gwOpen","primary")}
    </section><details class="native-examples"><summary>${ui("更多预置服务 · 客户需求、项目交付与回访", "More services · Requests, deliveries and follow-ups")}</summary>
    <section class="preset-cards" aria-label="${ui("预置连接器", "Preset connectors")}">
      ${Object.entries(presets()).filter(([id])=>!nativeMarketplace.supports(id)).map(([id, item]) =>
        `<button data-do="presetOpen:${id}">${I(item.icon, "blue")}
          <span><b>${item.name}</b><small>${item.caption}</small></span>${I("chevron-right", "muted")}</button>`).join("")}
    </section></details><div class="managed-import">
      <span>${ui("已有金蝶、用友或内部系统？", "Kingdee, Yonyou or another internal system?")}</span>
      ${btn(ui("查看自定义接口接入方式", "Custom API setup"), "", "erpGateway", "blue")}
    </div>`;
  }

  // The two official credential fields are only sent to our server. It pins
  // the grant host. An optional OAuth gateway must share the registered origin.
  const identities = () => ({
    feishu: ["App ID", "App Secret", ui("从飞书开放平台的企业自建应用获取，应用需已发布并开通所选权限。", "Use a published custom Feishu app with the required scopes.")],
    dingtalk: ["AppKey", "AppSecret", ui("从钉钉开放平台的企业内部应用获取，需开通审批实例读取权限。", "Use a DingTalk internal app allowed to read approvals.")],
    wecom: ["CorpID", "Secret", ui("填写企业 ID 和自建应用密钥，核对企业可信 IP 与部门可见范围。", "Use the corporation ID and app secret. Check trusted IPs and department access.")],
    oauth2: ["Client ID", "Client Secret", ui("仅支持 OAuth 2.0 客户端凭据模式，使用 HTTP Basic。请核对网关归属。", "OAuth 2.0 client credentials with HTTP Basic only. Verify the gateway first.")],
  });
  function grantSystem(t) {
    if (!t.requires_token || t.mcp_tool || reserved(t)) return "";
    if (!t.preset) return "oauth2";
    return Object.keys(identities()).find((k) => presets()[k]?.actions.includes(t.preset)) || "";
  }
  function appFields(system, host) {
    const [id, secret, hint] = identities()[system];
    const gateway = system === "oauth2"
      ? field(ui("授权地址", "Token endpoint"),
          select("grantURL", ["/oauth/token","/oauth2/token","/connect/token"].map((suffix)=>[host+suffix, host+suffix]), host+"/oauth/token")) +
        field(ui("权限范围（可选）", "Scope (optional)"),
          '<input id="grantScope" autocomplete="off" maxlength="512" spellcheck="false">', ui("多项权限用空格分隔。", "Separate scopes with spaces.")) : "";
    return `<div class="grant-fields">
      <p class="sm">${hint}</p>${gateway}
      <div class="tool-pair">
        ${field(id, '<input id="grantClient" autocomplete="off" spellcheck="false" maxlength="256">')}
        ${field(secret, '<input id="grantSecret" type="password" autocomplete="new-password" spellcheck="false" maxlength="1024">')}
      </div>
      <small>${ui("保存时会向该系统申请访问令牌。凭据仅留在本次服务内存，调用时按需续期，重启后需重新授权。", "Saving requests an access token. Credentials stay in process memory and refresh on demand. Reconnect after restart.")}</small>
      </div>`;
  }
  function grantInput() {
    const client_id=$("grantClient").value.trim(), client_secret=$("grantSecret").value;
    if (!client_id || !client_secret || /\s/.test(client_secret))
      throw Error(ui("请填写应用标识和密钥，密钥不能有空格或换行。", "Enter both app credentials. Avoid spaces and line breaks in the secret."));
    const grant={client_id,client_secret};
    if ($("grantURL")) {grant.token_url=$("grantURL").value; grant.scope=$("grantScope").value.trim();}
    $("grantSecret").value="";
    return grant;
  }
  function authOptions(system, family) {
    const manual=field(family.grant + ui("（可稍后设置）", " (optional)"),
      '<input id="presetToken" type="password" autocomplete="new-password" spellcheck="false" maxlength="4096">',
      family.help + ui(" 请勿在此填写应用密钥。令牌仅留在内存中，失效或重启后需更新。", " Do not enter an app secret here. Tokens stay in memory until restart.")) +
      `<p class="sm">${ui("只登记操作，不访问业务系统。", "Registers the actions without calling the system.")}</p>`;
    if (!system.fixed) return manual;
    return field(ui("如何连接", "Connection method"), select("grantMode", [
      ["app", ui("企业应用授权 · 自动续期", "Enterprise app · auto-renew")],
      ["manual", ui("使用已有令牌或稍后授权", "Use a token or set up later")]
    ],"app")) + `<div id="appFields">${appFields(system.id,system.origin)}</div><div id="manualFields" hidden>${manual}</div>`;
  }

  const drafts = new WeakMap();
  async function openPreset(id) {
    const family = presets()[id];
    const root = $("connectionCatalog");
    const catalog = await api("/tools/presets");
    if (!root?.isConnected || $("dialog").open) return;
    const system = catalog.systems.find((s) => s.id === id);
    const operations = catalog.actions.filter((op) => op.system === id);
    if (!system || !family || !operations.length) throw Error(ui("预置系统不可用", "Preset unavailable"));
    const addr = system.fixed ? `<code class="hub-origin">${esc(system.origin)}</code>`
      : field(ui("服务地址", "Service origin"),
        `<input type="url" id="presetOrigin" maxlength="255" spellcheck="false" autocomplete="off" value="${esc(system.origin)}">`,
        ui("仅填写协议、主机和端口。请确认服务归属，不要粘贴令牌或路径。", "Use only the scheme, host and port. Verify the service owner. Exclude tokens and paths."));
    showDialog(ui("接入", "Connect") + " " + family.name,
      `<section id="presetSetup">
        ${addr}${nativeMarketplace.guide(id)}
        <b>${ui("团队需要做什么？", "What should your team be able to do?")}</b>
        <div class="preset-ops">${operations.map((op) => `<label class="tool-check">
          <input type="checkbox" name="presetPick" value="${esc(op.id)}">
          <span><b>${esc(op.name)}</b> ${tag(op.method === "GET" ? ui("查询", "Lookup") : ui("审批后写入", "Reviewed write"), op.method === "GET")}
            <small>${esc(op.description)}</small><code>${esc(op.method + " " + op.path)}</code>
            <small class="preset-exists" hidden>${ui("该地址已有操作，请到列表中核对。", "Already registered at this address. Review the existing entry.")}</small>
          </span></label>${nativeMarketplace.existing(op,available)}`).join("")}</div>
        ${id==="feishu" ? nativeMarketplace.tableSetup() : ""}
        <div id="presetAssignee" hidden>${field(ui("指派给", "Assign all tasks to"),
          '<input id="presetOwner" autocomplete="off" maxlength="80" spellcheck="false" placeholder="ou_…">',
          ui("填写当前飞书应用中的负责人 Open ID，审批后将向此人创建任务。", "The assignee's Open ID in this Feishu app. Approved tasks will go to this person."))}</div>
        <div id="presetAccess">
          ${id === "feishu" ? `<div id="feishuScope" hidden>${field(ui("飞书开放部门 ID", "Feishu open department IDs"),
            '<textarea id="presetDepartments" autocomplete="off" rows="2" maxlength="4224" spellcheck="false" placeholder="od-…"></textarea>',
            ui("只填获准共享的 od- 编号，最多 64 个，用空格或逗号分隔。保存后范围固定，使用该字段的填表人可见。","Enter up to 64 approved od- IDs separated by spaces or commas. The saved scope is fixed and visible to applicants using this field."))}</div>` : ""}
          ${id === "wecom" ? field(ui("允许团队查询的部门编号", "Department IDs your team may query"),
            '<input id="presetDepartments" autocomplete="off" maxlength="1100" spellcheck="false" placeholder="8, 12">',
            ui("最多 64 个正整数，以逗号或空格分隔。此列表对设计者和使用该字段的申请人可见，保存后不能扩大范围。", "Up to 64 positive integers, separated by commas or spaces. Designers and applicants who use this field can see the list. The scope is fixed once saved.")) : ""}
          ${authOptions(system, family)}
        </div>
      </section>`,
      cancel() + btn(ui("查看已接入操作", "Show existing"), "", "presetExisting", "border")
        + btn(ui("保存连接", "Save connection"), "check", "presetSave", "primary"));
    drafts.set($("presetSetup"), {system, operations});
    refreshPreset();
  }

  function readPreset() {
    const {system, operations} = drafts.get($("presetSetup"));
    const url = system.fixed ? system.origin : $("presetOrigin").value.trim().replace(/\/$/, "");
    return {system, operations, url};
  }
  function refreshPreset() {
    const {operations, url} = readPreset();
    const boxes = all("#presetSetup input[name=presetPick]");
    // Existing actions retain their identity and current grant. Registering
    // a second operation must never silently rotate another one's token.
    boxes.forEach((box, index) => {
      const action = operations[index];
      const exists = tools.some((t) => t.method === action.method && !t.mcp_tool && t.url === url + action.path);
      box.disabled = exists;
      if (exists) box.checked = false;
      box.closest("label").querySelector(".preset-exists").hidden = !exists ||
        (nativeMarketplace.supports(action.system) && tools.some(t => t.preset === action.id));
    });
    const available = boxes.filter((b) => !b.disabled);
    if (available.length === 1 && operations.length === 1 && !available[0].dataset.defaulted) {
      available[0].checked = true;
      available[0].dataset.defaulted = "1";
    }
    nativeMarketplace.refreshTable(boxes);
    $("presetAssignee").hidden = !boxes.some((b) => b.value === "create_task" && b.checked);
    if ($("presetAssignee").hidden) $("presetOwner").value = "";
    if ($("feishuScope")) {
      $("feishuScope").hidden = !boxes.some(b=>b.value==="feishu_department" && b.checked);
      if ($("feishuScope").hidden) $("presetDepartments").value = "";
    }
    $("presetAccess").hidden = !available.length;
    q('#dialog [data-do="presetSave"]').hidden = !available.length;
    q('#dialog [data-do="presetExisting"]').hidden = available.length === boxes.length && !tools.some(t=>t.bitable && operations.some(op=>op.id===t.preset));
  }
  document.addEventListener("close", (event)=>{
    if(event.target.id==="dialog" && !event.target.open)
      for(const input of event.target.querySelectorAll('input[type="password"]')) input.value="";
  }, true);
  document.addEventListener("input", (event) => {
    const el = event.target;
    if (!el.closest("#presetSetup")) return;
    q("#dialog .dialogError")?.remove();
    if (el.id === "grantMode") {
      $("appFields").hidden=el.value!=="app";
      $("manualFields").hidden=el.value==="app";
      $("presetToken").value=$("grantSecret").value="";
    }
    if (el.id === "presetOrigin") $("presetToken").value = "";
    if (el.id === "presetOrigin" || el.name === "presetPick") refreshPreset();
  });
  function showExisting() {
    const {url} = readPreset();
    $("dialog").close();
    filter = $("hubFilter").value = "";
    term = $("hubSearch").value = url;
    refreshRows();
  }
  async function installPreset() {
    const root = $("presetSetup");
    const {system, url} = readPreset();
    const actions = all("#presetSetup input[name=presetPick]:checked").map((b) => b.value);
    if (!actions.length) throw Error(ui("请至少勾选一个操作。", "Select at least one action."));
    if (!url) throw Error(ui("请填写服务地址。", "Enter the service origin."));
    const assignee = $("presetOwner").value.trim();
    if (actions.includes("create_task") && !assignee)
      throw Error(ui("请填写飞书任务负责人的 Open ID。", "Enter the assignee's Feishu Open ID."));
    const department_ids = $("presetDepartments")?.value.trim().split(/[\s,，]+/).filter(Boolean) || [];
    if (actions.includes("feishu_department") && (!department_ids.length || department_ids.length > 64 ||
      new Set(department_ids).size !== department_ids.length || department_ids.some(id=>!/^od-[a-zA-Z0-9_-]{1,61}$/.test(id))))
      throw Error(ui("请填写 1 至 64 个不同的 od- 开放部门编号。","Enter 1–64 distinct open department IDs beginning with od-."));
    if (system.id === "wecom" && (!department_ids.length || department_ids.length > 64 ||
      new Set(department_ids).size !== department_ids.length || department_ids.some((v) => !/^[1-9][0-9]{0,14}$/.test(v))))
      throw Error(ui("请填写 1 至 64 个不同的正整数部门编号，每个最多 15 位，不能以 0 开头。", "Enter 1–64 distinct department IDs, each 1–15 digits with no leading zero."));
    const bitable = nativeMarketplace.readTable(actions);
    const application = $("grantMode")?.value === "app" ? grantInput() : undefined;
    const token = application ? "" : $("presetToken").value.trim();
    $("presetToken").value = "";
    const controls = all("#dialog button:enabled,#dialog input:enabled,#dialog select:enabled,#dialog textarea:enabled");
    controls.forEach((el) => { el.disabled = true; });
    let result;
    try {
      result = await api("/tools/presets", "POST", { system: system.id, actions, origin: url, assignee, token, department_ids, application, bitable });
    } finally {
      controls.forEach((el) => { el.disabled = false; });
    }
    if (!root.isConnected || !$("dialog").open) return;
    $("dialog").close();
    resetFilter();
    await navigate(6);
    const installed = result.tools.map((op) => registeredTool(op.id)).filter(Boolean);
    if (!installed.length) return;
    if (!token && !application) {
      term = $("hubSearch").value = url;
      refreshRows();
      return notify(ui("已登记。设置令牌后即可验证查询和设计流程。", "Registered. Add a token before checking or designing."));
    }
    const issue = selectionIssue([...chosen(), ...installed]);
    if (issue) return notify(ui("已登记。", "Registered. ") + issue);
    installed.forEach((op) => selection.add(op.id));
    refreshRows();
    const firstRead = installed.find(canProbe);
    if (firstRead) probeDialog(firstRead);
    else notify(ui("已勾选新操作。审批前不会发送写入请求。", "New actions selected. Writes require approval."));
  }

  function systemName(t) {
    if (orderPractice.isDemo(t)) return ui("订单演练", "Order practice");
    if (dshTool(t)) return demo(t) ? ui("DSH 库存演练", "DSH practice") : ui("DSH 应用", "DSH apps");
    return t.system_name || presetFamily(t)?.name || new URL(t.url).host;
  }
  function group(list) {
    const groups = new Map();
    for (const t of list) {
      const k = key(t);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(t);
    }
    return [...groups.values()].sort(([a], [b]) => Number(demo(a)) - Number(demo(b)));
  }
  const chosen = () => [...selection].map(registeredTool).filter(Boolean);
  function render() {
    const scope = designerAction.connectionScope();
    if (scope !== previousScope || !$("connectionCatalog")) {
      selection = new Set(scope || []);
      previousScope = scope;
      resetFilter();
    }
    for (const t of [...selection]) if (!registeredTool(t)) selection.delete(t);
    // The server clears these process-local checks when the binding changes.
    checks.clear();
    for (const t of tools) if (t.last_probe)
      checks.set(t.id, { ...t.last_probe, time:date(t.last_probe.checked_at) });
    const choices = [
      ["", ui("全部操作", "All actions")], ["read", ui("查询", "Lookups")],
      ["write", ui("审批后写入", "Reviewed writes")],
      ["missing", ui("待授权", "Token needed")],
      ["failed", ui("验证未通过", "Check failed")],
      ["chosen", ui("已勾选", "Selected")], ["demo", ui("本地模拟", "Simulations")],
    ];
    const placeholder = ui("搜索系统、操作或用途", "Search systems and actions");
    return `<section id="connectionCatalog">
      ${admin() ? presetCards() : ""}
      <div id="hubSelection" class="spread" aria-live="polite">${summary()}</div>
      ${tools.length ? `<div class="hub-filter flex">
        <label class="grow">${I("search", "muted")}<input id="hubSearch" type="search" autocomplete="off"
          placeholder="${placeholder}" aria-label="${placeholder}" value="${esc(term)}"></label>
        <label>${select("hubFilter", choices, filter).replace("<select ", '<select aria-label="' + ui("筛选操作", "Filter actions") + '" ')}</label>
      </div>` : ""}
      <div id="hubResults">${results()}</div>
    </section>`;
  }
  function summary() {
    const list = chosen();
    const systems = group(list);
    const missing = list.filter((t) => !available(t));
    const live = tools.filter((t) => !demo(t));
    const scope = list.length
      ? ui(`已选 ${systems.length} 个系统的 ${list.length} 个操作`, `Selected ${list.length} actions from ${systems.length} systems`)
      : live.length ? ui(`${group(live).length} 个系统 · ${live.length} 个业务操作`, `${group(live).length} systems · ${live.length} actions`)
      : ui("接入第一个业务系统", "Connect your first system");
    const hint = missing.length ? ui("请先为已选操作设置令牌，或移除待授权操作。", "Configure a token or remove unavailable actions.")
      : list.filter((t) => !read(t)).length > 1 ? ui("已选多个写入候选，设计时请指定本次流程唯一的写入目标。", "Several writes selected. Choose one destination in the designer.")
      : list.length ? list.map((t) => t.name).join(" · ")
      : live.length ? ui("勾选候选操作，设计时确认查询顺序和一个写入目标。", "Select candidates, then confirm lookup order and one write in the designer.")
      : admin() ? ui("选上方的预置系统，或导入其他业务系统的接口文档。", "Choose a preset above or import an API specification.")
      : ui("管理员接入系统后，你就可以在这里选择操作。", "Ask your admin to connect a system.");
    return `<div class="grow"><b>${scope}</b><p translate="no" class="sm ${missing.length ? "error" : ""}">${esc(hint)}</p></div>
      <div class="hub-actions">
        ${list.length ? btn(ui("清空选择", "Clear"), "", "hubReset") : ""}
        ${list.length
          ? btn(ui("用所选操作设计", "Design with selection"), "spark", "hubDesign", "primary")
          : designerAction.connecting()
            ? btn(ui("继续设计", "Resume design"), "spark", "hubResume", "primary")
            : btn(ui("描述需求", "Describe a task"), "spark", "designer", "primary")}
      </div>`;
  }
  function matches(t) {
    const search = [systemName(t), t.name, t.url, t.description, t.mcp_tool].join(" ").toLowerCase();
    if (!search.includes(term.trim().toLowerCase())) return false;
    switch (filter) {
      case "read": return read(t);
      case "write": return !read(t);
      case "missing": return !available(t);
      case "failed": return t.connection?.state === "error" || checks.get(t.id)?.ok === false;
      case "chosen": return selection.has(t.id);
      case "demo": return demo(t);
      default: return true;
    }
  }
  function results() {
    if (!tools.length) return "";
    const items = group(tools).map((system) => {
      const rows = system.filter(matches);
      if (!rows.length) return "";
      const t = system[0];
      const editable = admin() && !reserved(t);
      const tokens = system.filter((op) => op.requires_token);
      const needs = tokens.filter((op) => !available(op)).length;
      const source = reserved(t) ? "" : `<code>${esc(t.gateway?.base_url || origin(t))}</code>`;
      const gateway = admin() && t.gateway ? [...new Map(system.map(op => [op.gateway.scenario,op])).values()]
        .map(op => btn(enterpriseGateway.title(op.gateway.scenario) + ui(" · 验证与搭建"," · Verify & build"),"activity","gwManage:"+op.id,"blue")).join("") : "";
      return `<section class="hub-group">
        <header class="spread">
          <div class="grow">
            <strong translate="no">${esc(systemName(t))}</strong>
            ${demo(t) ? tag(ui("本地模拟", "Simulation")) : ""}
            ${needs ? `<small class="error">${ui(`${needs} 项待授权`, `${needs} need tokens`)}</small>` : ""}
            ${source}
          </div>
          ${editable ? `<div class="hub-actions">
            ${btn(ui("系统名称", "Name system"), "", "hubName:" + t.id)}
            ${grantSystem(t) !== "wecom" && tokens.filter(op => !op.gateway?.managed).length > 1 ? btn(ui("批量设置令牌", "Batch tokens"), "", "hubGrant:" + t.id) : ""}
          </div>` : ""}
        </header>
        ${gateway ? `<div class="hub-actions gw-entry">${gateway}</div>` : ""}
        ${rows.sort((a,b) => Number(read(b)) - Number(read(a))).map(row).join("")}
      </section>`;
    }).join("");
    return items || `<div class="empty">${ui("没有匹配的操作。", "No matching actions.")}
      ${btn(ui("查看全部", "Show all"), "", "hubAll", "blue")}</div>`;
  }
  function fieldHint(t) {
    if (reserved(t)) return "";
    const incoming = t.request_schema
      ? Object.values(t.request_schema).flatMap((spec) => Object.keys(spec.properties || {}).filter((name) => spec.properties[name].const === undefined))
      : t.input_field ? [t.input_field] : [];
    const outgoing = (t.output_fields || [])
      .filter((path) => !t.result_pointer || path === t.result_pointer || path.startsWith(t.result_pointer + "/"))
      .map((path) => path.split("/").pop().replaceAll("~1", "/").replaceAll("~0", "~"));
    function names(fields) {
      const unique = [...new Set(fields)];
      return unique.slice(0, 4).map((name) => inputFields.label({ name })).join(ui("、", ", ")) +
        (unique.length > 4 ? ui("等", "…") : "");
    }
    const hint = [incoming.length ? ui("输入 ", "Input ") + names(incoming) : "",
      outgoing.length ? ui("返回 ", "Returns ") + names(outgoing) : ""].filter(Boolean).join(" · ");
    return hint ? `<small translate="no">${esc(hint)}</small>` : "";
  }
  function row(t) {
    const granted = available(t);
    const check = checks.get(t.id);
    const badge = read(t) ? ui("查询", "Lookup") : ui("审批后写入", "Reviewed write");
    const auth = t.gateway?.managed ? (granted ? ui("服务器托管","Server-managed") : ui("待恢复托管授权","Managed access unavailable"))
      : t.connection ? toolAuth(t) : !granted ? ui("待授权", "Token needed") : t.requires_token ? ui("已设令牌", "Token set")
      : dshTool(t)?.appId ? ui("按申请人授权", "Requester access") : "";
    return `<article class="hub-row">
      <div class="hub-data">
        <label class="hub-pick"><input type="checkbox" name="hubPick" value="${t.id}"
          ${selection.has(t.id) ? "checked" : granted ? "" : "disabled"}>
          <span translate="no">${esc(t.name)}</span>
        </label>
        ${tag((t.mcp_tool ? "MCP · " : "") + badge, read(t))}
        ${auth ? `<small class="${granted ? "" : "error"}">${auth}</small>` : ""}
        ${check ? probeSummary(check) : ""}
      </div>
      <div class="hub-actions">
        ${admin() && t.gateway?.managed ? btn(ui("解除托管","Unlink"),"", "gwUnlink:"+t.id,"blue")
          : admin() && t.requires_token ? grantSystem(t)
          ? btn(t.connection ? ui("管理授权", "Manage access") : ui("连接授权", "Authorize"), "", "hubConnect:" + t.id, "blue")
          : btn(t.has_token ? "更新令牌" : "设置令牌", "", "toolToken:" + t.id, "blue") : ""}
        ${admin() && canProbe(t) && granted ? btn(ui("验证查询", "Check lookup"), "activity", "hubProbe:" + t.id, "border") : ""}
        ${!admin() && !granted ? `<small>${ui("请联系管理员授权", "Ask an admin for access")}</small>` : ""}
      </div>
      <div class="hub-more">
        ${t.description ? `<p class="muted" translate="no">${esc(t.description)}</p>` : ""}
        ${nativeMarketplace.mappingSummary(t)}
        ${t.preset === "create_task" ? `<small>${ui("指派给", "Assign to")} <code>${esc(t.request_schema.body.properties.assignee.const)}</code></small>` : ""}
        ${t.connection ? grantInfo(t) : ""}
        ${check && !check.ok ? `<small class="error">${esc(diagnosis(check))}</small>` : ""}
        ${fieldHint(t)}
        <details><summary>${ui("操作详情", "Action details")}</summary>
          ${toolInfo(t)}<small>工具 ID　<code>${esc(t.id)}</code></small>
          <div class="hub-actions">
            ${granted ? btn("创建工作流", "workflow", "toolFlow:" + t.id, "border") : ""}
            ${granted && read(t) ? btn("Agent 调用", "bot", "agentFlow:" + t.id, "border") : ""}
            ${admin() ? btn("删除", "", "deleteTool:" + t.id, "error") : ""}
          </div>
        </details>
      </div>
    </article>`;
  }
  function refreshRows() {
    $("hubSelection").innerHTML = summary();
    $("hubResults").innerHTML = results();
  }
  function selectionIssue(list) {
    if (list.some(demo) && list.some((t) => !demo(t)))
      return ui("请分开设计本地模拟与真实业务。", "Keep simulations and live systems separate.");
    if (list.length > 64) return ui("最多选择 64 个操作。", "Select at most 64 actions.");
  }
  document.addEventListener("input", (event) => {
    const el = event.target;
    if (el.closest("#hubProbe")) {
      $("hubCheckResult").textContent = "";
    } else if (el.id === "hubSearch" || el.id === "hubFilter") {
      term = $("hubSearch").value;
      filter = $("hubFilter").value;
      $("hubResults").innerHTML = results();
    } else if (el.name === "hubPick") {
      if (el.checked) {
        const next = registeredTool(el.value);
        const issue = selectionIssue([...chosen(), next]);
        if (issue) {
          el.checked = false;
          return notify(issue);
        }
        selection.add(el.value);
      } else {
        selection.delete(el.value);
        if (!available(registeredTool(el.value))) el.disabled = true;
      }
      $("hubSelection").innerHTML = summary();
      if (filter === "chosen") $("hubResults").innerHTML = results();
    }
  });

  const cancel = () => btn("取消", "", "close", "border");
  function nameDialog(t) {
    showDialog(
      ui("设置系统名称", "Name system"),
      `<p class="story">${ui("团队会在以下地址的所有操作上看到这个名字。留空可恢复默认名称。", "This label applies to every action at this origin. Leave it blank to reset.")}</p>
        <code class="hub-origin">${esc(origin(t))}</code>` +
        field(ui("系统名称", "System name"),
          `<input id="hubName" value="${esc(t.system_name || "")}" maxlength="48" autocomplete="off" placeholder="${ui("例如，客户管理系统", "e.g. Customer relationships")}">`),
      cancel() + btn(ui("保存名称", "Save"), "check", "hubSaveName:" + t.id, "primary"),
    );
  }
  function grantInfo(t) {
    const c=t.connection;
    const check=c.checked_at ? ui("上次授权检查 ", "Last authorization check ")+date(c.checked_at) : "";
    const shares=ui(`${c.shared_actions} 项操作共用`, `${c.shared_actions} actions share access`);
    return `<small>${esc([check,shares].filter(Boolean).join(" · "))}</small>`;
  }
  function connectDialog(t) {
    const system=grantSystem(t);
    if(!system) throw Error(ui("此操作不支持应用授权", "This action does not support app credentials."));
    const list=tools.filter((op)=>!op.gateway?.managed && grantSystem(op)===system && key(op)===key(t));
    const choose = list.map((op)=>`<label class="tool-check">
        <input type="checkbox" name="managedPick" value="${op.id}" ${t.id===op.id?"checked":""}>
        <span translate="no">${esc(op.name)} · ${esc(toolAuth(op))}
          <code>${esc(op.method+" "+op.url)}</code></span></label>`).join("");
    const active=t.connection ? `<div class="managed-active">
      <b translate="no">${esc(t.name)} · ${esc(toolAuth(t))}</b>
      ${grantInfo(t)}
      <p>${ui("检查会向授权服务申请令牌，影响所有共用此授权的操作。不会发起查询或写入。", "Check access requests a token for every action on this grant. It does not query or write business data.")}</p>
      ${btn(ui("检查并续期", "Check access"),"activity","hubRefreshConnection:"+t.id,"border")}
      </div>` : "";
    showDialog(ui("管理授权","Manage access")+" · "+esc(systemName(t)),
      `<section id="managedSetup" class="hub-grant">
        <code class="hub-origin">${esc(origin(t))}</code>${active}
        <b>${ui("使用企业应用连接","Connect with an enterprise app")}</b>
        <p>${ui("勾选共用此授权的操作。验证成功后，仅替换勾选项的原授权。", "Select which actions should share this grant. Only those are replaced on successful authorization.")}</p>
        <div>${choose}</div>${appFields(system,origin(t))}
      </section>`,
      btn(t.has_token ? ui("手动令牌或撤销本项", "Token or disconnect") : ui("使用现有令牌", "Use a token"), "", "toolToken:"+t.id) +
      cancel()+btn(ui("授权所选操作", "Authorize selected"),"check","hubSaveConnection:"+t.id,"primary"));
  }
  async function manageConnection(t, force) {
    const root=$("managedSetup");
    const tool_ids=all('#managedSetup input[name="managedPick"]:checked').map(el=>el.value);
    if(!force && (tool_ids.length<1 || tool_ids.length>64)) throw Error(ui("请勾选 1 至 64 个操作。","Select 1–64 actions."));
    const system=grantSystem(t);
    const body=force ? undefined : {system,tool_ids,application:grantInput()};
    const controls=all("#dialog button:enabled,#dialog input:enabled,#dialog select:enabled");
    controls.forEach((el)=>{el.disabled=true;});
    q("#dialog .dialogError")?.remove();
    let result;
    try {
      result=await api(force?"/tools/"+t.id+"/refresh":"/tools/connection",force?"POST":"PUT",body);
    } finally {
      controls.forEach((el)=>{el.disabled=false;});
    }
    if(!root?.isConnected || !$("dialog").open) return;
    $("dialog").close();
    resetFilter();
    await navigate(6);
    notify(ui(`已确认 ${result.connection.shared_actions} 项操作的应用授权。数据权限请单独验证。`,
      `Confirmed app credentials for ${result.connection.shared_actions} actions. Check data access separately.`));
  }

  function grantDialog(t) {
    const targets = tools.filter((op) => key(op) === key(t) && op.requires_token && !op.gateway?.managed);
    showDialog(
      ui("批量授权", "Manage access"),
      `<div class="hub-grant">
        <b translate="no">${esc(systemName(t))}</b><code class="hub-origin">${esc(origin(t))}</code>
        <p>${ui("只勾选信任且共用同一令牌的操作。已设置的令牌将被替换。", "Only select trusted actions that use the same token. Existing tokens on selected actions will be replaced.")}</p>
        <div>${targets.map((op) => `<label class="tool-check">
          <input type="checkbox" name="hubGrant" value="${op.id}">
          <span><b translate="no">${esc(op.name)}</b> · ${op.has_token ? ui("已设令牌", "Token set") : ui("待授权", "Token needed")}
            <code>${esc(toolMethod(op) + " " + op.url + (op.mcp_tool ? " · " + op.mcp_tool : ""))}</code></span>
        </label>`).join("")}</div>
        ${tokenInput(t)}
      </div>`,
      (targets.some((op) => op.has_token) ? btn(ui("清空所选", "Revoke"), "", "hubRevoke:" + t.id, "error") : "") +
        cancel() + btn(ui("授权所选", "Apply token"), "check", "hubSet:" + t.id, "primary"),
    );
  }
  async function changeAccess(t, clear) {
    const ids = all('input[name="hubGrant"]:checked').map((box) => box.value);
    if (!ids.length || ids.length > 64)
      throw Error(ui("请选择同一系统的 1 至 64 个操作。", "Select 1–64 actions at this origin."));
    const token = clear ? "" : $("toolToken").value.trim();
    if (!clear && !token) throw Error("请输入令牌。");
    if (clear && !fmConfirm(ui(`确认清空所选 ${ids.length} 项的令牌？对应流程需要重新授权。`,
        `Revoke access for ${ids.length} selected actions? Workflows using them will need authorization again.`))) return;
    $("toolToken").value = "";
    const result = await api("/tools/tokens", "PUT", { origin: origin(t), tool_ids: ids, token });
    $("dialog").close();
    resetFilter();
    await navigate(6);
    notify(clear ? ui(`已清空 ${result.updated} 项授权。`, `Revoked access for ${result.updated} actions.`)
      : ui(`已为 ${result.updated} 项设置令牌。可验证查询操作。`, `Set tokens for ${result.updated} actions. Try a lookup check.`));
  }

  // HTTP GET can have path and query parameters with the same name.
  // Use the published form controls, then restore each field's location.
  function lookupFields(t) {
    if (!t.request_schema) return [{ name: t.input_field, type: "string", schema: {}, required: true }];
    const list = [];
    for (const [group, spec] of Object.entries(t.request_schema)) {
      for (const [name, schema] of Object.entries(spec.properties)) {
        if (schema.const !== undefined || (schema.enum?.length === 1 && !nativeMarketplace.supports(grantSystem(t)))) continue;
        list.push({ name, type: schema.type, schema, group, field: name,
          required: schema.default === undefined && (group === "path" || spec.required?.includes(name)) });
      }
    }
    if (new Set(list.map((f) => f.name)).size !== list.length) {
      for (const f of list) f.name = f.group + "." + f.field;
    }
    return list;
  }
  function lookupInput(t) {
    const input_fields = lookupFields(t);
    const raw = inputFields.questionFor({ input_fields, input_format: t.request_schema ? "json" : "text" });
    if (!t.request_schema) return raw;
    const values = JSON.parse(raw);
    const groups = Object.create(null);
    for (const { group, name, field } of input_fields) {
      (groups[group] ??= Object.create(null))[field] = values[name];
    }
    if (Object.keys(t.request_schema).length === 1)
      return JSON.stringify(Object.values(groups)[0] || {});
    return JSON.stringify(groups);
  }
  function probeSummary(check) {
    const label = check.ok ? ui("查询已验证", "Lookup verified") : ui("验证未通过", "Check failed");
    const status = check.http_status ? ` · HTTP ${check.http_status}` : "";
    return `<small class="${check.ok ? "ok" : "error"}">${label}${status} · ${esc(check.time)}</small>`;
  }
  function diagnosis(check) {
    const status = check.http_status;
    if (check.ok) return ui("本次查询成功。写入和其他操作需要分别确认。", "This lookup succeeded. Other actions and writes are unverified.");
    if (status === 401 || status === 403) return ui("请检查令牌的有效期和查询权限。", "Check the token's expiry and read permissions.");
    if (status === 404) return ui("请核对查询编号和操作地址。", "Check the record ID and endpoint.");
    if (status === 429) return ui("对方系统限制了调用次数，请稍后再试。", "The system is rate limiting requests. Try again later.");
    if (status >= 300 && status < 400) return ui("系统要求跳转。请改用最终地址并重新登记。", "Redirect blocked. Register the final endpoint.");
    if (status >= 500) return ui("业务系统暂时异常，请联系维护人员。", "The system reported an error. Contact its operator.");
    return ({
      authorization: ui("访问令牌已失效，请检查应用授权。", "Access token expired. Check application credentials."),
      transport: ui("请求失败或超时，请检查地址、证书和服务状态。", "Connection failed or timed out. Check the address, certificate and service."),
      pending: ui("系统已受理，尚未确认查询结果。", "The system accepted the request. The result is pending."),
      business: ui("业务系统返回失败，请核对测试数据和权限。", "The system reported a business error. Check the record and permissions."),
      contract: ui("系统未确认成功或缺少业务字段。请核对授权范围、编号和预置接口版本。", "Missing success confirmation or required fields. Check scopes, record ID and API version."),
      format: ui("请核对返回的字段、结果路径和响应格式。", "Check the response format, fields and result pointer."),
      html: ui("接口返回了网页，请核对地址和登录状态。", "Received a web page. Check the endpoint and authentication."),
      response: ui("无法读取响应，请检查服务状态和响应大小。", "Check the service and response size."),
      empty: ui("查询没有返回内容，请换一个已存在的编号。", "No data returned. Use an existing record."),
    })[check.kind] || ui("请根据接口要求核对查询条件。", "Check the required lookup fields.");
  }
  function probeDialog(t) {
    showDialog(
      ui("验证查询", "Check lookup"),
      `<div id="hubProbe">
        <b translate="no">${esc(t.name)}</b><code class="hub-origin">${t.preset==="bitable_get"?ui("POST（只读）","POST (read-only)"):"GET"} ${esc(t.url)}</code>
        <p>${ui("将向以上地址发送一次真实查询。请使用获准的测试数据，确认接口只读后再发送。验证仅展示状态，不保留查询内容。",
          "Sends a real request. Use authorized test data and verify that the operation is read-only. Only status is shown. ForgeMind saves no query data.")}</p>
        ${nativeMarketplace.hint(t) ? "<p class='native-guide'>"+nativeMarketplace.hint(t)+"</p>" : ""}
        ${lookupFields(t).map(inputFields.control).join("")}
        <div id="hubCheckResult" role="status"></div>
      </div>`,
      btn("关闭", "", "close", "border") +
        btn(ui("发送只读查询", "Send lookup"), "activity", "hubCheck:" + t.id, "primary"),
    );
  }
  async function checkLookup(t) {
    const input = lookupInput(t);
    const output = $("hubCheckResult");
    output.replaceChildren();
    q("#dialog .dialogError")?.remove();
    const controls = all("#dialog input,#dialog select,#dialog textarea,#dialog button");
    controls.forEach((el) => { el.disabled = true; });
    if (checks.delete(t.id)) refreshRows();
    output.textContent = ui("正在查询…", "Checking…");
    let result;
    try {
      result = await api("/tools/" + t.id + "/probe", "POST", { input });
    } finally {
      controls.forEach((el) => { el.disabled = false; });
      output.textContent = "";
    }
    if (!output.isConnected || !$("dialog").open || !$("hubResults")) return;
    const check = { ...result, time: date(result.checked_at) };
    t.last_probe = result;
    checks.set(t.id, check);
    if ($("nativeMarket")) $("nativeMarket").outerHTML = nativeMarketplace.cards(presets(),available);
    refreshRows();
    const fields = check.declared_fields && check.http_status === 200
      ? ui(` · 匹配 ${check.matched_fields}/${check.declared_fields} 个声明字段`, ` · Matched ${check.matched_fields}/${check.declared_fields} declared fields`) : "";
    output.innerHTML = probeSummary(check) + `<small> · ${check.ms} ms${fields}</small><p>${diagnosis(check)}</p>`;
    if (nativeMarketplace.supports(grantSystem(t)) && nativeMarketplace.checked(t)) {
      output.innerHTML += `<div class="hub-actions">${btn(ui("继续选操作","Select more"),"plus","nativePick:"+t.id,"border")}${nativeMarketplace.design(t)}</div>`;
    }
  }
  async function action(action, id) {
    if (admin() && ["nativeDesign","nativePick"].includes(action)) {
      const t = registeredTool(id);
      if (!t || !nativeMarketplace.supports(grantSystem(t)) || !available(t) ||
          (read(t) && !nativeMarketplace.checked(t))) throw Error(ui("请重新检查授权和查询结果。","Check authorization and verify this lookup."));
      if (action === "nativeDesign") {
        if (!read(t)) throw Error(ui("请选择已验证的查询。","Select a verified lookup."));
        await designerAction.openWithTools([id]);
      } else {
        const issue = !selection.has(id) && selectionIssue([...chosen(),t]);
        if (issue) throw Error(issue);
        selection.add(id);
        $("dialog").close();
        refreshRows();
        notify(ui("已加入所选操作，可以继续选择其他系统。","Selected. You can add another system."));
      }
    } else if (admin() && action.startsWith("gw")) {
      await enterpriseGateway.action(action, id);
    } else if (admin() && action === "erpGateway") {
      showDialog(ui("接入自定义接口", "Connect a custom API"),
        `<p class="story">${ui("适用于金蝶、用友或其他已有企业网关的系统。请让管理员提供本企业的 OpenAPI 文档和沙箱授权，产品版本与企业配置由网关处理。", "For Kingdee, Yonyou or another system behind your gateway. Ask your admin for its OpenAPI document and sandbox credentials. The gateway handles product-specific details.")}</p>
        <ol class="managed-steps">
        <li>${ui("导入网关文档，先选择查询，确认返回字段与可访问数据。", "Import the gateway definition, starting with a read operation. Confirm fields and scope.")}</li>
        <li>${ui("勾选需要令牌，导入后点「连接授权」。可用服务令牌或同源 OAuth 2.0 客户端凭据。", "Enable token authentication, then choose Authorize. Use a service token or same-origin OAuth 2.0 client credentials.")}</li>
        <li>${ui("用沙箱编号验证查询，再用所选操作设计流程。需要写入时单独开通权限并配置审批。", "Check a sandbox record, then design with the selected actions. Enable writes separately and require approval.")}</li>
        </ol>`,
        cancel() + btn("导入 OpenAPI","import","openApi","primary"));
    } else if (admin() && action === "presetOpen") {
      await openPreset(id);
    } else if (admin() && action === "presetSave") {
      await installPreset();
    } else if (admin() && action === "presetExisting") {
      showExisting();
    } else if (action === "hubAll") {
      resetFilter();
      $("hubSearch").value = $("hubFilter").value = "";
      refreshRows();
    } else if (action === "hubReset") {
      selection.clear();
      refreshRows();
    } else if (action === "hubResume" && designerAction.connecting()) {
      await designerAction.openWithTools([]);
    } else if (action === "hubDesign") {
      const list = chosen();
      const issue = selectionIssue(list);
      if (issue) throw Error(issue);
      if (!list.length || list.some((t) => !available(t)))
        throw Error(ui("请选择已配置授权的操作。", "Choose actions with credentials configured."));
      await designerAction.openWithTools([...selection]);
    } else if (action.startsWith("hub")) {
      const t = registeredTool(id);
      if (!t || !admin() || reserved(t)) throw Error(ui("操作不可用。", "Action unavailable."));
      switch (action) {
        case "hubName": nameDialog(t); break;
        case "hubConnect": connectDialog(t); break;
        case "hubSaveConnection": await manageConnection(t,false); break;
        case "hubRefreshConnection": await manageConnection(t,true); break;
        case "hubSaveName":
          await api("/tools/system", "PUT", { tool_id: id, origin: origin(t), name: $("hubName").value.trim() });
          $("dialog").close();
          resetFilter();
          await navigate(6);
          notify(ui("系统名称已保存。", "System name saved."));
          break;
        case "hubGrant": grantDialog(t); break;
        case "hubSet":
        case "hubRevoke": await changeAccess(t, action === "hubRevoke"); break;
        case "hubProbe": probeDialog(t); break;
        case "hubCheck": await checkLookup(t); break;
        default: return false;
      }
    } else return false;
    return true;
  }
  return { render, action, resetFilter, diagnosis };
})();
