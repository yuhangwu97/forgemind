"use strict";

// IDs are also used by existing data-do="nav:…" actions. Display order is
// independent of those IDs. Both menu clicks and direct links use canVisit.
const studioPages = [
  { id: 11, title: ui("快速开始", "Quick start"), icon: "play", hash: "#start", mount: quickStart.render },
  {
    id: 12, title: ui("库存补货", "Replenishment"), icon: "box", hash: "#dsh",
    load: dshStudio.load, render: dshStudio.render, bind: dshStudio.bind,
  },
  {
    id: 7, get title() {
      return dshStudio.hasStock() ? ui("审批与收货", "Reviews & receiving") : ui("审批中心", "Approvals");
    }, icon: "circle-check", hash: "#approvals",
    load: businessInbox.load, render: businessInbox.render, bind: businessInbox.bind,
  },
  {
    id: 13, title: ui("业务工作台", "Workspace"), icon: "layout-dashboard", hash: "#market",
    load: appMarket.load, render: appMarket.render, bind: appMarket.bind,
  },
  { id: 0, hash: "#agent", title: "智能体", icon: "bot", group: "构建", render: agentSettings },
  { id: 1, hash: "#workflow", title: "工作流", icon: "workflow", mount: () => board() },
  { id: 2, hash: "#knowledge", title: "知识库", icon: "book-open", render: knowledge },
  {
    id: 6, title: ui("连接器中心", "Connectors"), icon: "plug", hash: "#tools",
    load: async () => { tools = await api("/tools"); },
    render: toolsPage,
  },
  { id: 3, hash: "#services", title: "API 与 MCP", icon: "blocks", group: "服务与监测", render: () => services() },
  {
    id: 8, title: "自动化", icon: "timer", hash: "#automations", admin: true,
    load: () => loadAutomations(), render: automationPage,
  },
  { id: 4, title: "模型服务", icon: "box", admin: true, hash: "#providers", load: providerRoutes.load,
    render: () => providerPage(), bind: providerRoutes.bind },
  {
    id: 10, title: ui("业务运营中心","Operations"), icon: "layout-dashboard", hash: "#dashboard",
    load: () => dashboard.load(), render: dashboard.render, bind: dashboard.bind,
  },
  {
    id: 5, title: "运行记录", icon: "activity", hash: "#history",
    load: (scope) => runHistory.load(tab === 5 ? "refresh" : "first", scope),
    render: runHistory.render, bind: runHistory.bind,
  },
  {
    id: 9, hash: "#members", title: ui("团队成员","Team"), icon: "layers", admin: true, team: true,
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
    `<div class="config">${flowFields()}${btn("保存版本", "check", "save", "primary")}<div class="line"></div>${canVisit(4) ? item("模型服务", esc((entry.provider || state.provider).model), "box", "nav:4") : ""}${item("本地知识库", state.docs.length + " 份文档", "book-open", "nav:2")}${item(ui("连接器中心", "Connectors"), "从 OpenAPI、Swagger 或 MCP 接入工具", "plug", "nav:6")}</div>`,
  );
}

