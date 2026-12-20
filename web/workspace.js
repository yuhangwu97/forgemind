"use strict";
let activeChat = null,
  members = [];
const ui = (cn, en) => (fmLang === "en" ? en : cn);
let inputEdited = false;
function setTestInput(value, edited = false) {
  buffer = value;
  inputEdited = edited && Boolean(value.trim());
}
function canReplaceInput(next) {
  return (
    !inputEdited ||
    next === buffer ||
    fmConfirm(
      ui(
        "继续将替换尚未发送的试运行输入，确定继续？",
        "Replace your unsent test input?",
      ),
    )
  );
}
function confirmReload() {
  return (
    !(dirty || inputEdited || $("dialog").open) ||
    confirm(
      ui(
        "页面将重新载入，放弃尚未保存的输入？",
        "Reload the page and discard unsaved changes?",
      ),
    )
  );
}
window.fmLanguageGuard = () => {
  if (pending || busy || !confirmReload()) return false;
  const hash = pageById.get(tab)?.hash;
  if (hash) history.replaceState(null, "", hash);
  return true;
};
function chatBar() {
  return `<div class="memory-bar">${btn(activeChat ? ui("会话 · ", "Chat · ") + activeChat.count : ui("会话记录", "Chats"), "files", "chats", "", ui("切换会话", "Switch chat"))}${activeChat ? ib("refresh-cw", "resume:" + activeChat.id, ui("刷新会话", "Refresh chat")) : ""}<span class="grow"></span>${btn(ui("新建会话", "New chat"), "plus", "newChat", "blue")}</div>`;
}
function chatHistory(chat) {
  return chat.messages
    .filter((m) => m.id !== last?.id)
    .map(
      (m) =>
        `<div class="turn" translate="no"><div class="question">${esc(m.question)}</div><p>${esc(m.answer || m.error || fmText(reviewLabels[m.status]) || m.status)}</p><small>#${m.id}</small></div>`,
    )
    .join("");
}
function chatBlock(chat) {
  if (!chat) return "";
  if (chat.uncertain)
    return ui(
      "请刷新会话，核对运行结果",
      "Refresh this chat to check the result",
    );
  if (chat.status === "running")
    return ui(
      "正在运行，请稍后刷新会话",
      "In progress. Refresh this chat shortly.",
    );
  if (chat.status === "waiting")
    return ui("等待审批，暂时无法发送", "Waiting for review");
  if (chat.status === "processing")
    return ui("审批已通过，正在执行", "Approved and processing");
  if (chat.count >= 40)
    return ui("已满 40 轮，请新建会话", "40 turns reached. Start a new chat.");
  return "";
}
function chatChanged(previous) {
  return (
    previous.last_run_id !== activeChat.last_run_id ||
    previous.count !== activeChat.count
  );
}
function syncChatRun(run) {
  if (!activeChat || activeChat.last_run_id !== run.id) return;
  if (activeChat.status !== "running") activeChat.status = run.status;
  const turn = activeChat.messages.find((m) => m.id === run.id);
  if (turn)
    Object.assign(turn, {
      answer: run.answer,
      error: run.error,
      status: run.status,
    });
}
async function readChat(cid) {
  const chat = await api(flowPath() + "/conversations/" + cid);
  const id = chat.last_run_id;
  const current = last && last.id === id && last.status === chat.status;
  const run = !id ? null : current ? last : await api("/runs/" + id);
  // Change the conversation and the trace together. The review may have
  // finished between the two reads.
  if (activeChat?.id === cid && activeChat.uncertain) {
    if (chat.status === "running") chat.uncertain = true;
    if (id !== activeChat.last_run_id && run?.question === buffer)
      setTestInput("");
  }
  activeChat = chat;
  last = run;
  if (run) syncChatRun(run);
}
async function chats() {
  const rows = await api(flowPath() + "/conversations");
  showDialog(
    ui("会话记录", "Chats"),
    `<p class="sm">${ui("仅显示你在本版本中的会话。模型会收到最近 8 轮成功问答，最多 6000 字。", "Only your chats for this version appear here. Models receive up to 8 successful turns or 6,000 characters.")}</p>` +
      (rows
        .map((r) => {
          const status =
            r.status === "running"
              ? ui("运行中", "Running")
              : fmText(reviewLabels[r.status] || ui("新建", "New"));
          const pending = ["waiting", "processing", "running"].includes(
            r.status,
          );
          const remove = pending
            ? ""
            : ib("x", "forgetChat:" + r.id, ui("删除会话", "Delete chat"));
          return `<div class="thread-row"><button data-do="resume:${r.id}"><span class="trunc" translate="no">${esc(r.count ? r.title : ui("新会话", "New chat"))}</span><small>${date(r.updated)} · ${r.count} · ${status}</small></button>${remove}</div>`;
        })
        .join("") ||
        `<p class="empty">${ui("当前版本暂无会话。", "No chats yet for this version.")}</p>`),
    btn(ui("单次问答", "Single turn"), "", "single", "border") +
      btn(ui("新建会话", "New chat"), "plus", "newChat", "primary"),
  );
}
const roleName = (r) =>
  ({
    editor: ui("工作流编辑", "Editor"),
    reviewer: ui("审批人", "Reviewer"),
    runner: ui("应用运行", "Runner"),
  })[r];
