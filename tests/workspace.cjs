// Browser acceptance for member management, the runner and reviewer portals,
// saved chats and language selection. Uses a new local database for each run.
"use strict";
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const assert = require("node:assert/strict");
const os = require("node:os"),
  fs = require("node:fs"),
  path = require("node:path"),
  net = require("node:net");
async function main() {
  const sock = net.createServer();
  sock.listen(0, "127.0.0.1");
  await once(sock, "listening");
  const port = String(sock.address().port);
  await new Promise((r) => sock.close(r));
  const base = "http://127.0.0.1:" + port;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "forgemind-workspace-"));
  let browser, proc;
  const issues = [];
  try {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !k.startsWith("FORGEMIND_")),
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
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const page = async () => {
      const p = await browser.newPage({
        viewport: { width: 1440, height: 930 },
        reducedMotion: "reduce",
      });
      p.setDefaultTimeout(8000);
      p.on("pageerror", (e) => issues.push(e.message));
      p.on("dialog", (d) => d.accept());
      return p;
    };
    const p = await page();
    const start = Date.now();
    while (
      !(await fetch(base + "/health")
        .then((r) => r.ok)
        .catch(() => false))
    ) {
      assert(proc.exitCode === null && Date.now() - start < 90000);
      await new Promise((r) => setTimeout(r, 150));
    }
    const login = async (p, key) => {
      await p.goto(base);
      await p.locator("#accessKey").fill(key);
      await p.locator("#signin button").click();
    };
    const click = (key) =>
      p
        .locator('[data-do="' + key + '"]:visible')
        .first()
        .click();
    await login(
      p,
      fs.readFileSync(path.join(dir, "admin.token"), "utf8").trim(),
    );
    await p.locator("#nav [data-language]").click();
    await p.locator('html[lang=en] [data-do="nav:9"]').waitFor();
    await click("nav:9");
    const create = async (role) => {
      await click("newMember");
      await p.fill("#memberName", "test-" + role);
      await p.selectOption("#memberRole", role);
      await click("saveMember");
      const key = await p.inputValue("#memberToken");
      await click("close");
      return key;
    };
    const runner = await create("runner"),
      reviewer = await create("reviewer"),
      editor = await create("editor");
    const api = async (url, data, method) => {
      const res = await p.request.fetch(base + "/api/" + url, {
        method: method || (data ? "POST" : "GET"),
        headers: { "X-ForgeMind": "1" },
        data,
      });
      assert(res.ok(), url + " " + res.status());
      return res.json();
    };
    const template = (await api("templates"))[0].flow;
    template.name = "Sign-off";
    template.graph = {
      start: "gate",
      nodes: [
        {
          id: "gate",
          kind: "approval",
          prompt: "Verify reference",
          next: "output",
        },
      ],
    };
    const flow = (await api("flows", { flow: template })).id;
    await api(
      "flows/" + flow + "/publish",
      { enabled: true, version: 1 },
      "PUT",
    );
    const r = await page();
    await login(r, runner);
    await r.getByRole("link", { name: "Sign-off" }).click();
    await r.fill("#question", "FM-105");
    await r.click("#send");
    await r
      .locator("#thread")
      .getByText(/待审批|等待审批|等待人工/)
      .first()
      .waitFor();
    const v = await page();
    await login(v, reviewer);
    await v.click("#rows button");
    await v.locator("#details[open]").waitFor();
    assert((await v.innerText("#payload")).includes("FM-105"));
    await v.click('button[value="yes"]');
    await v.locator("#details").waitFor({ state: "hidden" });
    assert.equal((await api("runs"))[0].reviewer, "test-reviewer");
    const editorPage = await page();
    await login(editorPage, editor);
    await editorPage.locator('#nav [data-do="nav:1"]').waitFor();
    assert.equal(await editorPage.locator('#nav [data-do="nav:9"]').count(), 0);
    assert.equal(
      await editorPage.locator('[data-do="publish"]:visible').count(),
      0,
    );
    console.log(
      "PASS: team login, EN switch, create roles, runner request, reviewer approval and editor navigation",
    );
    await click("nav:1");
    await click("templates");
    await click("template:4");
    await p.fill("#templateName", "Normalize account");
    await click("createTemplate");
    await click("newChat");
    const message = (n) =>
      JSON.stringify({
        account: { name: "客户 " + n, tags: ["x"], seats: n },
        channel: "website",
      });
    const submit = async (n) => {
      await p.fill("#message", message(n));
      await click("send");
      await p
        .locator("#answerText")
        .getByText(new RegExp("客户 " + n))
        .waitFor();
    };
    await submit(1);
    await submit(2);
    assert.equal(await p.locator(".turn").count(), 1);
    await p.reload();
    await click("chats");
    await p.locator('[data-do^="resume:"]').first().click();
    await p.locator(".turn").waitFor();
    assert((await p.innerText("#answerText")).includes("客户 2"));
    // Let the server commit the next turn but lose its HTTP reply.
    let posts = 0;
    await p.route("**/api/flows/*/run", async (route) => {
      posts++;
      const response = await route.fetch();
      assert(response.ok());
      if (posts === 2)
        await p.route("**/api/flows/*/conversations/*", (r) => r.abort(), {
          times: 1,
        });
      await route.abort();
    });
    await submit(3);
    assert.equal(await p.inputValue("#message"), "");
    assert.equal(await p.locator(".turn").count(), 2);
    assert.equal(posts, 1);
    // This time the receipt read is lost too. Only a manual refresh may
    // enable the composer, and it must not replay the saved request.
    await p.fill("#message", message(4));
    await click("send");
    await p
      .locator(".compose small")
      .getByText(/Refresh this chat/)
      .waitFor();
    assert(await p.isDisabled('[data-do="send"]'));
    await p.locator('.memory-bar [data-do^="resume:"]').click();
    await p
      .locator("#answerText")
      .getByText(/客户 4/)
      .waitFor();
    assert.equal(await p.inputValue("#message"), "");
    assert.equal(await p.locator(".turn").count(), 3);
    assert.equal(posts, 2);
    await p.unroute("**/api/flows/*/run");
    await click("chats");
    await p.locator('[data-do^="forgetChat:"]').click();
    await p.locator(".thread-row").waitFor({ state: "hidden" });
    await click("close");
    await click("switch");
    await click("pick:" + flow);
    await click("newChat");
    await p.fill("#message", "Check the order");
    await click("send");
    await p.locator(".review-link").waitFor();
    assert(await p.isDisabled("#message"));
    assert(await p.isDisabled('[data-do="send"]'));
    await click("chats");
    await p.locator(".thread-row").waitFor();
    assert.equal(
      await p.locator('.thread-row [data-do^="forgetChat:"]').count(),
      0,
    );
    await click("close");
    const chatPath = "flows/" + flow;
    const chat = (await api(chatPath + "/conversations"))[0];
    await click("nav:5");
    await api("runs/" + chat.last_run_id + "/decision", { approve: true });
    await click("nav:1");
    await p.locator("#message:enabled").waitFor();
    assert.equal((await p.innerText("#answerText")).trim(), "Check the order");
    // Another tab added a turn. Read its receipt before sending this draft.
    const other = await api(chatPath + "/run", {
      conversation_id: chat.id,
      question: "Other tab",
    });
    await api("runs/" + other.id + "/decision", { approve: true });
    await p.fill("#message", "My draft");
    await click("send");
    await p.locator("#answerText").getByText("Other tab").waitFor();
    assert.equal(await p.inputValue("#message"), "My draft");
    assert.equal((await api(chatPath + "/conversations/" + chat.id)).count, 2);
    console.log(
      "PASS: lost reply recovery, pending lock, approval refresh and stale chat guard",
    );
    await click("nav:9");
    await click("revoke:test-runner");
    await r.reload();
    await r.locator("#signin").waitFor();
    await click("logout");
    await p.locator("#signin").waitFor();
    assert.deepEqual(issues, []);
    console.log(
      "PASS: two turns, restore and delete memory, revoke signed-in member, logout",
    );
  } finally {
    if (browser) await browser.close();
    if (proc && proc.exitCode === null) {
      const closed = once(proc, "exit");
      process.kill(-proc.pid, "SIGTERM");
      await closed;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
