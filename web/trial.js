"use strict";

// The trial panel and read-only run inspector render the same saved response.
function branchSample(yes) {
  const root = f.graph?.nodes.find((n) => n.id === f.graph.start);
  if (root?.kind !== "branch" || !["contains", "equals"].includes(root.op))
    return "";
  if (yes) return root.value;
  return ["修改地址", "补开发票", "咨询售后"].find(
    (q) => !q.includes(root.value),
  );
}
function branchExamples() {
  if (!branchSample(true)) return "";
  return (
    item(esc(branchSample(true)), "试试条件成立时的路径", "play", "sampleYes") +
    item(esc(branchSample(false)), "试试没有匹配时的路径", "play", "sampleNo")
  );
}
function directDshStock(flow) {
  const graph = flow?.graph;
  if (graph?.nodes?.length !== 1) return;
  const [node] = graph.nodes;
  if (node.kind !== "tool" || node.method !== "GET" ||
      node.id !== graph.start || node.next !== "output") return;
  const route = dshTool(registeredTool(node.tool_id));
  if (route?.scenario) return route;
}

// Render the saved result only. Never query today's stock for an earlier run.
function dshStockReceipt(run) {
  if (run.status !== "succeeded" || run.error || run.failed || run.approval ||
      run.structured_output != null || typeof run.answer !== "string") return "";
  const route = directDshStock(run.flow);
  if (!route || !run.events.some((e) => e.step === "tool" && e.node_id === run.flow.graph.start))
    return "";
  let stock;
  try {
    stock = JSON.parse(run.answer);
  } catch {
    return "";
  }
  if (stock?.sku !== run.question.trim()) return "";
  return dshStockCard(stock, route);
}
function dshStockCard(stock, route) {
  if (stock?.scenario !== route.scenario || Object.keys(stock).length !== 5 ||
      typeof stock.sku !== "string" || !stock.sku ||
      ![stock.east, stock.west, stock.minimum].every((n) => Number.isSafeInteger(n) && n >= 0))
    return "";
  const gap = Math.max(0, stock.minimum - stock.east);
  const summary = gap
    ? ui(`东仓缺 ${gap} 件`, `East needs ${gap} more`)
    : ui("东仓库存充足", "East meets its safety stock target");
  return `<section class="order-receipt dsh-stock-receipt" translate="no">
    <small>${esc(route.label)}</small>
    <strong>${esc(stock.sku)} · ${summary}</strong>
    <dl>
      <dt>${ui("东仓库存", "East stock")}</dt><dd>${stock.east}</dd>
      <dt>${ui("西仓库存", "West stock")}</dt><dd>${stock.west}</dd>
      <dt>${ui("安全库存", "Safety stock")}</dt><dd>${stock.minimum}</dd>
    </dl>
    <p>${ui("这是查询时的库存，本次未发起补货。", "Stock at the time of this query. No restock was requested.")}</p>
    ${gap ? btn(ui("核对库存并补货", "Review restock options"), "layers", "dsh-open:" + route.scenario, "border") : ""}
    <details><summary>${I("chevron-right", "chev")}${ui("原始 JSON", "Raw JSON")}</summary>
      <pre>${esc(JSON.stringify(stock, null, 2))}</pre></details>
  </section>`;
}
function toolNotice(flow) {
  const bound = (flow.graph?.nodes || [])
    .filter(isToolNode)
    .flatMap((n) =>
      n.kind === "agent"
        ? n.tool_ids.map((tool_id) => ({ tool_id, method: "GET" }))
        : [n],
    );
  const review = flowUses(flow, "approval");
  const bot = flow.graph?.nodes.find((n) => n.kind === "approval")?.notify;
  const approvalNotice = bot
    ? `<p>${ui("审批通过后，已配置的机器人会发送真实群通知", "Approving sends a real group notice if the bot is configured")} · ${fmBotName(bot)}</p>`
    : "";
  if (!bound.length && !review) return "";
  const stock = directDshStock(flow);
  if (stock) {
    return `<div class="tool-notice"><b>${esc(stock.label)}</b>
      <p>${ui("输入 USB-C 查询东、西两仓库存。此工作流只读，不会提交补货申请。", "Enter USB-C to check both warehouses. This read-only workflow cannot request restocking.")}</p></div>`;
  }
  if (
    bound.length &&
    bound.every((n) => orderPractice.isDemo(registeredTool(n.tool_id)))
  ) {
    return `<div class="tool-notice"><b>${ui("本地练习", "Local practice")}</b><p>${ui("订单、库存和工单均为本地模拟数据。", "Orders, inventory and tickets are simulated locally.")}</p>${approvalNotice}</div>`;
  }
  return `<div class="tool-notice"><b>${bound.length ? "运行会调用实际业务接口" : "此流程含人工审批"}</b>${bound
    .map((n) => {
      const t = registeredTool(n.tool_id);
      return `<div>${esc(t ? toolMethod(t) : n.method)} · ${esc(t?.name || "未绑定")}</div><small>${esc(t ? toolTarget(t) : "请检查工具配置")}</small>`;
    })
    .join(
      "",
    )}${approvalNotice}<p>${bound.some((n) => n.method === "GET") ? "查询可能直接发送当前文本，请检查数据范围。" : ""}${review ? "进入审批后暂停，通过后继续执行。" : ""}</p></div>`;
}
function emptyChat() {
  const useDocs = flowUses(f, "retrieve");
  const ids = f.document_ids || [];
  const intro = !state.docs.length && !ids.length && useDocs;
  const warning =
    useDocs && (scopeWarning({ document_ids: ids }) || vectorWarning(f));
  return (
    `<div class="identity">${glyph("bot", "#8656eb")}<b class="trunc" translate="no">${esc(f.name)}</b></div><p class="muted">${intro ? "先添加资料，再问一个需要查阅原文的问题。" : f.graph ? "按画布连线执行，运行轨迹会显示实际经过的节点。" : esc(kinds[stepsMode()][2]) + "。"}</p><div class="line"></div>` +
    toolNotice(f) +
    (useDocs
      ? `<p class="sm">${retrievalLabel(f)} · Top ${f.top_k}</p><p id="chatWarning" class="error">${esc(warning)}</p>`
      : "") +
    (intro
      ? practiceIntro() +
        item(
          "导入我的文档",
          "支持 Markdown、TXT 和含文字的 PDF",
          "upload",
          "import",
        ) +
        item("试用入门指南", "导入一份真实的本地说明文档", "book-open", "guide")
      : (useDocs &&
        state.docs.some(
          (d) =>
            d.name === "ForgeMind-入门指南.md" &&
            (!ids.length || ids.includes(d.id)),
        )
          ? item("单个文档上限为多少？", "填入示例问题", "file-text", "example")
          : "") +
        (useDocs
          ? item(
              "查看知识库",
              `${state.docs.length} 份文档`,
              "book-open",
              "nav:2",
            )
          : branchExamples())) +
    (flowUses(f, "generate") ||
    flowUses(f, "agent_tool") ||
    flowUses(f, "agent")
      ? item("模型服务", esc((entry.provider || state.provider).model), "box", "nav:4")
      : "")
  );
}
function runTag(r) {
  if (r.return_note || r.external_reference || businessInbox.accepted(r) || (r.stage_label && r.status === "waiting"))
    return tag(esc(businessInbox.workflowStatus(r)));
  return tag(
    reviewLabels[r.status] || (r.error || r.failed ? "失败" : "执行成功"),
    r.status ? r.status === "succeeded" : !r.error && !r.failed,
  );
}
const inspectingRun = (i = tab) => i === 5 || i === 10;

