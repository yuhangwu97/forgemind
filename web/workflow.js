"use strict";
// A graph is a draft until its whole definition is accepted by the server.
// The saved snapshot in entry.flow is also the source for reverting edits.
let graphLink = null;
const flowUses = (flow, kind) =>
  flow.graph
    ? flow.graph.nodes.some((n) => n.kind === kind)
    : flow.steps.includes(kind);
const flowSummary = (flow) =>
  flow.graph
    ? "自定义 · " + flow.graph.nodes.length + " 个节点"
    : kinds.find((k) => k[1] === flow.steps.join(" "))?.[0] || "固定流程";

function syncGraph() {
  keys = [
    "input",
    ...(f.graph ? f.graph.nodes.map((n) => n.kind) : f.steps),
    "output",
  ];
  graphLink = null;
  let saved;
  try {
    saved = JSON.parse(localStorage.getItem(posKey()));
  } catch {
    /* use auto-layout */
  }
  pos =
    Array.isArray(saved) &&
    saved.length === keys.length &&
    saved.every(
      (v) => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite),
    )
      ? saved
      : layout();
}

function markEdited() {
  dirty = true;
  if ($("saved")) $("saved").textContent = "未保存";
  if (f.graph && mode === "graph" && tab === 1) {
    last = null;
    if ($("saveGraph")) $("saveGraph").hidden = false;
  }
}

