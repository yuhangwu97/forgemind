"use strict";
window.GraphCanvas = (() => {
  const ops = {
    contains: "当前文本包含",
    equals: "当前文本等于",
    less_than: window.fmLang === "en" ? "Number less than" : "数值小于",
    greater_than: window.fmLang === "en" ? "Number greater than" : "数值大于",
    has_hits: "检索有结果",
    not_empty: "当前文本非空",
  };
  const compares = (op) => ["contains", "equals", "less_than", "greater_than"].includes(op);
  const allNodes = (flow) => [
    { id: "input", kind: "input", start: flow.graph.start },
    ...flow.graph.nodes,
    { id: "output", kind: "output" },
  ];
  function ports(n) {
    if (n.kind === "output") return [];
    if (n.kind === "input") return [["start", 129, ""]];
    if (n.kind === "branch")
      return [
        ["next", 65, "是"],
        ["otherwise", 193, "否"],
      ];
    return [["next", 129, ""]];
  }
  function edges(list) {
    const ids = new Map(list.map((n, i) => [n.id, i]));
    return list
      .flatMap((n, from) =>
        ports(n).map(([field, x, label]) => ({
          from,
          to: ids.get(n[field]),
          field,
          x,
          label,
        })),
      )
      .filter((e) => e.to != null);
  }

  // Longest-path layers keep every join below its deepest predecessor.
  // Preserve a virtual lane for edges that skip one or more layers.
  function arrange(list) {
    const lines = edges(list);
    const incoming = list.map(() => 0);
    const depth = list.map((n, i) => (i ? 1 : 0));
    for (const e of lines) incoming[e.to]++;
    const ready = list.map((_, i) => i).filter((i) => !incoming[i]);
    for (const i of ready) {
      for (const e of lines)
        if (e.from === i) {
          depth[e.to] = Math.max(depth[e.to], depth[i] + 1);
          if (!--incoming[e.to]) ready.push(e.to);
        }
    }
    // Incomplete drafts may contain cycles. Never recursively follow a path.
    const end = list.length - 1;
    depth[end] = Math.max(...depth.slice(0, end)) + 1;
    const rows = Array.from({ length: depth[end] + 1 }, () => []);
    const coords = list.map((_, i) => ({ i, parents: [], x: i }));
    coords.forEach((n) => rows[depth[n.i]].push(n));
    for (const e of lines) {
      e.bends = [];
      let parent = coords[e.from];
      let gap = e.x - 129;
      for (let y = depth[e.from] + 1; y < depth[e.to]; y++) {
        const lane = { parents: [[parent, gap]] };
        rows[y].push(lane);
        e.bends.push(lane);
        parent = lane;
        gap = 0;
      }
      if (depth[e.from] < depth[e.to]) coords[e.to].parents.push([parent, gap]);
    }
    rows.forEach((row, y) => {
      for (const n of row) {
        n.order = n.parents.length
          ? n.parents.reduce((sum, [p, gap]) => sum + p.x + gap, 0) /
            n.parents.length
          : Infinity;
      }
      row.sort((a, b) => a.order - b.order);
      row.forEach((n, i) => {
        n.x = 186 + (i - (row.length - 1) / 2) * 307;
        n.y = y * 157;
      });
    });
    return { positions: coords.map((n) => [n.x, n.y]), lines };
  }
  function layout(flow) {
    return arrange(allNodes(flow)).positions;
  }
  function walked(last, list, e) {
    const events = last?.events || [];
    const i = events.findLastIndex((ev) => ev.node_id === list[e.from].id);
    if (i < 0 || events[i + 1]?.node_id !== list[e.to].id) return false;
    const n = list[e.from];
    if (n.kind === "branch" && n.next === n.otherwise)
      return (
        e.field ===
        (events[i].detail.startsWith("条件不成立") ? "otherwise" : "next")
      );
    return true;
  }
  function wires(flow, pos, last) {
    const list = allNodes(flow),
      { positions, lines } = arrange(list);
    return lines
      .map((e) => {
        const [x, y] = pos[e.from],
          [u, v] = pos[e.to];
        const used = walked(last, list, e);
        let a = x + e.x,
          b = y + 105;
        let d = `M${a} ${b}`;
        function to(s, t) {
          const delta = Math.max(20, Math.abs(t - b) * 0.58);
          d += ` C${a} ${b + delta},${s} ${t - delta},${s} ${t}`;
          a = s;
          b = t;
        }
        // A skipped row is routed through a free lane in the automatic layout.
        if (v > y && positions[e.to][1] - positions[e.from][1] === v - y) {
          for (const lane of e.bends) {
            const px = lane.x + 129;
            to(px, lane.y + y - positions[e.from][1]);
            b += 105;
            d += ` V${b}`;
          }
        }
        to(u + 129, v);
        return `<path d="${d}" class="g-edge ${used ? "passed" : last ? "bypassed" : ""}" fill="none" stroke="var(--edge)" stroke-width="2" />`;
      })
      .join("");
  }
  // Cross-system checks are configured together in the designer. The left
  // projection and the branch must not be edited as two unrelated literals.
  function fieldCheck(flow, node) {
    const list = flow.graph.nodes;
    const branch = node.kind === "template" ? list.find((n) => n.id === node.next) : node;
    if (!["matches_field", "at_most_field"].includes(branch?.op)) return;
    const amount = branch.op === "at_most_field";
    const left = list.find((n) => n.next === branch.id && n.kind === "template");
    const leftVar = /^\{\{\s*vars\.([\w]+)\s*\}\}$/.exec(left?.text || "")?.[1];
    function source(name) {
      const map = list.find((n) => n.kind === "map" && n.fields.some((f) => f.name === name));
      const pointer = map?.fields.find((f) => f.name === name)?.pointer;
      const read = list.find((n) => n.kind === "tool" && n.next === map?.id);
      const tool = read && registeredTool(read.tool_id);
      return {
        title: tool?.name || ui("查询步骤", "Lookup") + " " + (read?.id || "—"),
        label: amount && pointer === "/available" ? ui("可用额度", "Available funds")
          : pointer ? inputFields.label({name: pointer.split("/").at(-1)}) : name || "—",
        pointer: pointer || "",
      };
    }
    const message = list.find((n) => n.id === branch.otherwise)?.text;
    return { first: source(leftVar), second: source(branch.value), message, amount };
  }
  function comparisonPanel({first, second, message, amount}) {
    const explanation = amount
      ? ui("第一项金额不能超过第二项额度。两边须为非负整数元或最多两位小数的文本，格式无效时停止。",
        "The first amount must not exceed the second. Use non-negative whole units or decimal text with at most two decimal places. Invalid amounts stop the workflow.")
      : ui("两项查询的字段都有值且一致时才能继续。", "Both lookups must return the same non-empty identifier.");
    return panelHead(amount ? ui("跨系统金额核对", "Cross-system amount check") : ui("跨系统字段核对", "Cross-system check")) +
      `<section class="scroll g-comparison">
        <p>${explanation}</p>
        ${[first, second].map((item, i) => `<div><b>${amount ? (i ? ui("额度 · ", "Limit · ") : ui("金额 · ", "Amount · ")) : ""}${esc(item.title)}</b>
          <span>${esc(item.label)} <code>${esc(item.pointer)}</code></span></div>`).join("")}
        <b>${ui("核对未通过时停止办理", "Stop when the check fails")}</b>
        <p>${esc(message || "—")}</p>
        <small>${ui("此处仅供查看。请在对话设计的「办理条件」中选择核对字段。", "Read only. Select both fields together in the designer’s Conditions step.")}</small>
      </section>`;
  }
  function summary(flow, n) {
    const check = fieldCheck(flow, n);
    if (check) return n.kind === "template"
      ? ui("核对字段 · ", "Check field · ") + check.first.label
      : check.amount ? check.first.label + " ≤ " + check.second.label
      : ui("一致才办理 · ", "Must match · ") + check.first.label + " = " + check.second.label;
    switch (n.kind) {
      case "input":
        return "用户问题";
      case "output":
        return "返回当前文本";
      case "retrieve":
        return retrievalLabel(flow) + " · Top " + flow.top_k;
      case "generate":
        return (entry.provider || state.provider).model;
      case "approval":
        if (n.stages?.length) return n.stages.map((s) => s.label + (s.reviewers?.length ? ui("（会签）", " (all)") : "")).join(" → ");
        return n.notify ? fmBotName(n.notify) + " · " + n.prompt : n.prompt;
      case "agent":
        if (!n.tool_ids.length) return "请先选择只读工具";
        if (n.tool_ids.some((id) => !registeredTool(id)))
          return "工具缺失，请重新选择";
        return n.tool_ids.length + " 个只读工具 · 最多 " + n.max_calls + " 次";
      case "map":
      case "json":
        return n.fields.map((pair) => pair.name).join(" · ") || "请添加字段";
      case "agent_tool":
      case "tool": {
        const t = registeredTool(n.tool_id);
        return t ? dshTool(t)?.label ?? toolLabel(t) : n.method + " · 工具缺失";
      }
      case "branch":
        return (
          ops[n.op] + (compares(n.op) ? "「" + (n.value || "") + "」" : "")
        );
      case "template":
        return n.text.trim() || "空模板";
    }
  }
  function draw(flow, pos, last, side, busy) {
    const list = allNodes(flow);
    const graph = $("graph");
    graph.classList.toggle("running", busy);
    const link = typeof graphLink === "undefined" ? null : graphLink;
    const lines = wires(flow, pos, last);
    graph.innerHTML =
      `<svg class="wire" width="630" height="574">${lines}</svg>` +
      list
        .map((n, i) => {
          const [title, icon, color, mi] = nodes[n.kind];
          const events = last?.events.filter((e) => e.node_id === n.id) || [];
          const ev = events.at(-1);
          const review =
            n.kind === "approval" &&
            ev &&
            ["waiting", "processing", "rejected"].includes(last.status);
          const err = !!(ev && last.error && last.events.at(-1) === ev);
          const timing = review
            ? reviewLabels[last.status]
            : ev
              ? time(events.reduce((sum, e) => sum + e.ms, 0)) +
                I(err ? "x" : "circle-check", err ? "error" : "ok")
              : last
                ? "未执行"
                : I("chevron-right");
          const active = side === "node" + i;
          const info = esc(summary(flow, n));
          const source = link?.index === i;
          const outlets = ports(n)
            .map(([key, x, label]) => {
              if (fieldCheck(flow, n))
                return label ? `<span class="g-port split" style="left:${x-1}px">${label}</span>` : "";
              const selected = source && link.field === key;
              const title = label
                ? "连接「" + label + "」分支"
                : "连接下一节点";
              return `<button class="g-port ${label ? "split" : ""} ${selected ? "selected" : ""}" style="left:${x - 1}px" title="${title}" aria-label="${title}" aria-pressed="${selected}" data-do="${key === "otherwise" ? "altlink" : "link"}:${i}">${label || I("plus")}</button>`;
            })
            .join("");
          return `<div class="node g-node ${i === 0 ? "n0" : ""} ${active ? "focus" : ""} ${source ? "g-source" : link && i ? "g-target" : ""} ${review ? (last.status === "rejected" ? "failed" : "waiting") : ev ? (err ? "failed" : "visited") : ""}" data-do="node:${i}" data-idx="${i}" style="left:${pos[i][0]}px;top:${pos[i][1]}px">
       <button class="g-body" aria-label="${title} · ${esc(n.id)}" title="${esc(n.id)} · ${info}">
        <span class="flex">${glyph(icon, color)}<b>${title}</b><span class="timing flex">${timing}</span></span>
        <span class="meta flex">${I(mi)}<span class="trunc">${info}</span></span></button>${outlets}</div>`;
        })
        .join("");
    const xs = pos.map((p) => p[0]),
      ys = pos.map((p) => p[1]),
      left = Math.min(...xs) - 15,
      top = Math.min(...ys) - 15;
    $("mini").innerHTML =
      `<svg viewBox="${left} ${top} ${Math.max(...xs) - left + 273} ${Math.max(...ys) - top + 130}">${lines}${pos.map(([x, y], i) => `<rect x="${x}" y="${y}" width="258" height="105" rx="16" fill="${nodes[list[i].kind][2]}" opacity=".65"/>`).join("")}</svg>`;
  }
  function agentEditor(n) {
    const ids = n.tool_ids;
    const available = tools.filter((t) => t.method === "GET");
    const missing = ids.filter((id) => !available.some((t) => t.id === id));
    const options = [...missing, ...available.map((t) => t.id)];
    return (
      field(
        "最多调用次数",
        select(
          "agentCalls",
          [1, 2, 3, 4, 5].map((v) => [v, v + " 次"]),
          n.max_calls,
        ),
        "模型可连续查询或提前结束。未查询时保留输入，否则返回最后一次工具结果。查询参数会发送给所选工具。",
      ) +
      '<div class="spread"><b>允许使用的只读工具</b><span class="sm" id="agentCount">' +
      ids.length +
      " / 8</span></div>" +
      '<div id="agentTools">' +
      (options
        .map((id) => {
          const t = registeredTool(id);
          return `<label><input type="checkbox" value="${esc(id)}" ${ids.includes(id) ? "checked" : ids.length >= 8 ? "disabled" : ""}><span>${t ? esc(toolLabel(t)) : '<span class="error">工具缺失，取消勾选以移除</span>'}
        <small>${t ? esc(toolTarget(t)) + " · " + toolAuth(t) : esc(id)}</small>${t?.description ? `<small>${esc(t.description)}</small>` : ""}</span></label>`;
        })
        .join("") || '<p class="empty">请先在「业务工具」注册只读工具。</p>') +
      "</div><small>请选择 1 到 8 个工具。调用结果将发给模型，供它决定下一步。</small>"
    );
  }
  function fieldRows(n) {
    const map = n.kind === "map";
    return n.fields
      .map(
        (pair, i) =>
          `<div class="g-field-row"><div class="spread"><span>${map ? "变量" : "字段"} ${i + 1}</span>${btn("移除", "", "dropField:" + i, "error")}</div>` +
          field(
            map ? "变量名" : "输出键",
            `<input class="g-field-name" maxlength="64" spellcheck="false" value="${esc(pair.name)}" placeholder="${map ? "order_id" : "订单号"}">`,
          ) +
          (map
            ? field(
                "JSON Pointer",
                `<input class="g-field-value" spellcheck="false" value="${esc(pair.pointer)}" placeholder="/data/id">`,
              )
            : field(
                "值模板",
                `<textarea class="g-field-value" rows="2" spellcheck="false" placeholder="{{vars.order_id}}">${esc(pair.value)}</textarea>`,
              )) +
          "</div>",
      )
      .join("");
  }
  function editFields(index) {
    const i = +q(".graph-editor").dataset.editor;
    read(f, i);
    const node = f.graph.nodes[i - 1];
    if (index == null) {
      if (node.fields.length >= 32) throw Error("每个节点最多 32 个字段。");
      node.fields.push(
        node.kind === "map"
          ? { name: "", pointer: "" }
          : { name: "", value: "" },
      );
    } else {
      if (node.fields.length === 1) throw Error("请至少保留一个字段。");
      node.fields.splice(index, 1);
    }
    $("graphFields").innerHTML = fieldRows(node);
    markEdited();
    drawGraph();
    if (index == null) all(".g-field-name").at(-1).focus();
  }
  function variableButtons(flow, n) {
    // Only show variables reachable upstream, even during an incomplete edit.
    const upstream = new Set([n.id]);
    for (const id of upstream) {
      for (const p of flow.graph.nodes)
        if (p.next === id || p.otherwise === id) upstream.add(p.id);
    }
    const names = new Set(
      flow.graph.nodes
        .filter((p) => upstream.has(p.id) && p.kind === "map")
        .flatMap((p) => p.fields.map((x) => x.name))
        .filter(Boolean),
    );
    const pairs = [
      ["question", "用户问题"],
      ["text", "当前文本"],
      ["context", "带引用的原文"],
      ["count", "命中数"],
      ...[...names].map((name) => ["vars." + name, "映射变量"]),
    ];
    return (
      '<div class="g-vars">' +
      pairs
        .map(
          ([v, t]) =>
            `<button data-variable="${esc(v)}" title="插入 ${t}"><code>{{${esc(v)}}}</code>${t}</button>`,
        )
        .join("") +
      "</div>" +
      (names.size
        ? "<small>选择执行路径上已提取的变量。未经过映射节点时，变量不可用。</small>"
        : "")
    );
  }
  function approvalFields(n) {
    const stages = n.stages || [];
    const members = state.reviewers || [];
    const choices = [[0, ui("单级 · 任一审批员", "Single · any reviewer")],
      ...[1, 2, 3, 4, 5].map((count) => [count, ui("按顺序 · " + count + " 级", "Sequential · " + count)])];
    return field(ui("审批方式", "Review order"), select("reviewCount", choices, stages.length),
      state.me.team ? ui("每级可指定一人或多人会签。分级后申请人不能自批，同一人不能重复审批。",
        "Assign one or several reviewers to a stage. Each person may review once, excluding the applicant.")
        : ui("本地可逐级体验。指定主管和多人会签需团队工作区。", "Use a team workspace to assign a manager or require all reviewers.")) +
      '<div id="graphStages">' + stages.map((step, i) => {
        const title = ui("第 " + (i + 1) + " 级", "Stage " + (i + 1));
        const selected = step.reviewers?.length ? "@all" : step.reviewer || "";
        const group = (step.reviewers || []).filter(Boolean);
        const people = [...new Set([...members, ...group, step.reviewer].filter((m) => m && m !== "@manager"))];
        const memberLabel = (m) => m + (members.includes(m) ? "" : ui("（不可用）", " (unavailable)"));
        const pick = [
          ["", ui("任一审批员", "Any reviewer")],
          ["@manager", ui("申请人的直属主管", "Applicant’s manager")],
          ["@all", ui("多人会签 · 全部通过", "Everyone must approve")],
          ...people.map((m) => [m, memberLabel(m)]),
        ];
        return '<div class="g-review">' + field(title,
          '<input class="g-review-name" maxlength="48" value="' + esc(step.label) + '">') +
          (state.me.team || selected ? field(ui("审批人", "Reviewer"),
            select("graphReviewer" + i, pick, selected)) +
            '<fieldset class="g-signers"' + (selected === "@all" ? "" : " hidden") + '><legend>' + ui("选 2 至 8 人 · 已选 " + group.length, "Choose 2–8 · " + group.length + " selected") + '</legend>' +
              people.map((m) => '<label><input type="checkbox" value="' + esc(m) + '"' +
                (group.includes(m) ? " checked" : "") + '><span translate="no">' + esc(memberLabel(m)) + '</span></label>').join("") +
            '</fieldset><small class="g-manager-note"' + (selected === "@manager" ? "" : " hidden") + '>' +
              ui("提交时按组织信息确定主管。此级不可转交。", "The applicant’s manager is assigned at submission. No handoff.") +
            '</small>' : "") + '</div>';
      }).join("") + '</div>';
  }
  function syncReviewers() {
    for (const row of all("#graphStages .g-review")) {
      const who = row.querySelector("select")?.value;
      const group = row.querySelector(".g-signers");
      if (!group) continue;
      group.hidden = who !== "@all";
      row.querySelector(".g-manager-note").hidden = who !== "@manager";
      const count = group.querySelectorAll("input:checked").length;
      group.querySelector("legend").textContent = ui("选 2 至 8 人 · 已选 " + count, "Choose 2–8 · " + count + " selected");
      for (const box of group.querySelectorAll("input")) box.disabled = !box.checked && count >= 8;
    }
  }
  function readReviewers() {
    return all("#graphStages .g-review").map((row) => {
      const reviewer = row.querySelector("select")?.value;
      const stage = { label: row.querySelector(".g-review-name").value.trim() };
      if (reviewer === "@all") {
        const names = [...row.querySelectorAll(".g-signers input:checked")].map((box) => box.value);
        // Never silently turn an incomplete countersignature into any-reviewer approval.
        stage.reviewers = names.length ? names : [""];
      } else if (reviewer) stage.reviewer = reviewer;
      return stage;
    });
  }
  const ordinaryRead = (n) => {
    if (n.kind !== "tool" || n.method !== "GET") return false;
    const t = registeredTool(n.tool_id);
    return t && !t.mcp_tool && !dshTool(t) && !orderPractice.isDemo(t);
  };
  function queryBudget(timeout, retries) {
    const seconds = timeout * (retries + 1) + [0, .3, .9][retries];
    return ui(
      `每项查询最多等待约 ${seconds} 秒，全部成功后再继续。`,
      `Allow up to about ${seconds} s per lookup. All must succeed to continue.`
    );
  }
  function querySettings(flow) {
    const policy = flow.read_policy;
    const count = flow.graph.nodes.filter(ordinaryRead).length;
    if (!count && !policy) return "";
    const choices = [
      [0, ui("沿用连接器设置", "Use connector defaults")],
      [1, ui("逐项查询", "One at a time")],
      ...[2, 3, 4].map((n) => [n, ui(`最多同时查 ${n} 项`, `Up to ${n} at once`)]),
    ];
    return '<section class="g-queries"><h3>' + ui("整个流程的查询方式", "Lookup settings for this workflow") + "</h3>" +
      field(ui("查询安排", "Scheduling"), select("queryParallelism", choices, policy?.parallelism || 0),
        ui("只合并互不依赖的查询。需要上一步结果或条件判断时，系统会自动等待。", "Only independent lookups run together. Dependencies and conditions still run in order.")) +
      '<div id="queryLimits"' + (policy ? "" : " hidden") + ">" +
      field(ui("每次最多等待", "Wait per attempt"), select("queryTimeout", Array.from({length:20}, (_,i) =>
        [i+1, ui((i+1)+" 秒", (i+1)+" s")]), policy?.timeout_seconds ?? 20)) +
      field(ui("临时故障", "Temporary failure"), select("queryRetries", [
        [0, ui("直接停止", "Stop")],
        [1, ui("再试 1 次", "Retry once")],
        [2, ui("再试 2 次", "Retry twice")],
      ], policy?.retries ?? 0),
      ui("仅重试超时、连接失败或部分服务暂不可用的查询。写入和审批不会自动重试。", "Retry only timeouts, connection failures and temporary outages. Writes and approvals are never retried automatically.")) +
      '<small id="queryBudget" class="g-budget">' +
      esc(queryBudget(policy?.timeout_seconds ?? 20, policy?.retries ?? 0)) + '</small></div></section>';
  }
  function updateLimits() {
    if (!$("queryParallelism")) return;
    $("queryLimits").hidden = +$("queryParallelism").value === 0;
    $("queryBudget").textContent = queryBudget(+$("queryTimeout").value, +$("queryRetries").value);
  }
  function editor(flow, i) {
    const list = allNodes(flow),
      n = list[i],
      k = n.kind;
    const check = fieldCheck(flow, n);
    if (check) return comparisonPanel(check);
    let body = "";
    if (k === "input")
      body = field(
        "试运行问题",
        `<textarea id="sampleQ" rows="4" maxlength="4000">${esc(buffer || last?.question || "")}</textarea>`,
        "初始文本为用户问题。修改后可点顶部「试运行」。",
      );
    if (k === "output")
      body =
        '<p class="story">返回当前文本以及最近一次检索的片段。若要调整排版，可在前一个节点的连线上插入文本模板。</p>';
    if (k === "approval")
      body = '<div id="approvalFields">' + approvalFields(n) + "</div>" + field(
        "审批说明",
        `<textarea id="graphPrompt" rows="5" maxlength="2000">${esc(n.prompt)}</textarea>`,
        "运行到这里时暂停。拒绝会结束本次运行，批准后继续执行。写入工具必须紧跟此节点。",
      ) +
      field(
        ui("审批通过后通知", "Notify on approval"),
        select("graphNotify", [
          ["", ui("不发送", "None")],
          ...["feishu", "dingtalk", "wecom"].map(bot => [bot, fmBotName(bot)]),
        ], n.notify || ""),
        ui(
          "审批通过后，向配置的群机器人发送运行编号和审批状态。试运行也会发送。通知失败不影响后续步骤。",
          "Sends the run ID and approval status to the configured group bot, including in test runs. Delivery failures do not block later steps.",
        ),
      );
    if (k === "map" || k === "json")
      body =
        (k === "map"
          ? '<p class="story">从当前 JSON 文本提取变量，保留原文。路径留空取整个值，后续可用 <code>{{vars.order_id}}</code> 引用。变量名以字母或下划线开头，仅含英文字母、数字和下划线。</p>'
          : '<p class="story">用 JSON 对象替换当前文本。单独使用 <code>{{vars.order_id}}</code> 或 <code>{{count}}</code> 保留原类型，拼接文本时输出字符串。</p>') +
        '<div id="graphFields">' +
        fieldRows(n) +
        "</div>" +
        btn("添加字段", "plus", "addField", "border") +
        (k === "json"
          ? '<p class="sm g-var-hint">点击变量插入最近编辑的值模板</p>' +
            variableButtons(flow, n)
          : "");
    if (k === "agent") body = agentEditor(n);
    else if (isToolNode(n)) {
      const tool = registeredTool(n.tool_id);
      const choices = tools
        .filter((t) => t.method === n.method)
        .map((t) => [t.id, toolLabel(t)]);
      if (!tool) choices.unshift([n.tool_id, "绑定失效，请重新选择"]);
      body =
        field(
          "绑定工具",
          select("graphTool", choices, n.tool_id),
          k === "agent_tool"
            ? "模型决定是否查询及发送的参数。查询后使用工具响应，跳过时保留当前文本。"
            : (writesData(n) ? "人工审批通过后，" : "") +
                "将当前文本发送给工具，用响应替换当前文本。",
        ) + `<div id="graphToolInfo">${toolInfo(tool)}</div>`;
    }
    if (k === "branch")
      body =
        field("判断条件", select("graphOp", Object.entries(ops), n.op)) +
        `<div id="graphCompare" ${compares(n.op) ? "" : "hidden"}>${field("比较值", `<textarea rows="3" id="graphValue" placeholder="输入要比较的文本">${esc(n.value || "")}</textarea>`, "区分大小写，保留首尾空白。")}</div>`;
    if (k === "template")
      body =
        field(
          "文本模板",
          `<textarea rows="6" id="graphText" spellcheck="false">${esc(n.text)}</textarea>`,
          "替换当前文本。最多 6000 字，展开后不超过 32 KiB。",
        ) + variableButtons(flow, n);
    if (k === "retrieve" || k === "generate")
      body =
        (k === "retrieve"
          ? `<p class="story">用当前文本查询知识库，不改变文本。未命中时继续执行，可在下游用「检索有结果」判断。</p><p class="empty">${retrievalLabel(flow)} · Top ${flow.top_k}</p>`
          : `<p class="story">使用当前文本与最近一次检索的资料生成回答，替换当前文本。若检索未命中则跳过模型，返回未命中提示。</p><p class="empty">${esc((entry.provider || state.provider).model)} · 温度 ${flow.temperature}</p>`) +
        btn("调整共享配置", "settings-2", "config", "border");
    if (k === "input" || ordinaryRead(n)) body += querySettings(flow);
    const targets = list
      .filter(
        (t) =>
          t.kind !== "input" &&
          t !== n &&
          (!writesData(t) || k === "approval") &&
          (k !== "input" || t.kind !== "output"),
      )
      .map((t) => [t.id, nodes[t.kind][0] + " · " + t.id]);
    const connections = ports(n)
      .map(([key, _, label]) => {
        const choices = targets.some(([id]) => id === n[key])
          ? targets
          : [[n[key] || "", "连接无效，请重新选择"], ...targets];
        return `<div class="g-connection">${field(label ? label + " · " + (label === "是" ? "条件成立" : "条件不成立") : "连接到", select("graph-" + key, choices, n[key]))}${btn("插入节点", "plus", (key === "otherwise" ? "altinsert:" : "insert:") + i, "border")}</div>`;
      })
      .join("");
    return (
      panelHead(nodes[k][0]) +
      `<div class="scroll graph-editor" data-editor="${i}"><p class="g-id sm">节点 ID　<code>${esc(n.id)}</code></p>${body}${connections}${i && i < list.length - 1 ? btn("删除节点", "x", "cut:" + i, "error") : ""}</div><div class="panelfoot spread">${btn("放弃编辑", "undo-2", "revert")}${btn("保存版本", "check", "save", "primary")}</div>`
    );
  }
  function read(flow, i) {
    if (q(".graph-editor")?.dataset.editor !== String(i)) return;
    if ($("queryParallelism")) {
      const parallelism = +$("queryParallelism").value;
      if (parallelism) flow.read_policy = {
        parallelism, timeout_seconds: +$("queryTimeout").value,
        retries: +$("queryRetries").value,
      };
      else delete flow.read_policy;
    }
    if (i === 0) {
      flow.graph.start = $("graph-start").value;
      return;
    }
    const n = flow.graph.nodes[i - 1];
    if (!n) return;
    n.next = $("graph-next").value;
    if (n.kind === "template") n.text = $("graphText").value;
    if (n.kind === "approval") {
      n.prompt = $("graphPrompt").value;
      const stages = readReviewers();
      if (stages.length) n.stages = stages;
      else delete n.stages;
      if ($("graphNotify").value) n.notify = $("graphNotify").value;
      else delete n.notify;
    }
    if (n.kind === "agent") {
      const checked = all("#agentTools input:checked").map((e) => e.value);
      // Opening an imported graph must not reorder the model's tool list.
      n.tool_ids = [...new Set([...n.tool_ids, ...checked])].filter((id) =>
        checked.includes(id),
      );
      n.max_calls = +$("agentCalls").value;
    } else if (isToolNode(n)) n.tool_id = $("graphTool").value;
    if (n.kind === "map" || n.kind === "json")
      n.fields = all("#graphFields .g-field-row").map((row) => ({
        name: row.querySelector(".g-field-name").value,
        [n.kind === "map" ? "pointer" : "value"]:
          row.querySelector(".g-field-value").value,
      }));
    if (n.kind === "branch") {
      n.otherwise = $("graph-otherwise").value;
      n.op = $("graphOp").value;
      if (compares(n.op)) n.value = $("graphValue").value;
      else delete n.value;
    }
  }
  document.addEventListener("input", (e) => {
    if (e.target.closest(".g-queries")) updateLimits();
    if (e.target.closest("#graphStages")) syncReviewers();
    if (e.target.id === "reviewCount") {
      const count = +e.target.value;
      const stages = readReviewers().slice(0, count);
      while (stages.length < count)
        stages.push({ label: ui("第 " + (stages.length + 1) + " 级审批", "Review " + (stages.length + 1)) });
      $("approvalFields").innerHTML = approvalFields({ stages });
      syncReviewers();
      // The original select has been detached, so propagate one editor update.
      const editor = q(".graph-editor");
      read(f, +editor.dataset.editor);
      markEdited();
      drawGraph();
      return;
    }
    if (e.target.closest("#agentTools")) {
      const count = all("#agentTools input:checked").length;
      $("agentCount").textContent = count + " / 8";
      for (const box of all("#agentTools input"))
        box.disabled = !box.checked && count >= 8;
    }
    if (e.target.id === "graphOp")
      $("graphCompare").hidden = !compares(e.target.value);
    if (e.target.id === "graphTool")
      $("graphToolInfo").innerHTML = toolInfo(registeredTool(e.target.value));
  });
  document.addEventListener("focusin", (e) => {
    if (e.target.matches("#graphFields textarea")) {
      for (const input of all("#graphFields textarea"))
        input.classList.toggle("var-target", input === e.target);
    }
  });
  document.addEventListener("click", (e) => {
    const target = e.target.closest(".g-vars [data-variable]");
    if (!target) return;
    const input =
      $("graphText") ||
      q("#graphFields .var-target") ||
      q("#graphFields textarea");
    input.setRangeText(
      "{{" + target.dataset.variable + "}}",
      input.selectionStart,
      input.selectionEnd,
      "end",
    );
    input.focus();
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return { layout, wires, draw, editor, read, editFields };
})();
