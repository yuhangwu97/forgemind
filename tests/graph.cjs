// Additional browser acceptance checks, using the isolated instance in browser.cjs.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

module.exports = async function graphChecks(p, c, origin, errors) {
  const waitTitle = async (title, version) => {
    await p.waitForFunction(
      ([name, v]) =>
        document.querySelector(".top")?.innerText.includes(name) &&
        document.querySelector(".top").innerText.includes("v" + v) &&
        !document.querySelector("dialog").open,
      [title, version],
    );
  };
  async function ask(question, pattern) {
    await p.fill("#message", question);
    await c("send");
    await p
      .locator("#answerText")
      .filter({ hasText: pattern })
      .waitFor({ timeout: 15000 });
  }
  const publish = async () => {
    await c("publish");
    await c("on");
    await p.waitForSelector(".app-links a");
    const href = await p.getAttribute(".app-links a", "href");
    assert.match(href, /^\/app\/\d+$/);
    return href;
  };
  await c("templates");
  await c("template:0");
  await c("createTemplate");
  await waitTitle("工单分流", 1);
  assert.equal(await p.locator(".node").count(), 6);
  await c("sampleYes");
  assert.equal(await p.inputValue("#message"), "发票");
  await ask("补开发票", "财务组");
  await c("trace");
  assert.match(await p.innerText("#panel"), /条件成立/);
  await c("chat");
  await ask("修改地址", "客服组");
  await c("node:1");
  await p.locator("#graphValue").fill("报销");
  assert.match(await p.innerText('.node[data-idx="1"]'), /报销/);
  await c("node:2");
  await p.locator("#panel textarea").first().fill("报销申请 · {{question}}");
  await c("save");
  await waitTitle("工单分流", 2);
  await p.reload();
  await waitTitle("工单分流", 2);
  await ask("我要报销", "报销申请 · 我要报销");
  await ask("请补开发票", "客服组");
  await c("node:2");
  await c("insert:2");
  await c("addNode:1");
  await p.locator("#panel textarea").first().fill("核对 · {{text}}");
  await c("save");
  await waitTitle("工单分流", 3);
  await ask("报销", "核对 · 报销申请");
  await c("node:5");
  await c("cut:5");
  await p.waitForFunction(
    () => document.querySelectorAll(".node").length === 6,
  );
  await c("link:2");
  await c("node:5");
  await p.locator("#saveGraph").click();
  await waitTitle("工单分流", 4);
  await ask("报销", "报销申请");
  assert.equal(await p.innerText("#answerText"), "报销申请 · 报销");
  const href = await publish();
  const opened = p.waitForEvent("popup");
  await p.locator(".app-links a").click();
  const app = await opened;
  app.on("pageerror", (e) => errors.push(e.toString()));
  await app.setViewportSize({ width: 375, height: 760 });
  await app.waitForURL(origin + href);
  await app.fill("#question", "我要报销");
  await app.click("#send");
  await app
    .locator("#thread .answer")
    .filter({ hasText: "报销申请" })
    .waitFor();
  await c("nav:1");
  await c("node:2");
  await p.locator("#panel textarea").first().fill("新答案 · {{text}}");
  await c("save");
  await waitTitle("工单分流", 5);
  await app.fill("#question", "报销");
  await app.click("#send");
  await app
    .locator("#thread .answer")
    .nth(1)
    .filter({ hasText: "报销申请" })
    .waitFor();
  assert.equal(await publish(), href);
  await app.fill("#question", "报销");
  await app.click("#send");
  await app.waitForSelector("#notice");
  assert.match(await app.innerText("#notice"), /版本已更新/);
  await app.click("#refresh");
  await app.waitForSelector("#question:enabled");
  assert.equal(await app.inputValue("#question"), "报销");
  await app.click("#send");
  await app
    .locator("#thread .answer")
    .last()
    .filter({ hasText: "新答案" })
    .waitFor();
  await c("off:" + href.split("/").at(-1));
  await p.waitForSelector(".empty");
  await app.reload();
  await app.waitForSelector("#notice");
  assert.match(await app.innerText("#notice"), /撤回/);
  await app.close();
  console.log(
    "PASS: edit paths, insert, delete, relink, published app, 409, reload and withdrawal",
  );

  await c("nav:1");
  await c("templates");
  await c("loadTemplate");
  const yaml = fs
    .readFileSync(
      path.join(__dirname, "../examples/source-lookup.yaml"),
      "utf8",
    )
    .replace("document_ids: []", "document_ids: [999]");
  await p.setInputFiles("#templateFile", {
    name: "lookup.yaml",
    mimeType: "application/yaml",
    buffer: Buffer.from(yaml),
  });
  await c("previewTemplate");
  await c("createTemplate");
  await p.waitForSelector(".dialogError");
  await p.check('#binding input[value="2"]');
  await c("createTemplate");
  await waitTitle("原文查询", 1);
  await c("yaml");
  assert.match(await p.inputValue("#code"), /document_ids:\s*- 2/);
  await c("graph");
  await ask("云杉", "FIR89");
  const page = await p.context().newPage();
  page.on("pageerror", (e) => errors.push(e.toString()));
  await page.goto(origin + (await publish()));
  await page.fill("#question", "云杉");
  await page.click("#send");
  await page.waitForSelector("#thread .ref");
  await page.locator(".ref").first().click();
  assert.match(await page.innerText("#excerpt"), /FIR89/);
  await page.click("#close");
  await page.click("#clear");
  assert.equal(await page.locator("#thread article").count(), 0);
  await page.close();
  console.log(
    "PASS: YAML import, local remapping, published RAG evidence and clearing",
  );

  await c("nav:1");
  await c("templates");
  await c("blankFlow");
  await p.fill("#templateName", "长流程");
  await c("createTemplate");
  await waitTitle("长流程", 1);
  for (let i = 1; i <= 9; i++) {
    await c("node:" + i);
    await c("insert:" + i);
    await c("addNode:1");
  }
  await p.waitForSelector('[data-editor="10"]');
  await p.fill("#graphText", "最后一步 · ");
  await p.click('[data-variable="text"]');
  assert.equal(await p.inputValue("#graphText"), "最后一步 · {{text}}");
  await p.selectOption("#graph-next", "intro");
  await c("save");
  await p.locator("#toast").filter({ hasText: "循环" }).waitFor();
  await p.selectOption("#graph-next", "output");
  await c("save");
  await waitTitle("长流程", 2);
  await ask("原始内容", "最后一步 · 原始内容");
  console.log("PASS: double-digit node editing, variables and cycle recovery");
};