// Read only the saved trace. Connector names and results can change after a
// run. Older snapshots keep their original per-step details below.
function lookupSummary(run) {
  if (!run.flow.read_policy) return "";
  const reads = new Set(run.flow.graph?.nodes.filter((n) =>
    n.kind === "tool" && n.method === "GET").map((n) => n.id));
  const groups = [];
  for (const ev of run.events) {
    if (ev.step !== "tool" || !reads.has(ev.node_id)) continue;
    const parallel = /^并行查询 ([1-4])\/([2-4]) · (.+) · 全组用时 (\d+) ms · (.*)$/su.exec(ev.detail);
    const single = !parallel && /^查询 (.+?) · (.*)$/su.exec(ev.detail);
    if (!parallel && !single) continue;
    const size = parallel ? +parallel[2] : 1;
    const position = parallel ? +parallel[1] : 1;
    const name = parallel ? parallel[3] : single[1];
    const ms = parallel ? +parallel[4] : ev.ms;
    const detail = parallel ? parallel[5] : single[2];
    const retry = /^已重试 ([12]) 次 · /.exec(detail);
    const retries = retry ? +retry[1] : 0;
    const ok = /^返回 \d+ 字$/.test(detail.slice(retry?.[0].length || 0));
    // The first failure is recorded last for diagnostics, even if it was
    // the first query in its group. Restore the original business order.
    let group = groups.at(-1);
    if (!group || group.size !== size || group.ms !== ms ||
        group.rows.some((row) => row.position === position)) {
      group = { size, ms, rows: [] };
      groups.push(group);
    }
    group.rows.push({ name, position, retries, ms: ev.ms, ok });
  }
  if (!groups.length) return "";
  const failed = groups.some((g) => g.rows.some((row) => !row.ok));
  let help = "";
  if (run.error && (failed || run.events.at(-1)?.step === "map")) {
    if (run.approval?.write_receipt || (run.approval?.decision && run.approval.tool && run.approval.tool.method !== "GET"))
      help = ui("写入可能已完成。先到目标系统核对原单，勿重复提交。", "A write may already be complete. Verify the record before resubmitting.");
    else if (!failed)
      help = ui("查询已返回，请核对结果中是否包含流程需要的字段。", "Check that the responses contain the fields this workflow needs.");
    else if (/401|403|授权|令牌|凭据/.test(run.error))
      help = ui("请管理员在连接器中心核对授权和可见范围，再验证查询。", "Ask an admin to check access and verify the lookup in Connectors.");
    else if (/400|404|422/.test(run.error))
      help = ui("请检查申请中的编号、信息格式及原系统中是否有对应记录。", "Check the submitted IDs, field formats and records in the source system.");
    else
      help = ui("后续步骤已停止。请在连接器中心单独验证失败的查询，再决定是否重新办理。", "Processing stopped. Verify the failed lookup in Connectors before starting again.");
  }
  return groups.map(({ size, ms, rows }) => {
    const heading = size > 1 ? ui("同时查询", "Concurrent lookups") : ui("逐项查询", "Single lookup");
    const retries = rows.reduce((sum, row) => sum + row.retries, 0);
    return `<section class="lookup-result" translate="no">
      <header><strong>${heading} · ${time(ms)}</strong><span>${ui("重试次数", "Retries")} ${retries}</span></header>
      ${rows.sort((a,b) => a.position - b.position).map((row) =>
        `<div class="lookup-row"><span class="${row.ok ? "lookup-ok" : "error"}">${row.ok ? ui("成功", "OK") : ui("失败", "Failed")}</span>
          <b>${esc(row.name)}${row.retries ? `<small>${ui(`重试 ${row.retries} 次`, `Retries ${row.retries}`)}</small>` : ""}</b>
          <span>${time(row.ms)}</span></div>`
      ).join("")}</section>`;
  }).join("") + (help ? `<p class="lookup-help">${help}</p>` : "");
}

