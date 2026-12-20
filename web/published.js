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
let editing = null;
let routed = false;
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
  $("mode").hidden = !business || !!app?.handoff_only;
  $("mode").disabled = busy;
  $("mode").textContent = advanced ? textFor("收起高级输入", "Hide advanced input")
    : textFor("高级输入与会话", "Advanced input and chats");
  $("requestBar").hidden = !app?.has_review && !app?.has_workspace;
  $("myRequests").hidden = !app?.has_review;
  $("records").hidden = !app?.has_workspace;
  if (app?.has_workspace) {
    $("records").href = "/app/"+id+"/records";
    $("records").textContent = app.has_pages?textFor("应用首页","Home"):textFor("业务台账","Records");
  }
  $("myRequests").disabled = busy;
  $("fill").hidden = !app?.input_form || !!app?.handoff_only;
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
    if (active && result.required_count>1) item.textContent+=" · "+textFor("会签 ","Signed ")+result.signed_count+" / "+result.required_count;
    if (active) item.setAttribute("aria-current", "step");
    list.append(item);
  }
  return list;
}

function requestStatus(item) {
  if (item.archived) return textFor("历史版本 · 仅供查看","Archived version · Read only");
  if(item.return_note) return item.revision_id?textFor("已修改重提","Resubmitted"):textFor("待我修改","Needs edits");
  if (item.external_reference) return textFor("已核对原单", "Verified externally");
  if (item.accepted) return textFor("已受理，待确认结果", "Accepted, awaiting confirmation");
  if (item.delivery?.status==="confirm") return textFor("等待经办人确认办结","Awaiting completion");
  if (item.delivery?.status==="overdue") return textFor("后续任务已超期","Follow-up overdue");
  if (item.status === "succeeded" && item.delivery?.status === "check")
    return textFor("已建单，后续执行待核对", "Created · check follow-up actions");
  if (item.status === "succeeded" && ["pending", "running"].includes(item.delivery?.status))
    return textFor("已建单，正在执行后续操作", "Created · follow-up in progress");
  if (app?.business_scenario && item.status === "succeeded" && item.answer && !item.stage_count)
    return textFor("未送审", "Stopped before review");
  if (app?.sandbox_guide && item.status === "succeeded") {
    if (item.fulfillment?.status === "done") return textFor("后续事项已办结", "All tasks complete");
    if (item.fulfillment?.status === "open") return textFor("已建单，后续事项办理中", "Created · tasks in progress");
    if (item.answer && !item.stage_count) return textFor("未送审", "Stopped before review");
    return textFor("已建单", "Record created");
  }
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
$("requestNote").textContent = textFor("最近 30 条审批申请。历史版本仅供查看，打开申请不会重新提交。", "Latest 30 approval requests. Archived versions are read-only. Opening a request never submits it again.");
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
          if (!result.archived && result.version !== app.version) throw Error(textFor("版本已变更，请刷新。", "Reload the updated app."));
          switchTo(null);
          const { article, host } = appendTurn(result.archived ? "#"+row.id : row.question);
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
      const summary = row.archived ? archiveState(row)
        : inputFields.summary(row.question, app.input_form)?.map(([, v]) => v).join(" · ") || row.question;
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
    if (app.sandbox_guide) {
      const hints = {
        service: textFor("填写订单号、服务合同号和处理方案，提交后跟进服务与回访。","Check coverage and track service and follow-up."),
        expense: textFor("填写发票号和成本中心，系统自动查金额、核对预算。审批后可查看财务入账进度。","Check an invoice against the budget and track accounting."),
        onboarding: textFor("填写录用和岗位编号，安排导师与日期。审批后跟进账号、设备和培训。","Match an offer to a position and track the account, equipment and training."),
      };
      document.querySelector("#intro p").textContent = hints[app.sandbox_guide.id];
      $("fill").textContent = textFor("填写申请 · 可选演练样例", "Fill in a request or choose an example");
      app.notice = textFor("此处仅使用演练数据。审批通过后会更新本机台账。","Sandbox data only. Approval updates local records.");
    }
    if(app.handoff_only) {
      document.querySelector("#intro p").textContent=textFor("请打开上一步已完成的申请，点「继续办理」。已有申请可在这里查看进度。","Continue from the previous completed request. Use My requests to review submissions.");
    }
    $("notice").hidden = true;
    if (!routed) {
      routed=true;
      await openFromLink().catch(e=>{ $("feedback").textContent=e.message; });
    }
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
function businessValues(raw, design) {
  if (!app?.input_form) return;
  const fields = inputFields.summary(raw, design);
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

// An archived run carries only status, not the original application. Never
// reconstruct its fields or stages from a different published version.
function archiveState(result) {
  const status = result.accepted ? textFor("已受理","Accepted") : ({
    waiting:textFor("原审批已失效","Review expired"),
    processing:textFor("执行中，请联系管理员核对","Processing, contact an administrator"),
    failed:textFor("执行异常","Execution issue"),
    rejected:textFor("未通过","Declined"),
    succeeded:textFor("原流程执行成功","Original workflow succeeded"),
  })[result.status] || textFor("历史申请","Archived request");
  return [result.version && "v"+result.version, status, result.stage_label].filter(Boolean).join(" · ");
}

// Poll explicitly. Refreshing the receipt must never submit the workflow again.
function showReceipt(article, question, host, result) {
  if (result.archived) {
    article.querySelector(".ask").textContent="#"+result.id;
    article.querySelector(".identity small").textContent=result.version ? "v"+result.version : "";
    host.className="answer";
    host.replaceChildren(element("b",requestStatus(result),"request-outcome"),element("p",archiveState(result)));
    if (result.delivery) deliveryProgress.render(host,result.delivery);
    return;
  }
  const pending = ["waiting", "processing"].includes(result.status);
  const followUp = !result.external_reference && (result.accepted || (result.error && result.stage_count));
  const delivering = !!result.delivery && result.delivery.status !== "done";
  const refreshable = pending || followUp || delivering || !!(result.fulfillment && result.fulfillment.status !== "done");
  host.className = "answer";
  host.replaceChildren();
  if(result.return_note) {
    host.append(element("b",requestStatus(result),"request-outcome"),element("p",result.return_note));
    if(result.revision_id) host.append(runLink(id,result.revision_id,textFor("查看新申请","Open resubmission")));
    else if(result.locked_input===null) host.append(element("p",textFor("上一步已失效，请联系发布人。","Previous request is no longer available.")));
    else if(app?.input_form) host.append(button(textFor("修改后重新提交","Edit and resubmit"),async()=>{
      try {
        const fresh=await request(null,result.id);
        if(fresh.archived || fresh.revision_id || fresh.locked_input===null) throw Error();
        showFields({revision_of:result.id},JSON.parse(fresh.original_input||question),fresh.return_note,fresh.locked_input);
      }
      catch { $("feedback").textContent=textFor("无法恢复原表单，请联系管理员。","Cannot reopen this form."); }
    },"continue-action"));
    else {
      host.append(button(textFor("修改原文","Revise request"),()=>{
        showFields({revision_of:result.id},question,result.return_note);
      },"continue-action"));
    }
  } else if (result.external_reference) {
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
  if(result.upstream || result.revision_of) {
    const links=element("div","","request-next");
    if(result.upstream) links.append(runLink(result.upstream.app,result.upstream.run,textFor("上一步回执","Previous step")));
    if(result.revision_of) links.append(runLink(id,result.revision_of,textFor("修改前的申请","Before edits")));
    host.prepend(links);
  }
  if (app?.review_steps?.length && result.stage_count) host.prepend(reviewSteps(result));
  if (result.fulfillment) {
    const progress = result.fulfillment;
    if (progress.status === "unknown") host.append(element("p", textFor("暂时查不到后续进度，请稍后刷新，无需再次提交。","Updates unavailable. Refresh later without resubmitting.")));
    if (progress.tasks?.length) {
      const list = element("ol", "", "review-steps fulfillment");
      const first = progress.tasks.findIndex(t => !t.done);
      for (const [i, task] of progress.tasks.entries()) {
        const state = task.done ? textFor("已完成","Done") : first === i ? textFor("待处理","Next") : textFor("未开始","Later");
        list.append(element("li", task.label + " · " + state, task.done ? "done" : first === i ? "active" : ""));
      }
      host.append(list);
    }
  }
  if (result.delivery) deliveryProgress.render(host, result.delivery);
  if(result.status==="succeeded" && result.id && app?.has_handoff && !result.accepted && !delivering)
    displayNext(host,result.id);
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
  ask.append(businessValues(question, app.input_form) || question);
  article.append(ask, identity, host);
  thread.append(article);
  return { article, host };
}

async function submit(event, relation = {}) {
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
    const result = await request({ question, version: app.version, conversation_id: conversation?.id, ...relation });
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
    } else if (relation.previous_run || relation.revision_of) {
      host.append(element("p",textFor("先打开「我的申请」核对结果。未提交时，请回原申请继续。","Check My requests before trying again from the original.")));
      host.append(button(textFor("查看我的申请","My requests"),()=>$("myRequests").click(),"continue-action"));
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
function runLink(appId,run,title) {
  const link=element("a",title+" #"+run,"continue-action");
  link.href="/app/"+appId+"?request="+run;
  return link;
}
async function displayNext(host,run) {
  try {
    const response=await fetch("/api/published/"+id+"/handoff/"+run,{headers:{"X-ForgeMind":"1"},redirect:"error",cache:"no-store"});
    if(!response.ok) throw Error();
    const item=await response.json();
    if(!host.isConnected || !item?.target) return;
    const box=element("div","","request-next");
    if(item.child) box.append(runLink(item.target,item.child,textFor("查看","View ")+item.name));
    else {
      const next=element("a",textFor("继续办理 · ","Continue · ")+item.name+" →","continue-action");
      next.href="/app/"+item.target+"?source="+id+"&previous="+run;
      box.append(next,element("small",textFor("带入本次回执，核对后另行送审。","Review the prefilled form before submitting for separate approval.")));
    }
    host.append(box);
  } catch { if (host.isConnected) host.append(element("p",textFor("暂时无法获取下一步，请重新查看申请。","Reopen the request to view its next step."))); }
}
async function openFromLink() {
  const args=new URLSearchParams(location.search);
  const source=args.get("source"),previous=args.get("previous"),rid=args.get("request");
  const valid=v=>/^[1-9]\d*$/.test(v || "");
  if(valid(rid)) {
    const result=await request(null,rid);
    const row=result.archived ? null : (await request(null,null,"/requests")).find(r=>String(r.id)===rid);
    const {article,host}=appendTurn(row?.question || result.original_input || "#"+rid);
    $("intro").hidden=true;
    showReceipt(article,row?.question || result.original_input || "",host,result);
    return;
  }
  if(!valid(source) || !valid(previous)) return;
  const response=await fetch("/api/published/"+source+"/handoff/"+previous,{headers:{"X-ForgeMind":"1"},redirect:"error",cache:"no-store"});
  const item=response.ok?await response.json():null;
  if(!item || String(item.target)!==id || !app.input_form) throw Error(textFor("上一步已经失效，请返回原申请。","Previous request unavailable."));
  if(item.child) {
    $("feedback").append(runLink(id,item.child,textFor("已提交，查看申请","Already submitted")));
    return;
  }
  showFields({previous_run:item.previous},{[item.input]:item.value},textFor("已带入原申请 #","From request #")+previous,item.input);
}
$("fill").onclick = () => {if (app?.input_form && !busy) showFields();};
function showFields(relation={},values={},note="",locked="") {
  if(!app) return;
  editing=relation;
  $("fieldTitle").textContent = app.name + " · v" + app.version;
  $("fieldNote").textContent = [note,app.notice].filter(Boolean).join(" · ");
  $("fieldError").textContent = "";
  const samples = $("practiceFields");
  samples.replaceChildren();
  samples.hidden = true;
  let clearPicker;
  if (app.sandbox_guide && app.input_form && !relation.revision_of && !relation.previous_run && !locked) {
    samples.hidden = false;
    samples.append(element("small", textFor("带入一组演练数据。原单已办过时，请将第一个编号换为 104 至 120 中未用的编号。","Try an example. For used records, change the first ID to an unused one from 104–120.")));
    const row = element("div","","practice-options");
    for (const sample of app.sandbox_guide.samples) {
      const b = button(sample.label, () => {
        clearPicker?.();
        inputFields.populate(app.input_form,sample.question);
        $("fieldError").textContent = "";
        for (const option of row.children) option.setAttribute("aria-pressed",String(option === b));
      },"continue-action");
      b.setAttribute("aria-pressed","false");
      row.append(b);
    }
    samples.append(row);
  }
  if(app.input_form) {
    $("parameters").innerHTML = inputFields.markup(app.input_form);
    inputFields.bind(app.input_form);
    inputFields.populate(app.input_form,values,locked);
    if (!samples.hidden && app.sandbox_guide.can_pick_sample === true) {
      const choose = element("button", textFor("换个未登记的编号","Find an unused sample ID"), "continue-action");
      choose.type = "button";
      const status = element("small");
      status.setAttribute("role","status");
      const actions = element("div","","practice-options");
      actions.append(choose, status);
      samples.append(actions);
      clearPicker = inputFields.bindSamplePicker(app.input_form, app.sandbox_guide.id, choose, status, () => {
        $("fieldError").textContent = "";
        samples.querySelectorAll("[aria-pressed]").forEach(el => el.setAttribute("aria-pressed", "false"));
      });
    }
  } else {
    const edit=element("textarea");
    edit.id="revise-text";edit.value=values;edit.rows=6;edit.maxLength=4000;edit.required=true;
    $("parameters").replaceChildren(edit);
  }
  $("cancelFields").textContent = textFor("取消", "Cancel");
  $("submitFields").textContent = app.has_review ? textFor("提交申请", "Submit request") : textFor("提交运行", "Submit");
  if(relation.revision_of) $("submitFields").textContent=textFor("重新送审","Resubmit for approval");
  $("formDialog").showModal();
}
$("cancelFields").onclick = () => $("formDialog").close();
$("submitFields").onclick = () => {
  if (!app || busy || (app.input_form && $("fill").disabled && !editing?.revision_of && !editing?.previous_run)) return;
  try {
    const question = app.input_form?inputFields.questionFor(app.input_form):$("revise-text").value.trim();
    if(!question) throw Error(textFor("请填写申请内容","Enter a request"));
    if((editing?.revision_of || editing?.previous_run) && conversation) switchTo(null);
    if (input.value.trim() && input.value !== question &&
        !confirm(textFor("替换当前输入并提交表单？", "Replace the current input and submit?"))) return;
    input.value = question;
    $("formDialog").close();
    controls();
    const relation=editing||{};
    editing=null;
    submit(new Event("submit"),relation);
  } catch (error) {
    $("fieldError").textContent = error.message;
  }
};
form.onsubmit = submit;
load();
