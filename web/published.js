"use strict";

const $ = (id) => document.getElementById(id);
const id = location.pathname.match(/^\/app\/([1-9]\d*)\/?$/)?.[1];
const form = document.querySelector("form");
const input = $("question");
const thread = $("thread");
const dialog = document.querySelector("dialog");
let app;
let busy = false;
let advanced = false;
let conversation = null;
const textFor = (cn, en) => window.fmLang === "en" ? en : cn;
if (window.fmLang === "en") {
  document.documentElement.lang = "en";
  const copy = {
    "#appName": "App", "#clear": "Clear page", "#newSession": "+ New chat",
    "#deleteSession": "Delete", "#title": "Opening app…", "#session option": "Single question",
    "#intro p": "Describe what you need and include any relevant details.",
    "#refresh": "Reload app", ".key": "Enter to send · Shift + Enter for a new line",
    "#send span": "Send", "#privacy": "Clearing this page keeps your run history.",
  };
  for (const [selector, label] of Object.entries(copy)) document.querySelector(selector).textContent = label;
  for (const [selector, label] of Object.entries({
    ".brand": "Home", "#theme": "Change theme", "#sessions": "Conversations", "#session": "Choose a conversation",
    "#syncSession": "Refresh conversations", "#thread": "Messages", "#close": "Close", "#question": "Your question",
  })) {
    const node = document.querySelector(selector);
    node.setAttribute("aria-label", label);
    if (node.title) node.title = label;
  }
  input.placeholder = "Ask a question…";
  document.title = "ForgeMind · Chat";
}

function localMessage(message) {
  if (window.fmLang !== "en" || !message) return message;
  const translations = {
    "会话正在执行，请稍后刷新": "A turn is in progress. Refresh in a moment.",
    "请先处理当前会话的审批并确认结果，勿重复提交": "Check the pending review before submitting another request.",
    "当前会话已满 40 轮，请新建会话": "40 turns reached. Start a new conversation.",
    "当前版本已有 50 个会话，请先清理旧会话": "This version has 50 conversations. Delete an old one to continue.",
    "模型配置已更改，请新建会话": "Model settings changed. Start a new conversation.",
    "本次运行已被拒绝。": "This request was rejected.",
  };
  return translations[message] || message;
}

const paused = () => ["waiting", "processing", "running"].includes(conversation?.status);
const full = () => conversation?.count >= 40;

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

