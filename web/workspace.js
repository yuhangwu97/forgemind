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
    '<div class="flex org-toolbar">' +
      btn(ui("变更记录","Change log"), "", "orgLog", "blue") +
      btn(ui("批量调整","Bulk edit"), "", "orgBatch", "border") +
      btn(ui("添加成员", "Add member"), "plus", "newMember", "primary") + '</div>',
  );
}
// Keep every cell on a single line. Prefix spreadsheet formulas, literal
// apostrophes and quoted fields so exported names are interpreted as text.
function downloadTable(filename, rows) {
  const cell = value => {
    if (typeof value === "number") return String(value);
    const s = String(value ?? "").replace(/[\u0000-\u001f\u007f]/g," ");
    return /^\s*[='+"\-@＝＋－＠]/u.test(s) ? "'" + s : s;
  };
  const tsv = rows.map(row => row.map(cell).join("\t")).join("\r\n");
  const url = URL.createObjectURL(new Blob(["\ufeff",tsv],{type:"text/tab-separated-values;charset=utf-8"}));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename + ".tsv";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
const orgHeader = () => ui("成员\t部门\t岗位\t直属主管","Member\tDepartment\tPosition\tManager");
const orgSummary = p => p ? [p.department,p.position,p.manager].map(v => esc(v || "—")).join(" / ") : "—";
function editRoster() {
  showDialog(ui("批量调整组织","Bulk edit team"),
    '<div class="org-batch"><p class="desc">'+ui(
      "下载在职名单，在表格中修改部门、岗位和主管，再粘贴四列或导入制表符文本。只更新已有账号，未列出的成员保持不变。",
      "Edit the active member list in a spreadsheet. Paste four columns or import tab-separated text. Only listed existing accounts are updated."
    )+'</p>'+btn(ui("下载在职名单","Download active members"),"download","orgExport","border")+
    field(ui("导入 UTF-8 表格","Import UTF-8 table"),'<input id="org-file" type="file" accept=".tsv,.txt">')+
    field(ui("成员 · 部门 · 岗位 · 直属主管","Member · Department · Position · Manager"),
      '<textarea id="org-data" rows="6" spellcheck="false" placeholder="'+esc(orgHeader())+'"></textarea>',
      ui("每次最多 200 人。空白格会清空对应资料。主管填写审批账号，调岗可能改变应用权限。",
         "Up to 200 rows. Blank cells clear fields. Use reviewer accounts for managers. Changes may affect app access."))+
    '<div id="org-preview" aria-live="polite"></div></div>',
    btn(ui("预览调整","Preview changes"),"","orgPreview","border")+
    '<button id="org-apply" class="primary" data-do="orgApply" disabled>'+ui("确认调整","Apply")+'</button>');
  const source=$("org-data"), file=$("org-file"), apply=$("org-apply");
  const clearPreview = () => {
    q("#dialog .dialogError")?.remove();
    $("org-preview").replaceChildren();
    delete apply.dataset.proof;
    apply.disabled=true;
  };
  source.oninput = () => { file.value=""; clearPreview(); };
  file.onchange = async () => {
    const doc=file.files[0];
    if (!doc) return;
    clearPreview();
    source.value="";
    try {
      if (doc.size>262144) throw Error(ui("请拆分为 256 KiB 以内的表格。","Select a table up to 256 KiB."));
      const value = new TextDecoder("utf-8",{fatal:true}).decode(await doc.arrayBuffer());
      if (source.isConnected && doc===file.files[0]) source.value=value;
    } catch (error) {
      if (source.isConnected && doc===file.files[0]) {
        file.value="";
        failure(error instanceof TypeError?Error(ui("请另存为 UTF-8 制表符文本，或直接粘贴四列。","Use UTF-8 tab-separated text or paste four columns.")):error);
      }
    }
  };
}
function rosterRows(source) {
  const lines=source.replace(/^\ufeff/,"").split(/\r\n?|\n/).filter(line=>line.trim());
  if (["成员\t部门\t岗位\t直属主管","Member\tDepartment\tPosition\tManager"].includes(lines[0])) lines.shift();
  if (!lines.length || lines.length>200) throw Error(ui("请提供 1 至 200 行成员资料","Provide 1–200 rows."));
  return lines.map((line,i)=>{
    const cells=line.split("\t").map(cell=>cell.replace(/^'(?=[='+"\-@＝＋－＠])/u,""));
    if (cells.length!==4) throw Error(ui("第 "+(i+1)+" 行应为四列，请从表格中复制完整四列。","Row "+(i+1)+" needs four columns copied from a spreadsheet."));
    const [name,department,position,manager]=cells;
    return {name,department,position,manager};
  });
}
async function previewRoster() {
  const source=$("org-data"), raw=source.value, apply=$("org-apply");
  const rows=rosterRows(raw);
  apply.disabled=true;
  const result=await api("/directory/profiles","POST",{rows});
  if (!source.isConnected || source.value!==raw) return;
  q("#dialog .dialogError")?.remove();
  const host=$("org-preview");
  const changes=result.changes.map(c=>'<li><b>'+esc(c.name)+'</b>'+
    '<p>'+orgSummary(c.before)+' → '+orgSummary(c.after)+'</p>'+
    (c.gained.length?'<p class="blue">'+ui("新增使用权限　","Gains access to ")+esc(c.gained.join(" · "))+'</p>':"")+
    (c.lost.length?'<p class="error">'+ui("失去使用权限　","Loses access to ")+esc(c.lost.join(" · "))+'</p>':"")+'</li>');
  host.innerHTML='<b>'+ui("共 "+rows.length+" 人，调整 "+changes.length+" 人",rows.length+" rows, "+changes.length+" changes")+'</b>'+
    '<ul>'+result.errors.map(e=>'<li class="error">'+ui("第 "+e.row+" 行 ","Row "+e.row+" ")+esc(e.name)+" · "+esc(e.reason)+'</li>').join("")+
    changes.join("")+'</ul>';
  apply.disabled=!result.confirmation;
  if (result.confirmation) apply.dataset.proof=result.confirmation;
  host.scrollIntoView({block:"start"});
}
async function showOrgLog() {
  const rows=await api("/directory/audit");
  const actions={edit:ui("调整","Edit"),set:ui("登记","Set"),revoke:ui("停用","Revoke")};
  showDialog(ui("组织变更记录","Team change log"),
    '<div class="org-batch"><p class="desc">'+ui("管理员最近 100 条变更。资料依次为部门、岗位、主管。","Latest 100 admin changes. Department, position, manager.")+'</p>'+
    (rows.length?'<ul>'+rows.map(r=>'<li><b>'+esc(r.name)+' · '+actions[r.action]+'</b>　<small>'+date(r.created)+'</small>'+
      (r.after?'<p>'+orgSummary(r.before)+' → '+orgSummary(r.after)+'</p>':"")+'</li>').join("")+'</ul>':
      ui("暂无变更","No changes yet"))+'</div>',
    rows.length?'<button class="border" id="org-download">'+ui("导出当前记录","Export changes")+'</button>':"");
  if (rows.length) $("org-download").onclick=()=>{
    const columns=p=>[p?.department,p?.position,p?.manager];
    const headers=ui("变更时间,成员,操作,原部门,原岗位,原主管,新部门,新岗位,新主管",
      "Changed,Username,Action,Old department,Old position,Old manager,Department,Position,Manager").split(",");
    downloadTable("forgemind-team-changes",[headers,...rows.map(r=>[
      new Date(r.created*1000).toISOString(),r.name,actions[r.action],...columns(r.before),...columns(r.after)
    ])]);
  };
}
async function reviewRevocation(name) {
  const {reports,apps,pending}=await api("/directory/impact/"+encodeURIComponent(name));
  const group=(title,list)=>'<li><b>'+title+" · "+list.length+'</b><p>'+esc(list.join(" · ")||"—")+'</p></li>';
  showDialog(ui("停用前检查","Review before revoking")+" · "+esc(name),
    '<div class="org-batch"><ul>'+group(ui("直属下属","Direct reports"),reports)+
    group(ui("指定该成员审批的应用","Apps assigning this reviewer"),apps)+
    group(ui("关联在途申请","Linked open requests"),pending.map(v=>"#"+v))+'</ul>'+
    '<p class="desc">'+ui("请先交接主管、调整应用或办结申请。在途主管不会自动更换。检查未覆盖开放审批人数是否充足及外部系统岗位。",
      "Reassign reports, update apps and settle pending requests first. Existing managers are fixed on submission. Check unassigned seats and external roles separately.")+'</p>'+
    '<p class="error">'+ui("停用永久生效，所有会话立即失效。历史记录保留。","Permanent revocation ends all sessions. History is retained.")+'</p></div>',
    btn(ui("返回","Back"),"","close","border")+btn(ui("确认永久停用","Revoke permanently"),"","confirmRevoke:"+name,"error"));
}
async function workspaceAction(a) {
  const [key, id] = a.split(":");
  switch (key) {
    case "orgBatch": editRoster(); break;
    case "orgExport": {
      const roster=await api("/members");
      if ($("org-data")) downloadTable("forgemind-team",[orgHeader().split("\t"),...roster.filter(m=>m.active).map(m=>[m.name,m.department,m.position,m.manager])]);
      break;
    }
    case "orgPreview": await previewRoster(); break;
    case "orgLog": await showOrgLog(); break;
    case "orgApply": {
      const apply=$("org-apply");
      if (apply.disabled || !apply.dataset.proof) break;
      apply.disabled=true;
      const result=await api("/directory/profiles","PUT",{rows:rosterRows($("org-data").value),confirmation:apply.dataset.proof});
      $("dialog").close();
      await refresh();
      await navigate(9);
      notify(ui("已调整 "+result.updated+" 名成员",result.updated+" members updated"));
      break;
    }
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
      await reviewRevocation(id);
      break;
    case "confirmRevoke":
      await api("/members/" + encodeURIComponent(id), "DELETE");
      $("dialog").close();
      await refresh();
      await navigate(9);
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
