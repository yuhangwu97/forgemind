"use strict";

// Draft edits never query live records. The preview uses the very same field
// keys and page constraints as the published view, with labelled sample data.
const pageBuilder = (() => {
  const types = () => ({
    overview: ui("数据概览","Overview"),
    list: ui("记录列表","Record list"),
    board: ui("办理看板","Board")
  });
  const scopes = () => ({
    all:ui("按台账权限","Record access"),
    mine:ui("仅本人提交","My submissions"),
    admin:ui("仅管理员","Admins only")
  });
  const filters = () => ({
    all:ui("全部状态","All states"), open:ui("办理中","In progress"),
    attention:ui("需关注","Needs attention"),done:ui("已结束","Closed")
  });
  const icons={overview:"layout-dashboard",list:"list-tree",board:"layers"};
  const preset = kind => ({
    id:kind,title:types()[kind],kind,scope:"all",filter:"all",
    description:"",columns:[],group_by:""
  });
  function suggested(kinds=["overview","board","list"]) {
    return kinds.map(k=> k==="mine"
      ? {...preset("list"),id:"mine",title:ui("我的申请","My requests"),scope:"mine"}
      : k==="attention"
        ? {...preset("list"),id:"attention",title:ui("需关注","Needs attention"),filter:"attention"}
        : preset(k));
  }
  function summary(pages) {
    return (pages||[]).map((p,i)=>[i+1+". "+p.title,types()[p.kind],scopes()[p.scope],filters()[p.filter]].join(" · ")).join("\n");
  }
  function editable(w) {
    const view=structuredClone(w.flow.workspace||{internal:false,columns:[],details:[],shared:[],oldest_first:false});
    if (!view.pages?.length) view.pages=suggested();
    return view;
  }
  function open(w,onSave,onBack) {
    const layout=editable(w), pages=layout.pages;
    const fields=w.input_form.input_fields;
    const labels=new Map(fields.map(f=>[f.name,inputFields.label(f)]));
    const defaults=layout.columns?.length?layout.columns:fields.slice(0,4).map(f=>f.name);
    const groups=fields.filter(f=>!["textarea","items","attachment"].includes(f.display?.control));
    const original=JSON.stringify(layout);
    let at=0, busy=false, drag=null, staff=false, mobile=false;
    showDialog(ui("设计应用页面","Design pages"),`<div id="pb" translate="no">
      <div class="spread pb-top"><b>${esc(w.flow.name)} · v${w.version}</b><small>${ui("仅修改草稿，发布后生效","Draft only until published")}</small></div>
      <div class="pb-grid"><aside id="pb-side"></aside>
        <div class="pb-canvas"><div class="spread"><b>${ui("页面预览","Preview")}</b><small>${ui("示例数据","Sample data")}</small></div>
          <div class="pb-switch"><button data-pb="staff"></button><button data-pb="mobile"></button></div>
          <section id="pb-view"></section></div>
        <section id="pb-settings"></section></div>
      <div class="error" id="pb-error" role="alert"></div></div>`,
      `<button id="pb-back" class="border">${ui("返回应用","Back")}</button><button id="pb-save" class="primary">${I("save")}${ui("保存为新草稿","Save draft")}</button>`);
    const root=$("pb");
    const dismiss=()=>!busy && (original===JSON.stringify(layout)||fmConfirm(ui("放弃尚未保存的页面修改？","Discard page changes?")));
    root.canClose=dismiss;
    const warn=m=>{ $("pb-error").textContent=m; };
    const rowButton=(code,label,disabled)=>`<button class="border" data-pb="${code}" ${disabled?"disabled":""}>${label}</button>`;
    const chosen=()=>pages[at];
    const allowed=p=>!staff||p.scope!=="admin";
    const labelsOf=keys=>keys.map(k=>esc(labels.get(k)||k));
    function sidebar() {
      $("pb-side").innerHTML=`<div class="spread"><b>${ui("应用导航","Navigation")}</b><small>${pages.length}/8</small></div>
        <small>${ui("拖动排序。第一个可见页为首页。","Drag to reorder. First visible page opens first.")}</small>
        <div class="pb-nav">${pages.map((p,i)=>`<button draggable="true" data-pb="page" data-idx="${i}" aria-pressed="${at===i}">
          ${I(icons[p.kind])}<span>${esc(p.title||"—")}</span>${p.scope==="admin"?"<small>"+ui("管理","Admin")+"</small>":""}</button>`).join("")}</div>
        <div class="pb-move">${rowButton("up",ui("上移","Up"),!at)}${rowButton("down",ui("下移","Down"),at===pages.length-1)}
          ${rowButton("remove",ui("删除","Remove"),pages.length===1)}</div>
        <div class="pb-add"><b>${ui("添加页面","Add a page")}</b>${Object.entries(types()).map(([k,title])=>rowButton("add-"+k,I("plus")+title,pages.length===8)).join("")}</div>`;
      for(const el of $("pb-side").querySelectorAll("[draggable]")) {
        el.ondragstart=e=>{drag=Number(el.dataset.idx);e.dataTransfer.setData("text/plain",String(drag));};
        el.ondragover=e=>{if(drag!=null)e.preventDefault();};
        el.ondrop=e=>{e.preventDefault();if(drag!=null)move(drag,Number(el.dataset.idx));};
        el.ondragend=()=>{drag=null;};
      }
    }
    function preview() {
      const p=chosen(), keys=p.columns.length?p.columns:defaults;
      const tab=root.querySelector('[data-pb="staff"]'), device=root.querySelector('[data-pb="mobile"]');
      tab.textContent=staff?ui("员工视角","Employee"):ui("管理员视角","Administrator");
      tab.setAttribute("aria-pressed",String(staff));
      device.textContent=mobile?ui("手机宽度","Phone"):ui("电脑宽度","Desktop");
      device.setAttribute("aria-pressed",String(mobile));
      const view=$("pb-view");
      view.classList.toggle("pb-mobile",mobile);
      const nav=`<div class="pb-tabs">${pages.map((item,i)=>allowed(item)?`<button data-pb="page" data-idx="${i}" aria-pressed="${i===at}">${esc(item.title||"—")}</button>`:"").join("")}</div>`;
      if (!allowed(p)) {
        view.innerHTML=nav+'<p class="pb-muted">'+ui("此页对员工不可见。点上方页签预览其他页。","Employees cannot open this page. Choose another tab.")+'</p>';return;
      }
      const active=p.filter==="all"?["open","attention","done"]:[p.filter];
      const sample=k=>{
        const f=fields.find(x=>x.name===k)?.display||{};
        return esc(({date:"2027-03-16",items:f.priced?"¥ 65.00":ui("2 件","2 items"),attachment:"DOC-12",select:f.options?.[0]})[f.control]||ui("示例","Sample"));
      };
      const stats=`<div class="pb-stats">${active.map((k,i)=>`<div><small>${filters()[k]}</small><strong>${[7,2,18][i]}</strong></div>`).join("")}</div>`;
      const graph=`<div class="pb-graph"><b>${ui("近 7 天提交","Last 7 days")}</b>
        <div>${[2,4,2,3,5,4,7].map(n=>`<i class="pb-col-${n}"></i>`).join("")}</div>
        ${p.group_by?"<small>"+ui("按","By ")+esc(labels.get(p.group_by))+ui("汇总","")+"</small>":""}</div>`;
      const board=`<div class="pb-board">${active.map((k,i)=>`<div><b>${filters()[k]}</b><article><strong>#${18-i}</strong>${keys.slice(0,3).map(k=>`<small>${esc(labels.get(k))} · ${sample(k)}</small>`).join("")}</article></div>`).join("")}</div>`;
      const list=`<div class="as-table"><table><thead><tr><th>${ui("申请","Request")}</th>${labelsOf(keys).map(v=>"<th>"+v+"</th>").join("")}</tr></thead>
        <tbody>${[18,17,16].map(i=>`<tr><td>#${i}</td>${keys.map(k=>"<td>"+sample(k)+"</td>").join("")}</tr>`).join("")}</tbody></table></div>`;
      view.innerHTML=nav+`<h3>${esc(p.title||"—")}</h3><small>${esc(p.description)}</small>
        <p class="pb-muted">${scopes()[p.scope]} · ${filters()[p.filter]}</p>${p.kind==="overview"?stats+graph+list:p.kind==="board"?board:list}`;
    }

    function settings() {
      const p=chosen();
      const selectField=(key,title,items)=>field(title,select("pb-"+key,items,p[key]));
      $("pb-settings").innerHTML=`<b>${ui("页面设置","Page settings")}</b>
        ${field(ui("页面名称","Page name"),`<input id="pb-title" maxlength="24" value="${esc(p.title)}">`)}
        ${field(ui("给使用者的说明","Instructions"),`<input id="pb-description" maxlength="140" value="${esc(p.description)}">`)}
        ${selectField("kind",ui("展示方式","View"),Object.entries(types()))}
        ${selectField("scope",ui("谁能查看","Access"),Object.entries(scopes()))}
        <small>${ui("页面只能收紧台账权限。员工始终看不到未共享的他人数据。","Pages can only narrow access to records.")}</small>
        ${selectField("filter",ui("包含的记录","Include"),Object.entries(filters()))}
        ${p.kind==="overview"?selectField("group_by",ui("分组统计","Group by"),[["",ui("只按状态和日期","Status and date only")],...groups.map(f=>[f.name,labels.get(f.name)])]):""}
        <div class="spread"><b>${ui("展示字段","Fields")}</b>${rowButton("reset",ui("跟随台账","Use defaults"),!p.columns.length)}</div>
        <small>${p.columns.length?ui("按勾选顺序展示，最多 8 列。","Selection order, up to 8."):ui("当前跟随台账。可单独调整此页。","Currently using record defaults.")}</small>
        <div class="pb-columns">${[...new Set([...p.columns,...labels.keys()])].map(k=>`<label><input type="checkbox" data-col="${esc(k)}" ${(p.columns.length?p.columns:defaults).includes(k)?"checked":""}>${esc(labels.get(k))}</label>`).join("")}</div>`;
      for(const key of ["title","description"]) $("pb-"+key).oninput=e=>{
        p[key]=e.target.value; sidebar();preview();warn("");
      };
      for(const key of ["kind","scope","filter","group_by"]) {
        const el=$("pb-"+key);
        if(el) el.onchange=()=>{p[key]=el.value;if(p.kind!=="overview")p.group_by="";draw();};
      }
      for(const input of root.querySelectorAll("[data-col]")) input.onchange=()=>{
        const next=new Set(p.columns.length?p.columns:defaults);
        if(input.checked)next.add(input.dataset.col);else next.delete(input.dataset.col);
        if(!next.size || next.size>8){input.checked=!input.checked;warn(ui("请选择 1 至 8 列。","Choose 1–8 columns."));return;}
        p.columns=[...next];settings();preview();warn("");
      };
    }
    function draw(){sidebar();preview();settings();warn("");}
    function move(i,n) {
      if(n>=0 && n<pages.length){
        pages.splice(n,0,pages.splice(i,1)[0]);at=n;draw();
      }
      drag=null;
    }
    root.onclick=e=>{
      const b=e.target.closest("[data-pb]");
      if(!b||busy)return;
      const action=b.dataset.pb;
      if(action==="staff") {staff=!staff;return preview();}
      if(action==="mobile") {mobile=!mobile;return preview();}
      if(action==="up"||action==="down")return move(at,at+(action==="up"?-1:1));
      if(action==="remove" && pages.length>1) {
        if(!fmConfirm(ui("从草稿移除该页？已有记录会保留。","Remove this draft page? Existing records stay intact.")))return;
        pages.splice(at,1);at=Math.min(at,pages.length-1);
      } else if(action==="page") at=Number(b.dataset.idx);
      else if(action==="reset") chosen().columns=[];
      else if(action.startsWith("add-") && pages.length<8){
        const p=preset(action.slice(4)),title=p.title;
        for(let i=2;pages.some(x=>x.title===p.title);i++)p.title=title+" "+i;
        p.id="p"+Date.now().toString(36);pages.push(p);at=pages.length-1;
      }
      draw();
    };
    $("pb-back").onclick=()=>{if(dismiss())onBack().catch(failure);};
    $("pb-save").onclick=async()=>{
      if(busy)return;
      const seen=new Set();
      for(const [i,p] of pages.entries()){
        p.title=p.title.trim();p.description=p.description.trim();
        if(!p.title||seen.has(p.title)){at=i;draw();$("pb-title").focus();return warn(ui("请输入不重复的页面名称。","Enter a unique page name."));}
        seen.add(p.title);
      }
      if(!pages.some(p=>p.scope!=="admin")) return warn(ui("至少保留一个员工可用页面。","Keep at least one page for employees."));
      busy=true;root.inert=true;
      try {await onSave(layout);} catch(e){if(root.isConnected)warn(e.message);else failure(e);}
      finally {busy=false;root.inert=false;}
    };
    draw();
  }
  return {open,suggested,summary};
})();
