// Use a separate loopback practice service. Agent configuration is exercised
// without depending on a model's choice of tools or request order.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const path = require("node:path");
const { createInterface } = require("node:readline");

module.exports = async function connectorChecks(p, c, origin, errors) {
  await p.goto(origin + "/#tools");
  await p.waitForSelector('[data-do="openApi"]');
  const examples = path.join(__dirname, "../examples");
  const server = spawn(
    "python3",
    ["-B", path.join(examples, "business-api.py"), "--port", "0"],
    {
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  const lines = createInterface({ input: server.stdout });
  try {
    const [url] = await Promise.race([
      once(lines, "line"),
      once(server, "exit").then(() => {
        throw Error("Practice API did not start");
      }),
    ]);
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
    const row = (name) => p.locator(".tool-line").filter({ hasText: name });
    const id = async (name) =>
      (
        await row(name)
          .locator('[data-do^="toolFlow:"]')
          .getAttribute("data-do")
      ).split(":")[1];
    const version = async (v) =>
      p
        .locator(".top .pill")
        .filter({ hasText: "v" + v })
        .waitFor();

    await c("openApi");
    await p.setInputFiles(
      "#specFile",
      path.join(examples, "business-openapi.yaml"),
    );
    await p.fill("#specBase", url);
    await c("previewApi");
    await p.waitForSelector(".api-pick");
    assert.equal(await p.locator(".api-pick").count(), 3);
    await c("importApi");
    await p.locator(".dialogError").filter({ hasText: "勾选" }).waitFor();
    const operation = (suffix) =>
      p.locator(".api-row").filter({ hasText: url + suffix });
    const inventory = operation("/inventory/{sku}");
    await inventory.locator(".api-pick").check();
    assert.equal(await inventory.locator(".api-input").inputValue(), "sku");
    await inventory.locator(".api-name").fill("库存查询 · OpenAPI");
    await inventory.locator(".api-pointer").fill("/available");
    const orders = operation("/orders");
    await orders.locator(".api-pick").check();
    await orders.locator(".api-name").fill("订单查询 · OpenAPI");
    await orders.locator(".api-pointer").fill("/data/status");
    await c("importApi");
    const stockId = await id("库存查询 · OpenAPI");
    const orderId = await id("订单查询 · OpenAPI");
    assert.equal(await row(url + "/tickets").count(), 0);
    await row("库存查询 · OpenAPI").locator("summary").click();
    assert.match(
      await row("库存查询 · OpenAPI").innerText(),
      /路径参数 sku.*\/available/,
    );
    await c("toolFlow:" + stockId);
    await p.fill("#message", "SKU-7");
    await c("send");
    assert.equal(await p.innerText("#answerText"), "12");

    await c("nav:6");
    const chooseStock = async () => {
      await c("mcpConnect");
      await p.fill("#mcpUrl", url + "/mcp");
      await c("discoverMcp");
      await c("chooseMcp:0");
    };
    await chooseStock();
    assert.match(await p.innerText("#connectorEdit"), /stock_lookup/);
    assert.match(await p.innerText("#connectorEdit pre"), /"sku"/);
    assert.equal(await p.inputValue("#mcpInput"), "sku");
    // The remote readOnlyHint is not an authorization decision.
    assert.equal(await p.isChecked("#mcpReadonly"), false);
    await p.fill("#mcpName", "库存审批 · MCP");
    await p.fill("#mcpBody", '{"sku":"{{input}}"}');
    await c("saveMcp");
    const reviewedId = await id("库存审批 · MCP");
    assert.equal(
      await row("库存审批 · MCP").locator('[data-do^="agentFlow:"]').count(),
      0,
    );
    await c("toolFlow:" + reviewedId);
    await p.fill("#message", "SKU-7");
    await c("send");
    await p.click('#panel [data-do^="review:"]');
    const preview = await p.innerText("#requestPreview");
    assert(preview.includes("MCP " + url + "/mcp"));
    assert.match(preview, /tools\/call stock_lookup/);
    assert(preview.includes('{"sku":"SKU-7"}'));
    await p.click('#dialog [data-do^="reject:"]');
    await p.locator("#answerText").filter({ hasText: "拒绝" }).waitFor();
    await c("nav:6");
    await chooseStock();
    await p.fill("#mcpName", "商品库存 · MCP");
    await p.check("#mcpReadonly");
    await c("saveMcp");
    const mcpId = await id("商品库存 · MCP");
    assert.match(await row("商品库存 · MCP").innerText(), /只读.*stock_lookup/);
    await c("toolFlow:" + mcpId);
    await c("node:1");
    await c("insert:1");
    await c("addNode:8");
    const name = p.locator(".g-field-name").last(),
      value = p.locator(".g-field-value").last();
    await name.fill("sku");
    await value.fill("/sku");
    await c("addField");
    await name.fill("amount");
    await value.fill("/available");
    await c("insert:2");
    await c("addNode:9");
    await name.fill("商品");
    await value.fill("");
    await p.click('[data-variable="vars.sku"]');
    await c("addField");
    await name.fill("库存");
    await value.focus();
    await p.click('[data-variable="vars.amount"]');
    await c("addField");
    await name.fill("摘要");
    await value.fill("可用 {{vars.amount}}");
    await c("save");
    await version(2);
    await p.fill("#message", "SKU-7");
    await c("send");
    assert.deepEqual(JSON.parse(await p.innerText("#answerText pre")), {
      商品: "SKU-7",
      库存: 12,
      摘要: "可用 12",
    });
    await c("node:3");
    await c("insert:3");
    await c("addNode:7");
    await p.selectOption("#agentCalls", "4");
    assert.equal(
      await p.locator('#agentTools input[value="' + reviewedId + '"]').count(),
      0,
    );
    for (const identifier of [orderId, mcpId])
      await p.check('#agentTools input[value="' + identifier + '"]');
    await c("save");
    await version(3);
    await p.reload();
    await c("node:4");
    assert.equal(await p.inputValue("#agentCalls"), "4");
    assert.equal(await p.locator("#agentTools input:checked").count(), 2);
    await c("yaml");
    const yaml = await p.inputValue("#code");
    assert.match(yaml, /kind: agent\b/);
    assert.match(yaml, /max_calls: 4/);
    assert(
      yaml.includes(orderId) && yaml.includes(mcpId) && !yaml.includes(url),
    );
    await c("graph");
    await c("templates");
    await c("loadTemplate");
    await p.setInputFiles("#templateFile", {
      name: "inventory.yaml",
      mimeType: "application/yaml",
      buffer: Buffer.from(yaml),
    });
    await c("previewTemplate");
    await p.waitForSelector(".tool-binding");
    assert.equal(await p.locator(".tool-binding").count(), 3);
    for (const option of await p.locator(".tool-binding").all()) {
      assert.equal(await option.inputValue(), "");
      await option.selectOption(mcpId);
    }
    await c("createTemplate");
    await p.locator(".dialogError").filter({ hasText: "重复" }).waitFor();
    await p.selectOption("#bindTool2", orderId);
    await c("createTemplate");
    await version(1);
    assert.deepEqual(errors, []);
    console.log(
      "PASS: OpenAPI selection and path input, MCP discovery and execution, typed JSON output, multi-tool Agent editing and YAML rebinding",
    );
  } finally {
    lines.close();
    if (server.pid && server.exitCode === null && server.signalCode === null) {
      const exit = once(server, "exit");
      server.kill();
      await exit;
    }
  }
};
