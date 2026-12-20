"use strict";

// Ordered groups in the versioned draft. No connector is called from here.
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
    done:ui("已完成","Completed"), check:ui("待核对","Check required"),
    confirm:ui("待确认办结","Awaiting confirmation"), overdue:ui("已超期","Overdue"),
    soon:ui("24 小时内到期","Due within 24 h"),
    skipped:ui("条件不符，已跳过","Skipped by rule"), scheduled:ui("等待定时启动","Scheduled"),
    pending:ui("未开始","Pending"), running:ui("执行中","Running"),
  })[status] || "—";
  const keyOf = option => option?.url.split("/").pop();
  const command = (name, icon, action, klass="border") => btn(name,icon,"delivery:"+action,klass);
  const display = o => o.name + (o.ready ? "" : ui(" · 未授权"," · Unauthorized"));
  const waiting = p => ["confirm","overdue"].includes(p.status);
  const attention = p => ["check","overdue"].includes(p.status);
  function groupOf(steps,i) {
    return steps.slice(0,i+1).filter(s=>!s.parallel).length;
  }
  const groupName = (steps,i) => ui("第 "+groupOf(steps,i)+" 组","Group "+groupOf(steps,i));
  const { duration,operators,caption,ruleLabel }=deliveryRules;
  const gate = p => !p.confirm ? ui("收到回执即可","Receipt only") :
    ui("需确认办结","Confirmation required")+" · "+duration(p.timeout_minutes);
  const needsValue=op=>!["present","absent"].includes(op);
  const choices=f=>f?.type==="boolean"?["true","false"]:f?.display?.options||f?.schema?.enum;
  const ops=f=>{
    const codes=f.display?.control==="attachment"?[]:
      f.display?.control==="items"||["number","integer"].includes(f.type)?["gte","lte"]:
      choices(f)||f.display?.control==="date"?["eq","ne"]:["eq","ne","contains"];
    return [...codes,"present","absent"];
  };
  function rulesPanel(p,i,fields) {
    const rule=p.when, f=fields.find(v=>v.name===rule?.field);
    const valueId="dl-value-"+i;
    const values=choices(f);
    const value=!f||!needsValue(rule.op)?"":field(ui("比较值","Value"),
      values?select(valueId,values.map(v=>[v,String(v)]),rule.value):
      `<input id="${valueId}" type="${f.display?.control==="date"?"date":"text"}" maxlength="128" required value="${esc(rule.value??"")}">`);
    return `<details class="dl-conditions" id="dl-rule-${i}" ${p.expanded?"open":""}>
      <summary>${esc(ruleLabel(p,fields)||ui("设置执行条件或延时","Add a condition or delay"))}</summary>
      <div class="dl-condition-fields">
      ${field(ui("按申请字段判断","Form field"),select("dl-when-"+i,[
        ["",ui("每次都执行","Always run")],...fields.map(v=>[v.name,caption(v)])],rule?.field||""))}
      ${f?field(ui("执行条件","Condition"),select("dl-op-"+i,ops(f).map(k=>[k,operators[k]]),rule.op)):""}
      ${value}
      ${field(ui("本组开始后延时（分钟）","Delay in minutes"),`<input id="dl-delay-${i}" value="${esc(p.delay_minutes??"")}" type="number" min="1" max="43200" placeholder="${ui("不延时","Immediate")}">`)}
      </div>
      <small>${ui("不满足条件会跳过该项，后续组照常办理。延时可填 1 到 43,200 分钟。","A skipped step does not block later groups. Optional delay of 1–43,200 minutes.")}</small>
      </details>`;
  }
  function bindRules(p,i,fields) {
    const box=$("dl-rule-"+i);
    box.ontoggle=()=>{if(box.isConnected)p.expanded=box.open;};
    const sync=()=>{box.querySelector("summary").textContent=ruleLabel(p,fields)||ui("设置执行条件或延时","Add a condition or delay");};
    const set=(f,op,focus)=>{
      p.expanded=true;
      if (!f) delete p.when;
      else {
        p.when={field:f.name,op};
        if (needsValue(op)) p.when.value=String(choices(f)?.[0]??"");
      }
      renderPlan(focus);
    };
    $("dl-when-"+i).onchange=e=>{
      const f=fields.find(v=>v.name===e.target.value);
      set(f,f&&ops(f)[0],e.target.id);
    };
    const op=$("dl-op-"+i);
    if(op)op.onchange=e=>set(fields.find(v=>v.name===p.when.field),e.target.value,op.id);
    const value=$("dl-value-"+i);
    if(value)value.oninput=e=>{p.when.value=e.target.value;sync();};
    $("dl-delay-"+i).oninput=e=>{
      if(e.target.value===""&&!e.target.validity.badInput) delete p.delay_minutes;
      else p.delay_minutes=e.target.valueAsNumber||0;
      sync();
    };
  }
  const suggestions = {
    service: ()=>ui("派工办结后再回访","Wait for service before follow-up"),
    expense: ()=>ui("入账确认后再归档","Wait for posting before filing"),
    onboarding: ()=>ui("并行交接账号、设备，办结后再安排培训","Prepare account and equipment together, then schedule training"),
  };
  const limits = [60,240,1440,2880,4320,10080];
  const limitOptions = () => [
    ["auto",ui("收到任务回执就继续","Continue on receipt")],
    ["confirm",ui("确认办结后继续 · 不限时","Wait for confirmation · No deadline")],
    ...limits.map(n=>[n,ui("需在 "+duration(n)+" 内确认办结","Confirm within "+duration(n))]),
    ["custom",ui("自定办结时限","Custom deadline")],
  ];
  const modeOf = p => !p.confirm?"auto":p.custom||p.timeout_minutes&&!limits.includes(p.timeout_minutes)?"custom":p.timeout_minutes||"confirm";
  function groupedTasks(steps, cards) {
    const groups=[];
    steps.forEach((step,i)=>{
      if (!step.parallel) groups.push([]);
      groups.at(-1).push(cards[i]);
    });
    return groups.map((items,i)=>{
      const parallel=items.length>1;
      const start=i?ui("上一组全部完成后","After the previous group finishes"):ui("终审通过并建单后","After approved creation");
      return `<section class="dl-stage">
        <div class="dl-stage-head"><strong>${ui("第 "+(i+1)+" 组","Group "+(i+1))}</strong>
          ${parallel?`<b>${ui(items.length+" 项并行",items.length+" in parallel")}</b>`:""}
          <span>${start}${parallel?ui("并行办理"," · In parallel"):ui("开始","")}</span>
        </div>
        <ol class="dl-cards dl-cards-${items.length}">${items.join("")}</ol>
      </section>`;
    }).join("");
  }
  const returnFromPlan=s=>s.onBack?s.onBack():scenarioStudio.action("scenario:manage:"+s.scenario);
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
      <ol>${steps.map((s,i)=>{
        const t = registeredTool(s.tool_id);
        return `<li>${groupName(steps,i)} · ${esc(t?.name || ui("缺少连接","Missing action"))} · ${gate(s)}<small>${esc(ruleLabel(s,w.input_form?.input_fields))}</small>${esc(s.instruction)}<small>${esc(t?.url || "")}</small></li>`;
      }).join("")}</ol></section>`;
    const unchecked = w.flow.graph?.nodes.map(n => registeredTool(n.tool_id)).filter(t =>
      t?.gateway && (!t.has_token || t.method==="GET" && !t.last_probe?.ok));
    if (unchecked?.length) html += `<p class="release-warning">${ui("请在连接器中心恢复授权并验证企业查询，再发布。","Restore access and verify gateway reads before publishing.")}</p>`;
    return html;
  }
  async function openPlan(id,onBack) {
    if (dirty) throw Error(ui("请先保存当前流程。","Save your current workflow first."));
    const [options, current] = await Promise.all([api("/delivery/options/"+id),api("/state")]);
    const w = current.flows.find(row=>row.id===id);
    if (!w || w.version!==options.version) throw Error(ui("版本已变化，请刷新。","Version changed. Refresh."));
    if (options.sandbox) options.options.sort((a,b)=>order.indexOf(keyOf(a))-order.indexOf(keyOf(b)));
    session = { ...options, w, onBack, steps:structuredClone(w.flow.delivery || []) };
    renderPlan();
  }
  function renderPlan(focus) {
    const scroll=$("dl-plan")?.parentElement.scrollTop||0;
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
        <div class="dl-target">
          <div class="dl-task-title"><strong>${esc(tool?display(tool):ui("操作不可用","Unavailable action"))}</strong>
          <div>${i>0?command(ui("上移","Move up"),"","up:"+i,"blue"):""}${command(ui("移除","Remove"),"","remove:"+i,"error")}</div></div>
          <small>${esc(tool?.url||"")}</small>
        </div>
        <div class="dl-policy">
          ${i===0?`<div class="dl-first"><span>${ui("开始时机","Start")}</span><b>${ui("主单创建成功后","After record creation")}</b></div>`:
             field(ui("开始时机","Start"),
               select("dl-start-"+i,[["next",ui("上一组全部完成后","After previous group")],["together",ui("和上一项并行","With previous action")]],p.parallel?"together":"next"))}
          ${field(ui("完成条件","Completion rule"),select("dl-gate-"+i,limitOptions(),modeOf(p)))}
          ${modeOf(p)==="custom" ? field(ui("回执后办结时限（分钟）","Minutes after receipt"),
            `<input id="dl-limit-${i}" type="number" min="1" max="43200" value="${esc(p.timeout_minutes??"")}" required>`,
            ui("1 至 43,200 分钟，1 天为 1,440 分钟。","1–43,200 minutes. 1 day is 1,440 minutes.")):""}
        </div>
        <label class="dl-instruction" for="${id}"><span>${ui("给经办人的说明","Instructions")}</span>
          <textarea id="${id}" rows="2" maxlength="300" required placeholder="${ui("填写固定说明，不要填写密钥或个人资料","Instructions only, no credentials or private data")}">${esc(p.instruction)}</textarea>
        </label>
        ${rulesPanel(p,i,s.condition_fields)}
      </li>`;
    });
    const empty=ui("先选择一项操作。未设置时，流程在主单创建后结束。","Choose an action below. Without a plan the workflow ends after creating the main record.");
    const help = !options.length ? (s.sandbox ?
      ui("请用新版「启动三场景演练.command」开启独立任务系统。","Use the current sandbox launcher to start the task service.") :
      ui("管理员需先导入任务接口并完成授权，接口须接收业务单号、原单号和办理说明。","Ask an admin to import and authorize an action for record ID, source ID and instructions.")) :
      ui("可选操作已全部添加或尚未授权。","All available actions are selected or need authorization.");
    showDialog(ui("审批后自动执行","Actions after approval"),`<div id="dl-plan" translate="no">
      <div class="dl-plan-top"><b>${esc(s.name)} · v${s.version}</b>${tag(s.sandbox?ui("演练","Sandbox"):ui("企业系统","Live systems"))}
        <span class="${s.sandbox?"":"dl-live"}">${intro}</span></div>
      <div class="dl-rule"><strong>${ui("整组完成后再继续","Continue after the group finishes")}</strong>
        <span>${ui("需要等实际工作完成时，选择确认办结。未取得回执或超期会暂停后续组，由管理员核实。","Require confirmation to wait for actual work. Missing receipts and overdue tasks pause later groups for review.")}</span>
      </div>
      ${suggest&&suggestions[s.scenario]?`<div class="dl-recipe"><small>${ui("推荐流程 · 2 天内确认办结","Suggested · Confirm within 2 days")}</small>
        ${command(suggestions[s.scenario](),"spark","preset","primary")}</div>`:""}
      ${steps.length?groupedTasks(steps,list):`<div class="dl-empty">${empty}</div>`}
      ${steps.length<6 && (!s.sandbox||candidates.length||!options.length||options.some(o=>!o.ready)) ? `<div class="dl-choices">
        <strong>${ui("添加操作","Add action")} · ${steps.length}/6</strong>
        ${suggest?command(ui("按顺序添加全部 "+options.length+" 项","Add all "+options.length+" in order"),"","suggest","blue"):""}${candidates.join("") || "<small>"+help+"</small>"}
        ${!s.sandbox&&candidates.length===0?btn(ui("连接器中心","Connectors"),"plug","nav:6","blue"):""}</div>`:""}
      <small class="dl-privacy">${ui("每项只发送业务单号、原单号和办理说明。请勿填写密钥或个人资料。","Only IDs and instructions are sent. Do not include credentials or personal data.")}</small>
      <div role="alert" id="dl-error" class="error"></div>
    </div>`,command(s.onBack?ui("返回设计应用","Back to app design"):ui("返回管理","Manage app"),"","back")+
      command(ui("保存为新草稿","Save new draft"),"check","save","primary"));
    steps.forEach((p,i) => {
      bindRules(p,i,s.condition_fields);
      $("dl-task-"+i).oninput = e => { p.instruction=e.target.value; };
      if (i) $("dl-start-"+i).onchange=e=>{
        if (e.target.value==="together") {
          p.parallel=true;
          if (steps.filter((_,j)=>groupOf(steps,j)===groupOf(steps,i)).length>3) {
            delete p.parallel;
            e.target.value="next";
            $("dl-error").textContent=ui("同一组最多三项，请拆成两组。","Limit each group to three actions.");
            return;
          }
        } else delete p.parallel;
        renderPlan(e.target.id);
      };
      $("dl-gate-"+i).onchange=e=>{
        const mode=e.target.value;
        delete p.custom;
        delete p.timeout_minutes;
        if (mode==="auto") delete p.confirm;
        else {
          p.confirm=true;
          if (mode==="custom") {p.custom=true; p.timeout_minutes=60;}
          else if (mode!=="confirm") p.timeout_minutes=Number(mode);
        }
        renderPlan((mode==="custom"?"dl-limit-":"dl-gate-")+i);
      };
      const input=$("dl-limit-"+i);
      if (input) input.oninput=e=>{p.timeout_minutes=e.target.valueAsNumber||0;};
    });
    $("dl-plan").parentElement.scrollTop=scroll;
    if (focus) $(focus)?.focus({preventScroll:true});
  }
  async function change(what, value) {
    const s=session;
    if (!s || !$("dl-plan")) return;
    const i=Number(value);
    if (what==="back") return returnFromPlan(s);
    if (["suggest","preset"].includes(what) && s.sandbox && !s.steps.length && s.options.length<=3 &&
        s.options.every(o=>o.ready && recipes[keyOf(o)])) {
      s.steps=s.options.map(o=>({tool_id:o.tool_id,instruction:ui(...recipes[keyOf(o)])}));
      if (what==="preset") {
        for (const [i,p] of s.steps.entries()) {
          if (i<s.steps.length-1) {p.confirm=true; p.timeout_minutes=2880;}
          if (i===1 && s.scenario==="onboarding") p.parallel=true;
        }
      }
    } else if (what==="add") {
      const tool=s.options.find(o => o.tool_id===value && o.ready);
      if (!tool || s.steps.length>=6 || s.steps.some(p=>p.tool_id===value)) return;
      const example=s.sandbox && recipes[keyOf(tool)];
      s.steps.push({tool_id:value,instruction:example?ui(...example):""});
    } else if (what==="remove") {
      const [removed]=s.steps.splice(i,1);
      if (!removed.parallel && s.steps[i]) delete s.steps[i].parallel;
    } else if (what==="up" && i>0) {
      // Timing belongs to the slot. Reordering must never merge groups.
      const a=s.steps[i-1], b=s.steps[i];
      [s.steps[i-1],s.steps[i]]=[{...b,parallel:a.parallel},{...a,parallel:b.parallel}];
    } else if (what==="save") {
      const plan=s.steps.map(p=>{
        const task={tool_id:p.tool_id,instruction:p.instruction.trim()};
        if (p.parallel) task.parallel=true;
        if (p.confirm) task.confirm=true;
        if (p.timeout_minutes!=null) task.timeout_minutes=p.timeout_minutes;
        if (p.when) task.when=p.when;
        if (p.delay_minutes!=null) task.delay_minutes=p.delay_minutes;
        return task;
      });
      const invalid=plan.findIndex(p=>p.when&&needsValue(p.when.op)&&!p.when.value?.trim() ||
        p.delay_minutes!=null&&(!Number.isInteger(p.delay_minutes)||p.delay_minutes<1||p.delay_minutes>43200));
      if(invalid>=0) {
        $("dl-rule-"+invalid).open=true;
        const missing=plan[invalid].when && needsValue(plan[invalid].when.op) && !plan[invalid].when.value?.trim();
        $((missing?"dl-value-":"dl-delay-")+invalid)?.focus();
        $("dl-error").textContent=missing?ui("请填写执行条件的比较值。","Enter a comparison value."):
          ui("延时请填写 1 至 43,200 的整数分钟，或留空。","Leave blank or enter 1–43,200 whole minutes.");
        return;
      }
      const limit=plan.findIndex(p=>p.timeout_minutes!=null &&
        (!Number.isInteger(p.timeout_minutes)||p.timeout_minutes<1||p.timeout_minutes>43200));
      if (limit!==-1) {
        $("dl-limit-"+limit)?.focus();
        $("dl-error").textContent=ui("确认时限应为 1 到 43,200 的整数分钟。","Use 1–43,200 whole minutes.");
        return;
      }
      const missing=plan.findIndex(p=>!p.instruction);
      if (missing!==-1) {
        $("dl-task-"+missing).focus();
        $("dl-error").textContent=ui("请填写每一项办理说明。","Enter instructions for each action.");
        return;
      }
      if (JSON.stringify(plan)===JSON.stringify(s.w.flow.delivery||[]))
        return returnFromPlan(s);
      const root=$("dl-plan");
      if (root.inert) return;
      root.inert=true;
      try {
        await api("/flows/"+s.workflow,"PUT",{version:s.version,flow:{...s.w.flow,delivery:plan.length?plan:null}});
      } catch (error) {
        if (root.isConnected) $("dl-error").textContent=error.message;
        return;
      } finally { root.inert=false; }
      await refresh();
      if (tab===13) await navigate(13);
      notify(ui("草稿已保存，发布后才影响同事。","Draft saved. Publish to update the live app."));
      if (root.isConnected && $("dialog").open) await returnFromPlan(s);
      return;
    } else return;
    renderPlan();
    if (what==="add") $("dl-task-"+(s.steps.length-1)).focus();
  }

  const dashboard = (workflow, stats) => `<div class="dl-launch">
    <div><strong>${ui("审批后执行","After approval")}</strong>
    <small>${ui("本期申请已完成 ","Completed from this period ")}${stats.done}
      · ${ui("当前执行中 ","Active now ")}${stats.active} · ${ui("当前待核对 ","Needs review now ")}${stats.check}
      · ${ui("待确认办结 ","Awaiting confirmation ")}${stats.confirm||0} · ${ui("已超期 ","Overdue ")}${stats.overdue||0}
      · ${ui("含试运行","Includes trial runs")}</small></div>
    ${stats.overdue ? command(ui("核实超期","Review overdue"),"activity","overdue:"+(workflow||""),"primary"):""}
    ${stats.confirm ? command(ui("确认办结","Confirm work"),"check","confirm:"+(workflow||"")):""}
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
        ${select("dl-filter",[["all",ui("全部","All")],["check",label("check")],["overdue",label("overdue")],["soon",label("soon")],["confirm",label("confirm")],["scheduled",label("scheduled")],["done",label("done")],["active",label("running")]],filter)}</div>
        <div id="dl-rows"></div>
        <div id="dl-pager" class="spread" hidden><button id="dl-prev">${ui("上一页","Previous")}</button><span></span><button id="dl-next">${ui("下一页","Next")}</button></div>
      </div><div id="dl-detail"></div></div>
    </div>`);
    const root=$("dl-board");
    $("dl-filter").setAttribute("aria-label",ui("执行状态","Status"));
    const repaint = () => {
      if (!s.items.some(r=>r.run===s.run)) s.run=s.items[0]?.run;
      $("dl-rows").innerHTML = s.items.map(r=>`<button class="dl-row" data-run="${r.run}" aria-pressed="${r.run===s.run}">
          <b>${esc(r.name)} · ${esc(r.source_id)}</b><small>${esc(r.record_id)} · ${r.steps.filter(t=>["done","skipped"].includes(t.status)).length}/${r.steps.length}</small>
          <span class="${attention(r)?"error":""}">${label(r.status==="pending"&&r.wake_at?"scheduled":r.status)}</span>
          ${r.due_soon?`<b class="dl-soon">${label("soon")}</b>`:""}
          ${r.wake_at?`<small>${ui("计划启动","Next start")} · ${date(r.wake_at)}</small>`:""}
          ${r.due_at?`<small>${ui("最早截止","Next deadline")} · ${date(r.due_at)}</small>`:""}</button>`).join("") ||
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
          $("dl-count").textContent=" · "+s.total+ui(" 笔 · "," requests · ")+s.checks+ui(" 待核对"," need review")+(s.due_soon?" · "+s.due_soon+" "+label("soon"):"");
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
  function trail(h) {
    const action=({
      record:ui("补登记回执","Recorded receipt"),
      retry:ui("核实后重试","Verified retry"),
      complete:ui("确认办结","Confirmed completion"),
      issue:ui("签发办结凭据","Issued callback token"),
      revoke:ui("撤销办结凭据","Revoked callback token"),
      restart:ui("工作台重启，旧凭据失效","Restart invalidated the callback token"),
      callback:ui("外部系统确认办结","External completion"),
    })[h.action]||"";
    const parts=[h.time&&date(h.time),action,h.overdue&&ui("超期","Late"),h.actor==="callback"?"":h.actor||h.reviewer,
      h.attempt&&ui("第 "+h.attempt+" 次","Attempt "+h.attempt),h.http_status&&"HTTP "+h.http_status];
    return `<p><small>${esc(parts.filter(Boolean).join(" · "))}</small>${esc([h.reference,h.reason,h.note].filter(Boolean).join(" · "))}</p>`;
  }
  function stepLabel(p) {
    if (p.status==="done") return p.confirm?ui("已确认办结","Confirmed"):ui("已获回执","Receipt received");
    return label(p.status);
  }
  function detail(r, chosen) {
    const root=$("dl-detail");
    if (!r) {
      root.innerHTML=`<div class="dl-empty">${ui("在场景的「管理」里设置审批后执行。终审建单成功后，可在这里查看结果。","Configure actions under Manage. Confirmed main writes appear here.")}</div>`;
      return;
    }
    const eligible=i=>r.steps[i]?.can_resolve;
    const first=r.steps.findIndex(p=>p.can_resolve && attention(p));
    const index=eligible(chosen)?chosen:first>=0?first:r.steps.findIndex(p=>p.can_resolve);
    const rows=r.steps.map((p,i)=>{
      const isGroupStart=!p.parallel;
      const simultaneous=r.steps[i+1]?.parallel;
      const deadline=p.due_at&&p.status!=="done" ? `<small class="${p.status==="overdue"?"error":""}">${ui("办结截止","Due")} · ${date(p.due_at)}</small>`:"";
      const evidence=[[ui("计划启动","Scheduled"),p.start_at],[ui("提交","Submitted"),p.sent_at],[ui("取得回执","Receipt"),p.received_at],
        [ui("办结截止","Deadline"),p.due_at],[ui("确认办结","Confirmed"),p.confirm&&p.completed_at]].filter(pair=>pair[1]);
      const title=`<li class="${i===index?"dl-selected":""}">
      ${isGroupStart?`<div class="dl-group">${groupName(r.steps,i)}${simultaneous?ui(" · 并行"," · Parallel"):""}</div>`:""}
      <div class="spread"><b>${i+1} · ${esc(p.name)}</b><span class="${attention(p)?"error":""}">${stepLabel(p)}</span></div>
      ${p.when||p.delay_minutes?`<p class="dl-route">${esc(ruleLabel(p))}${p.branch?.matched?ui(" · 符合条件"," · Matched"):""}</p>`:""}
      `;
      if(p.status==="skipped") return title+"<small>"+ui("未发送请求，不影响后续组。","No request sent. Later groups may proceed.")+"</small></li>";
      return title+`
      <p>${esc(p.instruction)}</p>
      ${p.status==="scheduled"?`<b>${ui("计划启动","Scheduled")} · ${date(p.start_at)}</b>`:""}
      ${p.reference?`<b>${ui("回执","Receipt")}　${esc(p.reference)}</b>`:`<small>${gate(p)}</small>`}
      ${p.due_soon?`<b class="dl-soon">${label("soon")}</b>`:""}
      ${deadline}
      ${p.reason?`<p class="error">${esc(p.reason)}</p>`:""}
      <details ${p.status==="check"?"open":""}><summary>${ui("办理证据与目标","Evidence and target")} · ${p.http_status?"HTTP "+p.http_status:ui("暂无响应码","No HTTP status")}</summary>
      <small>${esc(p.url)}</small><small>${ui("请求号","Request")}　${esc(p.key)} · ${ui("第 "+p.attempt+" 次","Attempt "+p.attempt)}</small>
      ${evidence.map(([name,time])=>`<small>${name} · ${date(time)}</small>`).join("")}
      ${(p.history||[]).map(trail).join("")}</details>
      ${eligible(i)?command(waiting(p)?ui("核实办结","Confirm work"):ui("核对原单","Review action"),"","pick:"+i,i===index?"primary":"border"):""}
      </li>`;
    }).join("");
    root.innerHTML=`<div class="spread"><strong>${esc(r.name)} · v${r.version}</strong><small>#${r.run}</small></div>
      <small>${esc(r.source_id)} → ${esc(r.record_id)} · ${date(r.updated_at)}</small>
      ${r.current===false&&r.status!=="done"?`<p class="error">${ui("原版本、权限或连接已变更。可以补登记核实结果，系统不会继续写入。","The version, access or connection changed. Verified results can be recorded but dispatch is blocked.")}</p>`:""}
      <ol>${rows}</ol>
      ${index>=0 ? recovery(r,r.steps[index],index) : r.steps.some(p=>waiting(p)||p.status==="check") ?
        "<p>"+ui("请由有权限的管理员核实。","An authorized administrator can verify this.")+"</p>":""}`;
    if (chosen!=null) $("dl-recover")?.scrollIntoView({block:"nearest"});
    if (!$("dl-choice")) return;
    $("dl-choice").onchange=()=>{
      const mode=$("dl-choice").value;
      $("dl-ref").closest("label").hidden=mode!=="record";
      $("dl-retry").closest("label").hidden=mode!=="retry";
      $("dl-retry").checked=false;
    };
    $("dl-choice").onchange();
  }
  const secretField = () => board.approver_protected?field(ui("审批口令","Approval credential"),'<input type="password" autocomplete="off" id="dl-secret">'):"";
  function confirmation(p,index) {
    const live=p.ticket_until*1000>Date.now();
    return `<section id="dl-recover" data-index="${index}">
      <b>${ui("核实办结","Verify completion")} · ${esc(p.name)}</b>
      <small>${ui("目标回执","Receipt")} · ${esc(p.reference)}</small>
      ${p.status==="overdue"?`<p class="error">${ui("已超期。请核实实际完成时间和原因，系统不会自动放行。","Overdue. Verify the actual completion time and reason. No automatic release.")}</p>`:""}
      <p>${ui("取得回执只代表任务已创建。请联系经办人查证结果，整组完成后将启动下一组。","A receipt confirms creation only. Verify the work with the team. The next group starts once all steps are complete.")}</p>
      ${field(ui("实际结果和核实依据","Outcome and evidence"),'<textarea id="dl-note" rows="2" maxlength="400"></textarea>')}
      <label class="dl-check"><input id="dl-complete" type="checkbox"> ${ui("已核实这项工作实际办结","I verified the work is complete")}</label>
      ${secretField()}
      ${command(ui("登记办结并继续","Confirm and continue"),"check","resolve","primary")}
      ${p.can_ticket||live?`<details id="dl-ticket">
        <summary>${ui("由外部系统确认办结（可选）","External confirmation (optional)")}</summary>
        <p>${ui("凭据只对这一项回执有效，最长 24 小时。请通过安全渠道交给目标系统。办结、超期或工作台重启后失效。","One receipt only, up to 24 hours. Share securely with the target system. Invalid on completion, overdue or restart.")}</p>
        <div id="dl-issuer">${live?`<p>${ui("已有凭据，有效至 ","Token expires ")}${date(p.ticket_until)}</p>${command(ui("撤销凭据","Revoke token"),"","revoke","error")}`:
          command(ui("生成一次性办结凭据","Issue single-use token"),"","ticket")}</div>
      </details>`:""}
      <div role="alert" class="error" id="dl-problem"></div></section>`;
  }
  function recovery(r,p,index) {
    if (waiting(p)) return confirmation(p,index);
    const actions=[["",ui("请选择核对结果","Choose outcome")],["record",ui("查到原单，登记回执","Record existing receipt")]];
    if (p.can_retry) actions.push(["retry",ui("确认未写入，重试本步","Verified missing, retry this step")]);
    return `<section id="dl-recover" data-index="${index}">
      <b>${ui("核对后继续","Resume after verification")} · ${esc(p.name)}</b>
      <p>${ui("只处理本项，不会重复已成功的步骤。整组完成后将进入下一组。结果不确定时请保留待核对。","Only this step is affected. The next group waits for all steps. Keep unresolved if uncertain.")}</p>
      ${p.can_lookup?command(ui("查询演练任务原单","Find assignment"),"search","lookup"):""}
      <div id="dl-found" role="status"></div>
      ${field(ui("实际结果","Outcome"), select("dl-choice",actions,""))}
      ${field(ui("目标系统回执号","Receipt ID"),'<input id="dl-ref" maxlength="128">')}
      <label class="dl-check"><input id="dl-retry" type="checkbox"> ${ui("已在目标系统确认该请求未写入","I confirmed no record was created")}</label>
      ${field(ui("核对依据","Evidence"),'<textarea id="dl-note" rows="2" maxlength="300"></textarea>')}
      ${secretField()}
      <div role="alert" class="error" id="dl-problem"></div>
      ${command(ui("确认结果并继续执行","Confirm and continue"),"check","resolve","primary")}
    </section>`;
  }
  async function resolve(action) {
    const s=board, r=s?.items.find(item=>item.run===s.run);
    const root=$("dl-recover");
    const index=Number(root?.dataset.index);
    const p=r?.steps[index];
    if (!root || root.inert || !p?.can_resolve) return;
    const current=()=>s===board && r.run===s.run && root.isConnected;
    const attempt=r.steps[index].attempt;
    root.inert=true;
    try {
      if (action==="lookup") {
        const found=await api("/delivery/"+r.run+"/lookup?index="+index);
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
      const ticket=["ticket","revoke"].includes(action);
      const body={index,attempt};
      if (ticket) {
        body.reference=p.reference;
        body.revoke=action==="revoke";
      } else {
        const choice=waiting(p)?"complete":$("dl-choice").value;
        body.action=choice;
        body.note=$("dl-note").value.trim();
        if (!body.note || !choice) throw Error(ui("请选择实际结果，并填写核实依据。","Choose the outcome and add evidence."));
        if (choice==="complete") {
          if (!$("dl-complete").checked) throw Error(ui("请核实任务确实已办结。","Verify the work is complete."));
          body.reference=p.reference;
        } else if (choice==="retry") {
          if (!$("dl-retry").checked) throw Error(ui("请先核对目标系统确实未写入。","Verify that the target has no record."));
          body.confirmed_not_written=true;
        } else {
          body.reference=$("dl-ref").value.trim();
          if (!body.reference) throw Error(ui("请填写实际回执号。","Provide the actual reference."));
        }
      }
      if ($("dl-secret")) {
        body.credential=$("dl-secret").value;
        $("dl-secret").value="";
      }
      const result=await api("/delivery/"+r.run+(ticket?"/ticket":"/resolve"),"POST",body);
      if (!current()) return;
      if (action==="ticket") {
        p.ticket_until=result.expires_at;
        const example=JSON.stringify({index,attempt,reference:p.reference,note:ui("实际办理结果","Verified outcome")});
        $("dl-issuer").innerHTML=`<b>${ui("仅本次可见，有效至 ","Shown once, valid until ")}${date(result.expires_at)}</b>
          <small>POST ${esc(result.path)} · JSON · X-ForgeMind: 1</small><code>${esc(example)}</code>
          ${field("Authorization: Bearer",'<input type="password" id="dl-once" autocomplete="off" readonly>')}
          ${command(ui("显示凭据","Reveal token"),"","reveal")} ${command(ui("撤销凭据","Revoke token"),"","revoke","error")}`;
        $("dl-once").value=result.token;
        $("dl-once").onblur=e=>{e.target.type="password";};
        $("dl-problem").textContent="";
        return;
      }
      notify(action==="revoke"?ui("凭据已撤销","Token revoked"):ui("已记录核实结果","Evidence recorded"));
      await openBoard(s.workflow,r.run,"all","#"+r.run);
    } catch (e) {
      if (current()) $("dl-problem").textContent=e.message+ui(" 请刷新核对最新状态。"," Refresh before taking more action.");
    } finally { root.inert=false; }
  }
  async function action(key,onBack) {
    const [,mode,value]=key.split(":");
    if (mode==="board") return openBoard(Number(value)||0);
    if (mode==="issues") return openBoard(Number(value)||0,undefined,"check");
    if (mode==="confirm"||mode==="overdue") return openBoard(Number(value)||0,undefined,mode);
    if (mode==="pick") {
      const r=board.items.find(item=>item.run===board.run);
      if (r && r.steps[Number(value)]?.can_resolve) detail(r,Number(value));
      return;
    }
    if (mode==="reveal") {
      const input=$("dl-once");
      if (input) {input.type="text"; input.focus(); input.select();}
      return;
    }
    if (mode==="reload") return openBoard(board.workflow,board.run,board.filter,board.query,board.offset);
    if (mode==="plan") return openPlan(Number(value),onBack);
    if (["resolve","lookup","ticket","revoke"].includes(mode)) return resolve(mode);
    return change(mode,value);
  }
  return { action, releaseSummary, dashboard };
})();