function membersPage() {
  return page(
    ui("成员与权限", "Team access"),
    ui(
      "成员共用工作区，个人令牌仅在创建时显示。停用后所有登录会话立即失效。",
      "Members share this workspace. A new token is shown once. Revoking it ends access on all devices.",
    ),
    table(
      [
        ui("成员", "Member"),
        ui("角色", "Role"),
        ui("状态", "Status"),
        ui("部门 / 岗位","Department / position"),
        ui("直属主管","Manager"),
        "",
      ],
      [
        [
          "admin",
          ui("管理员", "Administrator"),
          tag(ui("已启用", "Active"), true),
          "—", "—",
          "",
        ],
        ...members.map((m) => [
          esc(m.name),
          roleName(m.role),
          tag(
            m.active ? ui("已启用", "Active") : ui("已停用", "Revoked"),
            m.active,
          ),
          esc([m.department,m.position].filter(Boolean).join(" / ")||"—"),
          esc(m.manager||"—"),
          m.active
            ? '<div class="flex org-actions">'+ btn(ui("组织设置","Edit profile"),"", "profile:"+m.name,"blue") + btn(ui("停用", "Revoke"), "", "revoke:" + m.name, "error")+'</div>'
            : "",
        ]),
      ],
    ) +
      `<div class="line"></div><p class="desc">${ui("编辑可查看文档与工具、编辑和试运行草稿。审批人查看指定给自己的审批链和开放审批。应用运行成员只能使用分发给自己的应用。发布、凭据及自动化由管理员维护。", "Editors read workspace documents and tools, edit drafts and test them. Reviewers see assigned and open requests. Runners use apps shared with them. Administrators publish workflows, manage credentials and configure automations.")}</p>`,
    btn(ui("添加成员", "Add member"), "plus", "newMember", "primary"),
  );
}
async function workspaceAction(a) {
  const [key, id] = a.split(":");
  switch (key) {
    case "logout":
      if (!confirmReload()) return true;
      await api("/auth/logout", "POST");
      window.removeEventListener("beforeunload", protectDraft);
      location.reload();
      break;
    case "profile":
      showDialog(ui("组织设置","Edit profile")+" · "+esc(id),profileFields(members.find(m=>m.name===id)),
        btn(ui("保存","Save"),"check","saveProfile:"+id,"primary"));break;
    case "saveProfile":
      await api("/members/"+encodeURIComponent(id)+"/profile","PUT",memberProfile());
      $("dialog").close();
      await refresh();
      await navigate(9);
      break;
    case "newMember":
      showDialog(
        ui("添加成员", "Add member"),
        field(
          ui("用户名", "Username"),
          '<input id="memberName" maxlength="48" autocomplete="off">',
          ui(
            "使用字母、数字、短横线、点或下划线。",
            "Use letters, digits, periods, hyphens and underscores.",
          ),
        ) +
          field(
            ui("角色", "Role"),
            select(
              "memberRole",
              ["runner", "editor", "reviewer"].map((r) => [r, roleName(r)]),
              "runner",
            ),
          )+profileFields(),
        btn(ui("生成令牌", "Generate token"), "check", "saveMember", "primary"),
      );
      break;
    case "saveMember": {
      const created = await api("/members", "POST", {
        name: $("memberName").value,
        role: $("memberRole").value,
        profile:memberProfile(),
      });
      showDialog(
        ui("个人访问令牌", "Personal access token"),
        field(
          ui(
            "仅显示一次，请安全交给成员。",
            "Shown only once. Share it securely with this member.",
          ),
          `<input id="memberToken" readonly value="${esc(created.token)}">`,
        ),
        btn(ui("复制令牌", "Copy token"), "copy", "copyMember", "border") +
          btn(ui("完成", "Done"), "check", "close", "primary"),
      );
      await refresh();
      await navigate(9);
      break;
    }
    case "copyMember":
      await copy($("memberToken").value);
      break;
    case "revoke":
      if (
        confirm(
          ui(
            "永久停用此账号？历史记录将保留。",
            "Permanently revoke this account? Its history will remain.",
          ),
        )
      ) {
        await api("/members/" + encodeURIComponent(id), "DELETE");
        await refresh();
        await navigate(9);
      }
      break;
    case "chats":
      await chats();
      break;
    case "newChat":
    case "single":
    case "resume": {
      if (dirty)
        throw Error(ui("请先保存当前配置", "Save your changes first."));
      if (key === "single") activeChat = null;
      else if (key === "newChat") {
        const row = await api(flowPath() + "/conversations", "POST", {
          version: entry.version,
        });
        activeChat = { ...row, messages: [] };
      } else {
        await readChat(id);
      }
      if (key !== "resume") last = null;
      $("dialog").close();
      showSide("chat");
      $("message")?.focus();
      break;
    }
    case "forgetChat":
      if (
        confirm(
          ui(
            "删除会话及其记忆？运行记录将保留。",
            "Delete this chat and its memory? Run records will remain.",
          ),
        )
      ) {
        await api(flowPath() + "/conversations/" + id, "DELETE");
        if (activeChat?.id === id) {
          activeChat = null;
          last = null;
          showSide("chat");
        }
        await chats();
      }
      break;
    default:
      return false;
  }
  return true;
}