function answer() {
  const r = last;
  const failedStep = r.events.at(-1)?.step;
  const help =
    failedStep === "retrieve"
      ? btn("知识库", "book-open", "nav:2", "border")
      : failedStep === "tool"
        ? btn("业务工具", "plug", "nav:6", "border")
        : ["plan", "generate", "agent_tool", "agent"].includes(failedStep)
          ? btn("模型服务", "box", "nav:4", "border")
          : btn("运行轨迹", "activity", "trace", "border");
  const engine = r.events.some(
    (e) =>
      e.step === "plan" ||
      e.step === "agent_tool" ||
      e.step === "agent" ||
      (e.step === "generate" && !e.detail.includes("已跳过生成")),
  )
    ? r.provider?.model
    : r.flow.graph
      ? "本地工作流"
      : "原文检索";
  const receipt = practiceReceipt(r) || dshStockReceipt(r);
  const write = businessInbox.writePanel(r);
  if (write) write.id = "answerText";
  const question = write && (r.question.length > 160 || r.question.trimStart().startsWith("{"))
    ? `<details class="write-input"><summary>${I("chevron-right", "chev")}${ui("查看运行参数", "View run input")}</summary><pre>${esc(r.question)}</pre></details>`
    : `<div class="question">${esc(r.question)}</div>`;
  const review =
    r.status !== "waiting"
      ? "审批详情"
      : state.me.role === "editor"
        ? ui("查看审批进度", "View review status")
        : "审核请求";
  const content = r.structured_output
    ? `<pre>${esc(JSON.stringify(r.structured_output, null, 2))}</pre>`
    : esc(r.answer).replace(/\[(\d+)\]/g, (m, i) =>
        r.hits[+i - 1]
          ? btn(i, "", "src:" + (i - 1), "ref", "查看检索片段")
          : m,
      );
  return `${question}<div class="identity">${glyph("bot", "#8656eb")}<b class="trunc" translate="no">${esc(r.flow.name)}</b>${tag("v" + r.version)}</div><small>${esc(engine || "本地工作流")} · #${r.id}</small>
 ${r.approval ? `<div class="review-link">${runTag(r)}${btn(review, "circle-check", "review:" + r.id, r.status === "waiting" ? "primary" : "border")}</div>` : ""}
 ${write?.outerHTML || ""}
 ${lookupSummary(r)}
 ${r.error ? `<p class="error" style="margin-top:15px">${esc(r.error)}</p><div class="diagnostic-links">${diagnostics.button(r)}${help}</div>` : write ? "" : receipt || `<div class="answer" id="answerText">${r.status === "waiting" ? "已暂停，等待人工审批。" : r.status === "processing" ? "正在执行，请勿重复提交。" : content}</div>`}
 ${r.hits.length ? `<div class="sources"><small>检索来源 · ${r.hits.length}</small>${r.hits.map((h, i) => `<button class="doc" data-do="src:${i}">${I("file-text", "blue")}<span class="trunc">[${i + 1}] ${esc(h.name)} · 第 ${h.chunk} 段</span>${I("arrow-up-right")}</button>`).join("")}</div>` : ""}
 ${receipt && !inspectingRun() ? `<div class="practice-next">${btn(ui("查看运行记录", "Run history"), "activity", "nav:5", "blue")}${tab === 1 ? btn(ui("回到画布", "View canvas"), "workflow", "dismiss", "border") : ""}</div>` : ""}
 <div class="stats">${I("timer")}${time(r.ms)}${r.tokens == null ? "" : ` · ${r.tokens} tokens`}${r.estimated_cny == null ? "" : ` · ≈ ¥${Number(r.estimated_cny.toPrecision(4))}`}<span class="grow"></span>${r.answer ? ib("copy", "copy", "复制结果") : ""}${inspectingRun() || r.approval ? "" : ib("refresh-cw", "rerun", "再次运行")}</div>`;
}
function chat() {
  const memory = inspectingRun() ? null : activeChat;
  const blocked = chatBlock(memory);
  const disabled = busy || blocked ? "disabled" : "";
  const examples = inspectingRun() || disabled ? "" : practiceInputs();
  const send = btn("", "arrow-up", "send", "primary", "发送问题");
  const form = !disabled && runForm.available()
    ? '<div class="form-launch">' + btn(["waiting", "processing"].includes(last?.status)
        ? ui("查看审批进度", "View review status") : ui("填写运行参数", "Run with a form"),
      "list-tree", "runForm", "border") + "</div>" : "";
  return `${inspectingRun() ? "" : chatBar()}<div class="scroll" id="chatScroll">${memory ? chatHistory(memory) : ""}${busy ? `<div class="question">${esc(buffer)}</div><p role="status" class="flex">${glyph("bot", "#8656eb")}工作流执行中…</p>` : last ? answer() : memory?.messages.length ? "" : emptyChat()}</div>
 ${examples}${form}
 ${inspectingRun() ? "" : `<div class="compose"><textarea rows="2" id="message" placeholder="${examples ? ui("输入订单号或选择上方示例…", "Choose a sample or enter an order ID…") : "输入问题…"}" maxlength="4000" aria-label="试运行问题" ${disabled}>${busy ? "" : esc(buffer)}</textarea><div class="spread"><small>${blocked || (memory ? "会话记忆 · Enter 发送" : "单次问答 · Enter 发送")}</small>${disabled ? send.replace("<button ", "<button disabled ") : send}</div></div>`}`;
}
function trace() {
  if (busy || !last)
    return `<div class="scroll muted">${busy ? "运行结束后可查看轨迹。" : "先发送一个问题，查看各步骤的实际执行情况。"}</div>`;
  const r = last;
  return `<div class="scroll"><div class="spread"><b>运行 #${r.id}</b>${runTag(r)}</div><p class="muted" style="margin:10px 0 20px">${time(r.ms)}${r.tokens == null ? "" : ` · ${r.tokens} tokens`}${r.estimated_cny == null ? "" : ` · ≈ ¥${Number(r.estimated_cny.toPrecision(4))}`} · v${r.version}</p>
 ${diagnostics.button(r)}
 ${lookupSummary(r)}
 ${flowUses(r.flow, "retrieve") ? `<div class="sm">检索设置 · ${retrievalLabel(r.flow, true)} · Top ${r.flow.top_k}</div>${r.hits.map((h, i) => item(esc(h.name) + " · 第 " + h.chunk + " 段", rankInfo(h), "file-text", "src:" + i)).join("")}` : ""}
 ${r.events.map((ev, i) => `<details ${i === 1 || (r.error && i === r.events.length - 1) ? "open" : ""}><summary><span class="flex">${I("chevron-right", "chev")}${nodes[ev.step][0]}${ev.node_id ? ` <small class="trunc">${esc(ev.node_id)}</small>` : ""}<span class="grow"></span>${time(ev.ms)}</span><div class="water"><i style="background:${nodes[ev.step][2]};width:${(100 * ev.ms) / Math.max(r.ms, 1)}%"></i></div></summary><pre>${esc(ev.detail)}</pre></details>`).join("")}
 <details><summary>运行配置快照</summary><pre>${esc(JSON.stringify(r.flow, null, 2))}</pre></details></div>`;
}