function readGraphEditor() {
  if (!f.graph || tab !== 1 || mode !== "graph") return;
  if (side.startsWith("node")) GraphCanvas.read(f, +side.slice(4));
  else if (side === "config") f = readForm();
}
function graphChanged(selected, relayout = false) {
  graphLink = null;
  if (relayout) {
    keys = ["input", ...f.graph.nodes.map((n) => n.kind), "output"];
    pos = layout();
    z = 1;
    dx = dy = 0;
    undoStack = [];
    redoStack = [];
  }
  markEdited();
  head();
  board();
  showSide(selected);
}
function edge(index, alternate = false) {
  return {
    index,
    field: index === 0 ? "start" : alternate ? "otherwise" : "next",
  };
}
function source(link) {
  return link.index === 0 ? f.graph : f.graph.nodes[link.index - 1];
}
function selectPort(index, alternate) {
  const target = edge(index, alternate);
  if (graphLink?.index === index && graphLink.field === target.field) {
    graphLink = null;
  } else {
    graphLink = target;
    notify("点选目标节点完成连接，按 Esc 取消");
  }
  drawGraph();
}
function connect(index) {
  const link = graphLink;
  if (
    !index ||
    link.index === index ||
    (!link.index && index === keys.length - 1)
  )
    throw Error("请选择另一个处理节点。");
  if (writesData(f.graph.nodes[index - 1]) && source(link).kind !== "approval")
    throw Error("写入工具的上一步只能是人工审批。");
  const id = f.graph.nodes[index - 1]?.id || "output";
  graphLink = null;
  const previous = source(link)[link.field];
  if (id === previous) {
    drawGraph();
    return;
  }
  source(link)[link.field] = id;
  graphChanged("node" + link.index);
  notify("连线已更新，保存时将检查所有路径");
}
let insertEdge, insertToolType;
const insertKinds = [
  ["branch", "按关键词、文本或检索结果选择两条路径"],
  ["template", "拼接问题、当前文本、片段数或原文"],
  ["retrieve", "用当前文本查询指定文档"],
  ["generate", "用当前文本和最近的检索结果生成回答"],
  ["tool", "发送当前文本，写入工具会自动添加审批"],
  ["agent_tool", "模型决定是否调用指定的只读工具"],
  ["approval", "暂停工作流，待人工核对并批准后继续"],
  ["agent", "从多个只读工具中选择，允许连续查询"],
  ["map", "按 JSON 路径提取变量，保留当前文本"],
  ["json", "将变量和文本组合成结构化 JSON"],
];
function insertDialog(index, alternate) {
  if (f.graph.nodes.length >= 32) throw Error("最多支持 32 个处理节点");
  graphLink = null;
  insertEdge = edge(index, alternate);
  const from = source(insertEdge);
  if (writesData(f.graph.nodes.find((n) => n.id === from[insertEdge.field])))
    throw Error("审批必须直接连接写入工具，请在审批前或写入后插入节点。");
  showDialog(
    "插入节点",
    insertKinds
      .map(([kind, desc], i) =>
        item(nodes[kind][0], desc, nodes[kind][1], "addNode:" + i),
      )
      .join(""),
  );
}
function insertNode(type, tool) {
  const g = f.graph;
  const kind = insertKinds[type][0];
  const parent = source(insertEdge);
  const next = parent[insertEdge.field];
  let num = 1;
  while (g.nodes.some((n) => n.id === kind + num)) num++;
  const node = { id: kind + num, kind, next };
  if (kind === "agent") {
    node.tool_ids = [];
    node.max_calls = 3;
  }
  if (kind === "map") node.fields = [{ name: "order_id", pointer: "/data/id" }];
  if (kind === "json") node.fields = [{ name: "result", value: "{{text}}" }];
  if (isToolNode(node) && kind !== "agent" && !tool) {
    insertToolType = type;
    const available = tools.filter(
      (t) => kind === "tool" || t.method === "GET",
    );
    showDialog(
      "选择" + nodes[kind][0],
      available
        .map((t) =>
          item(
            esc(toolLabel(t)),
            esc(toolTarget(t)) + " · " + toolAuth(t),
            "wrench",
            "bindTool:" + t.id,
          ),
        )
        .join("") ||
        '<p class="empty">没有可用的' +
          (kind === "agent_tool" ? "只读" : "") +
          "工具，请保存工作流后前往工具管理注册。</p>",
      btn("取消", "", "close", "border"),
    );
    return;
  }
  if (tool) {
    if (kind === "agent_tool" && tool.method !== "GET")
      throw Error("Agent 仅可调用只读工具。");
    node.tool_id = tool.id;
    node.method = tool.method;
  }
  const needsApproval = writesData(node) && parent.kind !== "approval";
  if ((needsApproval || kind === "approval") && flowUses(f, "approval"))
    throw Error("每个工作流仅支持一次审批。请直接在已有的审批后插入写入工具。");
  if (needsApproval && g.nodes.length > 30)
    throw Error("新增写入工具及审批需要两个可用节点。");
  if (kind === "approval") node.prompt = "请核对当前文本，确认继续执行。";
  if (kind === "template") node.text = "{{text}}";
  // Give a new condition a separate, editable false path by default.
  if (kind === "branch") {
    if (g.nodes.length > 30) throw Error("新增条件及默认分支需要两个可用节点");
    node.op = "contains";
    node.value = "帮助";
    node.otherwise = "fallback" + num;
    while (g.nodes.some((n) => n.id === node.otherwise))
      node.otherwise = "fallback" + ++num;
  }
  if (needsApproval) {
    while (g.nodes.some((n) => n.id === "review" + num)) num++;
    const review = {
      id: "review" + num,
      kind: "approval",
      prompt: toolPrompt(tool),
      next: node.id,
    };
    g.nodes.push(review);
    parent[insertEdge.field] = review.id;
  } else parent[insertEdge.field] = node.id;
  const index = g.nodes.push(node);
  if (node.otherwise)
    g.nodes.push({
      id: node.otherwise,
      kind: "template",
      text: "{{text}}",
      next: "output",
    });
  $("dialog").close();
  graphChanged("node" + index, true);
}
function removeNode(index) {
  const g = f.graph;
  const node = g.nodes[index - 1];
  if (!node || g.nodes.length < 2) throw Error("至少保留一个处理节点。");
  if (
    node.kind === "approval" &&
    writesData(g.nodes.find((n) => n.id === node.next))
  )
    throw Error("请先移除下游写入工具，再删除审批。");
  if (
    !confirm(
      "删除节点 " +
        node.id +
        "？上游将连接到它的下一步" +
        (node.kind === "branch"
          ? "（是分支）。否分支上的其他节点会保留，需重新连线或删除。"
          : "。"),
    )
  )
    return;
  const next = node.next === node.id ? "output" : node.next;
  g.nodes.splice(index - 1, 1);
  if (g.start === node.id) g.start = next === "output" ? g.nodes[0].id : next;
  for (const n of g.nodes) {
    if (n.next === node.id) n.next = next;
    if (n.otherwise === node.id) n.otherwise = next;
  }
  graphChanged("node0", true);
}