function switcher() {
  const choices = state.flows.map((w) => {
    const current = w.id === entry.id;
    const published = w.version === w.published;
    return `<button class="row" data-do="pick:${w.id}" aria-current="${current}">
      ${I("workflow", "blue")}
      <span class="grow"><strong translate="no">${esc(w.flow.name)}</strong>
      <small>#${w.id} · v${w.version} · ${esc(fmText(flowSummary(w.flow)))}</small></span>
      ${tag(published ? ui("已发布", "Published") : ui("草稿", "Draft"), published)}
      ${I(current ? "check" : "chevron-right", current ? "blue" : "muted")}
    </button>`;
  });
  const label = ui("按名称或编号搜索工作流", "Find a workflow by name or ID");
  showDialog(
    "切换工作流",
    `<label class="search">${I("search")}
       <input type="search" id="flow-search" placeholder="${label}" aria-label="${label}">
     </label><div id="flow-choices">${choices.join("")}</div>
     <p class="empty" id="flow-empty" hidden>${ui("没有匹配的工作流。", "No matching workflows.")}</p>`,
    (state.flows.length > 1 && !entry.published
      ? btn("删除当前工作流", "", "removeFlow", "error")
      : "") +
      btn("模板", "layers", "templates", "border") +
      btn("新建工作流", "plus", "new", "primary"),
  );
  const search = $("flow-search");
  const options = all("#flow-choices button");
  search.addEventListener("input", () => {
    const query = search.value.trim().toLowerCase();
    let count = 0;
    options.forEach((button, i) => {
      const w = state.flows[i];
      button.hidden = !`#${w.id} ${w.flow.name}`.toLowerCase().includes(query);
      if (!button.hidden) count++;
    });
    $("flow-empty").hidden = count > 0;
  });
  search.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing)
      options.find((button) => !button.hidden)?.click();
  });
  if (innerWidth > 700) search.focus();
}

