// Chrome acceptance of the local designer. The browser performs every write
// through Studio. Read-only requests verify the saved graph and run history.
"use strict";
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

// The canvas can pan, but users must not have to scroll sideways in a dialog
// to see the inputs or reach a decision button.
async function checkLayout(page, stage) {
  const overflows = await page.locator("#dialog[open]").evaluate((dialog) => {
    const bounds = dialog.getBoundingClientRect();
    const controls = dialog.querySelectorAll("button, input, select, textarea");
    const issues = [];
    if (bounds.left < 0 || bounds.right > innerWidth) issues.push("dialog");
    for (const el of [dialog, ...dialog.children]) {
      if (el.scrollWidth > el.clientWidth + 1)
        issues.push([el.className, el.scrollWidth, el.clientWidth]);
    }
    for (const el of controls) {
      const rect = el.getBoundingClientRect();
      if (
        rect.width &&
        (rect.left < bounds.left - 1 || rect.right > bounds.right + 1)
      )
        issues.push([
          el.id || el.dataset.do || el.tagName,
          rect.left,
          rect.right,
        ]);
    }
    return issues;
  });
  assert.deepEqual(overflows, [], stage + " horizontal overflow");
}

async function scenario(page, base, token, english) {
  const click = (action) =>
    page.locator(`[data-do="${action}"]:visible`).first().click();
  const get = async (route) => {
    const response = await page.request.get(base + "/api/" + route, {
      headers: { "X-ForgeMind": "1" },
    });
    assert(response.ok(), route + " " + response.status());
    return response.json();
  };
  const name = english ? "Stock review" : "库存不足时创建客服工单";
  await page.goto(english ? base : base + "/#designer");
  if (english) {
    await page.click("[data-language]");
    await page.locator("html[lang=en] #signin").waitFor();
  }
  await page.fill("#accessKey", token);
  await page.click("#signin button");
  if (english) await click("designer");
  await page.locator("#dialog[open] #design-request").waitFor();
  const flows = (await get("state")).flows;
  const runs = await get("runs");
  await checkLayout(page, "Request");
  await click("design-practice");
  await page.waitForFunction(
    () => document.querySelector("#design-request")?.value,
  );
  const request = await page.inputValue("#design-request");
  assert.match(request, english ? /stock|inventory/i : /库存低于\s*5/);
  assert.match(request, english ? /ticket/i : /人工审批/);
  const tools = await get("tools");
  assert.equal(tools.length, 3);
  await page.selectOption("#design-mode", "local");
  const selection = page.locator("#design-tools > summary");
  await selection.click();
  assert.equal(await page.locator("#design-list :checked:visible").count(), 3);
  await checkLayout(page, "Practice tools");
  await selection.click();
  const [response] = await Promise.all([
    page.waitForResponse(base + "/api/designer/preview"),
    click("design-preview"),
  ]);
  assert(response.ok(), await response.text());
  const sent = response.request().postDataJSON();
  assert.equal(sent.requirement, request);
  assert.equal(sent.mode, "local");
  assert.deepEqual(sent.tool_ids.sort(), tools.map((tool) => tool.id).sort());
  const plan = await response.json();
  assert.equal(plan.source, "local");
  await page.locator("#dialog .design-steps").waitFor();
  const steps = await page.innerText(".design-steps");
  assert.match(steps, /\/data\/sku/);
  assert.match(steps, /\/available/);
  assert.match(steps, english ? /Human approval/ : /人工审批/);
  const firstDetail = page.locator(".design-steps summary").first();
  await firstDetail.press("Enter");
  await page.locator(".design-steps details[open] pre").first().waitFor();
  if (!english) {
    // A changed request must invalidate the old preview before it can be saved.
    await page.fill("#design-request", request.replace("5", "3"));
    assert(await page.isHidden('[data-do="design-save"]'));
    assert.equal(await page.locator(".design-steps").count(), 0);
    await page.fill("#design-request", request);
    await click("design-preview");
    await page.locator(".design-steps").waitFor();
  }
  assert.equal(await page.inputValue("#design-sample"), "FM2048");
  await page.fill("#design-name", name);
  await checkLayout(page, "Preview");
  assert.deepEqual((await get("state")).flows, flows);
  assert.deepEqual(await get("runs"), runs);

  await click("design-save");
  await page.locator("#dialog").waitFor({ state: "hidden" });
  await page.locator(".top .flowbtn").filter({ hasText: name }).waitFor();
  const saved = (await get("state")).flows;
  assert.equal(saved.length, flows.length + 1);
  const draft = saved.find((entry) => entry.flow.name === name);
  assert.equal(draft.version, 1);
  assert.equal(draft.published, null);
  assert.deepEqual(await get("runs"), runs);
  const { nodes } = draft.flow.graph;
  assert.deepEqual(draft.flow.graph, plan.flow.graph);
  assert.equal(await page.locator("#graph .g-node").count(), nodes.length + 2);
  const bound = nodes.filter((node) => node.kind === "tool");
  assert.deepEqual(
    bound
      .map((node) => tools.find((tool) => tool.id === node.tool_id).url)
      .sort(),
    ["inventory", "orders", "tickets"].map(
      (route) => "https://practice.forgemind.invalid/" + route,
    ),
  );
  const pointers = nodes
    .filter((node) => node.kind === "map")
    .flatMap((node) => node.fields.map((field) => field.pointer));
  assert(pointers.includes("/data/sku") && pointers.includes("/available"));
  assert(nodes.some((node) => node.kind === "branch" && node.value === "5"));
  const write = bound.find((node) => node.method === "POST");
  assert.equal(nodes.find((node) => node.kind === "approval").next, write.id);

  assert.equal(await page.inputValue("#message"), "FM2048");
  await click("send");
  await page
    .locator("#chatScroll .review-link, #chatScroll .error")
    .first()
    .waitFor();
  assert.equal(
    await page.locator("#chatScroll .error").count(),
    0,
    await page.innerText("#chatScroll"),
  );
  await page.locator('#panel [data-do^="review:"]').click();
  const preview = await page.innerText("#requestPreview");
  assert.match(preview, /POST .*\/tickets/);
  assert.match(preview, /FM2048/);
  assert.match(preview, /SKU-2/);
  assert.match(preview, /available:\s*2/);
  await checkLayout(page, "Approval");
  const [pending] = await get("runs");
  assert.equal(pending.status, "waiting");
  assert.equal(pending.workflow, draft.id);
  const record = "runs/" + pending.id;
  const writes = (run) =>
    run.events.filter((event) => event.node_id === write.id);
  assert.equal(writes(await get(record)).length, 0);
  await click((english ? "reject:" : "approve:") + pending.id);
  await page.locator("#dialog").waitFor({ state: "hidden" });
  const result = await get(record);
  assert.equal(result.status, english ? "rejected" : "succeeded");
  assert.equal(writes(result).length, english ? 0 : 1);
  if (!english)
    await page
      .locator("#answerText")
      .filter({ hasText: "DEMO-" + result.id })
      .waitFor();

  await page.fill("#message", "FM1024");
  await click("send");
  await page.locator("#answerText").filter({ hasText: /\b12\b/ }).waitFor();
  const history = await get("runs");
  assert.equal(history.length, runs.length + 2);
  const stock = await get("runs/" + history[0].id);
  assert.equal(stock.question, "FM1024");
  assert.equal(stock.status, "succeeded");
  assert.equal(stock.structured_output.sku, "SKU-7");
  assert.equal(+stock.structured_output.available, 12);
  assert.equal(stock.approval, null);
  assert.equal(writes(stock).length, 0);
  console.log(
    "PASS: " +
      (english ? "EN mobile rejection" : "ZH desktop approval") +
      ", practice tools, preview, unpublished draft, conditional stock return",
  );
}