let catalog = [],
  proposed;
async function templatesDialog() {
  catalog = (await api("/templates")).map(builtinRecipe);
  const copy = f.graph
    ? item("复制当前工作流", "保留节点、连线和工作流设置", "copy", "cloneFlow")
    : !flowUses(f, "plan")
      ? item(
          "从当前流程创建节点图",
          "在副本中自由添加节点或调整连线",
          "workflow",
          "cloneFlow",
        )
      : "";
  showDialog(
    "工作流模板",
    '<div class="template-list">' +
      catalog
        .map(({ flow, description }, i) =>
          item(
            esc(flow.name),
            esc(description),
            flow.graph?.nodes.some(isToolNode)
              ? "plug"
              : i === 0
                ? "list-tree"
                : "book-open",
            "template:" + i,
          ),
        )
        .join("") +
      item("空白流程", "从一个可编辑的文本模板开始", "plus", "blankFlow") +
      '<div class="line"></div>' +
      copy +
      item(
        "导入 YAML 文件",
        "先检查配置和文档范围，导入为新的草稿",
        "import",
        "loadTemplate",
      ) +
      "</div>",
  );
}
function inheritGraph(graph, name) {
  return { ...structuredClone(f), name, steps: [], graph };
}
function graphCopy() {
  const name = [...f.name].slice(0, 59).join("") + " 副本";
  if (f.graph) return { ...structuredClone(f), name };
  const nodes = f.steps.map((kind, i) => ({
    id: kind,
    kind,
    next: f.steps[i + 1] || "output",
  }));
  if (!flowUses(f, "generate")) {
    nodes[0].next = "found";
    nodes.push(
      {
        id: "found",
        kind: "branch",
        op: "has_hits",
        next: "passage",
        otherwise: "missing",
      },
      { id: "passage", kind: "template", text: "{{context}}", next: "output" },
      {
        id: "missing",
        kind: "template",
        text: "知识库中未找到匹配的资料。",
        next: "output",
      },
    );
  }
  return inheritGraph({ start: nodes[0].id, nodes }, name);
}
function loadTemplateDialog() {
  showDialog(
    "导入工作流",
    field(
      "选择 YAML 文件",
      '<input id="templateFile" type="file" accept=".yaml,.yml">',
      "仅解析配置，最大 256 KiB。导入后不会自动运行或发布。",
    ),
    btn("返回", "", "templates", "border") +
      btn("预览配置", "file-text", "previewTemplate", "primary"),
  );
}
async function previewTemplate() {
  const file = $("templateFile").files[0];
  if (!file || file.size > 262144)
    throw Error("请选择不超过 256 KiB 的 YAML 文件。");
  const yaml = new TextDecoder("utf-8", { fatal: true }).decode(
    await file.arrayBuffer(),
  );
  const flow = await api("/templates/preview", "POST", { yaml });
  if ($("templateFile")?.files[0] === file) confirmTemplate(flow, true);
}
function confirmTemplate(input, imported = false, sample = "") {
  const flow = structuredClone(input);
  const restricted = flow.document_ids.length > 0;
  const remap = imported && restricted;
  const remapTools = imported
    ? (flow.graph?.nodes || [])
        .filter(isToolNode)
        .flatMap((node) =>
          node.kind === "agent"
            ? node.tool_ids.map((_, slot) => ({ node, slot, method: "GET" }))
            : [{ node, method: node.method }],
        )
    : [];
  proposed = { flow, remap, remapTools, sample };
  const bindings = remapTools
    .map(({ node, slot, method }, i) => {
      const options = tools
        .filter((t) => t.method === method)
        .map((t) => [t.id, toolLabel(t) + " · " + toolTarget(t)]);
      const label =
        method === "GET"
          ? "只读工具"
          : method === "POST"
            ? "POST 或需审批的 MCP 工具"
            : method + " 工具";
      return field(
        esc(node.id) +
          " · " +
          esc(label) +
          (node.kind === "agent_tool"
            ? " · Agent 调用"
            : node.kind === "agent"
              ? " · " + (slot + 1) + " / " + node.tool_ids.length
              : ""),
        select("bindTool" + i, [["", "选择本机工具"], ...options], "").replace(
          "<select",
          '<select class="tool-binding"',
        ),
        options.length
          ? "导入前请核对目标地址和待发送的数据。"
          : "请先在业务工具中注册符合要求的工具。",
      );
    })
    .join("");
  const scope = remap
    ? `<p class="story">原配置限定了 ${flow.document_ids.length} 份文档。编号仅在原工作区有效，请重新勾选本机文档。</p><div id="binding" class="template-scope">${docChoices([])}</div>`
    : flowUses(flow, "retrieve")
      ? `<p class="story">${retrievalLabel(flow)} · Top ${flow.top_k}</p>${restricted ? '<p class="muted">' + flow.document_ids.map((id) => esc(state.docs.find((d) => d.id === id)?.name || "已删除 #" + id)).join("、") + "</p>" : "<small>检索范围包含之后导入的文档。</small>"}`
      : "";
  showDialog(
    "创建工作流",
    field(
      "工作流名称",
      `<input id="templateName" maxlength="64" value="${esc(flow.name)}">`,
    ) +
      `<p class="story">${flowSummary(flow)} · ${["generate", "agent_tool", "agent"].some((k) => flowUses(flow, k)) ? "调用 " + esc(state.provider.model) : "不调用生成模型"}</p>` +
      (sample
        ? `<p class="sm">草稿将预填示例输入，点击发送后才会执行。</p><pre>${esc(sample)}</pre>`
        : "") +
      scope +
      bindings +
      `<details ${imported && !sample ? "open" : ""}><summary>${I("chevron-right", "chev")} 查看完整配置</summary><pre>${esc(JSON.stringify(flow, null, 2))}</pre></details>`,
    btn("返回", "", "templates", "border") +
      btn("创建草稿", "plus", "createTemplate", "primary"),
  );
}
async function createTemplate() {
  const { flow, remap, remapTools } = proposed;
  flow.name = $("templateName").value.trim();
  if (remap) {
    flow.document_ids = all("#binding input:checked").map((t) => +t.value);
    if (!flow.document_ids.length) throw Error("请先指定本机文档。");
  }
  if (!flow.name) throw Error("请填写工作流名称。");
  remapTools.forEach(({ node, slot, method }, i) => {
    const tool = registeredTool($("bindTool" + i).value);
    if (tool?.method !== method)
      throw Error("请为节点 " + node.id + " 指定本机工具。");
    if (node.kind === "agent") {
      if (node.tool_ids.slice(0, slot).includes(tool.id))
        throw Error("节点 " + node.id + " 中不能重复选择同一工具。");
      node.tool_ids[slot] = tool.id;
    } else node.tool_id = tool.id;
  });
  if (!canReplaceInput(proposed.sample || "")) return;
  const saved = await api("/flows", "POST", { flow });
  $("dialog").close();
  setTestInput(proposed.sample || "");
  proposed = null;
  mode = "graph";
  await refresh(saved.id);
  await navigate(1);
  if (innerWidth <= 880 && buffer) showSide("chat");
  notify("已创建草稿，点击节点编辑流程");
}
