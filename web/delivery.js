"use strict";

// An ordered list in the versioned draft. No connector is called from here.
// All permitted mappings and destinations are recomputed by the backend.
const deliveryDesk = (() => {
  const recipes = {
    dispatch: ["核对工单与上门时间，安排服务人员。","Confirm the appointment and assign service staff."],
    callback: ["服务处理后联系客户，登记满意度和后续问题。","Follow up after service and record feedback."],
    posting: ["核对票面、成本中心与审批回执，准备入账。","Check the invoice, cost center and receipt before posting."],
    archive: ["收齐发票与审批依据，登记归档位置。","Collect the invoice and approval evidence for filing."],
    account: ["按岗位核对所需系统，准备新员工账号。","Check role requirements and prepare an account."],
    equipment: ["按岗位准备设备，交接时登记资产编号。","Prepare equipment and record the asset ID."],
    training: ["安排入职培训，确认导师和参加时间。","Schedule training and confirm mentor and time."],
  };
  const order = Object.keys(recipes);
  const label = status => ({
    done:ui("已取得回执","Receipt received"), check:ui("待核对","Check required"),
    pending:ui("未开始","Pending"), running:ui("执行中","Running"),
  })[status] || "—";
  const scenarioName = id => ({
    service:ui("客户服务","Customer service"),expense:ui("费用报销","Expenses"),onboarding:ui("员工入职","Onboarding")
  })[id];
  const keyOf = option => option?.url.split("/").pop();
  const command = (name, icon, action, klass="border") => btn(name,icon,"delivery:"+action,klass);
  const display = o => o.name + (o.ready ? "" : ui(" · 未授权"," · Unauthorized"));
  let session, board;
  function releaseSummary(w) {
    const form = w.flow.form, steps = w.flow.delivery || [];
    let html = "";
    if (form) {
      const internal = form.fields.filter(f => f.extra).map(f => f.label);
      html += `<details><summary>${ui("申请表 · ","Form · ")}${form.fields.length}${ui(" 个字段"," fields")}</summary>
        <p>${esc(form.fields.map(f=>f.label+(f.required?" *":"")).join(" / "))}</p>
        ${internal.length ? "<p>"+ui("仅供内部审批 · ","Internal review only · ")+esc(internal.join(" / "))+"</p>":""}</details>`;
    }
    if (steps.length) html += `<section class="dl-summary"><b>${ui("终审建单后的自动操作","After approved creation")}</b>
      <ol>${steps.map(s=>{
        const t = registeredTool(s.tool_id);
        return `<li>${esc(t?.name || ui("缺少连接","Missing action"))} · ${esc(s.instruction)}<small>${esc(t?.url || "")}</small></li>`;
      }).join("")}</ol></section>`;
    const unchecked = w.flow.graph?.nodes.map(n => registeredTool(n.tool_id)).filter(t =>
      t?.gateway && (!t.has_token || t.method==="GET" && !t.last_probe?.ok));
    if (unchecked?.length) html += `<p class="release-warning">${ui("请在连接器中心恢复授权并验证企业查询，再发布。","Restore access and verify gateway reads before publishing.")}</p>`;
    return html;
  }
  async function openPlan(id) {
    if (dirty) throw Error(ui("请先保存当前流程。","Save your current workflow first."));
    const [options, current] = await Promise.all([api("/delivery/options/"+id),api("/state")]);
    const w = current.flows.find(row=>row.id===id);
    if (!w || w.version!==options.version) throw Error(ui("版本已变化，请刷新。","Version changed. Refresh."));
    if (options.sandbox) options.options.sort((a,b)=>order.indexOf(keyOf(a))-order.indexOf(keyOf(b)));
    session = { ...options, w, steps:structuredClone(w.flow.delivery || []) };
    renderPlan();
  }
  function renderPlan() {
    const s=session, {steps,options}=s;
    const ready=options.filter(o=>o.ready && !steps.some(p=>p.tool_id===o.tool_id));
    const suggest = s.sandbox && !steps.length && options.length>=2 && options.length<=3 &&
      ready.length===options.length && ready.every(o=>recipes[keyOf(o)]);
    const candidates=ready.map(o => command(esc(display(o)),"plus","add:"+o.tool_id));
    const intro=s.sandbox ? ui("演练任务中心只创建本机待办，线下事项仍由经办人完成。","Local sandbox creates assignments only. Staff complete the actual work.") :
      ui("终审后将写入所选企业系统。试运行也会产生实际业务记录。","Final approval writes to the chosen systems, including during trial runs.");
    const list=steps.map((p,i)=>{
      const tool=options.find(o=>o.tool_id===p.tool_id);
      const id="dl-task-"+i;
      return `<li class="dl-task">
        <div class="spread"><strong>${i+1}　${esc(tool?display(tool):ui("操作不可用","Unavailable action"))}</strong>
          <div class="flex">
          ${i>0?command(ui("上移","Move up"),"","up:"+i,"blue"):""}
          ${command(ui("移除","Remove"),"","remove:"+i,"error")}</div></div>
        <small>${esc(tool?.url||"")}</small>
        <label for="${id}">${ui("给经办人的说明","Instructions for the receiving team")}</label>
        <textarea id="${id}" rows="2" maxlength="300" required placeholder="${ui("填写固定说明，不要填写密钥或个人资料","Enter instructions without credentials or private data")}">${esc(p.instruction)}</textarea>
      </li>`;
    }).join("");
    const empty=ui("先选择一项操作。未设置时，流程在主单创建后结束。","Choose an action below. Without a plan the workflow ends after creating the main record.");
    const help = !options.length ? (s.sandbox ?
      ui("请用新版「启动三场景演练.command」开启独立任务系统。","Use the current sandbox launcher to start the task service.") :
      ui("管理员需先导入任务接口并完成授权，接口须接收业务单号、原单号和办理说明。","Ask an admin to import and authorize an action for record ID, source ID and instructions.")) :
      ui("可选操作已全部添加或尚未授权。","All available actions are selected or need authorization.");
    showDialog(ui("审批后自动执行","Actions after approval"),`<div id="dl-plan" translate="no">
      <div class="spread"><b>${esc(s.name)} · v${s.version}</b>${tag(s.sandbox?ui("演练","Sandbox"):ui("企业系统","Live systems"))}</div>
      <p>${intro}</p>
      <div class="dl-path">${ui("终审通过","Final approval")} → ${ui("主单创建成功","Record created")} → ${ui("按下列顺序执行","Perform actions in order")}</div>
      <p>${ui("每项只发送业务单号、原单号和办理说明。任一步骤没有明确回执，后续步骤都会暂停。","Only the record ID, source ID and instruction are sent. Missing receipts pause later actions.")}</p>
      <ol>${list || "<li class='dl-empty'>"+empty+"</li>"}</ol>
      ${steps.length<3?`<b>${ui("添加操作","Add action")} · ${steps.length}/3</b>
        <div class="dl-choices">${suggest?command(ui("按建议添加全部 "+options.length+" 项","Add all "+options.length+" suggested steps"),"spark","suggest","blue"):""}${candidates.join("") || "<p>"+help+"</p>"}</div>
        ${!s.sandbox&&candidates.length===0?btn(ui("连接器中心","Connectors"),"plug","nav:6","blue"):""}`:""}
      <div role="alert" id="dl-error" class="error"></div>
    </div>`,command(ui("返回管理","Manage app"),"","back")+
      command(ui("保存为新草稿","Save new draft"),"check","save","primary"));
    steps.forEach((p,i) => { $("dl-task-"+i).oninput = e => { p.instruction=e.target.value; }; });
  }
  async function change(what, value) {
    const s=session;
    if (!s || !$("dl-plan")) return;
    const i=Number(value);
    if (what==="back") return scenarioStudio.action("scenario:manage:"+s.scenario);
    if (what==="suggest" && s.sandbox && !s.steps.length && s.options.length<=3 &&
        s.options.every(o=>o.ready && recipes[keyOf(o)])) {
      s.steps=s.options.map(o=>({tool_id:o.tool_id,instruction:ui(...recipes[keyOf(o)])}));
    } else if (what==="add") {
      const tool=s.options.find(o => o.tool_id===value && o.ready);
      if (!tool || s.steps.length>=3 || s.steps.some(p=>p.tool_id===value)) return;
      const example=s.sandbox && recipes[keyOf(tool)];
      s.steps.push({tool_id:value,instruction:example?ui(...example):""});
    } else if (what==="remove") s.steps.splice(i,1);
    else if (what==="up" && i>0) [s.steps[i-1],s.steps[i]]=[s.steps[i],s.steps[i-1]];
    else if (what==="save") {
      const plan=s.steps.map(p=>({...p,instruction:p.instruction.trim()}));
      const missing=plan.findIndex(p=>!p.instruction);
      if (missing!==-1) {
        $("dl-task-"+missing).focus();
        $("dl-error").textContent=ui("请填写每一项办理说明。","Enter instructions for each action.");
        return;
      }
      if (JSON.stringify(plan)===JSON.stringify(s.w.flow.delivery||[]))
        return scenarioStudio.action("scenario:manage:"+s.scenario);
      const root=$("dl-plan");
      root.inert=true;
      try {
        await api("/flows/"+s.workflow,"PUT",{version:s.version,flow:{...s.w.flow,delivery:plan.length?plan:null}});
      } finally { root.inert=false; }
      await refresh();
      if (tab===13) await navigate(13);
      notify(ui("草稿已保存，发布后才影响同事。","Draft saved. Publish to update the live app."));
      if (root.isConnected && $("dialog").open) await scenarioStudio.action("scenario:manage:"+s.scenario);
      return;
    } else return;
    renderPlan();
    if (what==="add") $("dl-task-"+(s.steps.length-1)).focus();
  }

  const dashboard = (workflow, stats) => `<div class="dl-launch">
    <div><strong>${ui("审批后执行","After approval")}</strong>
    <small>${ui("本期申请已取得全部回执 ","All receipts for requests this period ")}${stats.done}
      · ${ui("当前执行中 ","Active now ")}${stats.active} · ${ui("当前待核对 ","Needs review now ")}${stats.check}
      · ${ui("含试运行","Includes trial runs")}</small></div>
    ${stats.check ? command(ui("处理待核对","Review issues"),"activity","issues:"+(workflow||""),"primary"):""}
    ${command(ui("自动执行记录","Action history"),"activity","board:"+(workflow||""))}</div>`;

  async function openBoard(workflow, run, filter="all", term="", offset=0) {
    const s=board={workflow:workflow||0, run, items:[], offset};
    showDialog(ui("自动执行记录","Action history"),`<div id="dl-board" translate="no">
      <div class="spread"><span>${esc(workflow?state.flows.find(w=>w.id===workflow)?.flow.name||"#"+workflow:
        state.me.role==="editor"?ui("我的申请","My requests"):ui("工作区","Workspace"))} <span id="dl-count" role="status"></span></span>
        ${command(ui("刷新","Refresh"),"refresh-cw","reload")}</div>
      <p>${ui("按全部日期检索，待核对优先，含试运行。请先核对目标系统，勿重复提交主单。","Search all dates including trial runs, unresolved first. Verify the target before taking action.")}</p>
      <div class="dl-split"><div>
        <div class="dl-filters"><input id="dl-query" maxlength="128" value="${esc(term)}" placeholder="${ui("应用、单号或回执","App or reference")}" aria-label="${ui("搜索","Search")}">
        ${select("dl-filter",[["all",ui("全部","All")],["check",label("check")],["done",label("done")],["active",label("running")]],filter)}</div>
        <div id="dl-rows"></div>
        <div id="dl-pager" class="spread" hidden><button id="dl-prev">${ui("上一页","Previous")}</button><span></span><button id="dl-next">${ui("下一页","Next")}</button></div>
      </div><div id="dl-detail"></div></div>
    </div>`);
    const root=$("dl-board");
    $("dl-filter").setAttribute("aria-label",ui("执行状态","Status"));
    const repaint = () => {
      if (!s.items.some(r=>r.run===s.run)) s.run=s.items[0]?.run;
      $("dl-rows").innerHTML = s.items.map(r=>`<button class="dl-row" data-run="${r.run}" aria-pressed="${r.run===s.run}">
          <b>${esc(r.name)} · ${esc(r.source_id)}</b><small>${esc(r.record_id)} · ${r.steps.filter(t=>t.status==="done").length}/${r.steps.length}</small>
          <span class="${r.status==="check"?"error":""}">${label(r.status)}</span></button>`).join("") ||
        "<p>"+ui("没有匹配的记录。","No matching requests.")+"</p>";
      detail(s.items.find(r=>r.run===s.run));
    };
    let serial=0, timer;
    function fetchPage(page, delay=0) {
      clearTimeout(timer);
      const seq=++serial;
      const current=()=>board===s && root.isConnected && seq===serial;
      s.query=$("dl-query").value.trim();
      s.filter=$("dl-filter").value;
      s.offset=page;
      $("dl-count").textContent=ui("正在查询…","Loading…");
      $("dl-rows").inert=$("dl-detail").inert=true;
      timer=setTimeout(async()=>{
        if (!current()) return;
        try {
          const url="/delivery?offset="+page+"&status="+s.filter+"&q="+encodeURIComponent(s.query)+(workflow?"&workflow="+workflow:"");
          const result=await api(url);
          if (!current()) return;
          if (page && !result.items.length) return fetchPage(0);
          Object.assign(s,result);
          $("dl-count").textContent=" · "+s.total+ui(" 笔 · "," requests · ")+s.checks+ui(" 待核对"," need review");
          $("dl-pager").hidden=s.total<=100;
          $("dl-prev").disabled=page===0;
          $("dl-next").disabled=page+100>=s.total;
          $("dl-pager").querySelector("span").textContent=(page+1)+"–"+(page+s.items.length);
          $("dl-rows").scrollTop=0;
          repaint();
        } catch(e) {
          if (current()) {
            $("dl-count").textContent=e.message;
            s.items=[];
            repaint();
          }
        } finally {
          if (current()) $("dl-rows").inert=$("dl-detail").inert=false;
        }
      },delay);
    }
    $("dl-prev").onclick=()=>fetchPage(Math.max(0,s.offset-100));
    $("dl-next").onclick=()=>fetchPage(s.offset+100);
    $("dl-filter").onchange=()=>fetchPage(0);
    $("dl-query").oninput=()=>fetchPage(0,200);
    $("dl-rows").onclick=e=>{
      const b=e.target.closest("[data-run]");
      if (b) { s.run=Number(b.dataset.run); repaint(); }
    };
    fetchPage(offset);
  }
  function detail(r) {
    const root=$("dl-detail");
    if (!r) {
      root.innerHTML=`<div class="dl-empty">${ui("在场景的「管理」里设置审批后执行。终审建单成功后，可在这里查看结果。","Configure actions under Manage. Confirmed main writes appear here.")}</div>`;
      return;
    }
    const stopped = r.steps.findIndex(p=>p.status==="check");
    const rows=r.steps.map((p,i)=>`<li>
      <div class="spread"><b>${i+1} · ${esc(p.name)}</b><span class="${p.status==="check"?"error":""}">${label(p.status)}</span></div>
      <p>${esc(p.instruction)}</p>
      ${p.reference?`<b>${ui("回执","Receipt")}　${esc(p.reference)}</b>`:""}
      ${p.reason?`<p class="error">${esc(p.reason)}</p>`:""}
      <details ${p.status==="check"?"open":""}><summary>${ui("目标与核对记录","Target and reconciliation")} · ${p.http_status?"HTTP "+p.http_status:ui("暂无响应码","No HTTP status")}</summary>
      <small>${esc(p.url)}</small><small>${ui("请求号","Request")}　${esc(p.key)}</small>
      ${(p.history||[]).map(h=>`<p>${esc(h.actor||h.reviewer||"")} · ${esc(h.note||"")} ${esc(h.reference||"")}</p>`).join("")}</details></li>`).join("");
    root.innerHTML=`<div class="spread"><strong>${esc(r.name)} · v${r.version}</strong><small>#${r.run}</small></div>
      <small>${esc(r.source_id)} → ${esc(r.record_id)} · ${date(r.updated_at)}</small>
      <ol>${rows}</ol>
      ${stopped<0 ? "" : r.can_resolve ? recovery(r,r.steps[stopped]) : "<p>"+ui("请由有权限的管理员核对。","An authorized administrator can reconcile this.")+"</p>"}`;
    if (!$("dl-choice")) return;
    $("dl-choice").onchange=()=>{
      const mode=$("dl-choice").value;
      $("dl-ref").closest("label").hidden=mode!=="record";
      $("dl-retry").closest("label").hidden=mode!=="retry";
      $("dl-retry").checked=false;
    };
    $("dl-choice").onchange();
  }
  function recovery(r,p) {
    const actions=[["",ui("请选择核对结果","Choose outcome")],["record",ui("查到原单，登记回执","Record existing receipt")]];
    if (p.can_retry) actions.push(["retry",ui("确认未写入，重试本步","Verified missing, retry this step")]);
    return `<section id="dl-recover">
      <b>${ui("核对后继续","Resume after verification")}</b>
      <p>${ui("确认后将继续尚未执行的步骤。结果不确定时请保留待核对。","Remaining actions will run after confirmation. Keep unresolved if uncertain.")}</p>
      ${r.can_lookup?command(ui("查询演练任务原单","Find assignment"),"search","lookup"):""}
      <div id="dl-found" role="status"></div>
      ${field(ui("实际结果","Outcome"), select("dl-choice",actions,""))}
      ${field(ui("目标系统回执号","Receipt ID"),'<input id="dl-ref" maxlength="128">')}
      <label class="dl-check"><input id="dl-retry" type="checkbox"> ${ui("已在目标系统确认该请求未写入","I confirmed no record was created")}</label>
      ${field(ui("核对依据","Evidence"),'<textarea id="dl-note" rows="2" maxlength="300"></textarea>')}
      ${board.approver_protected?field(ui("审批口令","Approval credential"),'<input type="password" autocomplete="off" id="dl-secret">'):""}
      <div role="alert" class="error" id="dl-problem"></div>
      ${command(ui("确认结果并继续执行","Confirm and continue"),"check","resolve","primary")}
    </section>`;
  }
  async function resolve(action) {
    const s=board, r=s?.items.find(item=>item.run===s.run);
    const index=r?.steps.findIndex(p=>p.status==="check");
    if (!r?.can_resolve || index<0 || !$("dl-recover")) return;
    const root=$("dl-recover");
    const current=()=>s===board && r.run===s.run && root.isConnected;
    const attempt=r.steps[index].attempt;
    root.inert=true;
    try {
      if (action==="lookup") {
        const found=await api("/delivery/"+r.run+"/lookup");
        if (!current()) return;
        if (found.attempt!==attempt || found.index!==index) throw Error(ui("进度已变化，请刷新。","Refresh to see the latest status."));
        $("dl-found").textContent=found.found ? ui("查到回执，请核对 ","Review this receipt ")+found.reference :
          ui("暂未查到记录，请核对请求处理状态后决定。","No record found yet. Verify that processing has finished.");
        if (found.found) {
          $("dl-choice").value="record";
          $("dl-choice").onchange();
          $("dl-ref").value=found.reference;
        }
        return;
      }
      const choice=$("dl-choice").value;
      const body={index,attempt,action:choice,note:$("dl-note").value.trim()};
      if (!body.note || !choice) throw Error(ui("请选择实际结果，并填写核对依据。","Choose the outcome and add evidence."));
      if (choice==="retry") {
        if (!$("dl-retry").checked) throw Error(ui("请先核对目标系统确实未写入。","Verify that the target has no record."));
        body.confirmed_not_written=true;
      } else {
        body.reference=$("dl-ref").value.trim();
        if (!body.reference) throw Error(ui("请填写实际回执号。","Provide the actual reference."));
      }
      if ($("dl-secret")) {
        body.credential=$("dl-secret").value;
        $("dl-secret").value="";
      }
      await api("/delivery/"+r.run+"/resolve","POST",body);
      if (current()) await openBoard(s.workflow,r.run);
    } catch (e) {
      if (current()) $("dl-problem").textContent=e.message+ui(" 请刷新核对最新状态。"," Refresh before taking more action.");
    } finally { root.inert=false; }
  }
  async function action(key) {
    const [,mode,value]=key.split(":");
    if (mode==="board") return openBoard(Number(value)||0);
    if (mode==="issues") return openBoard(Number(value)||0,undefined,"check");
    if (mode==="reload") return openBoard(board.workflow,board.run,board.filter,board.query,board.offset);
    if (mode==="plan") return openPlan(Number(value));
    if (mode==="resolve"||mode==="lookup") return resolve(mode);
    return change(mode,value);
  }
  return { action, releaseSummary, dashboard };
})();
