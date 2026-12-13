"use strict";
// Only the server-signed proposal for the current turn can be confirmed.
// Closing the dialog discards the conversation. Rewind never calls the model.
const workflowEdits = (() => {
  let session;
  const latest = () => session.turns.at(-1)?.result;
  const label = (op) =>
    ({
      threshold: ui("数值阈值", "Threshold"),
      compare: ui("比较方式", "Comparison"),
      notify: ui("审批通过后通知", "Notify on approval"),
      review: ui("审批说明", "Review instructions"),
      rename: ui("工作流名称", "Workflow name"),
      top_k: ui("检索条数", "Retrieval count"),
      temperature: ui("生成温度", "Temperature"),
    })[op];
  function display(op, value) {
    if (op === "notify") return fmBotName(value) || ui("不通知", "Off");
    if (op === "compare")
      return value === "less_than"
        ? ui("小于", "Less than")
        : ui("大于", "Greater than");
    return String(value);
  }
  function title(item) {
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

  function open() {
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
        <div id="edit-suggestions"></div>
        <div id="edit-compose">
          <textarea id="edit-message" aria-label="${ui("修改要求", "Edit instruction")}" rows="3" maxlength="1000" placeholder="${ui("描述你想修改的内容…", "What would you like to change?")}"></textarea>
          <div class="spread">${select(
            "edit-mode",
            [
              ["ai", "AI · " + state.provider.model],
              ["local", ui("本地规则", "Local rules")],
            ],
            "ai",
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
            "指令及可修改的条件、变量名与通知设置将发送到 ",
            "Instructions, conditions, variable names and notice settings go to ",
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
  }
  function message(text, error = false) {
    const el = $("edit-status");
    el.textContent =
      text ||
      ui("确认前不会改动工作流。", "Nothing changes until you confirm.");
    el.classList.toggle("error", error);
  }
  function changeTable(list) {
    return `<table id="edit-diff"><thead><tr><th>${ui("设置", "Setting")}</th><th>${ui("原值", "Before")}</th><th>${ui("修改后", "After")}</th></tr></thead><tbody>${list
      .map(
        (item) => `<tr data-op="${item.op}">
    <th>${esc(title(item))}${locationLabel(item)}</th><td><del>${esc(display(item.op, item.before))}</del></td><td><ins>${esc(display(item.op, item.after))}</ins></td></tr>`,
      )
      .join("")}</tbody></table>`;
  }
  function locationLabel(item) {
    return item.node_id
      ? `<small>${esc(item.node_id)}${item.field && ["threshold", "compare"].includes(item.op) ? " · " + esc(item.field) : ""}</small>`
      : "";
  }
  // Compare only the outgoing paths. No step or tool is executed.
  function comparePaths(change, flow) {
    const current = flow.graph.nodes.find((n) => n.id === change.node_id);
    const before = session.base.graph.nodes.find(
      (n) => n.id === change.node_id,
    );
    const a = Number(before.value),
      b = Number(current.value);
    const middle = a / 2 + b / 2;
    const sample =
      a === b
        ? a + 1
        : Number.isInteger(a) && Number.isInteger(b) && Math.abs(a - b) > 1
          ? Math.round(middle)
          : +middle.toPrecision(10);
    const title = /stock|inventory|available/i.test(change.field)
      ? ui("试填库存", "Stock level")
      : ui("试填数值", "Test value");
    const input = document.createElement("div");
    input.className = "edit-compare";
    input.innerHTML = `<label>${title}<input type="number" step="any" value="${sample}" aria-label="${title}"></label><output aria-live="polite"></output>`;
    function path(node, value) {
      const yes =
        node.op === "less_than"
          ? value < Number(node.value)
          : value > Number(node.value);
      let next = yes ? node.next : node.otherwise;
      while (next !== "output") {
        const dest = flow.graph.nodes.find((n) => n.id === next);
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
      const original = path(before, value),
        modified = path(current, value);
      output.innerHTML = `<span>${ui("原流程", "Before")} · ${esc(original)}</span><b>${ui("修改后", "After")} · ${esc(modified)}</b>`;
    };
    field.oninput();
    return input;
  }
  function render() {
    const previous = latest(),
      flow = previous?.flow || session.base;
    const { examples, settings, conditions, gate } = describe(flow);
    session.examples = examples;
    const intro = ui("想修改哪一步？", "What needs to change?");
    $("edit-chat").innerHTML = session.turns.length
      ? session.turns
          .map(
            ({ text, result: r }) =>
              `<div class="edit-user">${esc(text)}</div><div class="edit-reply">${I("spark", "blue")}<div>${r.last_changes
                .map(
                  (item) =>
                    `<div>${esc(title(item))}　${esc(display(item.op, item.before))} → <b>${esc(display(item.op, item.after))}</b></div>`,
                )
                .join("")}
        <small>${r.source === "ai" ? "AI" : ui("本地规则", "Local rules")} · ${ui("第 " + r.turn + " 轮", "Turn " + r.turn)}</small></div></div>`,
          )
          .join("")
      : `<h3>${intro}</h3><p>${ui("可以连续提出要求。预览会合并每一轮修改，最后一次确认保存。", "Make several edits. Review the combined diff and save them together.")}</p>`;
    $("edit-chat").scrollTop = $("edit-chat").scrollHeight;
    $("edit-suggestions").innerHTML = examples
      .slice(0, 3)
      .map((ex, i) => btn(esc(ex), "", "edit-example:" + i, "blue"))
      .join("");
    const changed = hasChanges();
    const summary = changed
      ? ui("待确认的修改", "Proposed changes")
      : ui("当前设置", "Current settings");
    let info = `<div class="spread"><h3>${summary}</h3><small>v${session.version}${changed ? " → v" + (session.version + 1) : ""}</small></div>`;
    if (changed) info += changeTable(previous.changes);
    else {
      info += `<dl class="edit-baseline">${settings.map((item) => `<div><dt>${esc(title(item))}${locationLabel(item)}</dt><dd>${esc(display(item.op, item.before))}</dd></div>`).join("")}</dl>`;
      if (!conditions.length && !gate && !previous)
        info += `<div class="edit-tip">${ui("要体验库存阈值和审批通知，先用订单示例生成一份草稿。", "For thresholds and approval notices, create an order flow first.")}${btn(ui("打开生成器", "Open designer"), "chevron-right", "edit-designer", "blue")}</div>`;
    }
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
    if (changed) {
      const seen = new Set();
      let anchor = $("edit-diff");
      for (const item of previous.changes) {
        if (
          !["threshold", "compare"].includes(item.op) ||
          seen.has(item.node_id)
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
  function close() {
    if (!session || session.saving) return;
    if (
      (hasChanges() || $("edit-message")?.value.trim()) &&
      !fmConfirm(
        ui(
          "关闭将放弃本次对话和未保存的修改，确定关闭？",
          "Discard this conversation and all unsaved edits?",
        ),
      )
    )
      return;
    session.controller?.abort();
    session = null;
    $("dialog").close();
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
    $("edit-message").value = "";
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
    async action(a) {
      if (a === "edit-flow") {
        open();
        return true;
      }
      if (!session) return false;
      const [key, arg] = a.split(":");
      switch (key) {
        case "close":
          close();
          break;
        case "edit-example":
          $("edit-message").value = session.examples[Number(arg)];
          $("edit-message").focus();
          buttons();
          message("");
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
