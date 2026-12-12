// Optional local acceptance test. Requires Chrome, Playwright and the local model.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { spawn, execFileSync } = require("node:child_process");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path"),
  net = require("node:net");
const { once } = require("node:events");

async function main() {
  const bin = process.env.FORGEMIND_BIN || "./dist/forgemind";
  assert(fs.existsSync(bin), "Build Studio or set FORGEMIND_BIN first.");
  const socket = net.createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = String(socket.address().port);
  socket.close();
  const origin = "http://127.0.0.1:" + port;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "forgemind-browser-"));
  const env = {
    ...process.env,
    FORGEMIND_HOME: dir,
    FORGEMIND_PORT: port,
    FORGEMIND_API_KEY: "",
    FORGEMIND_KEY_BASE: "",
  };
  delete env.FORGEMIND_APPROVER_TOKEN;
  let browser, proc;
  try {
    proc = spawn(bin, ["start"], {
      env,
      stdio: ["ignore", "ignore", "inherit"],
    });
    await once(proc, "spawn");
    browser = await chromium.launch({ channel: "chrome", headless: true });
    assert.equal(proc.exitCode, null);
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      reducedMotion: "reduce",
    });
    const p = await context.newPage(),
      errors = [];
    p.on("pageerror", (e) => errors.push(e.toString()));
    const readyBy = Date.now() + 15000;
    for (;;) {
      try {
        const response = await p.request.get(origin + "/api/state", {
          headers: { "x-forgemind": "1" },
          timeout: 3000,
        });
        assert.equal(response.status(), 200);
        break;
      } catch (err) {
        if (
          proc.exitCode !== null ||
          Date.now() >= readyBy ||
          !/ECONNREFUSED/.test(err.message)
        )
          throw err;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    await p.goto(origin);
    const c = async (a) =>
      p
        .locator('[data-do="' + a + '"]:visible')
        .first()
        .click({ timeout: 4500 });
    await c("guide");
    await c("example");
    await c("send");
    await p.waitForSelector("#answerText,.error", { timeout: 20000 });
    p.setDefaultTimeout(4500);
    assert.match(await p.innerText("#answerText"), /10/);
    await c("src:0");
    await c("doc:1");
    assert.match(await p.innerText("#dialog"), /8 MiB/);
    await c("close");
    await c("trace");
    assert.match(await p.innerText("#panel"), /检索/);
    await c("nav:2");
    await c("import");
    await p.setInputFiles("#files", [
      {
        name: "操作说明.md",
        mimeType: "text/markdown",
        buffer: Buffer.from("云杉小组的发票系统代号是 FIR89。每周五开放。"),
      },
    ]);
    await c("add");
    await p.waitForSelector('[data-do="doc:2"]');
    await p.fill("#query", "云杉");
    await c("test");
    await c("hit:0");
    assert.match(await p.innerText("#dialog"), /FIR89/);
    await c("close");
    await c("nav:1");
    await c("switch");
    await c("new");
    await p.fill("#newName", "操作助手");
    await p.selectOption("#newKind", "1");
    await c("create");
    await p.waitForSelector('.node[data-idx="4"]');
    await c("node:2");
    await p.selectOption("#topk", "2");
    await c("save");
    await p.waitForSelector("#message");
    await c("yaml");
    assert.match(await p.inputValue("#code"), /top_k: 2/);
    await p.fill(
      "#code",
      (await p.inputValue("#code")).replace("top_k: 2", "top_k: 4"),
    );
    await c("saveYaml");
    await p.waitForFunction(() =>
      document.querySelector(".top").innerText.includes("v3"),
    );
    await c("graph");
    assert.match(await p.innerText('.node[data-idx="2"]'), /Top 4/);
    await p.fill("#message", "云杉小组的发票系统代号是什么？");
    await p.locator("#message").press("Enter");
    await p.waitForSelector("#answerText,.error", { timeout: 25000 });
    console.log(await p.innerText("#panel"));
    assert.match(await p.innerText("#panel"), /FIR89/);
    await c("trace");
    console.log(await p.innerText("#panel"));
    await c("publish");
    await c("on");
    await p.waitForSelector("#mcp");
    const request = async () =>
      await p.request.post(origin + "/api/published/3/run", {
        headers: { "x-forgemind": "1" },
        data: { question: "云杉小组的发票系统代号是什么？" },
      });
    const res = await request();
    const data = await res.json();
    console.log("API", res.status(), data.answer, data.flow.top_k);
    assert.match(data.answer, /FIR89/);
    assert.equal(data.flow.top_k, 4);
    const input =
      [
        {
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-06-18" },
        },
        { id: 2, method: "tools/list" },
        {
          id: 3,
          method: "tools/call",
          params: {
            name: "flow_3",
            arguments: { question: "云杉小组的发票系统代号是什么？" },
          },
        },
      ]
        .map((v) => JSON.stringify({ jsonrpc: "2.0", ...v }))
        .join("\n") + "\n";
    const mcp = execFileSync(bin, ["mcp"], {
      input,
      env,
      encoding: "utf8",
      timeout: 15000,
    });
    assert.match(mcp, /FIR89/);
    await c("nav:5");
    await c("record:1");
    assert.match(await p.innerText("#answerText"), /10/);
    await c("nav:4");
    await c("testModel");
    await p.waitForFunction(() =>
      document.querySelector("#connection").textContent.includes("成功"),
    );
    await c("nav:3");
    p.on("dialog", (d) => d.accept());
    await c("off:3");
    await p.waitForSelector(".empty");
    await c("switch");
    await c("removeFlow");
    await p.waitForSelector(".node");
    assert.equal(await p.locator(".node").count(), 4);
    if (env.FORGEMIND_EMBED_PORT && env.FORGEMIND_EMBED_PORT !== "0") {
      const query = "怎样找回登录口令？";
      await c("nav:2");
      await c("import");
      await p.setInputFiles("#files", {
        name: "登录.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("请通过注册邮箱重设密码。"),
      });
      await c("add");
      await p.waitForSelector('[data-do="doc:3"]');
      await p.waitForFunction(
        () =>
          document.querySelector("#indexStatus").textContent.includes("已就绪"),
        null,
        { timeout: 20000 },
      );
      await p.fill("#query", query);
      await p.selectOption("#retrieval", "hybrid");
      await c("test");
      await p.waitForSelector('[data-do="hit:0"]');
      assert.match(await p.innerText("#hits"), /注册邮箱/);
      await c("nav:1");
      await c("node:1");
      assert.equal(await p.inputValue("#retrieval"), "keyword");
      await p.selectOption("#retrieval", "hybrid");
      await p.selectOption("#docscope", "selected");
      await p.check('#doclist input[value="3"]');
      await c("save");
      await p.waitForFunction(() =>
        document.querySelector(".top").innerText.includes("v2"),
      );
      await p.reload();
      await c("yaml");
      const yaml = await p.inputValue("#code");
      assert.match(yaml, /retrieval: hybrid/);
      assert.match(yaml, /document_ids:\s*- 3/);
      await c("graph");
      await p.fill("#message", query);
      await c("send");
      await p.waitForSelector("#answerText", { timeout: 20000 });
      assert.match(await p.innerText("#answerText"), /注册邮箱/);
      assert.equal(await p.locator(".sources .doc").count(), 1);
      assert.match(await p.innerText(".sources"), /登录.txt/);
      await c("trace");
      assert.match(await p.innerText("#panel"), /余弦相似度/);
      console.log("PASS: hybrid retrieval, saved scope, source and trace");
    }
    await require("./graph.cjs")(p, c, origin, errors);
    await require("./tools.cjs")(p, c, origin, errors);
    await require("./connectors.cjs")(p, c, origin, errors);
    assert.deepEqual(errors, []);
    console.log("PASS: Web, Qwen, workflow YAML, API and MCP");
  } finally {
    if (proc?.pid && proc.exitCode === null && proc.signalCode === null) {
      const exit = once(proc, "exit");
      proc.kill();
      await exit;
    }
    fs.rmSync(dir, { recursive: true });
    await browser?.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