async function execute(s) {
  if (busy) return;
  const blocked = chatBlock(activeChat);
  if (blocked) {
    showSide("chat");
    notify(blocked);
    return;
  }
  if (!s.trim()) {
    showSide("chat");
    $("message")?.focus();
    return;
  }
  busy = true;
  buffer = s.trim();
  head();
  showSide("chat");
  try {
    if (activeChat) {
      const previous = activeChat;
      await readChat(previous.id);
      if (chatChanged(previous) || chatBlock(activeChat)) {
        notify(
          chatBlock(activeChat) ||
            ui(
              "会话已更新。请先核对最新结果，本次未发送。",
              "Chat updated. Check the latest result. Your message was not sent.",
            ),
        );
        return;
      }
    }
    const previous = activeChat;
    last = null;
    try {
      last = await api(flowPath() + "/run", "POST", {
        question: buffer,
        conversation_id: previous?.id,
        expected_provider: entry.provider || state.provider,
        version: entry.version,
      });
    } catch (error) {
      if (!previous) throw error;
      // The server may have committed a turn even if its HTTP reply was lost.
      // Only read receipts here. Never retry the workflow automatically.
      try {
        await readChat(previous.id);
      } catch {
        previous.uncertain = true;
        throw error;
      }
      if (chatChanged(previous)) {
        if (last?.question === buffer) setTestInput("");
        notify(
          ui(
            "已恢复会话，请核对最新结果，勿重复发送。",
            "Chat restored. Check the latest result before sending again.",
          ),
        );
        return;
      }
      if (activeChat.status === "running") activeChat.uncertain = true;
      throw error;
    }
    setTestInput("");
    if (activeChat) {
      activeChat.count++;
      activeChat.last_run_id = last.id;
      activeChat.messages.push({ id: last.id, question: last.question });
      syncChatRun(last);
    }
    if (last.status === "waiting") {
      state.waiting++;
      nav();
    }
  } finally {
    busy = false;
    head();
    showSide("chat");
  }
}

