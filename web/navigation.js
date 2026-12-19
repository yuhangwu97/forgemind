"use strict";

// IDs are also used by existing data-do="nav:…" actions. Display order is
// independent of those IDs. Both menu clicks and direct links use canVisit.
const studioPages = [
  { id: 11, title: ui("快速开始", "Quick start"), icon: "play", hash: "#start", mount: quickStart.render },
  {
    id: 12, title: ui("业务工作台", "Business"), icon: "layers", hash: "#dsh",
    load: dshStudio.load, render: dshStudio.render, bind: dshStudio.bind,
  },
  {
    id: 7, title: ui("待办中心", "Inbox"), icon: "circle-check", hash: "#approvals",
    load: businessInbox.load, render: businessInbox.render, bind: businessInbox.bind,
  },
  {
    id: 13, title: ui("应用市场", "App market"), icon: "blocks", hash: "#market",
    load: appMarket.load, render: appMarket.render, bind: appMarket.bind,
  },
  { id: 0, title: "智能体", icon: "bot", group: "构建", render: agentSettings },
  { id: 1, title: "工作流", icon: "workflow", mount: () => board() },
  { id: 2, title: "知识库", icon: "book-open", render: knowledge },
  {
    id: 6, title: "业务工具", icon: "plug", hash: "#tools",
    load: async () => { tools = await api("/tools"); },
    render: toolsPage,
  },
  { id: 3, title: "API 与 MCP", icon: "blocks", group: "服务与监测", render: () => services() },
  {
    id: 8, title: "自动化", icon: "timer", hash: "#automations", admin: true,
    load: () => loadAutomations(), render: automationPage,
  },
  { id: 4, title: "模型服务", icon: "box", admin: true, hash: "#providers", load: providerRoutes.load,
    render: () => providerPage(), bind: providerRoutes.bind },
  {
    id: 10, title: "运行看板", icon: "layout-dashboard", hash: "#dashboard",
    load: () => dashboard.load(), render: dashboard.render, bind: dashboard.bind,
  },
  {
    id: 5, title: "运行记录", icon: "activity", hash: "#history",
    load: (scope) => runHistory.load(tab === 5 ? "refresh" : "first", scope),
    render: runHistory.render, bind: runHistory.bind,
  },
  {
    id: 9, title: "团队成员", icon: "layers", hash: "#members", admin: true, team: true,
    load: async () => { members = await api("/members"); },
    render: membersPage,
  },
];
const pageById = new Map(studioPages.map((p) => [p.id, p]));

function canVisit(id) {
  const p = pageById.get(id);
  return Boolean(p && (!p.admin || state.me.role === "admin") && (!p.team || state.me.team));
}

function agentSettings() {
  return page(
    "智能体配置",
    "配置当前工作流的模型行为和检索策略。切换工作流可以维护不同的助手。",
    `<div class="config">${flowFields()}${btn("保存版本", "check", "save", "primary")}<div class="line"></div>${canVisit(4) ? item("模型服务", esc((entry.provider || state.provider).model), "box", "nav:4") : ""}${item("本地知识库", state.docs.length + " 份文档", "book-open", "nav:2")}${item("业务工具", "从 OpenAPI、Swagger 或 MCP 接入工具", "plug", "nav:6")}</div>`,
  );
}

