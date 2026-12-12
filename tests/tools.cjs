// Exercise both sides of an approval with the bundled, isolated practice API.
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { createInterface } = require("node:readline");
const path = require("node:path");
const assert = require("node:assert/strict");
module.exports = async function toolChecks(p, c, origin, errors) {
  const server = spawn(
    "python3",
    ["-B", path.join(__dirname, "../examples/business-api.py"), "--port", "0"],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const lines = createInterface({ input: server.stdout });
  let app;
  try {
    const [url] = await once(lines, "line");
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
    const tickets = async () =>
      (await (await p.request.get(url + "/tickets")).json()).data;
    const register = async (method, name, suffix, input, pointer) => {
      await c("newTool");
      await p.fill("#toolName", name);
      await p.fill(
        "#toolDescription",
        method === "GET"
          ? "仅当用户明确查询订单物流时使用，query 仅填订单号，例如 FM1024。"
          : "把用户反馈和订单进度提交给客服。",
      );
      await p.fill("#toolUrl", url + suffix);
      await p.selectOption("#toolMethod", method);
      await p.fill("#toolInput", input);
      await p.fill("#toolPointer", pointer);
      await c("saveTool");
      const row = p.locator(".tool-line").filter({ hasText: name });
      await row.waitFor();
      return (
        await row.locator('[data-do^="toolFlow:"]').getAttribute("data-do")
      ).split(":")[1];
    };
    await c("nav:6");
    const write = await register(
      "POST",
      "创建售后工单",
      "/tickets",
      "text",
      "/data/id",
    );
    const read = await register(
      "GET",
      "查询订单物流",
      "/orders",
      "q",
      "/data/status",
    );
    await c("agentFlow:" + read);
    await p.fill("#message", "查询订单 FM1024 的物流状态");
    await c("send");
    await p
      .locator("#answerText")
      .filter({ hasText: "已发货" })
      .waitFor({ timeout: 25000 });
    await c("trace");
    assert.match(await p.innerText("#panel"), /模型选择调用/);
    await c("node:1");
    await c("insert:1");
    await c("addNode:1");
    await p.fill("#graphText", "顾客反馈：{{question}}\n物流进度：{{text}}");
    await c("insert:2");
    await c("addNode:4");
    await c("bindTool:" + write);
    await p.waitForSelector("#graphTool");
    await c("node:3");
    await p.fill(
      "#graphPrompt",
      "请核对订单号与物流进度。通过后将创建一条售后工单。",
    );
    await c("save");
    await p.waitForFunction(() =>
      document.querySelector(".top")?.innerText.includes("v2"),
    );
    await c("yaml");
    const yaml = await p.inputValue("#code");
    assert.match(yaml, /kind: approval/);
    assert.match(yaml, /kind: agent_tool/);
    assert(!yaml.includes(url));
    await c("graph");
    await p.fill("#message", "查询订单 FM1024 的物流状态");
    await c("send");
    const review = p.locator('#panel [data-do^="review:"]');
    await review.waitFor({ timeout: 25000 });
    assert.deepEqual(await tickets(), []);
    await review.click();
    const preview = await p.innerText("#requestPreview");
    assert(
      preview.includes("POST") &&
        preview.includes(url + "/tickets") &&
        preview.includes("已发货"),
    );
    if (process.env.FORGEMIND_APPROVAL_SHOT) {
      await p.locator("#toast").waitFor({ state: "hidden" });
      await p.screenshot({ path: process.env.FORGEMIND_APPROVAL_SHOT });
    }
    await p.fill("#approvalNote", "重复申请");
    await p.click('#dialog [data-do^="reject:"]');
    await p.locator("#answerText").filter({ hasText: "拒绝" }).waitFor();
    assert.deepEqual(await tickets(), []);
    await c("publish");
    await c("on");
    const link = p.locator(".page details[open] .app-links a").last();
    const href = await link.getAttribute("href");
    app = await p.context().newPage();
    app.on("pageerror", (e) => errors.push(e.toString()));
    await app.goto(origin + href);
    await app.fill("#question", "查询订单 FM1024 的物流状态");
    await app.click("#send");
    await app.waitForSelector(".progress", { timeout: 25000 });
    await app.click(".progress");
    assert.match(await app.innerText("#thread"), /等待人工审批/);
    assert.deepEqual(await tickets(), []);
    await p.goto(origin + "/#approvals");
    await p.waitForSelector(".review-line");
    await p.getByRole("button", { name: "审核", exact: true }).first().click();
    await p.waitForSelector("#requestPreview");
    await p.fill("#approvalNote", "物流状态已确认");
    await p.click('#dialog [data-do^="approve:"]');
    await p.locator("#dialog").filter({ hasText: "T-001" }).waitFor();
    assert.match(await p.innerText("#dialog"), /物流状态已确认/);
    await app.click(".progress");
    await app.locator("#thread").filter({ hasText: "T-001" }).waitFor();
    assert.equal(await app.locator(".progress").count(), 0);
    const rows = await tickets();
    assert.equal(rows.length, 1);
    assert.match(rows[0].text, /FM1024 已发货/);
    assert(!(await app.innerText("#thread")).includes(url));
    await c("close");
    await c("nav:5");
    await p.locator('tbody [data-do^="record:"]').first().click();
    await c("trace");
    await p.locator("#panel summary").filter({ hasText: "人工审批" }).click();
    assert.match(await p.innerText("#panel"), /审批已通过/);
    await c("nav:1");
    await c("templates");
    await c("template:3");
    await c("createTemplate");
    await p.locator(".dialogError").filter({ hasText: "指定本机" }).waitFor();
    await p.selectOption("#bindTool0", read);
    await p.selectOption("#bindTool1", write);
    await c("createTemplate");
    await p
      .locator(".top .flowbtn")
      .filter({ hasText: "售后工单审批" })
      .waitFor();
    await p.fill("#message", "查询订单 FM1024 的物流状态");
    await c("send");
    await review.waitFor({ timeout: 25000 });
    await review.click();
    assert.match(await p.innerText("#requestPreview"), /已发货/);
    await p.click('#dialog [data-do^="approve:"]');
    await p
      .locator("#answerText")
      .filter({ hasText: "工单创建结果 · T-002" })
      .waitFor();
    assert.equal((await tickets()).length, 2);
    console.log("PASS: built-in approval template and explicit local bindings");
    await p.setViewportSize({ width: 390, height: 844 });
    await p.goto(origin + "/#tools");
    await p.waitForSelector(".tool-line");
    assert(
      await p.evaluate(
        () =>
          document.querySelector("#surface").scrollWidth <=
          document.querySelector("#surface").clientWidth,
      ),
    );
    await p.setViewportSize({ width: 1440, height: 900 });
    console.log(
      "PASS: real local Agent GET, automatic approval insertion, rejection, published request, one practice ticket, trace and mobile",
    );
  } finally {
    await app?.close();
    lines.close();
    if (server.exitCode === null && server.signalCode === null) {
      const exited = once(server, "exit");
      server.kill();
      await exited;
    }
  }
};
