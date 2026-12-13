// An isolated team workspace with a one-tool draft. All edits, including
// branch selection, preview, undo and confirm, go through the real dialog.
"use strict";
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

async function scenario(page, base, token, en) {
  const t = (zh, eng) => (en ? eng : zh);
  const click = (action) =>
    page.locator(`[data-do="${action}"]:visible`).first().click();
  async function api(route, data) {
    const r = await page.request.fetch(base + "/api/" + route, {
      method: data ? "POST" : "GET",
      data,
      headers: { "X-ForgeMind": "1" },
    });
    assert(r.ok(), route + " " + r.status());
    return r.json();
  }
  await page.goto(base);
  if (en) {
    await page.click("[data-language]");
    await page.locator("html[lang=en] #signin").waitFor();
  }
  await page.fill("#accessKey", token);
  await page.click("#signin button");
  await page.locator(".top .flowbtn").waitFor();
  const tools = await api("designer/practice", {});
  const find = (key) => tools.find((tool) => tool.input_field === key).id;
  const flow = {
    ...(await api("state")).flows[0].flow,
    name: t("订单查询", "Order lookup"),
    steps: [],
    graph: {
      start: "n1",
      nodes: [
        {
          id: "n1",
          kind: "tool",
          method: "GET",
          tool_id: find("order"),
          next: "n2",
        },
        { id: "n2", kind: "template", text: "{{text}}", next: "output" },
      ],
    },
  };
  const { id } = await api("flows", { flow });
  await page.evaluate(
    (value) => localStorage.setItem("selected", value),
    String(id),
  );
  await page.reload();
  await page.locator(".top .flowbtn").filter({ hasText: flow.name }).waitFor();
  await click("edit-flow");
  await page.locator("#edit-message").waitFor();
  // FORGEMIND_TEST_AI=1 runs all dialogue turns against the local model.
  const mode = process.env.FORGEMIND_TEST_AI === "1" ? "ai" : "local";
  await page.selectOption("#edit-mode", mode);
  const rows = (view) => page.locator(`[data-routes="${view}"] .edit-route`);
  const baseline = (await api("state")).flows;
  const runs = await api("runs");
  const confirm = page.locator('[data-do="edit-confirm"]');
  const diff = page.locator("#edit-diff");
  const checkLayout = async () => {
    const errors = await page
      .locator("#dialog")
      .evaluate((dialog) =>
        [
          dialog,
          ...dialog.querySelectorAll(
            ".scroll,#edit-layout,#edit-inspect,#edit-diff,.edit-route,.edit-view,#edit-compose",
          ),
        ]
          .filter((el) => el.scrollWidth > el.clientWidth + 1)
          .map((el) => [el.id || el.className, el.scrollWidth, el.clientWidth]),
      );
    assert.deepEqual(errors, []);
  };
  async function preview(instruction) {
    if (instruction) await page.fill("#edit-message", instruction);
    const message = await page.inputValue("#edit-message");
    assert(await confirm.isDisabled());
    const [response] = await Promise.all([
      page.waitForResponse(base + `/api/flows/${id}/edits/preview`),
      click("edit-send"),
    ]);
    assert(
      response.ok(),
      message + " " + (response.ok() ? "" : await response.text()),
    );
    const result = await response.json();
    assert.equal(result.source, mode);
    if (mode === "ai") assert(result.tokens > 0);
    await page.waitForFunction(
      (turn) =>
        document.querySelectorAll("#edit-chat .edit-user").length === turn,
      result.turn,
    );
    assert(await confirm.isEnabled());
    assert.equal(
      await diff.locator("[data-op]").count(),
      result.changes.length,
    );
    assert.doesNotMatch(await diff.innerText(), /undefined|\[object Object\]/);
    await checkLayout();
    assert.deepEqual((await api("state")).flows, baseline);
    assert.deepEqual(await api("runs"), runs);
    return result;
  }
  await checkLayout();
  assert.equal(await rows("draft").count(), 3);
  await click("edit-select:n1");
  await page.selectOption("#edit-operation", {
    label: "+ GET · 练习 · 库存查询",
  });
  assert.match(
    await page.inputValue("#edit-message"),
    /n1.*库存查询|库存查询.*n1/,
  );
  const lookup = await preview();
  assert.match(await diff.innerText(), /\/data\/sku/);
  const stock = lookup.flow.graph.nodes.find((n) => n.tool_id === find("sku"));
  assert(stock);
  await click("edit-view:routes");
  await checkLayout();
  assert.equal(await rows("draft").count(), lookup.flow.graph.nodes.length + 1);
  assert.match(await page.innerText('[data-routes="draft"]'), /库存查询/);
  await click("edit-view:saved");
  assert.equal(await rows("saved").count(), 3);
  await click("edit-view:diff");
  await page.selectOption("#edit-node", stock.id);
  await page.selectOption("#edit-operation", {
    label: t("库存不足时审批", "Review low stock"),
  });
  const conditional = await preview();
  assert.match(await diff.innerText(), /\/available/);
  const rule = conditional.flow.graph.nodes.find((n) => n.op === "less_than");
  assert.equal(rule.otherwise, "output");
  const swapped = await preview(
    t(`交换 ${rule.id} 的是和否分支`, `Swap branches of ${rule.id}`),
  );
  assert.equal(
    swapped.flow.graph.nodes.find((n) => n.id === rule.id).next,
    "output",
  );
  await click("edit-undo");
  await page.waitForFunction(
    () => document.querySelectorAll(".edit-user").length === 2,
  );
  await page.selectOption("#edit-node", rule.id);
  await page.selectOption("#edit-operation", {
    label: t("否 → n2", "No → n2"),
  });
  const linked = await preview();
  assert.equal(
    linked.flow.graph.nodes.find((n) => n.id === rule.id).otherwise,
    "n2",
  );
  const final = await preview(t("删除节点 n2", "Delete node n2"));
  assert(!final.flow.graph.nodes.some((n) => n.id === "n2"));
  assert.match(await diff.locator('[data-op="delete_node"]').innerText(), /n2/);
  const [saved] = await Promise.all([
    page.waitForResponse(base + `/api/flows/${id}/edits/confirm`),
    confirm.click(),
  ]);
  assert(saved.ok());
  assert.equal(saved.request().postDataJSON().proposal, final.proposal);
  await page.locator("#dialog").waitFor({ state: "hidden" });
  const draft = (await api("state")).flows.find((item) => item.id === id);
  assert.equal(draft.version, 2);
  assert.equal(draft.published, null);
  assert.deepEqual(draft.flow, final.flow);
  assert.deepEqual(await api("runs"), runs);
  await page.reload();
  await page.locator("#graph .g-node").first().waitFor();
  assert.equal(
    await page.locator("#graph .g-node").count(),
    final.flow.graph.nodes.length + 2,
  );
  // A pending manual change must never be replaced by an AI preview.
  await click("yaml");
  const yaml = (await page.inputValue("#code")) + "\n# keep this change";
  await page.fill("#code", yaml);
  await click("edit-flow");
  await page.locator("#toast").filter({ hasText: "YAML" }).waitFor();
  assert.equal(await page.inputValue("#code"), yaml);
  assert(await page.isHidden("#edit-message"));
  assert.deepEqual(
    (await api("state")).flows.find((item) => item.id === id),
    draft,
  );
  console.log(
    "PASS:",
    t("ZH desktop", "EN mobile"),
    mode,
    "add tool, mapped input, branch, undo, reconnect, delete, confirm, reload, dirty YAML guard",
  );
}

async function main() {
  const socket = net.createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = String(socket.address().port);
  await new Promise((resolve) => socket.close(resolve));
  const base = "http://127.0.0.1:" + port;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "forgemind-topology-"));
  let proc, browser;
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
      { env, detached: true, stdio: ["ignore", "ignore", "inherit"] },
    );
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const deadline = Date.now() + 90000;
    while (
      !(await fetch(base + "/health")
        .then((r) => r.ok)
        .catch(() => false))
    ) {
      assert(proc.exitCode === null && Date.now() < deadline, "Studio startup");
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    const token = fs.readFileSync(path.join(dir, "admin.token"), "utf8").trim();
    const errors = [];
    for (const mobile of [false, true]) {
      const page = await browser.newPage({
        viewport: mobile
          ? { width: 375, height: 812 }
          : { width: 1440, height: 910 },
        isMobile: mobile,
        hasTouch: mobile,
      });
      page.setDefaultTimeout(8000);
      page.on("pageerror", (e) => errors.push(e.message));
      await page.route("**/*", (route) => {
        assert.equal(new URL(route.request().url()).origin, base);
        return route.continue();
      });
      await scenario(page, base, token, mobile);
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
main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