function nav() {
  const menu = studioPages.filter((p) => canVisit(p.id)).map(({ id, title, icon, group }) => {
    const label = group ? `<div class="label">${group}</div>` : "";
    const waiting = id === 7 && businessInbox.count(state.waiting);
    const count = waiting ? " · " + waiting : "";
    return label + btn(title + count, icon, "nav:" + id, tab === id ? "nav active" : "nav");
  });
  document.body.dataset.role = state.me.role;
  $("nav").innerHTML =
    `<div class="brand">${logo}ForgeMind</div><button class="space flex border" data-do="switch">${I("layers", "blue")}<span class="trunc">${esc(f.name)}</span>${I("chevrons-up-down")}</button>
 ${menu.join("")}
 <div class="navfoot"><div class="foot-actions"><button type="button" data-language>${fmLang === "en" ? "中文" : "English"}</button>${state.me.team ? btn("退出", "", "logout", "", esc(state.me.name)) : ""}</div>${btn("使用指南", "circle-help", "help", "nav")}${btn(document.body.classList.contains("dark") ? "浅色模式" : "深色模式", document.body.classList.contains("dark") ? "sun" : "moon", "theme", "nav")}
 <div class="runtime flex"><span class="dot"></span><div class="grow"><b>${state.me.team ? esc(state.me.name) : "本地运行时"}</b><small>Rust · v${esc(state.version)}</small></div>${canVisit(4) ? ib("settings-2", "nav:4", "模型服务") : ""}</div></div>`;
}

function pageActions() {
  if (tab < 2)
    return (
      `<span class="sm flex" id="saved">${dirty ? "未保存" : ""}</span>` +
      btn(ui("版本", "Versions"), "layers", "versions", "border", ui("版本管理", "Version history")) +
      btn(busy ? "运行中" : "试运行", "play", "run", "primary") +
      (state.me.role === "admin" ? btn("发布", "upload", "publish", "border") : "")
    );
  if (tab === 11)
    return btn(ui("进入画布", "Open canvas"), "workflow", "nav:1", "border");
  if (tab === 2)
    return btn("检索测试", "search", "search", "border") +
      (state.me.role === "admin" ? btn("导入文档", "plus", "import", "primary") : "");
  return btn("刷新", "refresh-cw", "refresh", "border");
}

function head() {
  const { title } = pageById.get(tab);
  $("top").innerHTML =
    `<button class="ib" id="menu" data-do="menu" aria-label="导航">${I("menu")}</button>
 ${tab < 2 ? `<span class="crumb">${title}${I("chevron-right")}</span><button class="flowbtn" data-do="switch"><span class="trunc">${esc(f.name)}</span>${I("chevrons-up-down")}</button>${tag("v" + entry.version + (entry.version === entry.published ? " · 已发布" : " · 草稿"), entry.version === entry.published)}` : `<h1>${title}</h1>`}
 <div class="actions">${pageActions()}</div>`;
}

function pages() {
  nav();
  head();
  const current = pageById.get(tab);
  if (current.mount) return current.mount();
  $("surface").innerHTML = current.render();
  current.bind?.();
}

async function navigate(i, historyScope) {
  $("app").classList.remove("show");
  if (!canVisit(i)) throw Error("当前角色没有此权限");
  await pageById.get(i).load?.(historyScope);
  if (inspectingRun() || inspectingRun(i)) last = null;
  if (i < 2 && activeChat) {
    try {
      await readChat(activeChat.id);
    } catch (error) {
      activeChat.uncertain = true;
      notify(error.message);
    }
  }
  if (tab === 11 && i !== 11) quickStart.dismiss();
  tab = i;
  dirty = false;
  pages();
  showSide(innerWidth > 880 ? (i < 2 ? "chat" : i === 2 ? "search" : "") : "");
  $("surface").scrollTop = 0;
}

function openStudioLink() {
  const section = studioPages.find((p) => p.hash === location.hash);
  // A hidden destination must not close a dialog or discard a draft.
  if (section && !canVisit(section.id)) return;
  const target = section ? "nav:" + section.id : {
    "#edit": "edit-flow",
    "#designer": "designer",
    "#templates": "templates",
    "#versions": "versions",
  }[location.hash];
  if (!target) return;
  history.replaceState(null, "", location.pathname + location.search);
  if (
    pending ||
    !designerAction.close() ||
    !workflowEdits.close() ||
    !workflowVersions.close() ||
    !diagnostics.close()
  )
    return;
  return dispatch(target);
}