async function trialAction(key, val) {
  switch (key) {
    case "runForm":
      await runForm.open();
      break;
    case "submitForm":
      await runForm.submit();
      break;
    case "run":
      if (runForm.available() && !buffer.trim() && !$("sampleQ")) {
        await runForm.open();
        break;
      }
      if (side !== "chat" && !$("sampleQ")) {
        showSide("chat");
        $("message")?.focus();
        break;
      }
      await execute($("sampleQ")?.value ?? buffer);
      break;
    case "send":
      await execute(buffer);
      break;
    case "rerun":
      if (canReplaceInput(last.question)) await execute(last.question);
      break;
    case "sampleYes":
    case "sampleNo":
    case "sampleOrder":
    case "example": {
      const sample =
        key === "example"
          ? "单个文档上限为多少？"
          : key === "sampleOrder"
            ? val
            : branchSample(key === "sampleYes");
      if (!canReplaceInput(sample)) break;
      setTestInput(sample);
      $("message").value = buffer;
      $("message").focus();
      break;
    }
    case "clear":
      if (!canReplaceInput("")) break;
      activeChat = null;
      last = null;
      setTestInput("");
      showSide("chat");
      break;
    case "copy":
      await copy(last.answer);
      break;
    default:
      return false;
  }
  return true;
}

// Refresh pending requests from an app or MCP without discarding local edits.
let checkingQueue = false;
async function updateQueue() {
  const blocked = () =>
    !state || document.hidden || pending || busy || dirty || $("dialog").open;
  if (checkingQueue || blocked()) return;
  checkingQueue = true;
  try {
    const summary = await api("/approvals/waiting");
    if (blocked()) return;
    if (state.waiting !== summary.count) {
      state.waiting = summary.count;
      nav();
    }
    await businessInbox.poll(summary, blocked);
    if (
      last?.approval &&
      ["waiting", "processing"].includes(last.status) &&
      !blocked()
    ) {
      const current = await api("/runs/" + last.id);
      if (
        !blocked() &&
        current.id === last?.id &&
        businessInbox.changed(last, current)
      )
        updateReviewedRun(current);
    }
  } catch {
    // A background check must never hide the editor or resend a request.
  } finally {
    checkingQueue = false;
  }
}
