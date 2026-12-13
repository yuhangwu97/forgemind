// Browser acceptance for editing a saved workflow, using only local rules.
// Every workflow mutation goes through the UI. The test API client only reads.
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
    for (const el of [
      dialog,
      ...dialog.children,
      ...dialog.querySelectorAll("#edit-inspect,#edit-diff,#edit-layout"),
    ]) {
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

async function scenario(page, base, token, english, mobile) {
  const click = (action) =>
    page.locator(`[data-do="${action}"]:visible`).first().click();
  const get = async (route) => {
    const response = await page.request.get(base + "/api/" + route, {
      headers: { "X-ForgeMind": "1" },
    });
    assert(response.ok(), route + " " + response.status());
    return response.json();
  };
  const close = () => page.locator("#dialog").waitFor({ state: "hidden" });
  const name = (english ? "Stock check" : "库存审核") + (mobile ? " M" : " D");
  const threshold = english
    ? "Change the stock threshold to 10."
    : "把库存阈值改成 10";
  const notify = english
    ? "Notify Feishu after approval."
    : "审批通过后通知飞书";
  const bot = english ? "Feishu" : "飞书";

  await page.goto(base);
  if (english) {
    await page.click("[data-language]");
    await page.locator("html[lang=en] #signin").waitFor();
  }
  await page.fill("#accessKey", token);
  await page.click("#signin button");
  await click("designer");
  const initial = (await get("state")).flows;
  await click("design-practice");
  await page.waitForFunction(
    () => document.getElementById("design-request")?.value,
  );
  await page.selectOption("#design-mode", "local");
  await click("design-preview");
  await page.fill("#design-name", name);
  await click("design-save");
  await close();
  await page.locator(".top .flowbtn").filter({ hasText: name }).waitFor();
  if (mobile) await click("dismiss");

  const baseline = (await get("state")).flows;
  assert.equal(baseline.length, initial.length + 1);
  const draft = baseline.find((f) => f.flow.name === name);
  assert.equal(draft.version, 1);
  assert.equal(draft.published, null);
  const expected = structuredClone(draft.flow);
  const nodes = expected.graph.nodes;
  const rule = nodes.find((n) => n.kind === "branch" && n.op === "less_than");
  const review = nodes.find((n) => n.kind === "approval");
  assert.equal(rule.value, "5");
  assert.equal(review.notify, undefined);
  rule.value = "10";
  review.notify = "feishu";

  const prefix = base + "/api/flows/" + draft.id + "/edits/";
  const row = (op) => page.locator(`#edit-diff tr[data-op="${op}"]`);
  const confirm = page.locator('[data-do="edit-confirm"]');
  const open = async () => {
    await click("edit-flow");
    await page.locator("#dialog[open] #edit-message").waitFor();
    await page.selectOption("#edit-mode", "local");
    assert.equal(await page.locator("#edit-diff tr[data-op]").count(), 0);
    assert(await confirm.isDisabled());
    await checkLayout(page, "Open");
  };
  const untouched = async () => {
    assert.deepEqual((await get("state")).flows, baseline);
    assert.deepEqual(await get("runs"), []);
  };
  const propose = async (instruction, previous) => {
    await page.fill("#edit-message", instruction);
    // An unsent instruction must not silently save the previous proposal.
    assert(await confirm.isDisabled());
    const [response] = await Promise.all([
      page.waitForResponse(prefix + "preview"),
      click("edit-send"),
    ]);
    assert(response.ok(), "Preview HTTP " + response.status());
    const request = response.request().postDataJSON();
    assert.equal(request.instruction, instruction);
    assert.equal(request.mode, "local");
    assert.equal(request.version, 1);
    if (previous) assert(request.proposal === previous.proposal);
    else assert(!request.proposal);
    const plan = await response.json();
    assert.equal(plan.source, "local");
    assert.equal(plan.turn, previous ? 2 : 1);
    assert(plan.proposal);
    await row(previous ? "notify" : "threshold").waitFor();
    assert(await confirm.isEnabled());
    assert.equal(await row("threshold").locator("del").innerText(), "5");
    assert.equal(await row("threshold").locator("ins").innerText(), "10");
    assert.deepEqual(
      await page.locator("#edit-chat .edit-user").allInnerTexts(),
      previous ? [threshold, notify] : [threshold],
    );
    const value = page.locator(".edit-compare input");
    const effect = page.locator(".edit-compare output");
    assert.equal(await value.inputValue(), "8");
    assert.match(await effect.innerText(), english ? /Return result/ : /返回结果/);
    assert.match(await effect.innerText(), english ? /Review/ : /进入审批/);
    await value.fill("10");
    assert.doesNotMatch(await effect.innerText(), english ? /Review/ : /进入审批/);
    await value.fill("8");
    if (previous) {
      assert.equal(
        await row("notify").locator("del").innerText(),
        english ? "Off" : "不通知",
      );
      assert.equal(await row("notify").locator("ins").innerText(), bot);
      assert.deepEqual(plan.notification, { channel: "feishu", ready: false });
      assert.match(
        await page.innerText(".edit-notice"),
        /FORGEMIND_FEISHU_WEBHOOK/,
      );
      assert.deepEqual(plan.flow, expected);
    }
    await checkLayout(page, "Turn " + plan.turn);
    await untouched();
    return plan;
  };

  // Cancel one preview, then prove the next conversation starts from v1.
  await open();
  await propose(threshold);
  const confirmations = [];
  page.on("dialog", async (dialog) => {
    confirmations.push(dialog.type());
    await dialog.accept();
  });
  if (mobile) await click("close");
  else await page.keyboard.press("Escape");
  await close();
  assert.deepEqual(confirmations, ["confirm"]);
  await untouched();
  await open();
  const first = await propose(threshold);
  await propose(notify, first);
  await click("edit-undo");
  await row("notify").waitFor({ state: "hidden" });
  assert(await row("threshold").isVisible());
  assert(await page.isHidden(".edit-notice"));
  await untouched();
  const final = await propose(notify, first);
  const [response] = await Promise.all([
    page.waitForResponse(prefix + "confirm"),
    click("edit-confirm"),
  ]);
  assert(response.ok(), "Confirm HTTP " + response.status());
  const request = response.request().postDataJSON();
  assert(request.confirm === true && request.proposal === final.proposal);
  assert.equal(request.version, 1);
  assert(!request.flow);
  await close();

  const saved = (await get("state")).flows;
  assert.equal(saved.length, baseline.length);
  const other = (f) => f.id !== draft.id;
  assert.deepEqual(saved.filter(other), baseline.filter(other));
  const updated = saved.find((f) => f.id === draft.id);
  assert.equal(updated.version, 2);
  assert.equal(updated.published, null);
  assert.deepEqual(updated.flow, expected);
  assert.deepEqual(await get("runs"), []);
  // The same canvas must reflect both changes immediately and after reload.
  const checkCanvas = async () => {
    const canvas = page.locator("#graph .g-node");
    const summary = (node) =>
      canvas.nth(nodes.indexOf(node) + 1).locator(".meta");
    await summary(rule).filter({ hasText: "10" }).waitFor();
    await summary(review).filter({ hasText: bot }).waitFor();
    assert.equal(await canvas.count(), nodes.length + 2);
  };
  await checkCanvas();
  await page.reload();
  await checkCanvas();
  console.log(
    "PASS:",
    english ? "EN" : "ZH",
    mobile ? "mobile" : "desktop",
    "cancel, two edits, undo, explicit v2 save, canvas reload, zero runs",
  );
}

async function main() {
  const socket = net.createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = String(socket.address().port);
  await new Promise((resolve) => socket.close(resolve));
  const base = "http://127.0.0.1:" + port;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "forgemind-edit-"));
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
    for (const [english, mobile] of [
      [false, false],
      [true, true],
      [false, true],
      [true, false],
    ]) {
      const page = await browser.newPage({
        viewport: mobile
          ? { width: 375, height: 812 }
          : { width: 1440, height: 930 },
        reducedMotion: "reduce",
        isMobile: mobile,
        hasTouch: mobile,
      });
      page.setDefaultTimeout(8000);
      page.on("pageerror", (error) => errors.push(error.message));
      await page.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== base) {
          errors.push("unexpected origin " + url.origin);
          return route.abort();
        }
        return route.continue();
      });
      await scenario(page, base, token, english, mobile);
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
