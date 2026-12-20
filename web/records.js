"use strict";
(()=>{
  const id=Number(location.pathname.split("/")[2]), $=s=>document.getElementById(s);
  const text=(el,v)=>{el.textContent=v;return el;};
  const node=(tag,v,cls)=>{const el=document.createElement(tag);if(cls)el.className=cls;return text(el,v??"");};
  const states={"":"全部状态",waiting:"审批中",returned:"退回补充",rejected:"未通过",processing:"处理中",pending:"待执行",running:"执行中",confirm:"待办结",overdue:"已超期",check:"待核对",accepted:"已受理",failed:"执行异常",done:"已通过或办结"};
  const date=t=>new Date(t*1000).toLocaleString("zh-CN",{hour12:false});
  let offset=0,seq=0,timer,detailSeq=0;
  for(const [state,label] of Object.entries(states)) $("status").add(new Option(label,state));
  const field=(data,k)=>data.fields.find(f=>f.name===k)||{name:k};
  const caption=(data,k)=>inputFields.label({name:k,display:field(data,k)});
  function cell(r,data,k) {
    const v=r.values[k];
    if (v===undefined || v===null || v==="") return "—";
    return Array.isArray(v)?inputFields.reviewValue(field(data,k),v):String(v);
  }
  async function get(params) {
    const res=await fetch("/api/published/"+id+"/records?"+new URLSearchParams(params),{headers:{"X-ForgeMind":"1"}});
    if(res.status===401){location.reload();throw Error("请重新登录");}
    const v=await res.json();
    if(!res.ok)throw Error(res.status===404?"台账已关闭或你没有访问权限。":v.error||"暂时无法加载");
    return v;
  }
  const status=(r,data)=>node("span",r.status==="waiting"?data.stages[r.stage]||states.waiting:
    r.status==="done"?"已完成":states[r.status]||r.status,"as-state "+r.status);
  async function detail(run) {
    const order=++detailSeq,host=$("content");
    text($("heading"),"申请 #"+run);
    text(host,"读取中…");$("detail").showModal();
    try {
      const data=await get({run});
      if(order!==detailSeq)return;
      const row=data.items[0];
      if(!row)throw Error("当前版本已更改，或你没有查看这条记录的权限。");
      const info=node("div","","as-bar");
      info.append(status(row,data),node("small",[row.owner,date(row.created)].filter(Boolean).join(" · ")));
      const dl=node("dl");
      for(const k of data.details) {
        if (row.shared && !Object.hasOwn(row.values,k))continue;
        dl.append(node("dt",caption(data,k)),node("dd",cell(row,data,k)));
      }
      host.replaceChildren(info,dl);
      if(row.shared) host.append(node("p","此处仅显示同部门可见信息。"));
      if(row.delivery) {
        host.append(node("h3","执行进度 · "+(row.record_id||"")));
        let group=0;
        for(const item of row.delivery.steps) {
          if(!item.parallel) group++;
          const line=node("div","","as-receipt");
          const deadline=item.due_at&&["confirm","overdue"].includes(item.status)?"截止 "+date(item.due_at):"";
          line.append(node("b","第 "+group+" 组 · "+item.name),node("span",item.status==="done"?(item.completed_at?"已办结":"已取得回执"):states[item.status]||item.status),node("small",[item.reference,deadline].filter(Boolean).join(" · ")));
          host.append(line);
        }
      }
      if(row.mine) {
        const a=node("a","查看完整申请进度 ↗");
        a.href="/app/"+id+"?request="+run;
        host.append(a);
      }
    } catch(e){if(order===detailSeq)text(host,e.message);}
  }
  function show(data) {
    text($("scope"),data.admin?"工作区管理":data.sharing?"本人和同部门共享":"仅本人");
    text($("title"),data.name);
    text($("version"),"业务台账  /  已发布 v"+data.version);
    document.title=data.name+" · 业务台账";
    $("new").hidden=data.handoff_only;
    $("new").href="/app/"+id;
    $("only").hidden=!data.sharing&&!data.admin;
    text($("count"),"共 "+data.total+" 笔");
    const scroll=node("div","","as-table");
    const table=node("table"), head=table.createTHead().insertRow();
    for(const v of ["申请编号","办理状态",...data.columns.map(k=>caption(data,k)),"提交时间"])head.append(node("th",v));
    const body=table.createTBody();
    for(const row of data.items) {
      const tr=body.insertRow(), button=node("button","#"+row.id,"as-number");
      button.onclick=()=>detail(row.id);
      tr.insertCell().append(button);
      tr.insertCell().append(status(row,data));
      for(const k of data.columns){
        const v=cell(row,data,k);
        const td=text(tr.insertCell(),v);
        td.title=v;
      }
      text(tr.insertCell(),date(row.created));
      tr.onclick=e=>{if(!e.target.closest("button")) detail(row.id);};
    }
    scroll.append(table);
    $("list").replaceChildren(scroll);
    if(!data.items.length)$("list").append(node("p",offset||$("query").value||$("status").value?"没有符合条件的申请。":"本版还没有可查看的申请。","as-none"));
    $("pager").hidden=!offset&&data.total<=25;
    $("prev").disabled=!offset;
    $("next").disabled=offset+25>=data.total;
    text($("pager").querySelector("small"),"第 "+(offset/25+1)+" 页");
    text($("notice"),"仅显示本次发布的记录。历史审批进度可在原应用的「我的申请」查看。");
  }
  function load(page=0,delay=0) {
    clearTimeout(timer);
    const current=++seq;
    offset=page;
    text($("count"),"正在加载…");
    timer=setTimeout(async()=>{
      try {
        const data=await get({q:$("query").value.trim(),offset,status:$("status").value,mine:$("mine").checked});
        if (current===seq) show(data);
      } catch(e){
        if(current===seq){text($("list"),e.message);text($("count"),"");text($("title"),"业务台账");$("new").hidden=true;}
      }
    },delay);
  }
  $("query").oninput=()=>load(0,180);
  $("status").onchange=$("mine").onchange=()=>load();
  $("refresh").onclick=()=>load(offset);
  $("next").onclick=()=>load(offset+25);
  $("prev").onclick=()=>load(Math.max(0,offset-25));
  $("close").onclick=()=>$("detail").close();
  $("detail").onclose=()=>{detailSeq++;$("content").replaceChildren();};
  window.addEventListener("pageshow",e=>{if(e.persisted){$("detail").close();load();}});
  load();
})();
