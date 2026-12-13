"use strict";
(() => {
  const el = (id) => document.getElementById(id);
  const t = (zh, en) => (window.fmLang === "en" ? en : zh);
  const text = (parent, tag, value) => {
    const node = document.createElement(tag);
    node.textContent = value;
    parent.append(node);
    return node;
  };
  async function call(path, method = "GET", body, token) {
    const headers = { "X-ForgeMind": "1" };
    if (token) headers.Authorization = "Bearer " + token;
    if (body) headers["Content-Type"] = "application/json";
    const response = await fetch("/api/" + path, {
      method,
      headers,
      body: JSON.stringify(body),
      redirect: "error",
    });
    if (response.status === 401 && !token) location.reload();
    const result = await response.json();
    if (!response.ok) throw Error(result.error);
    return result;
  }
  const error = (e) => {
    el("error").textContent = e.message;
  };
  if (el("signin")) {
    el("signin").onsubmit = async (e) => {
      e.preventDefault();
      const token = el("accessKey").value.trim();
      el("accessKey").value = "";
      try {
        await call("auth/login", "POST", null, token);
        location.reload();
      } catch (e) {
        error(e);
        el("accessKey").focus();
      }
    };
    return;
  }
  let current, reviewer;
  async function open(id) {
    const run = await call("runs/" + id),
      a = run.approval;
    if (!a || run.status !== "waiting") {
      await load();
      return;
    }
    current = id;
    const body = el("payload");
    body.replaceChildren();
    text(body, "h3", run.flow.name + " · v" + run.version + " · #" + id);
    text(body, "small", t("提交人", "Submitted by") + " · " + run.owner);
    text(body, "p", a.prompt).translate = false;
    text(body, "h3", t("原始问题", "Original input"));
    text(body, "pre", run.question);
    if (a.tool) text(body, "h3", a.tool.name);
    text(body, "h3", t("请求预览", "Request preview"));
    text(body, "pre", a.preview || a.text);
    const notice = fmApprovalNotice(a, id);
    if (notice) {
      text(body, "h3", notice.title);
      text(body, "p", notice.label);
      text(body, "pre", notice.text).translate = false;
    }
    el("decision").reset();
    el("reviewError").textContent = "";
    el("details").showModal();
  }
  async function load() {
    const rows = el("rows");
    const data = await call(reviewer ? "runs?approvals=true" : "published");
    const items = data.filter((v) => !reviewer || v.status === "waiting");
    el("error").textContent = "";
    el("delivery").textContent = "";
    rows.replaceChildren();
    if (!items.length)
      text(
        rows,
        "p",
        reviewer
          ? t("目前没有待审批的请求。", "No pending requests.")
          : t("暂无已发布应用", "No published apps."),
      );
    for (const item of items) {
      const row = text(rows, "div", "");
      row.className = "entry";
      if (!reviewer) {
        const link = text(row, "a", item.name);
        link.href = "/app/" + item.id;
        link.translate = false;
      } else {
        text(
          row,
          "span",
          "#" + item.id + " · " + item.name + " · " + item.owner,
        ).translate = false;
        text(row, "button", t("审核请求", "Review")).onclick = () =>
          open(item.id).catch(error);
      }
    }
  }
  el("logout").onclick = () =>
    call("auth/logout", "POST")
      .then(() => location.reload())
      .catch(error);
  el("refresh").onclick = () => load().catch(error);
  el("cancel").onclick = () => el("details").close();
  el("decision").onsubmit = async (e) => {
    e.preventDefault();
    if (!e.submitter) return;
    const controls = el("decision").querySelectorAll("button");
    controls.forEach((b) => (b.disabled = true));
    try {
      const result = await call("runs/" + current + "/decision", "POST", {
        approve: e.submitter.value === "yes",
        credential: el("credential").value,
        note: el("note").value,
      });
      el("details").close();
      await load();
      const notice = fmApprovalNotice(result.approval, result.id);
      if (notice)
        el("delivery").textContent = "#" + result.id + " · " + notice.title + " · " + notice.label;
    } catch (error) {
      el("reviewError").textContent = error.message;
    } finally {
      el("credential").value = "";
      controls.forEach((b) => (b.disabled = false));
    }
  };
  call("me")
    .then((me) => {
      reviewer = me.role === "reviewer";
      el("user").textContent = me.name;
      el("title").textContent = reviewer
        ? t("审批队列", "Review queue")
        : t("已发布应用", "Published apps");
      el("hint").textContent = reviewer
        ? t(
            "请核对目标地址与请求内容。审批通过后会继续执行。",
            "Review the destination and request. Approving resumes execution.",
          )
        : t("选择一个应用开始提问。", "Choose an app to get started.");
      return load();
    })
    .catch(error);
})();
