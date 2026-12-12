"use strict";

const $ = (id) => document.getElementById(id);
const id = location.pathname.match(/^\/app\/([1-9]\d*)\/?$/)?.[1];
const form = document.querySelector("form");
const input = $("question");
const thread = $("thread");
const dialog = document.querySelector("dialog");
let app;
let busy = false;

function element(tag, text = "", cls = "") {
  const node = document.createElement(tag);
  node.className = cls;
  node.textContent = text;
  return node;
}
function icon(name) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS(node.namespaceURI, "use");
  node.setAttribute("aria-hidden", "true");
  use.setAttribute("href", "#" + name);
  node.append(use);
  return node;
}
function button(title, handler, cls = "") {
  const node = element("button", title, cls);
  node.type = "button";
  node.addEventListener("click", handler);
  return node;
}

function theme(dark) {
  document.documentElement.classList.toggle("dark", dark);
  $("theme").setAttribute("aria-pressed", String(dark));
}
let preference = null;
try { preference = localStorage.getItem("theme"); } catch {}
theme(preference === null ? matchMedia("(prefers-color-scheme: dark)").matches : preference === "dark");
$("theme").onclick = () => {
  const dark = !document.documentElement.classList.contains("dark");
  theme(dark);
  try { localStorage.setItem("theme", dark ? "dark" : ""); } catch {}
};

async function request(body, runId) {
  if (!id) throw new Error("请检查应用链接。");
  const headers = { "X-ForgeMind": "1" };
  const options = { headers, cache: "no-store", redirect: "error" };
  if (body) {
    headers["Content-Type"] = "application/json";
    options.method = "POST";
    options.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch("/api/published/" + id + (runId ? "/runs/" + runId : body ? "/run" : ""), options);
  } catch {
    throw new Error("连接已中断，请检查本机 ForgeMind 是否正在运行。");
  }
  const result = await response.json().catch(() => null);
  const status = response.status;
  if (runId && status === 404) throw new Error("找不到此申请，可能已删除或原发布已失效。");
  if (status === 404 || status === 409) {
    const message = status === 404 ? "应用已撤回或链接无效。"
      : result?.error?.includes("模型") ? "模型配置已更改，请联系发布者重新发布。"
      : "应用版本已更新，请重新加载后再发送。";
    unavailable(message);
    throw new Error(message);
  }
  if (!response.ok || !result || (!runId && result.error)) {
    throw new Error(result?.error || "服务暂时不可用，请稍后重试。");
  }
  return result;
}
function unavailable(message) {
  app = null;
  $("problem").textContent = message;
  $("notice").hidden = false;
  $("title").textContent = "暂时无法提问";
  $("version").textContent = "";
}
function controls() {
  const length = Array.from(input.value.trim()).length;
  $("counter").hidden = length < 3600;
  $("counter").textContent = length + " / 4000";
  $("counter").classList.toggle("error", length > 4000);
  input.disabled = !app;
  $("send").disabled = !app || busy || !length || length > 4000;
  $("clear").disabled = busy || (!thread.childElementCount && !input.value);
  $("refresh").disabled = busy;
  for (const edit of thread.querySelectorAll(".edit")) edit.disabled = !app || busy;
}
async function load() {
  busy = true;
  controls();
  try {
    const data = await request();
    if (!data.name || !Number.isSafeInteger(data.version) || data.version <= 0)
      throw new Error("未能读取应用信息。");
    app = data;
    $("privacy").textContent = (app.notice || "每次提问独立处理。") + "清空本页会保留本机运行记录。";
    document.title = app.name + " · ForgeMind";
    $("appName").textContent = $("title").textContent = app.name;
    $("version").textContent = "v" + app.version;
    $("notice").hidden = true;
  } catch (error) {
    unavailable(error.message);
  } finally {
    busy = false;
    controls();
  }
}

