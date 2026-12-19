"use strict";

// The designer separates the whole reserved origin from business tools.
// Shortcuts and receipts require the built-in request shapes in src/practice.rs.
const orderPractice = (() => {
  const prefix = "https://practice.forgemind.invalid/";
  const isDemo = (tool) => Boolean(tool?.url?.startsWith(prefix));
  const specs = [
    ["orders", "GET", "order"],
    ["inventory", "GET", "sku"],
    ["tickets", "POST", "text"],
  ];
  const orders = {
    low: { id: "FM2048", stock: 2 },
    normal: { id: "FM4096", stock: 8 },
    high: { id: "FM1024", stock: 12 },
    missing: { id: "FM404", stock: null },
  };

  function route(tool) {
    if (
      !isDemo(tool) ||
      tool.requires_token ||
      tool.mcp_tool ||
      tool.request_schema ||
      tool.path_param ||
      tool.body_template ||
      tool.result_pointer
    )
      return;
    return specs.find(
      ([path, method, field]) =>
        tool.url === prefix + path &&
        tool.method === method &&
        tool.input_field === field,
    )?.[0];
  }

  function select(catalog, starter = false) {
    const required = starter ? specs.slice(0, 1) : specs;
    const items = required.map(([path]) =>
      catalog.find((tool) => route(tool) === path),
    );
    return items.every(Boolean) ? items : null;
  }

  function unavailable() {
    return Error(
      ui(
        "练习工具有变化，请刷新后重试。",
        "Practice tools changed. Refresh and try again.",
      ),
    );
  }

  // Admins install missing tools. Editors can only read the current catalog.
  // The designer also needs all tools to rebuild its selection list.
  async function prepare({ starter = false, withCatalog = false } = {}) {
    const installed =
      state.me.role === "admin"
        ? await api("/designer/practice", "POST", {})
        : null;
    const catalog = withCatalog || !installed ? await api("/tools") : null;
    const items = select(installed ?? catalog, starter);
    if (!items) throw unavailable();
    if (
      installed &&
      catalog &&
      items.some((t) => !catalog.some((u) => u.id === t.id))
    )
      throw unavailable();
    return { items, catalog };
  }

  // Quick start resolves only the freshly selected IDs. Historical receipts
  // resolve current bindings and fall back to normal details on any mismatch.
  function localOrder(graph, lookup = registeredTool) {
    if (!graph) return false;
    let startsWithOrder = false;
    for (const node of graph.nodes) {
      if (node.notify) return false;
      if (["approval", "map", "template", "branch", "json"].includes(node.kind))
        continue;
      if (node.kind !== "tool") return false;
      const tool = lookup(node.tool_id);
      const path = route(tool);
      if (!path || tool.method !== node.method) return false;
      if (node.id === graph.start) startsWithOrder = path === "orders";
    }
    return startsWithOrder;
  }

  // Check the actual plan before saving or reusing a draft. It must still
  // use all three selected tools, and may not use any other registrations.
  async function plan(preview) {
    const { items } = await prepare();
    const { flow } = await preview(items.map((t) => t.id));
    const lookup = (id) => items.find((tool) => tool.id === id);
    if (
      !localOrder(flow.graph, lookup) ||
      !items.every((tool) => flow.graph.nodes.some((n) => n.tool_id === tool.id))
    )
      throw unavailable();
    return flow;
  }

  return { orders, isDemo, route, select, prepare, localOrder, plan };
})();

// Practice shortcuts fill the composer only. Never send a question on selection.
const orderExamples = Object.values(orderPractice.orders).map(({ id, stock }) => [
  id,
  stock,
]);
function practiceInputs() {
  const paths = f.graph?.nodes.filter(isToolNode).map((node) => {
    if (node.kind !== "tool") return;
    const tool = registeredTool(node.tool_id);
    if (tool?.method === node.method) return orderPractice.route(tool);
  });
  if (!paths?.includes("orders") || !paths.every(Boolean)) return "";
  const hasStock = paths.includes("inventory");
  return `<div class="practice-inputs" aria-label="${ui("练习订单", "Practice orders")}" role="group">
    ${orderExamples
      .map(([order, count]) => {
        const hint =
          count === null
            ? ui("无订单", "Missing")
            : hasStock
              ? ui("库存 " + count, count + " in stock")
              : "";
        return `<button data-do="sampleOrder:${order}">${order}${hint ? `<small>${hint}</small>` : ""}</button>`;
      })
      .join("")}
  </div>`;
}

function practiceIntro() {
  if (state.me.role !== "admin" && !orderPractice.select(tools)) return "";
  return `<section class="practice-intro">
    <h3>${I("workflow")}${ui("试试订单工作流", "Try an order workflow")}</h3>
    <div class="practice-steps">${ui("查订单", "Order")}${I("chevron-right")}${ui("查库存", "Stock")}${I("chevron-right")}${ui("低库存审批", "Review low stock")}</div>
    <small>${
      state.me.role === "admin"
        ? ui(
            "使用 3 个本地模拟工具，缺少时自动添加。无需模型。",
            "Uses three simulated tools, adding any missing ones locally. No model required.",
          )
        : ui(
            "使用本地模拟工具，无需模型。",
            "Uses simulated tools. No model required.",
          )
    }</small>
    ${btn(ui("选择订单试运行", "Try an order"), "play", "nav:11", "border")}
    ${btn(ui("预览编排", "Preview design"), "", "practicePreview", "blue")}
  </section>`;
}

// An approval is local only if its saved request matches the ticket node.
function practiceOrder(run) {
  const graph = run.flow?.graph;
  const approval = run.approval;
  if (approval?.notify || !orderPractice.localOrder(graph)) return false;
  if (!approval) return true;
  return (
    orderPractice.route(approval.tool) === "tickets" &&
    graph.nodes.some(
      (node) => node.id === approval.next && node.tool_id === approval.tool.id,
    )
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
      orderPractice.route(registeredTool(node.tool_id)) === "inventory",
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
    const order = orderPractice.orders.normal.id;
    hint = ui(`换用 ${order} 查看已有订单。`, `Try ${order} to check an existing order.`);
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
