// Standalone Studio browser test. Requires Chrome and Playwright, no live
// accounts, external requests or downloaded model. All state is disposable.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server.address().port;
}
async function main() {
  const bin =
    process.env.FORGEMIND_BIN ||
    path.join(__dirname, "../target/debug/forgemind");
  assert(fs.existsSync(bin), "Build Studio or set FORGEMIND_BIN first");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "forgemind-automation-"));
  const messages = [];
  const receiver = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    messages.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"errcode":0}');
  });
  let browser, proc;
  try {
    const monitor = await listen(receiver);
    const probe = http.createServer();
    const port = await listen(probe);
    await new Promise((resolve) => probe.close(resolve));
    const base = "http://127.0.0.1:" + port;
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) => !key.startsWith("FORGEMIND_"),
      ),
    );
    Object.assign(env, {
      FORGEMIND_HOME: home,
      FORGEMIND_PORT: String(port),
      FORGEMIND_ALLOW_LOCAL_BOTS: "1",
      FORGEMIND_WECOM_WEBHOOK:
        "http://127.0.0.1:" +
        monitor +
        "/cgi-bin/webhook/send?key=fixture-key-928",
    });
    proc = spawn(bin, ["start"], {
      env,
      stdio: ["ignore", "ignore", "inherit"],
    });
    await once(proc, "spawn");
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const page = await browser.newPage({
      viewport: { width: 1420, height: 900 },
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(5500);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("dialog", (d) => d.accept());
    const click = (action) =>
      page
        .locator('[data-do="' + action + '"]:visible')
        .first()
        .click();
    const deadline = Date.now() + 12000;
    while (true) {
      try {
        const status = await page.request.get(base + "/api/state", {
          headers: { "x-forgemind": "1" },
        });
        assert.equal(status.status(), 200);
        break;
      } catch (error) {
        if (
          proc.exitCode !== null ||
          Date.now() > deadline ||
          !String(error).includes("ECONNREFUSED")
        )
          throw error;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    await page.goto(base + "/#templates");
    await click("template:0");
    await click("createTemplate");
    await page
      .locator(".top .flowbtn")
      .filter({ hasText: "工单分流" })
      .waitFor();
    await click("publish");
    await click("on");
    await page.waitForSelector(".app-links");
    await click("nav:8");
    await click("newAuto");
    await page.fill("#autoName", "event <demo>");
    await page.selectOption("#autoBot", "wecom");
    await click("saveAuto");
    const secret = await page.inputValue("#hookSecret");
    assert(secret.length >= 32);
    const triggerPath = await page
      .locator("#dialog input[readonly]")
      .last()
      .inputValue();
    assert(triggerPath.startsWith(base + "/hooks/"));
    const id = triggerPath.split("/").at(-1);
    await click("close");
    await page.waitForSelector("#hookSecret", { state: "detached" });
    assert(!(await page.content()).includes(secret));
    assert(!(await page.content()).includes("fixture-key-928"));
    assert(
      !(await page.evaluate(() => JSON.stringify(localStorage))).includes(
        secret,
      ),
    );
    const fire = (key) =>
      page.request.post(triggerPath, {
        headers: {
          authorization: "Bearer " + key,
          "idempotency-key": "browser-001",
        },
        data: { question: "开具发票" },
      });
    const first = await (await fire(secret)).json();
    assert.equal(first.status, "succeeded");
    assert.match(first.answer, /财务组/);
    const duplicate = await (await fire(secret)).json();
    assert(duplicate.duplicate && duplicate.id === first.id);
    const end = Date.now() + 5000;
    while (!messages.length && Date.now() < end)
      await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(messages.length, 1);
    assert.equal(messages[0].msgtype, "text");
    assert(!messages[0].text.content.includes("开具发票"));
    await click("reloadAuto");
    await click("autoRun:" + first.id);
    await page.locator("#dialog[open]").filter({ hasText: "财务组" }).waitFor();
    await click("close");
    await click("toggleAuto:" + id);
    await page.locator(".auto-line").filter({ hasText: "已暂停" }).waitFor();
    assert.equal((await fire(secret)).status(), 409);
    await click("resetHook:" + id);
    const rotated = await page.inputValue("#hookSecret");
    assert.notEqual(rotated, secret);
    await click("close");
    assert.equal((await fire(secret)).status(), 401);
    await click("newAuto");
    await page.fill("#autoName", "morning");
    await page.selectOption("#autoKind", "daily");
    await page.fill("#autoTime", "09:00");
    await page.fill("#autoQuestion", "示例定时输入");
    await click("saveAuto");
    await page.locator(".auto-line").filter({ hasText: "09:00" }).waitFor();
    await page.evaluate(() => localStorage.setItem("fm.language", "en"));
    await page.reload();
    await click("nav:8");
    await page
      .locator(".auto-line")
      .filter({ hasText: "Daily at 09:00" })
      .waitFor();
    await click("newAuto");
    await page.fill("#autoName", "interval");
    await page.selectOption("#autoKind", "interval");
    await page.fill("#autoMinutes", "10");
    await page.fill("#autoQuestion", "sample");
    await click("saveAuto");
    await page
      .locator(".auto-line")
      .filter({ hasText: "Every 10 min" })
      .waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    assert(
      await page.evaluate(() => {
        const s = document.querySelector("#surface");
        return s.scrollWidth <= s.clientWidth;
      }),
    );
    await click("dropAuto:" + id);
    await page
      .locator('[data-do="dropAuto:' + id + '"]')
      .waitFor({ state: "detached" });
    assert.equal((await fire(rotated)).status(), 401);
    assert.deepEqual(errors, []);
    console.log(
      "PASS: live local webhook, notification, run details, pause, rotation, daily/interval UI, English and mobile",
    );
  } finally {
    if (proc?.pid && proc.exitCode === null && proc.signalCode === null) {
      const exited = once(proc, "exit");
      proc.kill();
      await exited;
    }
    receiver.closeAllConnections();
    receiver.close();
    fs.rmSync(home, { recursive: true, force: true });
    await browser?.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