async function request(body, runId, chatPath, method) {
  if (!id) throw new Error(textFor("请检查应用链接。", "Check the application link."));
  const headers = { "X-ForgeMind": "1" };
  const options = { headers, cache: "no-store", redirect: "error", method: method || "GET" };
  if (body) {
    headers["Content-Type"] = "application/json";
    options.method = "POST";
    options.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch("/api/published/" + id + (chatPath ?? (runId ? "/runs/" + runId : body ? "/run" : "")), options);
  } catch {
    throw new Error(textFor("连接已中断，请检查本机 ForgeMind 是否正在运行。", "Connection lost. Check whether ForgeMind is running."));
  }
  const result = await response.json().catch(() => null);
  const status = response.status;
  if (status === 401) {
    const message = textFor("登录已失效，请刷新页面重新登录。", "Session expired. Reload the page to sign in.");
    unavailable(message);
    throw new Error(message);
  }
  if (runId && status === 404) throw new Error(textFor("找不到此申请，可能已删除或原发布已失效。", "The request or its original release is no longer available."));
  if ((chatPath || body?.conversation_id) && (status === 404 || status === 409)) {
    throw new Error(status === 404
      ? textFor("会话或原发布已失效，请刷新页面。", "This conversation or release is unavailable. Reload the page.")
      : localMessage(result?.error) || textFor("会话状态有变，请刷新。", "Refresh this conversation."));
  }
  if (status === 404 || status === 409) {
    const message = status === 404 ? textFor("应用已撤回或链接无效。", "This app was withdrawn or its link is invalid.")
      : result?.error?.includes("模型") ? textFor("模型配置已更改，请联系发布者重新发布。", "The model settings changed. Ask the publisher to publish again.")
      : textFor("应用版本已更新，请重新加载后再发送。", "A new version is available. Reload the app before sending.");
    unavailable(message);
    throw new Error(message);
  }
  if (!response.ok || !result || (!runId && result.error)) {
    throw new Error(localMessage(result?.error) || textFor("服务暂时不可用，请稍后重试。", "The service is temporarily unavailable."));
  }
  return result;
}
function unavailable(message) {
  app = null;
  $("problem").textContent = message;
  $("notice").hidden = false;
  $("title").textContent = textFor("暂时无法提问", "This app is unavailable");
  $("version").textContent = "";
}
function controls() {
  const length = Array.from(input.value.trim()).length;
  $("counter").hidden = length < 3600;
  $("counter").textContent = length + " / 4000";
  $("counter").classList.toggle("error", length > 4000);
  input.disabled = !app;
  $("send").disabled = !app || busy || paused() || full() || !length || length > 4000;
  const business = !!(app?.input_form && app.has_review);
  form.hidden = $("sessions").hidden = business && !advanced;
  $("mode").hidden = !business;
  $("mode").disabled = busy;
  $("mode").textContent = advanced ? textFor("收起高级输入", "Hide advanced input")
    : textFor("高级输入与会话", "Advanced input and chats");
  $("requestBar").hidden = !app?.has_review;
  $("myRequests").disabled = busy;
  $("fill").hidden = !app?.input_form;
  $("fill").disabled = busy || paused() || full() || !!thread.querySelector(".progress");
  $("clear").disabled = busy || (!conversation && !thread.childElementCount && !input.value);
  $("refresh").disabled = busy;
  for (const id of ["session", "newSession", "syncSession"]) $(id).disabled = busy || !app;
  $("deleteSession").hidden = !conversation;
  $("deleteSession").disabled = !app || busy || paused();
  $("sessionStatus").hidden = !conversation;
  if (conversation) {
    $("sessionStatus").textContent = paused()
      ? textFor("本轮尚未结束。请刷新会话查看进度，勿重复提交。", "Turn pending. Refresh to check its status without resubmitting.")
      : full() ? textFor("已满 40 轮，请新建会话。", "40 turns reached. Start a new conversation.")
      : textFor(`已用 ${conversation.count} / 40 轮 · 模型可参考最近 8 轮成功问答，最多 6000 字。`,
          `${conversation.count} / 40 turns · Models use up to 8 recent successful turns, capped at 6,000 characters.`);
  }
  if (app) {
    $("privacy").textContent = (app.notice || "") + (business && !advanced ?
      textFor("可从「我的申请」找回进度。", "Track updates in My requests.") : conversation
      ? textFor("会话保存在服务端。清空本页会退出会话，删除会话仍会保留运行记录。",
                "Conversations are saved on the server. Clearing leaves this conversation. Deleting keeps run records.")
      : textFor("每次提问独立处理。新建会话可连续追问。", "Each question is independent. Start a conversation for follow-ups."));
  }
  for (const edit of thread.querySelectorAll(".edit")) edit.disabled = !app || busy;
}
$("mode").onclick = () => {
  advanced = !advanced;
  controls();
  if (advanced) input.focus();
};
function reviewSteps(result) {
  const list = element("ol", "", "review-steps");
  const steps = app.review_steps || [];
  for (const [i, label] of steps.entries()) {
    const here = i === result?.stage_index;
    const done = result && (i < result.stage_index ||
      (here && ["processing", "succeeded", "failed"].includes(result.status)));
    const active = here && result.status === "waiting";
    const rejected = here && result.status === "rejected";
    const item = element("li", (done ? "✓ " : rejected ? "× " : (i + 1) + "  ") + label,
      done ? "done" : active ? "active" : rejected ? "rejected" : "");
    if (active) item.setAttribute("aria-current", "step");
    list.append(item);
  }
  return list;
}

function requestStatus(item) {
  if (item.external_reference) return textFor("已核对原单", "Verified externally");
  if (item.accepted) return textFor("已受理，待确认结果", "Accepted, awaiting confirmation");
  return ({
    waiting: item.stage_label || textFor("待审批", "Pending review"),
    processing: textFor("执行中", "Processing"),
    rejected: textFor("已拒绝", "Rejected"),
    succeeded: textFor("已完成", "Completed"),
    failed: textFor("执行异常，请先核对", "Check execution"),
  })[item.status] || item.status;
}