function source(hit, number, inline = false) {
  const title = "[" + number + "] " + hit.name + " · 第 " + hit.chunk + " 段";
  const action = button(inline ? number : title, () => {
    $("sourceTitle").textContent = title;
    $("excerpt").textContent = hit.text;
    dialog.showModal();
    $("excerpt").scrollTop = 0;
  }, inline ? "ref" : "doc");
  action.setAttribute("aria-label", "查看原文 " + title);
  action.title = title;
  return action;
}
function renderAnswer(host, result) {
  const { answer, hits = [] } = result;
  if (typeof answer !== "string" || !answer.trim()) throw new Error("没有返回答案，请重新提问。");
  host.className = "answer";
  host.replaceChildren();
  if (result.structured_output) {
    host.append(element("code", JSON.stringify(result.structured_output,null,2)));
    return;
  }
  let cursor = 0;
  for (const match of answer.matchAll(/\[([1-9]\d*)\]/g)) {
    const num = Number(match[1]);
    if (!hits[num - 1]) continue;
    host.append(answer.slice(cursor, match.index), source(hits[num - 1], num, true));
    cursor = match.index + match[0].length;
  }
  host.append(answer.slice(cursor));
  if (hits.length) {
    const list = element("details");
    list.append(element("summary", "检索原文 · " + hits.length + " 个片段"));
    hits.forEach((hit, i) => list.append(source(hit, i + 1)));
    host.after(list);
  }
}
async function copy(answer, host, target) {
  try {
    await navigator.clipboard.writeText(answer);
    target.lastChild.textContent = "已复制";
    setTimeout(() => { target.lastChild.textContent = "复制答案"; }, 1800);
  } catch {
    window.getSelection().selectAllChildren(host);
    $("feedback").textContent = "浏览器未允许复制，请复制已选中的文字。";
  }
}
function actions(article, question, host, result) {
  const row = element("div", "", "row actions");
  const meta = [];
  if (result?.id) meta.push("运行 #" + result.id);
  if (Number.isFinite(result?.ms)) meta.push((result.ms / 1000).toFixed(2) + " 秒");
  row.append(element("small", meta.join(" · ")));
  if (result?.answer) {
    const copyButton = button("复制答案", () => copy(result.answer, host, copyButton));
    copyButton.prepend(icon("copy"));
    row.append(copyButton);
  }
  const edit = button("再次提问", () => {
    if (input.value.trim() && input.value !== question && !confirm("替换当前尚未发送的内容？")) return;
    input.value = question;
    resize();
    controls();
    input.focus();
    input.select();
  }, "edit");
  edit.prepend(icon("repeat"));
  row.append(edit);
  article.append(row);
}

// Poll explicitly. Refreshing the receipt must never submit the workflow again.
function showReceipt(article, question, host, result) {
  if (!["waiting", "processing"].includes(result.status)) {
    if (result.error) {
      host.className = "error";
      host.textContent = result.error + " 请核对实际执行结果，勿重复提交。";
    } else {
      renderAnswer(host, result);
    }
    actions(article, question, host, result);
    return;
  }
  host.textContent = result.status === "waiting" ?
    "等待人工审批。请在审批完成后查看结果，无需再次发送。" :
    "审批已通过，正在处理。请勿重复发送。";
  const row = element("div", "", "row actions");
  const check = button("查看进度", async () => {
    check.disabled = true;
    try {
      const latest = await request(null, result.id);
      if (!article.isConnected) return;
      row.remove();
      showReceipt(article, question, host, latest);
    } catch (error) {
      host.textContent = error.message;
    } finally {
      check.disabled = false;
    }
  }, "progress");
  row.append(element("small", "运行 #" + result.id), check);
  article.append(row);
}

async function submit(event) {
  event.preventDefault();
  if ($("send").disabled) return;
  const question = input.value.trim();
  const { name, version } = app;
  busy = true;
  input.value = "";
  resize();
  controls();
  $("feedback").textContent = "";
  $("intro").hidden = true;
  const article = element("article");
  const identity = element("div", "", "row identity");
  identity.append(icon("assistant"), element("span", name), element("small", "v" + version));
  const host = element("div", "正在回答…", "answer");
  host.setAttribute("role", "status");
  article.append(element("p", question, "ask"), identity, host);
  thread.append(article);
  thread.scrollTop = thread.scrollHeight;
  try {
    const result = await request({ question, version });
    showReceipt(article, question, host, result);
  } catch (error) {
    host.textContent = app ? error.message : "未完成本次提问。";
    host.className = "error";
    actions(article, question, host);
    if (!input.value) input.value = question;
    resize();
  } finally {
    busy = false;
    controls();
  }
}
function resize() {
  input.style.height = "auto";
  input.style.height = input.scrollHeight + "px";
}
$("refresh").onclick = load;
$("close").onclick = () => dialog.close();
$("clear").onclick = () => {
  thread.replaceChildren();
  $("intro").hidden = false;
  $("feedback").textContent = "";
  input.value = "";
  resize();
  controls();
  input.focus();
};
input.oninput = () => {
  resize();
  controls();
};
input.onkeydown = (event) => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault();
    form.requestSubmit();
  }
};
form.onsubmit = submit;
load();
