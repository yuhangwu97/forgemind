"use strict";

// One draft per modal. No credentials or query values in app state or URLs.
const enterpriseGateway = (() => {
  const scenarios = {
    service: ["客户服务", "Customer service", "订单、服务合同 → 服务工单", "Order + coverage → ticket"],
    expense: ["费用报销", "Expenses", "发票、部门预算 → 报销单", "Invoice + budget → claim"],
    onboarding: ["员工入职", "Onboarding", "录用、岗位编制 → 入职单", "Offer + position → onboarding"],
  };
  const title = id => ui(...scenarios[id].slice(0,2));
  const close = () => btn(ui("关闭","Close"), "", "close", "border");
  const views = new WeakMap();
  const current = () => $("gatewaySetup");
  const active = root => root?.isConnected && $("dialog").open;
  const guard = () => {
    if (state.me.role !== "admin") throw Error(ui("请联系管理员接入网关。", "Gateway setup requires an admin."));
  };
  const step = (index, body, footer, data) => {
    guard();
    const labels = [ui("选择业务", "Scope"),ui("核对授权", "Access"),ui("验证与搭建", "Verify & build")];
    showDialog(ui("接入业务网关", "Connect a business gateway"),
      `<div id="gatewaySetup" translate="no">
        <ol class="gw-progress">${labels.map((s,i) => `<li ${i === index ? 'aria-current="step"' : ""}>${i+1}　${s}</li>`).join("")}</ol>
        ${body}
        <p class="gw-note" id="gatewayNotice" role="status"></p>
      </div>`, footer);
    views.set(current(), data);
  };
  function open(scenario, base = "", previous) {
    const selected = previous || (Object.hasOwn(scenarios,scenario) ? [scenario] : []);
    const buttons = Object.entries(scenarios).map(([id,copy]) =>
      `<label class="tool-check">
        <input type="checkbox" value="${id}" name="gatewayPick" ${selected.includes(id) ? "checked" : ""}>
        <span>${title(id)}<small>${ui(...copy.slice(2))}</small></span>
      </label>`).join("");
    step(0, `<p>${ui("适用于已实现三场景接口的业务系统。请让管理员提供授权的服务地址和可用于查询的业务编号。",
      "Use this for systems implementing the bundled gateway contract. Ask your administrator for an approved base URL and lookup IDs.")}</p>
      ${field(ui("服务地址", "Base URL"),
        `<input id="gatewayBase" type="url" value="${esc(base)}" placeholder="https://gateway.example.com/business" autocomplete="off" maxlength="1800">`,
        ui("填写共同前缀，勿包含令牌、参数或单据编号。", "Use the common prefix only. Omit credentials, parameters and record IDs."))}
      <b>${ui("只选择本次需要的业务", "Choose only the workflows you need")}</b>
      <div class="gw-options">${buttons}</div>
      <small>${ui("每种业务含两项查询与一项审批后写入。检查范围不会访问网关。", "Each includes two lookups and a reviewed write. Preview does not contact your gateway.")}</small>`,
      btn(ui("导入其他接口", "Other APIs"),"","openApi","blue") + close() +
      btn(ui("检查范围", "Review scope"), "chevron-right", "gwPreview", "primary"), {});
  }
  function scope(data) {
    return data.plan.operations.map(op => {
      const status = op.authorized ? ui("保留原授权","Existing access") : op.id ? ui("复用操作","Reuse action") : ui("新增","New");
      const write = op.method === "POST";
      return `<li>
        <div class="spread"><span>${esc(op.name)}</span>${tag(write ? ui("审批后写入","Reviewed write") : ui("查询","Read"), !write)}</div>
        <code>${esc(op.method+" "+op.path)}</code>
        <small>${status} · ${ui("提交","Sends")} ${esc(op.inputs.join(", "))} · ${ui("返回","Returns")} ${esc(op.outputs.join(", "))}</small>
      </li>`;
    }).join("");
  }
  async function preview() {
    const root = current();
    const scenarios = [...root.querySelectorAll('[name="gatewayPick"]:checked')].map(el => el.value);
    const base_url = $("gatewayBase").value.trim();
    if (!base_url || !scenarios.length) throw Error(ui("请填写服务地址并选择业务。","Enter a base URL and select a workflow."));
    root.inert = true;
    try {
      const plan = await api("/tools/gateway", "POST", {base_url, scenarios});
      if (active(root)) review({plan,scenarios});
    } finally { root.inert = false; }
  }
  function review(data) {
    const {plan,scenarios} = data;
    const missing = plan.managed_missing && !plan.managed_available;
    const grant = missing
      ? `<p class="error">${ui("已绑定的服务器授权暂不可用。请检查服务端配置或在管理授权中解除托管。", "A managed credential is unavailable. Check the server configuration or unlink it in Connectors.")}</p>`
      : plan.pending ? `${plan.managed_available ? `<label class="tool-check">
          <input type="checkbox" id="gatewayManaged" checked ${plan.managed_missing ? "disabled" : ""}>
          <span>${ui("使用服务器托管授权，重启后恢复", "Use server-managed access across restarts")}</span>
          </label>` : ""}
        <div id="gatewayManual" ${plan.managed_available ? "hidden" : ""}>
          ${field(ui("网关令牌", "Gateway token"),
            '<input id="gatewayToken" type="password" autocomplete="off" maxlength="4096" placeholder="Bearer token">',
            ui("只填令牌，不加 Bearer 前缀。本次手工授权重启后失效。", "Enter only the token. Manual access expires on restart."))}
        </div>` : `<p>${ui("所选操作均有授权，原有凭据不会被替换。","All selected actions already have access. No credentials will change.")}</p>`;
    step(1, `<code class="gw-origin">${esc(plan.base_url)}</code>
      <p>${esc(scenarios.map(title).join(" · "))}　${ui(`${plan.operations.length} 项操作，${plan.pending} 项待授权`,`${plan.operations.length} actions, ${plan.pending} need credentials`)}</p>
      <details class="gw-scope"><summary>${ui("核对接口地址和收发字段","Review paths and fields")}</summary><ul>${scope(data)}</ul></details>
      ${grant}
      <label class="tool-check"><input type="checkbox" id="gatewayConsent">
        <span>${ui("我已核对服务地址，允许所选业务读取数据并在审批后建单。","I verified the URL and authorize reads and reviewed writes for the selected workflows.")}</span></label>
      <small>${ui("接入时只登记连接，不发出业务请求。已有授权保持不变。","Connecting registers actions without sending business requests. Existing grants stay unchanged.")}</small>`,
      btn(ui("上一步","Back"),"","gwBack","border") + (missing ? close() :
        btn(ui("确认接入","Connect"),"plug","gwConfirm","primary")), data);
    if ($("gatewayManaged")) $("gatewayManaged").onchange = e => {
      $("gatewayToken").value = "";
      $("gatewayManual").hidden = e.target.checked;
    };
  }
  async function confirmAccess(data) {
    if (!$("gatewayConsent")?.checked) throw Error(ui("请先核对并确认授权范围。", "Review the access scope first."));
    const root = current();
    const {plan,scenarios} = data;
    const managed = !!$("gatewayManaged")?.checked;
    const token = !managed ? $("gatewayToken")?.value.trim() || "" : "";
    if (!managed && plan.pending && !token) throw Error(ui("请填写网关令牌。","Enter a gateway token."));
    if ($("gatewayToken")) $("gatewayToken").value = "";
    root.inert = true;
    try {
      const installed = await api("/tools/gateway","POST", {
        base_url:plan.base_url, scenarios, confirm:true, managed, token, revision:plan.revision,
      });
      await reload();
      if (active(root)) checks({plan:installed, scenarios}, scenarios[0]);
    } finally { root.inert = false; }
  }
  async function reload() {
    tools = await api("/tools");
    if (tab === 6) pages();
    if (tab === 13) {
      await scenarioStudio.load();
      pages();
    }
  }

  function probeResult(check) {
    if (!check) return ui("尚未验证", "Not checked");
    const status = check.http_status ? " · HTTP "+check.http_status : "";
    const fields = ui(`匹配 ${check.matched_fields}/${check.declared_fields} 个字段`,
      `${check.matched_fields}/${check.declared_fields} fields match`);
    const good = check.ok && check.declared_fields > 0 && check.matched_fields === check.declared_fields;
    const summary = good ? ui("通过","Passed") : ui("未通过","Failed");
    const issue = good ? "" : " · " + connectorHub.diagnosis(check);
    return `<span class="${good ? "ok" : "error"}">${esc(summary+status+" · "+fields+issue)}</span> · ${esc(date(check.checked_at))}`;
  }
  const selected = (data, id) => data.plan.operations.filter(op => op.scenario === id);
  function checks(data, id) {
    const {plan,scenarios} = data;
    if (!scenarios.includes(id)) return;
    const ops = selected(data,id);
    const fields = ops.filter(op => op.method === "GET").map(op => {
      const input = `<input id="gw-${op.id}" autocomplete="off" maxlength="256" placeholder="${esc(inputFields.label({name:op.inputs[0]}))}">`;
      const detail = `<span id="gwResult-${op.id}" role="status">${probeResult(registeredTool(op.id)?.last_probe)}</span>`;
      return field(esc(op.name),input,detail);
    }).join("");
    step(2, `<code class="gw-origin">${esc(plan.base_url)}</code>
      <div class="gw-tabs">${scenarios.map(key =>
        btn(title(key),"","gwTab:"+key, key === id ? "blue border" : "")).join("")}</div>
      <p>${ui("请输入允许查询的现有编号。验证会读取两条业务记录，只显示检查结果。发布前两项都要通过。",
        "Enter existing record IDs that you may access. These two reads show check results only. Both checks must pass before release.")}</p>
      <div class="tool-pair">${fields}</div>
      <div class="spread gw-write"><b>${esc(ops[2].name)}</b>
        ${tag(ui("审批后写入","Reviewed write"))}</div>
      <small>${ui("本次验证不调用建单操作，也无法确认写权限。请先在隔离环境试运行。", "This check never creates a record or verifies write access. Run a trial in a sandbox first.")}</small>`,
      close() + btn(ui("验证两项查询","Check both reads"),"activity","gwProbe","border") +
      btn(ui("去搭建","Build app"),"workflow","gwBuild","primary"), {...data,id});
  }
  async function verify(data) {
    const root = current();
    const ops = selected(data,data.id).filter(op => op.method === "GET");
    const reads = ops.map(op => ({...op, input:$("gw-"+op.id).value.trim()}));
    if (!reads.every(op => op.input)) throw Error(ui("请填写两个可查询的编号。", "Enter both record IDs."));
    // Send only user-entered IDs to the registered lookups. Never invoke
    // a write or retry an action from this dialog.
    root.inert = true;
    try {
      for (const op of reads) {
        if (!active(root)) return;
        const box = $("gwResult-"+op.id);
        box.textContent = ui("正在检查…","Checking…");
        try {
          const result = await api("/tools/"+op.id+"/probe", "POST", { input:op.input });
          box.innerHTML = probeResult(result);
        } catch (error) {
          box.textContent = error.message;
          break;
        }
      }
      await reload();
    } finally { root.inert = false; }
  }
  async function manage(tool) {
    const {scenario,base_url} = tool.gateway;
    const plan = await api("/tools/gateway","POST",{base_url,scenarios:[scenario]});
    // Reopen a complete binding without asking for a second grant. An
    // incomplete or changed set always goes back through confirmation.
    const known = plan.operations.every(op => {
      const link = registeredTool(op.id)?.gateway;
      return op.authorized && link?.base_url === base_url && link.scenario === scenario;
    });
    if (known) checks({plan,scenarios:[scenario]},scenario);
    else review({plan,scenarios:[scenario]});
  }
  async function unlink(tool) {
    if (!tool.gateway?.managed) return;
    if (!fmConfirm(ui("确认解除此操作的托管授权？重启后也不会恢复。正在使用它的流程需要重新授权。","Unlink this action across restarts? Workflows using it will need authorization again."))) return;
    await api("/tools/"+tool.id+"/token","PUT",{token:""});
    await reload();
    notify(ui("已解除此操作的托管授权。","Managed access removed for this action."));
  }
  async function action(key,id) {
    guard();
    if (key === "gwOpen") return open();
    if (key === "gwManage") return manage(registeredTool(id));
    if (key === "gwUnlink") return unlink(registeredTool(id));
    const data = views.get(current());
    if (!data) return;
    if (key === "gwPreview") return preview();
    if (key === "gwBack") return open(null,data.plan.base_url,data.scenarios);
    if (key === "gwConfirm") return confirmAccess(data);
    if (key === "gwTab") return checks(data,id);
    if (key === "gwProbe") return verify(data);
    if (key === "gwBuild") {
      if (dirty) throw Error(ui("请先保存当前流程。","Save the active workflow first."));
      const ids = selected(data,data.id).map(op => op.id);
      $("dialog").close();
      await navigate(13);
      await scenarioStudio.useGateway(data.id,ids);
    }
  }
  return {open, action, title};
})();