async function main() {
  const socket = net.createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = String(socket.address().port);
  await new Promise((resolve) => socket.close(resolve));
  const base = "http://127.0.0.1:" + port;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "forgemind-designer-"));
  let browser, proc;
  try {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) => !key.startsWith("FORGEMIND_"),
      ),
    );
    Object.assign(env, {
      FORGEMIND_HOME: dir,
      FORGEMIND_TEAM: "1",
      FORGEMIND_PORT: port,
    });
    const dev = process.env.FORGEMIND_DEV === "1";
    proc = spawn(
      dev ? "pnpm" : process.env.FORGEMIND_BIN || "./target/debug/forgemind",
      dev ? ["dev"] : ["start"],
      { env, detached: true, stdio: "inherit" },
    );
    let launchError;
    proc.on("error", (error) => (launchError = error));
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const start = Date.now();
    while (
      !(await fetch(base + "/health")
        .then((r) => r.ok)
        .catch(() => false))
    ) {
      if (launchError) throw launchError;
      assert(
        proc.exitCode === null && Date.now() - start < 90000,
        "Studio startup",
      );
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    const token = fs.readFileSync(path.join(dir, "admin.token"), "utf8").trim();
    const errors = [];
    for (const english of [false, true]) {
      const page = await browser.newPage({
        viewport: english
          ? { width: 375, height: 812 }
          : { width: 1440, height: 930 },
        reducedMotion: "reduce",
        isMobile: english,
        hasTouch: english,
      });
      page.setDefaultTimeout(8000);
      page.on("pageerror", (error) => errors.push(error.message));
      await scenario(page, base, token, english);
      await page.close();
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    if (proc?.pid && proc.exitCode === null && proc.signalCode === null) {
      const closed = once(proc, "exit");
      process.kill(-proc.pid, "SIGTERM");
      await closed;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