// Workspaces with a single owner do not need a directory.
function profileFields(member = {}) {
  const managers = state.reviewers.filter((name) => name !== member.name);
  if (member.manager && !managers.includes(member.manager)) managers.unshift(member.manager);
  return '<div class="org-fields">' + [
    ["department",ui("部门","Department"),ui("如 客户服务部","e.g. Customer service")],
    ["position",ui("岗位","Position"),ui("如 客户经理","e.g. Account manager")]
  ].map(([key,title,hint]) => field(title,
    '<input autocomplete="off" maxlength="48" id="org-' + key + '" list="options-' + key +
    '" placeholder="' + esc(hint) + '" value="' + esc(member[key] || "") + '">' +
    '<datalist id="options-' + key + '">' + [...new Set(members.map(m => m[key]).filter(Boolean))]
      .map(v => '<option value="' + esc(v) + '"></option>').join("") + '</datalist>')).join("") +
    '</div>' + field(ui("直属主管","Direct manager"),select("org-manager",[
      ["",ui("未指定","Unassigned")],
      ...managers.map(v=>[v,state.reviewers.includes(v)? v : v + ui("（已停用）"," (disabled)")])
    ],member.manager || ""),ui("流程中选择「申请人的直属主管」后，提交时自动分派。","Select the applicant’s manager in the workflow to assign reviews on submission."));
}
function memberProfile() {
  return {department:$("org-department").value.trim(),position:$("org-position").value.trim(),manager:$("org-manager").value || null};
}
function publicationSettings() {
  let content="";
  if (state.me.team) {
    const options = (key,label) => {
      const selected=entry.audience?.[key]||"";
      const names = new Set([...(state.groups||[]).map(g=>g[key]),selected].filter(Boolean));
      return field(label,select("scope-"+key, [["",ui("不限","All")], ...[...names].map(v=>[v,v])],selected));
    };
    content='<h3>'+ui("谁能使用","Who can use this app")+'</h3><div class="org-fields">'+
      options("department",ui("部门","Department"))+options("position",ui("岗位","Position"))+
      '</div><p class="desc">'+ui("同时满足两项的成员可使用，管理员始终可用。可在成员与权限中维护部门和岗位。",
        "Members must match both filters. Administrators always have access. Manage assignments in Team access.")+'</p>';
  }
  if ((entry.input_form?.input_format==="json" && flowUses(f,"approval")) || entry.handoff_only) {
    content += '<label class="follow-only"><input id="follow-only" type="checkbox" '+(entry.handoff_only?"checked":"")+'>'+
      ui("只能从上一步已完成的申请发起","Require a completed upstream request")+'</label>';
  }
  const outputs = (f.graph?.nodes || []).filter(n=>n.kind==="json" && n.next==="output").flatMap(n=>n.fields.map(x=>x.name));
  const targets=state.flows.filter(w=>w.id!==entry.id && w.published && w.receive_fields?.length);
  const last = entry.handoff;
  if (!outputs.length || !flowUses(f,"approval") || !targets.length)
    return content + (last ? '<p class="story">'+ui("原接续应用或回执字段不可用。此次发布将移除接续。","Previous handoff unavailable. Publishing will remove it.")+'</p>' : "");
  const valid=targets.some(w=>w.id===last?.target && w.published_revision===last.revision);
  const outputOptions=outputs.map(v=>[v,inputFields.label({name:v})+" · "+v]);
  content += field(ui("办完后继续办理","Next application"),
    select("follow-app", [["",ui("到这里结束","End here")], ...targets.map(w=>[w.id,w.published_name+" · v"+w.published])], valid ? last.target : ""),
    ui("将一个结果字段带入下一张表单。员工确认提交后，下一步独立审批。","Carry a result into a new form. The applicant confirms and the next review runs separately."))+
    (last && !valid ? '<p class="story">'+ui("原接续应用已变更，请重新选择。","The next app has changed. Choose again.")+'</p>' : "")+
    '<div id="follow-fields" class="org-fields" hidden>'+field(ui("本次回执","From receipt"),select("follow-output",outputOptions,last?.output))+'<div id="follow-input"></div></div>';
  return content;
}
function bindPublication() {
  const picker=$("follow-app");
  if (!picker) return;
  picker.onchange=()=>{
    const target=state.flows.find(w=>w.id===Number(picker.value));
    $("follow-fields").hidden=!target;
    if (!target) return;
    $("follow-input").innerHTML=field(ui("带入下一张表单","Into field"),select("follow-field",
      target.receive_fields.map(v=>[v,inputFields.label({name:v})+" · "+v]),entry.handoff?.input));
  };
  picker.onchange();
}
function publishOptions(){
  const target=state.flows.find(w=>w.id===Number($("follow-app")?.value));
  return {
    handoff_only:!!$("follow-only")?.checked,
    audience:state.me.team ? {department:$("scope-department").value,position:$("scope-position").value} : undefined,
    handoff:target ? {target:target.id,revision:target.published_revision,output:$("follow-output").value,input:$("follow-field").value} : null
  };
}