$("myRequests").textContent = $("requestTitle").textContent = textFor("我的申请", "My requests");
$("closeRequests").textContent = textFor("关闭", "Close");
$("closeRequests").onclick = () => $("requestDialog").close();
$("requestNote").textContent = textFor("当前发布中最近 30 条审批申请。打开只会查询进度。", "Last 30 requests from this release. Opening a request never sends it again.");
$("myRequests").onclick = () => manage(async () => {
  const list = $("requestList");
  list.textContent = textFor("正在读取…", "Loading…");
  $("requestDialog").showModal();
  try {
    const rows = await request(null, null, "/requests");
    list.textContent = rows.length ? "" : textFor("还没有申请。", "No requests yet.");
    for (const row of rows) {
      const entry = button("", async () => {
        if (list.getAttribute("aria-busy") === "true") return;
        list.setAttribute("aria-busy", "true");
        try {
          const result = await request(null, row.id);
          if (!entry.isConnected || !$("requestDialog").open) return;
          if (result.version !== app.version) throw Error(textFor("版本已变更，请刷新。", "Reload the updated app."));
          switchTo(null);
          const { article, host } = appendTurn(row.question);
          $("intro").hidden = true;
          showReceipt(article, row.question, host, result);
          $("requestDialog").close();
          controls();
        } catch (error) {
          if (entry.isConnected) list.textContent = error.message;
        } finally {
          list.removeAttribute("aria-busy");
        }
      });
      const summary = inputFields.summary(row.question)?.map(([, v]) => v).join(" · ") || row.question;
      entry.append(element("b", "#" + row.id + " · " + requestStatus(row)), element("span", summary),
        element("small", new Date(row.created * 1000).toLocaleString()));
      list.append(entry);
    }
  } catch (error) {
    list.textContent = error.message;
  }
});
const chats = (suffix = "", body, method) => request(body, null, "/conversations" + suffix, method);

async function refreshList() {
  const items = await chats();
  const select = $("session");
  const options = [new Option(textFor("单次提问", "Single question"), "")];
  for (const item of items) {
    const title = item.count ? item.title : textFor("新会话", "New conversation");
    const status = item.status === "waiting" ? textFor(" · 待审批", " · Pending review") : "";
    options.push(new Option(title + status + " · " + item.count, item.id));
  }
  select.replaceChildren(...options);
  select.value = conversation?.id || "";
}

function switchTo(chat) {
  conversation = chat;
  $("session").value = chat?.id || "";
  thread.replaceChildren();
  for (const item of chat?.messages || []) {
    const { article, host } = appendTurn(item.question);
    showReceipt(article, item.question, host, item);
  }
  $("intro").hidden = !!thread.childElementCount;
  thread.scrollTop = thread.scrollHeight;
}

async function manage(action) {
  if (busy || !app) return;
  busy = true;
  controls();
  $("feedback").textContent = "";
  try {
    await action();
  } catch (error) {
    $("feedback").textContent = error.message;
  } finally {
    $("session").value = conversation?.id || "";
    busy = false;
    controls();
  }
}

$("session").onchange = () => manage(async () => {
  const selected = $("session").value;
  switchTo(selected ? await chats("/" + selected) : null);
});
$("newSession").onclick = () => manage(async () => {
  const chat = await chats("", { version: app.version });
  switchTo(chat);
  await refreshList();
  input.focus();
});
$("syncSession").onclick = () => manage(async () => {
  await refreshList();
  if (conversation) switchTo(await chats("/" + conversation.id));
});
$("deleteSession").onclick = () => manage(async () => {
  if (!conversation || paused() || !confirm(textFor(
    "删除当前会话和对话记忆？运行记录会继续保留。", "Delete this conversation and its memory? Run records will remain."))) return;
  await chats("/" + conversation.id, null, "DELETE");
  switchTo(null);
  await refreshList();
});
async function load() {
  busy = true;
  controls();
  try {
    const data = await request();
    if (!data.name || !Number.isSafeInteger(data.version) || data.version <= 0)
      throw new Error(textFor("未能读取应用信息。", "Could not load application details."));
    app = data;
    if (window.fmLang === "en" && app.notice) {
      app.notice = app.notice.replace("输入可能发送给业务接口。", "Input may go to an external API. ")
        .replace("等待审批时请勿重复提交。", "Do not resubmit pending requests. ");
    }
    if (conversation) switchTo(null);
    await refreshList();
    document.title = app.name + " · ForgeMind";
    $("appName").textContent = $("title").textContent = app.name;
    $("version").textContent = "v" + app.version;
    if (app.has_review) {
      $("requestHint").textContent = textFor("申请与进度", "Requests and progress");
      $("intro").querySelector(".review-steps")?.remove();
      if (app.review_steps?.length) $("intro").append(reviewSteps(null));
    }
    if (app.input_form) {
      $("fill").textContent = textFor("填写申请", "Fill in the form");
      document.querySelector("#intro p").textContent =
        textFor("按表单填写本次业务信息，提交后在这里查看进度。", "Fill in the form and check progress here after submitting.");
      input.placeholder = textFor("也可以直接输入 JSON…", "Or enter JSON directly…");
    }
    $("notice").hidden = true;
  } catch (error) {
    unavailable(error.message);
  } finally {
    busy = false;
    controls();
  }
}

