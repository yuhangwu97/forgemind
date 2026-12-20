"use strict";

// Application setup edits the same saved definition as the graph and form
// editors. Nothing here invokes a connector or changes the live release.
const applicationStudio = (() => {
  const control=(title,icon,key,style="border")=>btn(title,icon,"studio:"+key,style);
  const nameOf=f=>inputFields.label(f);
  const group=w=>w.flow.graph?.nodes.find(n=>n.kind==="approval");
  const usable=w=>w.input_form?.input_format==="json" && w.input_form.input_fields?.length && group(w);
  const link=(id,label)=>`<a class="as-link" href="/app/${id}/records" target="_blank" rel="noopener">${label} ↗</a>`;
  const cols=w=>w.input_form.input_fields;
  let request="", wizard, current, rounds, required, pinnedPages, pinnedName;
  function shelf(flows) {
    const items=flows.filter(usable).reverse();
    if (!items.length) return "";
    return `<section class="as-shelf"><div class="spread"><h2>${ui("应用管理","Manage apps")} <small>${items.length}</small></h2>
      <input type="search" id="as-search" placeholder="${ui("搜索应用","Find an app")}" aria-label="${ui("搜索应用","Find an app")}"></div>
      <div class="as-catalog">${items.map(w=>`<div class="as-entry" data-app-name="${esc(w.flow.name)}">
        <span class="as-icon">${I(w.flow.workspace?.internal?"file-text":"layers")}</span>
        <div class="grow"><b>${esc(w.flow.name)}</b><small>${w.flow.workspace?.internal?ui("内部审批","Internal"):ui("业务流程","Workflow")} · ${cols(w).length} ${ui("个字段","fields")} · ${group(w).stages?.length||1} ${ui("级审批","review stages")}</small></div>
        <span>${tag(!w.published?ui("未发布","Draft"):w.published===w.version?ui("已发布","Live")+" v"+w.published:ui("有新草稿","New draft"),w.published===w.version)}</span>
        ${w.has_live_records ? link(w.id,w.has_pages?ui("应用首页","Home"):ui("台账","Records")):""}
        ${control(ui("设计应用","Design app"),"","open:"+w.id,"blue")}</div>`).join("")}</div><small id="as-empty" hidden>${ui("没有符合条件的应用","No matching apps")}</small></section>`;
  }
  function bindShelf() {
    if (!$("as-search")) return;
    $("as-search").oninput=e=>{
      const search=e.target.value.trim().toLowerCase();
      const rows=[...document.querySelectorAll("[data-app-name]")];
      for (const row of rows) row.hidden=!row.dataset.appName.toLowerCase().includes(search);
      $("as-empty").hidden=rows.some(r=>!r.hidden);
    };
  }
  const example=()=>ui("办公用品领用，要有领用日期、物品数量和单价，附凭证，主管和行政审批","Office supplies request, date, priced items, evidence and manager approval");
  async function fromBrief(mode) {
    blank();
    $("as-mode").value=mode;
    $("as-mode").dispatchEvent(new Event("change"));
    return action("studio:plan");
  }
  function planningButtons() {
    return control(ui("从空白开始","Start blank"),"file-text","blank")+
      control(ui("生成方案","Plan app"),"spark","plan","primary");
  }
  function revise() {
    if (rounds.length) $("as-brief").value=[request,...rounds.map(r=>r.turn.answer)].join("\n");
    resetRounds();
    wizard=null;
    $("as-proposal").replaceChildren();
    $("as-request").hidden=false;
    $("dialog").querySelector(".panelfoot").innerHTML=planningButtons();
    $("as-brief").focus();
  }
  function blank() {
    if (dirty) throw Error(ui("请先保存当前编辑。","Save your changes first."));
    resetRounds();
    request=$("sc-brief")?.value.trim()||"";
    wizard=null;
    showDialog(ui("新建内部应用","New internal app"),`<div id="as-start" translate="no"><div id="as-request">
      <h3>${ui("同事需要申请什么？","What will your team request?")}</h3>
      <p>${ui("生成一份可编辑的申请表、审批流程和业务台账。全程在工作区内办理。","Design a form, approval and records without external writes.")}</p>
      <textarea id="as-brief" maxlength="1000" rows="3" aria-label="${ui("办理需求","Requirement")}" placeholder="${esc(example())}">${esc(request)}</textarea>
      <div class="spread">${control(ui("填入物资领用示例","Try a supplies request"),"","example","blue")}
      ${select("as-mode",[["local",ui("本地建议","Local")],["ai",ui("AI 顾问","AI advisor")]],"local")}</div>
      <small id="as-policy"></small></div>
      <div id="as-proposal"></div></div>`,planningButtons());
    const policy=()=>{
      $("as-policy").textContent=$("as-mode").value==="ai" ?
        ui("需求原文将发送给当前模型，请勿输入凭证或个人资料。","Your description goes to the configured model. Omit sensitive data.")+" "+state.provider.model:
        ui("本地按关键词识别常见表单。如需接入企业系统，请从工作台的跨系统场景开始。","Local suggestions use keywords. Start from a connected scenario for external writes.");
    };
    $("as-mode").onchange=policy;
    policy();
    $("as-brief").focus();
  }
  const types=()=>({text:ui("单行文字","Text"),textarea:ui("多行文字","Paragraph"),date:ui("日期","Date"),items:ui("数量明细","Line items"),priced:ui("计价明细","Priced items"),attachment:ui("档案引用","Reference")});
  const pageTitle=k=>k?pageBuilder.suggested([k])[0].title:ui("未选择","None selected");
  function compare(before,after) {
    const lines=[];
    const diff=(title,a,b)=>{
      const added=b.filter(item=>!a.includes(item));
      const gone=a.filter(item=>!b.includes(item));
      if (added.length||gone.length)
        lines.push(title+" · "+[...added.map(v=>"+ "+v),...gone.map(v=>"− "+v)].join("、"));
    };
    const fields=p=>p.fields.map(f=>f.label+" ("+types()[f.control]+(f.required?" *":"")+")");
    diff(ui("字段","Fields"),fields(before),fields(after));
    diff(ui("页面","Pages"),before.pages.map(pageTitle),after.pages.map(pageTitle));
    if(before.stages.join(" → ")!==after.stages.join(" → "))
      lines.push(ui("审批顺序","Approval")+" · "+after.stages.join(" → "));
    if(before.name!==after.name) lines.push(ui("应用名称","App")+" · "+after.name);
    if(before.pages[0]!==after.pages[0]) lines.push(ui("首页","Home")+" · "+pageTitle(after.pages[0]));
    return lines.length?lines:[ui("当前方案没有明显变化。可直接改选页面或在草稿中调整。","No change detected. Adjust the pages below or edit the draft.")];
  }
  function conversation(plan) {
    const last=rounds.at(-1);
    const ai=$("as-mode").value==="ai";
    return `<section class="as-chat">
      ${last?`<div class="spread"><b>${ui("本轮变化","Changes")}</b>${control(ui("撤回这轮","Undo last change"),"","undo")}</div>
        <div role="status">${last.diff.map(line=>`<p>${esc(line)}</p>`).join("")}</div>`:""}
      <details><summary>${ui("查看需求和补充","Brief and replies")} · ${rounds.length}/4</summary>
        <p>${esc(request)}</p>${rounds.map(({turn})=>`<p>${esc(turn.question)}<br><b>${esc(turn.answer)}</b></p>`).join("")}</details>
      ${rounds.length<4?`<label class="field"><span>${esc(plan.question)}</span>
        <input id="as-answer" maxlength="300" autocomplete="off" placeholder="${ui("例：加财务复核，增加我的申请页","Add a finance review and My requests")}"></label>
        <div class="spread"><small>${ai?ui("原需求和问答将发送给当前模型，请勿输入敏感信息。","Your brief and replies go to the model. Omit sensitive data."):ui("本地按关键词追加建议，请写明字段、审批岗位或页面名。","Local mode uses Chinese keywords, including field and page names.")}</small>
        ${control(ui("更新方案","Revise plan"),"","follow","blue")}</div>`:`<p>${ui("已完成四轮补充。可调整下方方案并创建草稿。","Review the plan below after four rounds.")}</p>`}
    </section>`;
  }
  async function refine() {
    const root=$("as-start"), reply=$("as-answer");
    if(!reply || root.inert) return;
    const answer=reply.value.trim();
    if (!answer) {reply.focus();throw Error(ui("请先写下希望调整的内容。","Describe the change first."));}
    const turn={question:wizard.question,answer};
    const before=structuredClone(wizard);
    before.name=$("as-name").value.trim()||before.name;
    before.pages=selectedPages();
    const ai=$("as-mode").value==="ai";
    const footer=$("dialog").querySelector(".panelfoot");
    root.inert=footer.inert=true;
    try {
      const {suggestion:next}=await api("/applications/plan","POST",{
        requirement:request,clarifications:[...rounds.map(r=>r.turn),turn],expected_provider:ai?state.provider:undefined
      });
      if (!root.isConnected || !$("dialog").open) return;
      if(before.name!==wizard.name || pinnedName) next.name=before.name;
      for(const f of next.fields) if(required.has(f.label)) f.required=required.get(f.label);
      next.pages=next.pages.filter(k=>pinnedPages.get(k)!==false);
      for (const [k,on] of pinnedPages) if(on&&!next.pages.includes(k)) next.pages.push(k);
      pinnedName=pinnedName||before.name!==wizard.name;
      rounds.push({turn,before,diff:compare(before,next),required:new Map(required),pages:new Map(pinnedPages),pinnedName});
      root.inert=false;
      proposal(next,advisorLabel());
    } finally {root.inert=footer.inert=false;}
  }
  const selectedPages=()=>[...$("as-proposal").querySelectorAll("[data-kind]:checked")].map(box=>box.dataset.kind);
  const advisorLabel=()=>$("as-mode").value==="ai"?ui("AI 顾问","AI advisor"):ui("本地建议","Local suggestions");
  function resetRounds() {
    rounds=[];required=new Map();pinnedPages=new Map();pinnedName=false;
  }
  function proposal(plan, source) {
    wizard=plan;
    const kinds=["overview","board","list","attention","mine"];
    const recommended=plan.pages||kinds.slice(0,3);
    const pageChoices=[...recommended,...kinds.filter(k=>!recommended.includes(k))];
    $("as-request").hidden=true;
    $("dialog").querySelector(".panelfoot").innerHTML=control(ui("修改需求","Edit brief"),"","revise")+
      control(ui("创建草稿并设计","Create draft"),"plus","create","primary");
    $("as-proposal").innerHTML=`<div class="as-rule"><b>${source} · ${ui("确认后只保存草稿","Draft only")}</b>
      ${field(ui("应用名称","App name"),`<input id="as-name" maxlength="64" value="${esc(plan.name)}">`)}
      ${request && plan.pages ? conversation(plan) : `<p>${esc(plan.question)}</p>`}
      <div class="as-required"><b>${ui("申请字段","Form fields")}</b><b>${ui("必填","Required")}</b></div>
      ${plan.fields.map((f,i)=>`<label class="as-required"><span>${esc(f.label)} <small>· ${types()[f.control]}</small></span><input data-required="${i}" type="checkbox" ${f.required?"checked":""}></label>`).join("")}
      <p>${esc(plan.stages.join(" → "))}</p>
      <b>${ui("建议页面 · 首个勾选项为首页","Suggested pages · first selected opens first")}</b>
      <div class="as-page-options">${pageChoices.map(k=>`<label><input type="checkbox" data-kind="${k}" ${recommended.includes(k)?"checked":""}>${pageBuilder.suggested([k])[0].title}</label>`).join("")}</div>
      <p>${ui("草稿中可指定审批人。台账默认仅本人和管理员可查。需要外部写入时，请从跨系统场景或「对话创建」开始。","Assign reviewers in the draft. Records start private. Use a connected scenario or Design in chat for external writes.")}</p>
    </div>`;
    for (const box of $("as-proposal").querySelectorAll("[data-required]"))
      box.onchange=()=>{
        const f=plan.fields[Number(box.dataset.required)];
        f.required=box.checked;
        required.set(f.label,box.checked);
      };
    for (const box of $("as-proposal").querySelectorAll("[data-kind]"))
      box.onchange=()=>pinnedPages.set(box.dataset.kind,box.checked);
    if (rounds.length) $("as-answer")?.focus();
    else { $("as-name").focus(); $("as-name").select(); }
    $("as-start").parentElement.scrollTop=0;
  }
  async function create() {
    if (!wizard || !$("as-name")) return;
    if (!canReplaceInput("")) return;
    const name=$("as-name").value.trim();
    if (!name) throw Error(ui("请填写应用名称","Name your app"));
    const fields=wizard.fields.map((v,i)=>({label:v.label,name:"extra_"+(i+1),required:v.required,extra:true,
      control:v.control==="priced"?"items":v.control, ...(v.control==="priced"?{priced:true}:{}),width:"full"}));
    const graph={start:"review",nodes:[
      {id:"review",kind:"approval",prompt:ui("请核对申请内容后作出决定。","Review this submission."),stages:wizard.stages.map(label=>({label})),next:"receipt"},
      {id:"receipt",kind:"template",text:ui("申请已通过内部审批，请与经办人确认实际办理结果。","Approved. Confirm fulfillment with the responsible team."),next:"output"}]};
    const kinds=selectedPages();
    if(!kinds.length)throw Error(ui("请至少选择一个页面。","Choose at least one page."));
    const flow={name,graph,form:{fields},workspace:{internal:true,pages:pageBuilder.suggested(kinds),columns:fields.filter(f=>f.control!=="attachment").slice(0,4).map(f=>f.name)},
      steps:[],top_k:3,prompt:"",temperature:0.1};
    const root=$("as-start");
    root.inert=true;
    try {
      const saved=await api("/flows","POST",{flow});
      wizard=null;
      const start=$("sc-brief");
      if (start && start.value.trim()===request) {
        start.value="";
        start.dispatchEvent(new Event("input"));
      }
      setTestInput("");
      await updated(saved.id);
    } finally {root.inert=false;}
  }
  async function updated(id) {
    await refresh(id);
    await navigate(tab);
    await open(id);
  }
  function back(w) {return control(ui("返回应用","Back"),"","open:"+w.id);}
  async function open(id) {
    if (dirty) throw Error(ui("请先保存当前编辑。","Save your changes first."));
    const w=(await api("/state")).flows.find(x=>x.id===id);
    if (!w || !usable(w)) throw Error(ui("请刷新并检查应用表单。","Refresh and check your form."));
    current=w;
    const layout=w.flow.workspace;
    const stages=group(w).stages||[];
    const actions=w.flow.delivery||[];
    const step=(number,title,desc,key)=>`<button data-do="studio:${key}" class="as-step"><span>${number}</span><div><b>${title}</b><small>${esc(desc)}</small></div>${I("chevron-right")}</button>`;
    const title=ui("应用设计","App designer");
    showDialog(title,`<div id="as-app" translate="no">
      <div class="spread"><h3>${esc(w.flow.name)}</h3>${tag((w.published?ui("线上 v","Live v")+w.published+" · ":"")+ui("草稿 v","Draft v")+w.version,!!w.published)}</div>
      <p>${layout?.internal?ui("内部申请只记录审核结果。保存新草稿后，重新发布才会影响同事。","Internal approvals only. Publish to update the live app."):ui("试运行可能写入业务系统。请先用演练数据核实规则和操作顺序。","Trial runs can write records. Verify with sandbox data first.")}</p>
      <div class="as-path">
        ${step(1,ui("设计表单","Design form"),cols(w).map(nameOf).join(" · "),"form")}
        ${step(2,ui("配置审批","Configure review"),stages.map(s=>s.label).join(" → ")||ui("任一审批员","Any reviewer"),"stages")}
        ${step(3,ui("设计台账与详情","Records and detail"),layout?(layout.shared?.length?ui("同部门共享 ","Department shares ")+layout.shared.length+ui(" 个字段"," fields"):ui("本人和管理员可查","Owner and admin")):ui("选择列表字段、详情顺序和可见范围","Set up list, detail and access"),"layout")}
        ${step(4,ui("设计应用页面","Design pages"),layout?.pages?.map(p=>p.title).join(" · ")||ui("设置首页、办理看板、列表和统计","Home, board, lists and charts"),"pages")}
        ${!layout?.internal && scenarioStudio.origin(id)?step(5,ui("审批后执行","After approval"),actions.length?actions.length+ui(" 项操作"," actions"):ui("连接目标系统，设置并行和等待条件","Choose targets, parallel steps and hand-offs"),"delivery"):""}
      </div>
      <div class="as-tools">${control(ui("版本对比与恢复","Versions"),"rotate-ccw","versions","blue")}
      ${w.has_live_records?link(w.id,w.has_pages?ui("应用首页","Home"):ui("查看已发布台账","View published records")):""}
      ${w.published?`<a class="as-link" href="/app/${id}" target="_blank" rel="noopener">${w.has_pages?ui("申请表","Request form"):ui("打开应用","Open app")} ↗</a>`:""}</div>
      ${timeline(w)}</div>`,control(ui("试运行","Run trial"),"play","try")+
      control(state.me.role==="admin"?ui("发布设置","Publish settings"):ui("申请发布","Request release"),"upload","publish","primary"));
  }
  function timeline(w) {
    const rows=w.release.publications||[];
    if (!rows.length) return "";
    return `<details class="as-audit"><summary>${ui("发布记录","Publication history")} · ${rows.length}</summary>${rows.map(r=>{
      const a=JSON.parse(r.audience),shared=JSON.parse(r.shared).length;
      return `<p>${esc(r.actor)} · ${r.enabled?ui("发布","Published"):ui("撤回","Withdrawn")} v${r.version} · ${esc([a.department,a.position].filter(Boolean).join(" / ")||ui("全部成员","All members"))} · ${shared?ui("部门共享 "+shared+" 项",shared+" fields shared"):ui("未共享","Private")} · ${date(r.created)}</p>`;
    }).join("")}</details>`;
  }
  function editLayout(w) {
    const fields=cols(w), labels=new Map(fields.map(f=>[f.name,nameOf(f)]));
    const layout=structuredClone(w.flow.workspace || {internal:false,shared:[],oldest_first:false});
    if (!layout.columns?.length) layout.columns=fields.slice(0,4).map(f=>f.name);
    if (!layout.details?.length) layout.details=fields.map(f=>f.name);
    let mode="columns";
    const titles={columns:ui("列表字段","List columns"),details:ui("详情字段","Detail fields"),shared:ui("同部门共享","Sharing")};
    const samples=new Map(fields.map(f=>[f.name,({items:f.display?.priced?"2 × ¥18.00":"2 "+ui("件","items"),
      date:"2027-03-15",attachment:"DOC-101",select:f.display?.options?.[0]})[f.display?.control]||ui("示例","Sample")+" · "+nameOf(f)]));
    showDialog(ui("设计台账与详情","Design records"),`<div id="as-layout" translate="no"><div class="spread"><b>${esc(w.flow.name)} · v${w.version}</b>
      ${select("as-sort",[["new",ui("最新提交在前","Newest first")],["old",ui("最早提交在前","Oldest first")]],layout.oldest_first?"old":"new")}</div>
      <div class="as-split"><div><div class="as-tabs">${Object.entries(titles).map(([k,v])=>`<button data-tab="${k}">${v}</button>`).join("")}</div>
        <div id="as-hint"></div><div id="as-options"></div></div>
        <div class="as-preview"><div class="spread"><b>${ui("效果预览","Preview")}</b><small>${ui("示例数据","Sample data")}</small></div><div id="as-demo"></div></div></div>
      <p class="error" role="alert" id="as-error"></p></div>`,back(w)+control(ui("保存为新草稿","Save draft"),"save","save-layout","primary"));
    function draw() {
      const selected=layout[mode];
      const keys=[...selected,...fields.map(f=>f.name).filter(k=>!selected.includes(k))];
      const sharing=mode==="shared";
      $("as-hint").textContent=sharing?
        ui("仅选中的字段可供同部门成员查看。未选择时只允许本人和管理员查看。明细与凭证不可共享。","Select fields for others in the same department. Items and evidence stay private."):
        ui("勾选字段，拖动或使用箭头调整顺序。","Select fields, drag or use arrows to reorder.")+(mode==="columns"?ui("最多 8 列。","Up to 8 columns."):"");
      document.querySelectorAll("#as-layout [data-tab]").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.tab===mode)));
      $("as-options").innerHTML=keys.map((key,i)=>{
        const f=fields.find(f=>f.name===key),on=selected.includes(key);
        const unavailable=sharing && (["items","attachment"].includes(f.display?.control)||!layout.columns.includes(key)&&!layout.details.includes(key));
        return `<div class="as-option" data-index="${i}" draggable="${on&&!sharing}">
          <label><input type="checkbox" ${on?"checked":""} ${unavailable?"disabled":""}>${esc(labels.get(key))}</label>
          ${on&&!sharing?`<button data-move="-1" ${i?"":"disabled"} aria-label="${ui("上移","Move up")}">↑</button><button data-move="1" ${i+1<selected.length?"":"disabled"} aria-label="${ui("下移","Move down")}">↓</button>`:""}</div>`;
      }).join("");
      const tableCols=sharing?layout.shared:layout.columns;
      const detail=sharing?layout.shared:layout.details;
      $("as-demo").innerHTML=`<div class="as-table"><table><thead><tr><th>${ui("状态","Status")}</th>${tableCols.map(k=>"<th>"+esc(labels.get(k))+"</th>").join("")}</tr></thead>
        <tbody><tr><td>${tag(ui("审批中","In review"),true)}</td>${tableCols.map(k=>"<td>"+esc(samples.get(k))+"</td>").join("")}</tr></tbody></table></div>
        <b>${sharing?ui("同部门同事可见","Visible to department"):ui("申请详情","Request detail")}</b>
        <dl>${detail.map(k=>`<dt>${esc(labels.get(k))}</dt><dd>${esc(samples.get(k))}</dd>`).join("")}</dl>
        ${sharing&&!detail.length?ui("未开放共享，其他同事看不到这些记录。","Private. Colleagues cannot access these records."):""}`;
      const change=(i,to)=>{
        if (to<0 || to>=selected.length || i>=selected.length || sharing) return;
        selected.splice(to,0,selected.splice(i,1)[0]); draw();
      };
      let moving;
      $("as-options").querySelectorAll(".as-option").forEach((row,i)=>{
        row.querySelector("input").onchange=e=>{
          const target=keys[i],cap=mode==="columns"?8:40;
          $("as-error").textContent="";
          if(e.target.checked && selected.length>=cap) {
            e.target.checked=false;$("as-error").textContent=ui("已达到数量限制","Selection limit reached");return;
          }
          if(e.target.checked) selected.push(target);
          else selected.splice(selected.indexOf(target),1);
          if(!layout.columns.includes(target) && !layout.details.includes(target))
            layout.shared=layout.shared.filter(k=>k!==target);
          draw();
        };
        row.querySelectorAll("[data-move]").forEach(b=>b.onclick=()=>change(i,i+Number(b.dataset.move)));
        row.ondragstart=e=>{moving=i;e.dataTransfer.setData("text/plain",String(i));};
        row.ondragover=e=>{if(moving!=null)e.preventDefault();};
        row.ondrop=e=>{e.preventDefault();if(moving!=null)change(moving,i);};
        row.ondragend=()=>{moving=undefined;};
      });
    }
    const tabs=document.querySelectorAll("#as-layout [data-tab]");
    tabs.forEach(b=>b.onclick=()=>{mode=b.dataset.tab;draw();});
    $("as-sort").onchange=e=>{layout.oldest_first=e.target.value==="old";};
    $("as-layout").draft=layout;
    draw();
  }
  function preflight(w) {
    const view=w.flow.workspace;
    if (!view) return "";
    const names=new Map(cols(w).map(f=>[f.name,nameOf(f)]));
    const list=keys=>keys.map(k=>esc(names.get(k)||k)).join(" / ");
    return `<section class="as-check"><b>${ui("业务台账","Records")}</b>
              ${view.pages?.length?`<p><b>${ui("应用导航","Pages")}</b> · ${ui("按顺序显示，首个可用页为首页","First available page opens by default")}</p><div style="white-space:pre-line">${esc(pageBuilder.summary(view.pages))}</div>`:""}
      <p>${ui("列表","Columns")} · ${list(view.columns)||ui("默认前四项","First four")}</p>
      ${view.shared.length?`<p class="release-warning">${ui("同部门成员可见申请状态及以下字段","Department peers see status and these fields")} · ${list(view.shared)}</p>
        ${state.me.role==="admin"?`<label><input type="checkbox" id="as-share-ok"> ${ui("确认只共享以上字段","Approve this sharing scope")}</label>`:""}`:
      ui("仅本人和管理员可查台账。","Only the applicant and admin can read records.")}</section>`;
  }
  async function save(w,flow) {
    await api("/flows/"+w.id,"PUT",{version:w.version,flow});
    await updated(w.id);
    notify(ui("新草稿已保存，发布后同事才能看到。","Saved a new draft. Publish when ready."));
  }
  async function action(command) {
    const [,key,value]=command.split(":");
    if (key==="new") return blank();
    if (key==="revise") return revise();
    if (key==="follow") return refine();
    if (key==="undo" && rounds.length) {
      const last=rounds.pop();
      required=last.required;pinnedPages=last.pages;pinnedName=last.pinnedName;
      proposal(last.before,advisorLabel());
      $("as-answer").value=last.turn.answer;
      return;
    }
    if (key==="example") { $("as-brief").value=example();$("as-brief").dispatchEvent(new Event("input"));$("as-brief").focus();return; }
    if (key==="blank") return proposal({name:"",fields:[{label:ui("申请事项","Subject"),control:"text",required:true}],stages:[ui("主管审批","Manager approval")],question:ui("保存草稿后可增加或修改字段。","Edit your fields after saving.")},ui("空白应用","Blank app"));
    if (key==="plan") {
      const root=$("as-start");
      const ai=$("as-mode").value==="ai";
      request=$("as-brief").value.trim();
      if (!request) {$("as-brief").focus();throw Error(ui("请填写办理需求，或从空白开始。","Enter a brief or start blank."));}
      if (root.inert) return;
      const footer=$("dialog").querySelector(".panelfoot");
      root.inert=footer.inert=true;
      try {
        const result=await api("/applications/plan","POST",{requirement:request,expected_provider:ai?state.provider:undefined});
        if (root.isConnected && $("dialog").open) {
          root.inert=false;
          proposal(result.suggestion,advisorLabel());
        }
      } finally {root.inert=footer.inert=false;}
      return;
    }
    if (key==="create") return create();
    if (key==="open") return open(Number(value));
    const w=current;
    if (!w) return;
    if (key==="layout") return editLayout(w);
    if (key==="pages") return pageBuilder.open(w,layout=>save(w,{...w.flow,workspace:layout}),()=>open(w.id));
    if (key==="form") return formBuilder.open(w.id,scenarioStudio.origin(w.id),open);
    if (key==="delivery") return deliveryDesk.action("delivery:plan:"+w.id,()=>open(w.id));
    if (key==="stages") {
      showDialog(ui("设置审批流程","Configure approval"),`<div id="as-stages" translate="no">
        ${field(ui("应用名称","Application name"),`<input id="as-title" maxlength="64" value="${esc(w.flow.name)}">`)}
        <div id="sc-stages"></div>
        ${w.flow.workspace?.internal?field(ui("审批通过后给申请人的说明","Approval receipt"),`<textarea maxlength="500" rows="3" id="as-receipt">${esc(w.flow.graph.nodes.find(n=>n.kind==="template").text)}</textarea>`):""}</div>`,
        back(w)+control(ui("保存草稿","Save draft"),"save","save-stages","primary"));
      return scenarioStudio.editStages(group(w).stages);
    }
    if (key==="save-stages") {
      const flow=structuredClone(w.flow),stages=scenarioStudio.readStages();
      const problem=scenarioStudio.stageIssue(stages);
      if (problem) throw Error(problem);
      flow.name=$("as-title").value.trim();
      group({flow}).stages=stages;
      if ($("as-receipt")) flow.graph.nodes.find(n=>n.kind==="template").text=$("as-receipt").value.trim();
      return save(w,flow);
    }
    if (key==="save-layout") {
      const layout=$("as-layout").draft;
      if (!layout.columns.length||!layout.details.length) throw Error(ui("列表和详情各至少选择一个字段。","Choose at least one column and one detail field."));
      return save(w,{...w.flow,workspace:layout});
    }
    if (!canReplaceInput("")) return;
    await refresh(w.id);
    if (entry.id!==w.id || w.version!==entry.version) throw Error(ui("应用已更新，请重新打开。","The app changed. Reload and retry."));
    if (key==="publish") return state.me.role==="admin"?publication():releaseDesk.action("release-submit");
    if (key==="versions") return workflowVersions.action("versions");
    if (key==="try") {
      $("dialog").close();
      setTestInput("");activeChat=null;mode="graph";await navigate(1);return runForm.open();
    }
  }
  return {shelf,bindShelf,action,preflight,fromBrief};
})();
