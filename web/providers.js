"use strict";

const providerRoutes = (() => {
  let data;
  const route = (id) => data.routes.find((r) => r.id === id);
  const actionButton = (label, name, icon = "", style = "border") =>
    btn(label, icon, "provider:" + name, style);
  const number = (n) =>
    n == null ? "—" : n.toLocaleString(fmLang === "en" ? "en-US" : "zh-CN");
  const money = (n) =>
    n == null ? "—" : n > 0 && n < 0.000001 ? "&lt; ¥0.000001" : "¥" + Number(n.toFixed(6));
  const keyField = () => field("API Key",
    '<input id="route-key" type="password" autocomplete="new-password" maxlength="4096">',
    ui("密钥仅保存在当前进程内，重启后需补充。", "Keys live in process memory only. Re-enter after a restart."));
  const save = (name) =>
    btn(ui("取消", "Cancel"), "", "close", "border") +
    actionButton(ui("保存", "Save"), name, "check", "primary");

  async function load() {
    data = await api("/providers");
  }

  function ratesFields(rates = {}) {
    const input = (key, title) => field(title,
      `<input id="rate-${key}" type="number" inputmode="decimal" min="0" max="1000000" step="any" placeholder="—" value="${esc(rates[key] ?? "")}">`);
    return `<p class="story">${ui(
      "每百万 Token 的人民币单价。输入、输出单价需成对填写。只有总量或未设分项价格时使用综合单价。留空表示未知，免费请填 0。",
      "CNY per million tokens. Set both input and output prices. The combined rate covers totals without a split or missing split prices. Leave unknown rates blank. Enter 0 for free usage."
    )}</p><div class="route-prices">
      ${input("input", ui("输入", "Input"))}
      ${input("output", ui("输出", "Output"))}
      ${input("combined", ui("综合", "Combined"))}
    </div>`;
  }

  function readRates() {
    const amount = (key) => {
      const el = $("rate-" + key);
      if (!el.validity.valid) throw Error(ui("请检查单价", "Check the rate"));
      return el.value === "" ? null : el.valueAsNumber;
    };
    return { input: amount("input"), output: amount("output"), combined: amount("combined") };
  }

  function service(r) {
    const { rates, id, provider } = r;
    const labels = [];
    if (rates.input != null) labels.push(ui("输入 ", "In ") + rates.input, ui("输出 ", "Out ") + rates.output);
    if (rates.combined != null) labels.push(ui("综合 ", "Combined ") + rates.combined);
    const status = r.has_key ? ui("密钥已配置", "Key set")
      : r.requires_key ? ui("请补充密钥", "Key required") : ui("未设密钥", "No key");
    return `<article>
      <div class="grow"><b>${esc(r.name)}</b> · ${esc(provider.model)}
        <small>${esc(provider.base)}</small>
        <small>${labels.length ? labels.join(" · ") + ui(" 元 / 百万 Token", " CNY / million tokens") : ui("未设置单价", "Rates not set")}</small>
      </div>
      <div class="route-actions">
        ${id ? tag(status, r.has_key) + actionButton(ui("密钥", "Key"), "key:" + id) : ""}
        ${actionButton(ui("单价", "Rates"), "rates:" + id)}
        ${id ? actionButton(ui("测试", "Test"), "test:" + id) +
          actionButton(ui("删除", "Delete"), "remove:" + id, "", "muted") : ""}
      </div>
    </article>`;
  }

  function usage() {
    if (!data.usage.length)
      return `<p class="desc">${ui("还没有使用模型的运行记录。", "No model runs yet.")}</p>`;
    const lines = data.usage.map((u) => {
      const name = u.id ? route(u.id)?.name || "#" + u.id : ui("默认", "Default");
      const subset = (count) => count === u.runs ? "" :
        `<small>${number(count)} / ${number(u.runs)} ${ui("条记录", "runs")}</small>`;
      return [
        `<b>${esc(name)}</b> · ${esc(u.model)}<small>${esc(u.base)}</small>`,
        number(u.runs),
        number(u.tokens) + subset(u.reported),
        number(u.input) + " / " + number(u.output) + subset(u.split),
        money(u.estimated_cny) + subset(u.priced),
      ];
    });
    return table([ui("模型", "Model"), ui("运行", "Runs"), ui("总 Token", "Total tokens"),
      ui("输入 / 输出", "In / Out"), ui("预估费用", "Estimate")], lines) +
      `<p class="desc">${ui(
        "仅统计保留的工作流记录。缺少用量或单价的部分不计入对应合计，分数表示有数据的记录数。实际费用以服务商账单为准。",
        "Retained workflow runs only. Totals exclude unknown amounts. Fractions show coverage. Check the provider invoice for actual charges."
      )}</p>`;
  }

  function render() {
    if (!data) return "";
    const workflows = state.flows.map((w) => [w.id, "#" + w.id + " · " + w.flow.name + " · v" + w.version]);
    const models = [["", ui("继承默认服务", "Use default") + " · " + state.provider.model],
      ...data.routes.map((r) => [r.id, r.name + " · " + r.provider.model])];
    const base = { id: 0, name: ui("默认服务", "Default"), provider: state.provider, rates: data.default_rates };
    return `<section id="provider-routes">
      <div class="route-heading">
        <h3>${ui("工作流模型", "Workflow models")}</h3>
        ${actionButton(ui("添加模型", "Add model"), "new", "plus")}
      </div>
      <div class="route-selection">
        ${field(ui("工作流草稿", "Draft"), select("route-flow", workflows, entry.id))}
        ${field(ui("运行模型", "Model"), select("route-choice", models, entry.provider_route ?? ""))}
        ${actionButton(ui("应用到草稿", "Apply to draft"), "assign", "check", "primary")}
      </div>
      <p id="route-hint" class="desc" aria-live="polite"></p>
      <p class="desc">${ui(
        "AI 设计、编辑和诊断仍使用默认服务。已发布应用和自动化沿用发布时的模型。",
        "AI design, edits and diagnostics use the default. Published apps and automations retain their published model."
      )}</p>
      ${[base, ...data.routes].map(service).join("")}
      <h3>${ui("模型用量 · 最近 30 天", "Model usage · Last 30 days")}</h3>
      ${usage()}
    </section>`;
  }

  function workflow() {
    const id = Number($("route-flow").value);
    return state.flows.find((w) => w.id === id);
  }

  function bind() {
    const choice = $("route-choice");
    if (!choice) return;
    const hint = () => {
      const w = workflow();
      const model = route(Number(choice.value));
      const uses = ["generate", "agent_tool", "agent"].some((k) => flowUses(w.flow, k));
      const missing = model?.requires_key && !model.has_key;
      $("route-hint").textContent = !uses
        ? ui("当前草稿无需模型，添加生成或 Agent 节点后生效。", "This draft will use the model once it has a generation or agent step.")
        : missing ? ui("请先补充该模型的密钥。", "Supply the model key before running.")
        : ui("问题、历史和命中资料可能发送至 ", "Questions, history and matches may be sent to ") + (model?.provider || state.provider).base;
      q('[data-do="provider:assign"]').disabled = missing || choice.value === String(w.provider_route ?? "");
    };
    $("route-flow").onchange = () => {
      choice.value = workflow().provider_route ?? "";
      hint();
    };
    choice.onchange = hint;
    hint();
  }

  async function action(a) {
    if (dirty) throw Error(ui("请先保存默认服务的修改。", "Save changes to the default service first."));
    const [, name, raw] = a.split(":");
    const id = Number(raw);
    const item = route(id);
    const path = "/providers/" + id;
    let message = ui("配置已保存", "Settings saved");
    switch (name) {
      case "new":
        return showDialog(ui("添加模型", "Add model"),
          field(ui("模型别名", "Alias"), '<input id="route-name" maxlength="64" autocomplete="off">') +
          field("Base URL", '<input type="url" id="route-base" placeholder="http://127.0.0.1:11434/v1" autocomplete="off">',
            ui("填写到 /v1 等服务前缀。非本机服务必须使用 HTTPS。", "Include the version prefix, such as /v1. Remote services require HTTPS.")) +
          field(ui("模型名称", "Model ID"), '<input id="route-model" autocomplete="off">') +
          keyField() + ratesFields(), save("create"));
      case "create": {
        const provider = { base: $("route-base").value.trim(), model: $("route-model").value.trim() };
        const label = $("route-name").value.trim();
        if (!label || !provider.base || !provider.model)
          throw Error(ui("请填写别名、地址和模型名称", "Enter an alias, endpoint and model ID"));
        if (!fmConfirm(ui("请确认信任该地址。模型会收到问题、历史和命中的文档。", "This model may receive questions, history and matching documents. Trust this endpoint?") + "\n" + provider.base)) return;
        await api("/providers", "POST", { name: label, provider, key: $("route-key").value.trim(), rates: readRates() });
        message = ui("模型已添加，请选择工作流并应用到草稿。", "Model added. Choose a workflow to apply it.");
        break;
      }
      case "assign": {
        const w = workflow();
        const selected = Number($("route-choice").value) || null;
        const target = route(selected)?.provider || state.provider;
        if (!fmConfirm(w.flow.name + " → " + target.model + "\n" + target.base + "\n" + ui(
          "切换模型将新建草稿版本，原草稿待审批申请将失效。已发布应用需重新发布才会切换。继续？",
          "This creates a new draft version and invalidates pending reviews on the old draft. Published apps change only on republish. Continue?"
        ))) return;
        await api("/providers/workflows/" + w.id, "PUT", { version: w.version, provider_route: selected });
        message = ui("已更新草稿模型。试运行确认后可重新发布。", "Draft model updated. Check a trial run before republishing.");
        break;
      }
      case "key":
        return showDialog(ui("更新密钥", "Update key") + " · " + esc(item.name),
          `<p class="story">${esc(item.provider.base)}</p>` + keyField() +
          (item.has_key ? `<label class="flex"><input type="checkbox" id="route-forget">${ui("清除密钥并暂停此模型调用", "Clear key and pause calls to this model")}</label>` : ""),
          save("save-key:" + id));
      case "save-key": {
        const forget = $("route-forget")?.checked;
        const key = $("route-key").value.trim();
        if (!forget && !key) throw Error(ui("请填写密钥", "Enter a key"));
        await api(path + "/key", "PUT", { key: forget ? "" : key });
        break;
      }
      case "rates":
        return showDialog(ui("设置单价", "Set rates") + " · " + esc(item?.name || state.provider.model),
          ratesFields(item?.rates || data.default_rates), save("save-rates:" + id));
      case "save-rates":
        if (id) await api(path + "/rates", "PUT", readRates());
        else await api("/providers/default", "PUT", { provider: state.provider, rates: readRates() });
        break;
      case "test":
        if (!fmConfirm(ui("将发送一条简短测试请求，服务商可能收费。继续？", "Send one short test request? Provider charges may apply."))) return;
        await api(path + "/test", "POST", {});
        return notify(ui("模型连接成功", "Connected") + " · " + item.name);
      case "remove":
        if (!fmConfirm(ui("删除模型与内存中的密钥？", "Remove this model and its key?") + "\n" + item.name)) return;
        await api(path, "DELETE");
        message = ui("模型已删除", "Model removed");
        break;
      default: return;
    }
    if ($("dialog").open) $("dialog").close();
    const selectedFlow = $("route-flow").value;
    const scroll = $("surface").scrollTop;
    await refresh();
    await navigate(4);
    if (state.flows.some((w) => String(w.id) === selectedFlow)) {
      $("route-flow").value = selectedFlow;
      $("route-flow").onchange();
    }
    $("surface").scrollTop = scroll;
    notify(message);
  }

  return { load, render, bind, action };
})();