function source(hit, number, inline = false) {
  const title = "[" + number + "] " + hit.name + textFor(" · 第 " + hit.chunk + " 段", " · Passage " + hit.chunk);
  const action = button(inline ? number : title, () => {
    $("sourceTitle").textContent = title;
    $("excerpt").textContent = hit.text;
    dialog.showModal();
    $("excerpt").scrollTop = 0;
  }, inline ? "ref" : "doc");
  action.setAttribute("aria-label", textFor("查看原文 ", "View source ") + title);
  action.title = title;
  return action;
}
function businessValues(raw) {
  if (!app?.input_form) return;
  const fields = inputFields.summary(raw);
  if (!fields) return;
  const list = element("dl", "", "business-fields");
  for (const [name, value] of fields) list.append(element("dt", name), element("dd", value));
  return list;
}
function renderAnswer(host, result) {
  const { answer, hits = [] } = result;
  if (typeof answer !== "string" || !answer.trim()) throw new Error(textFor("没有返回答案，请重新提问。", "No answer was returned."));
  host.className = "answer";
  host.replaceChildren();
  if (result.structured_output) {
    host.append(businessValues(answer) || element("code", JSON.stringify(result.structured_output,null,2)));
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
    list.append(element("summary", textFor("检索原文 · " + hits.length + " 个片段", "Sources · " + hits.length + " passages")));
    hits.forEach((hit, i) => list.append(source(hit, i + 1)));
    host.after(list);
  }
}
async function copy(answer, host, target) {
  try {
    await navigator.clipboard.writeText(answer);
    target.lastChild.textContent = textFor("已复制", "Copied");
    setTimeout(() => { target.lastChild.textContent = textFor("复制答案", "Copy answer"); }, 1800);
  } catch {
    window.getSelection().selectAllChildren(host);
    $("feedback").textContent = textFor("浏览器未允许复制，请复制已选中的文字。", "Copy the selected text manually.");
  }
}
function actions(article, question, host, result) {
  const row = element("div", "", "row actions");
  const meta = [];
  if (result?.id) meta.push(textFor("运行 #", "Run #") + result.id);
  if (Number.isFinite(result?.ms)) meta.push((result.ms / 1000).toFixed(2) + textFor(" 秒", " s"));
  row.append(element("small", meta.join(" · ")));
  if (!app || (app.input_form && app.has_review && !advanced)) {
    article.append(row);
    return;
  }
  if (result?.answer) {
    const copyButton = button(textFor("复制答案", "Copy answer"), () => copy(result.answer, host, copyButton));
    copyButton.prepend(icon("copy"));
    row.append(copyButton);
  }
  const edit = button(textFor("再次提问", "Ask again"), () => {
    if (input.value.trim() && input.value !== question && !confirm(textFor("替换当前尚未发送的内容？", "Replace your unsent message?"))) return;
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
  const pending = ["waiting", "processing"].includes(result.status);
  const followUp = !result.external_reference && (result.accepted || (result.error && result.stage_count));
  const refreshable = pending || followUp;
  host.className = "answer";
  host.replaceChildren();
  if (result.external_reference) {
    host.textContent = textFor("已人工核对，原单号 ", "Verified externally · ") + result.external_reference;
  } else if (result.error) {
    host.className = "error";
    host.textContent = result.error + textFor(" 请先核对，勿重复提交。", " Check the original. Do not resend.");
  } else if (pending) {
    host.textContent = result.status === "waiting"
      ? textFor("等待", "Awaiting ") + (result.stage_label || textFor("人工审批", "review")) +
        textFor("。可稍后查看进度，无需重复提交。", ". Check back later without resubmitting.")
      : textFor("审批已通过，正在处理。请勿重复发送。", "Approved and processing. Do not send again.");
  } else {
    renderAnswer(host, result.status === "rejected" ? { ...result, answer: localMessage(result.answer) } : result);
    if (app?.has_review && result.status !== "rejected")
      host.prepend(element("b", requestStatus(result), "request-outcome"));
  }
  if (app?.review_steps?.length && result.stage_count) host.prepend(reviewSteps(result));
  if (!refreshable) {
    actions(article, question, host, result);
    return;
  }
  const row = element("div", "", "row actions");
  const check = button(textFor("查看进度", "Check progress"), async () => {
    check.disabled = true;
    try {
      const latest = await request(null, result.id);
      if (!article.isConnected) return;
      if (conversation?.last_run_id === result.id) conversation.status = latest.status;
      row.remove();
      showReceipt(article, question, host, latest);
      controls();
    } catch (error) {
      $("feedback").textContent = error.message;
    } finally {
      check.disabled = false;
    }
  }, pending ? "progress" : "follow-up");
  row.append(element("small", textFor("运行 #", "Run #") + result.id), check);
  article.append(row);
}

function appendTurn(question) {
  const { name, version } = app;
  const article = element("article");
  const identity = element("div", "", "row identity");
  identity.append(icon("assistant"), element("span", name), element("small", "v" + version));
  const host = element("div", textFor("正在回答…", "Working\u2026"), "answer");
  host.setAttribute("role", "status");
  const ask = element("div", "", "ask");
  ask.append(businessValues(question) || question);
  article.append(ask, identity, host);
  thread.append(article);
  return { article, host };
}

async function submit(event) {
  event.preventDefault();
  if ($("send").disabled) return;
  const question = input.value.trim();
  busy = true;
  input.value = "";
  resize();
  controls();
  $("feedback").textContent = "";
  $("intro").hidden = true;
  const { article, host } = appendTurn(question);
  thread.scrollTop = thread.scrollHeight;
  try {
    const result = await request({ question, version: app.version, conversation_id: conversation?.id });
    if (conversation) {
      conversation.count++;
      conversation.last_run_id = result.id;
      conversation.status = result.status;
    }
    showReceipt(article, question, host, result);
    if (conversation) {
      await refreshList().catch((e) => { $("feedback").textContent = e.message; });
    }
  } catch (error) {
    host.textContent = app ? error.message : textFor("未完成本次提问。", "The request was not completed.");
    host.className = "error";
    if (conversation && app) {
      // A lost HTTP reply can hide a successful turn. Recover its receipt,
      // never automatically repeat a workflow or replay an approval.
      const current = await chats("/" + conversation.id).catch(() => null);
      if (current && current.count > conversation.count) switchTo(current);
      else if (current) conversation = current;
      else conversation.status = "running";
      $("feedback").textContent = error.message;
    } else {
      actions(article, question, host);
      if (!input.value) input.value = question;
    }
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
  switchTo(null);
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
$("fill").onclick = () => {
  if (!app?.input_form || busy) return;
  $("fieldTitle").textContent = app.name + " · v" + app.version;
  $("fieldNote").textContent = app.notice || "";
  $("fieldError").textContent = "";
  $("parameters").innerHTML = app.input_form.input_fields.map(inputFields.control).join("");
  $("cancelFields").textContent = textFor("取消", "Cancel");
  $("submitFields").textContent = app.has_review ? textFor("提交申请", "Submit request") : textFor("提交运行", "Submit");
  $("formDialog").showModal();
};
$("cancelFields").onclick = () => $("formDialog").close();
$("submitFields").onclick = () => {
  if (!app?.input_form || busy || $("fill").disabled) return;
  try {
    const question = inputFields.questionFor(app.input_form);
    if (input.value.trim() && input.value !== question &&
        !confirm(textFor("替换当前输入并提交表单？", "Replace the current input and submit?"))) return;
    input.value = question;
    $("formDialog").close();
    controls();
    form.requestSubmit();
  } catch (error) {
    $("fieldError").textContent = error.message;
  }
};
form.onsubmit = submit;
load();
