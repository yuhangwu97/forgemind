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
      '<p class="sm">请逐项核对地址和参数。勾选后可以修改工具设置，令牌需在导入后单独配置。</p>' +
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
        return false;
    }
    return true;
  };
})();