// Keep day-to-day work separate from the workflow editor. IDs stay stable for
// deep links, role checks, unsaved draft protection and existing tool actions.
const extraPages = [
  ["inventory", "play", ui("库存与售后演练", "Practice scenarios")],
  ["analytics", "activity", ui("业务分析", "Business metrics")],
  ["apps", "layers", ui("企业应用", "Enterprise apps")],
  ["knowledge", "book-open", ui("企业知识检索", "Enterprise search")],
  ["connections", "plug", ui("连接器", "Connectors")],
];
let moreOpen = false;
const workPage = () => [6, 7, 9, 10, 12, 13].includes(tab);
function nav() {
  const business = workPage();
  const area = tab === 12 ? dshStudio.section() : "";
  const more = tab === 12 && area !== "detail";
  function link(id) {
    if (!canVisit(id)) return "";
    const { title, icon } = pageById.get(id);
    const count = id === 7 && businessInbox.count(state.waiting);
    const suffix = count ? `<span class="nav-count">${count}</span>` : "";
    const active = area === "detail" ? id === 7 : id === tab && (id !== 12 || area === "assistant");
    return btn(title + suffix, icon, "nav:" + id, active ? "nav active" : "nav");
  }
  const section = (title) => `<div class="label">${title}</div>`;
  const extensions = extraPages.filter(([key]) => dshStudio.available(key)).map(([key,icon,title]) =>
    btn(title, icon, "dsh-open:" + key, area === key ? "nav active" : "nav")).join("");
  const menu = business
    ? `<div class="focus-nav" translate="no">
         ${link(13)}${link(7)}${link(6)}${link(10)}${link(9)}
         ${extensions || dshStudio.hasStock() ? `<details id="more-pages" ${more || moreOpen ? "open" : ""}>
           <summary>${I("blocks")}${ui("更多功能", "More tools")}${I("chevron-right")}</summary>
           ${dshStudio.hasStock() ? link(12) : ""}${extensions}
         </details>` : ""}
       </div>`
    : `${btn(ui("业务工作台", "Workspace"), "undo", "nav:13", "nav work-back")}
       <button class="space flex border" data-do="switch">${I("layers", "blue")}<span class="trunc">${esc(f.name)}</span>${I("chevrons-up-down")}</button>
       ${[1,0,2,6].map(link).join("")}
       ${section(ui("发布与运行", "Operations"))}${[3,8,10,5,7].map(link).join("")}
       ${section(ui("工作区", "Workspace"))}${[4,9,11].map(link).join("")}`;
  document.body.dataset.role = state.me.role;
  document.body.dataset.space = business ? "business" : "studio";
  const dark = document.body.classList.contains("dark");
  $("nav").innerHTML =
    `<div class="brand">${logo}ForgeMind</div>${menu}
      <div class="navfoot">
        ${business ? btn(ui("工作流设计", "Workflow studio") + I("arrow-up-right"), "workflow", "nav:1", "nav studio-entry") : ""}
        <div class="foot-actions">
          ${ib(dark ? "sun" : "moon", "theme", ui("切换主题","Toggle theme"))}
          ${ib("circle-help","help",ui("使用指南","Help"))}
          <button type="button" data-language>${fmLang === "en" ? "中文" : "English"}</button>
        </div>
        <div class="runtime flex"><span class="dot"></span><div class="grow"><b>${state.me.team ? esc(state.me.name) : ui("本地工作区","Local workspace")}</b>
        ${business ? "" : `<small>Rust · v${esc(state.version)}</small>`}</div>
        ${state.me.team ? btn(ui("退出","Sign out"), "", "logout", "") : ""}</div>
      </div>`;
  $("more-pages")?.addEventListener("toggle", (e) => {
    if (e.target.isConnected) moreOpen = e.target.open;
  });
}

function pageActions() {
  if (tab === 12 && dshStudio.section() === "assistant" && dshStudio.hasStock())
    return stockAssistant.toolbar();
  if (tab < 2)
    return (
      `<span class="sm flex" id="saved">${dirty ? "未保存" : ""}</span>` +
      btn(ui("版本", "Versions"), "layers", "versions", "border", ui("版本管理", "Version history")) +
      btn(busy ? "运行中" : "试运行", "play", "run", "primary") +
      (state.me.role === "admin" ? btn("发布", "upload", "publish", "border") : btn(ui("申请发布","Request release"),"upload","release-submit","border"))
    );
  if (tab === 11)
    return btn(ui("进入画布", "Open canvas"), "workflow", "nav:1", "border");
  if (tab === 2)
    return btn("检索测试", "search", "search", "border") +
      (state.me.role === "admin" ? btn("导入文档", "plus", "import", "primary") : "");
  return btn("刷新", "refresh-cw", "refresh", "border");
}

function head() {
  let { title } = pageById.get(tab);
  if (tab === 12) {
    const area = dshStudio.section();
    title = area === "detail" ? ui("单据详情","Order details") :
      extraPages.find(([key]) => key === area)?.[2] || (dshStudio.hasStock() ? title : ui("企业接入", "Integrations"));
  }
  document.title = fmText(title) + " · ForgeMind";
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
  if (tab !== 12) moreOpen = false;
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

async function openInitialPage() {
  const linked = studioPages.find((p) => p.hash === location.hash);
  if (linked && canVisit(linked.id)) {
    history.replaceState(null, "", location.pathname + location.search);
    return navigate(linked.id, linked.id === 12 ? "assistant" : undefined);
  }
  // Direct editor actions (#designer, #templates, …) need the canvas beneath
  // their dialog. The root workspace should work with or without an ERP.
  return navigate(location.hash ? 1 : 13);
}
