"use strict";

(() => {
  const id = Number(location.pathname.split("/")[2]);
  const app = "/app/" + id;
  const $ = s => document.getElementById(s);
  const node = (tag, value, cls) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    el.textContent = value ?? "";
    return el;
  };
  const states = {
    waiting:"审批中", returned:"退回补充", rejected:"未通过", processing:"处理中",
    pending:"待执行", running:"执行中", confirm:"待办结", overdue:"已超期",
    check:"待核对", accepted:"已受理", failed:"执行异常", done:"已通过或办结",
  };
  const groups = {open:"办理中", attention:"需关注", done:"已结束"};
  const types = {list:"记录列表", board:"办理看板", overview:"数据概览"};
  const date = t => new Date(t*1000).toLocaleString("zh-CN", {hour12:false});
  const field = (data,k) => data.fields.find(f=>f.name===k) || {name:k};
  const caption = (data,k) => inputFields.label({name:k, display:field(data,k)});
  const bucket = status => ["returned","check","failed","overdue"].includes(status) ? "attention" :
    ["done","rejected"].includes(status) ? "done" : "open";
  let offset=0, seq=0, timer, detailSeq=0;

  function cell(row,data,k) {
    if (!Object.hasOwn(row.values,k)) return "—";
    const v=row.values[k];
    if (v===null || v==="") return "—";
    return Array.isArray(v) ? inputFields.reviewValue(field(data,k),v) || "—" : String(v);
  }

  // All lookups, including drawer details, use the current server-checked page.
  // Only page IDs enter navigation history. Filters stay local to this view.
  async function get(params) {
    const res=await fetch("/api/published/"+id+"/records?"+new URLSearchParams(params),{
      headers:{"X-ForgeMind":"1"},
    });
    if (res.status===401) { location.reload(); throw Error("请重新登录"); }
    if (res.status===404 || res.status===403) throw Error("页面已变更或你暂时没有查看权限。");
    const data=await res.json();
    if (!res.ok) throw Error(data.error || "暂时无法加载，请刷新重试。");
    return data;
  }

  function badge(row,data) {
    const label = row.status==="waiting" ? data.stages[row.stage] || states.waiting :
      row.status==="done" ? "已完成" : states[row.status] || row.status;
    return node("span",label,"as-state "+row.status);
  }

  async function detail(row,page) {
    const order=++detailSeq, host=$("content");
    $("heading").textContent="申请 #"+row.id;
    host.textContent="读取中…";
    $("detail").showModal();
    $("detail").scrollTop=0;
    try {
      const data=await get({run:row.id,page});
      if (order!==detailSeq) return;
      const item=data.items[0];
      if (!item || item.id!==row.id || data.page!==page)
        throw Error("这条记录已不在当前页面范围内，请关闭详情并刷新。");
      const info=node("div","","as-bar");
      info.append(badge(item,data),node("small",[item.owner,date(item.created)].filter(Boolean).join(" · ")));
      host.replaceChildren(info);
      const dl=node("dl");
      for (const k of data.details) {
        if (item.shared && !Object.hasOwn(item.values,k)) continue;
        dl.append(node("dt",caption(data,k)),node("dd",cell(item,data,k)));
      }
      if (dl.childElementCount) host.append(dl);
      if (item.shared) host.append(node("p","此处仅显示同部门可见信息。"));
      if (item.delivery) {
        if (item.record_id) host.append(node("h3","业务单号 · "+item.record_id));
        deliveryProgress.render(host,item.delivery);
      }
      if (item.mine) {
        const a=node("a","查看完整申请进度 →");
        a.href=app+"?request="+item.id;
        host.append(a);
      }
    } catch (e) {
      if (order===detailSeq) host.textContent=e.message;
    }
  }

  function table(data) {
    const scroll=node("div","","as-table");
    const table=node("table"), head=table.createTHead().insertRow();
    for (const title of ["申请编号","办理状态",...data.columns.map(k=>caption(data,k)),"提交时间"])
      head.append(node("th",title));
    const body=table.createTBody();
    for (const row of data.items) {
      const tr=body.insertRow(), button=node("button","#"+row.id,"as-number");
      button.onclick=()=>detail(row,data.page);
      tr.insertCell().append(button);
      tr.insertCell().append(badge(row,data));
      for (const k of data.columns) {
        const value=cell(row,data,k), td=tr.insertCell();
        td.textContent=td.title=value;
      }
      tr.insertCell().textContent=date(row.created);
      tr.onclick=e=>{ if (!e.target.closest("button")) detail(row,data.page); };
    }
    scroll.append(table);
    return scroll;
  }

  function board(data,page) {
    // Counts on board columns describe the cards shown on this page only.
    const board=node("div","","board");
    const selected=$("status").value ? bucket($("status").value) : page.filter;
    const lanes=selected==="all" ? Object.keys(groups) : [selected];
    if (lanes.length===1) board.classList.add("single");
    for (const key of lanes) {
      const rows=data.items.filter(item=>bucket(item.status)===key);
      const lane=node("div","","lane "+key);
      const title=node("h2",groups[key]);
      title.append(node("span",rows.length));
      const cards=node("div","","cards");
      for (const row of rows) {
        const card=node("button","","ticket"), head=node("span","","as-bar");
        head.append(node("b","#"+row.id),badge(row,data));
        card.append(head);
        for (const k of data.columns) {
          if (row.shared && !Object.hasOwn(row.values,k)) continue;
          const line=node("span","","ticket-field");
          line.append(node("small",caption(data,k)),node("span",cell(row,data,k)));
          card.append(line);
        }
        const who = row.mine ? "本人" : row.shared ? "部门共享" : row.owner;
        card.append(node("small",[who,date(row.created)].filter(Boolean).join(" · "),"ticket-footer"));
        card.onclick=()=>detail(row,data.page);
        cards.append(card);
      }
      if (!rows.length) cards.append(node("small","本页暂无申请","lane-empty"));
      lane.append(title,cards);
      board.append(lane);
    }
    return board;
  }

  function trend(days) {
    const chart=node("section","","plot");
    const total=days.reduce((n,d)=>n+d.count,0);
    const title=node("h2","近 7 天提交");
    title.title="按北京时间统计每天提交的申请";
    title.append(node("small","共 "+total+" 笔"));
    const bars=node("div","","bars");
    const max=Math.max(1,...days.map(d=>d.count));
    for (const day of days) {
      const col=node("div","","day");
      const bar=node("span","","bar");
      bar.style.height=(day.count*100/max)+"%";
      const track=node("div","","track");
      track.append(bar);
      col.append(node("b",day.count),track,node("small",day.day.slice(5).replace("-","/")));
      bars.append(col);
    }
    chart.append(title,bars);
    return chart;
  }

  function distribution(data) {
    const chart=node("section","","plot");
    const title=node("h2",data.group_label ? data.group_label+"分布" : "办理状态分布");
    const entries=data.group_label ? data.group_counts :
      Object.entries(data.counts).map(([key,count])=>({status:key,label:states[key]||key,count})).sort((a,b)=>b.count-a.count);
    if (entries.length) title.append(node("small",data.group_label ? "仅统计有值的前 8 项" : "点击状态筛选"));
    chart.append(title);
    const rows=node("div","","ranking");
    const max=Math.max(1,...entries.map(d=>d.count));
    for (const {label,count,status} of entries) {
      const row=node(status ? "button" : "div","","rank");
      if (status) {
        row.setAttribute("aria-pressed",String($("status").value===status));
        row.onclick=()=>{
          $("status").value=$("status").value===status ? "" : status;
          load();
        };
      }
      const name=node("span",label||"未填写");
      name.title=name.textContent;
      const track=node("span","","track");
      const bar=node("span","","bar");
      bar.style.width=(count*100/max)+"%";
      track.append(bar);
      row.append(name,track,node("b",count));
      rows.append(row);
    }
    if (!entries.length) rows.append(node("small","暂无可统计的记录。"));
    chart.append(rows);
    return chart;
  }

  function overview(data,page) {
    const metrics=node("section","","metrics");
    const counts=data.counts;
    const add=(key,label,n)=>{
      const card=node("div","","metric "+key);
      card.append(node("span",label),node("strong",n||0));
      metrics.append(card);
    };
    // A preset such as "需关注" hides other groups. Showing zero for those
    // groups would misrepresent the number of applications in the workspace.
    if (page.filter==="attention") {
      for (const key of ["overdue","check","returned","failed"]) add("attention",states[key],counts[key]);
    } else if (page.filter==="open") {
      add("open",groups.open,data.total);
      add("open",states.waiting,counts.waiting);
      add("open",states.confirm,counts.confirm);
      add("open","其他处理中",data.total-(counts.waiting||0)-(counts.confirm||0));
    } else if (page.filter==="done") {
      add("total",groups.done,data.total);
      add("done",states.done,counts.done);
      add("total",states.rejected,counts.rejected);
    } else {
      const totals={open:0,attention:0,done:0};
      for (const [status,n] of Object.entries(counts)) totals[bucket(status)]+=n;
      add("total",filtered() ? "筛选结果" : "申请总数",data.total);
      for (const [key,label] of Object.entries(groups)) add(key,label,totals[key]);
    }
    const charts=node("div","","charts");
    charts.append(trend(data.trend),distribution(data));
    $("insights").replaceChildren(metrics,charts);
  }


  function navigation(data,page) {
    const nav=$("pages");
    const links=data.pages.map(p=>{
      const link=node("a",p.title);
      link.href="#"+encodeURIComponent(p.id);
      link.title=p.title+" · "+types[p.kind];
      if (p.id===page.id) link.setAttribute("aria-current","page");
      return link;
    });
    const scroll=nav.scrollLeft;
    nav.replaceChildren(...links);
    nav.scrollLeft=scroll;
    const selected=nav.querySelector('[aria-current="page"]');
    if (selected && nav.scrollWidth>nav.clientWidth) {
      const visible=nav.getBoundingClientRect(), box=selected.getBoundingClientRect();
      if (box.left<visible.left) nav.scrollLeft+=box.left-visible.left;
      else if (box.right>visible.right) nav.scrollLeft+=box.right-visible.right;
    }
    $("scope").textContent=page.scope==="mine" ? "仅本人" :
      data.admin ? "工作区管理" : data.sharing ? "本人和同部门共享" : "仅本人";
    $("title").textContent=data.name;
    $("version").textContent="已发布 v"+data.version;
    document.title=data.name+" · "+page.title;
    $("new").hidden=data.handoff_only;
    $("new").href=app;
    const desc=$("description");
    const audience={mine:"仅本人",admin:"仅管理员"}[page.scope];
    desc.textContent=[audience,groups[page.filter],page.description].filter(Boolean).join(" · ");
    desc.hidden=!desc.textContent;
  }

  function filters(data,page) {
    const status=$("status"), current=status.value;
    status.replaceChildren(new Option(groups[page.filter] || "全部状态",""));
    for (const [key,label] of Object.entries(states)) {
      if (page.filter==="all" || bucket(key)===page.filter) status.add(new Option(label,key));
    }
    status.value=current;
    if (status.selectedIndex<0) status.value="";
    $("only").hidden=page.scope==="mine" || (!data.sharing && !data.admin);
    $("count").textContent="共 "+data.total+" 笔";
    $("clear").hidden=!filtered();
  }
  function filtered() {
    return !!($("query").value.trim() || $("status").value || $("mine").checked);
  }
  function reset() {
    $("query").value="";
    $("status").value="";
    $("mine").checked=false;
  }

  function show(data) {
    const page=data.pages.find(p=>p.id===data.page);
    if (!page) throw Error("该页面已变更，请返回应用首页。");
    $("problem").hidden=true;
    $("workspace").hidden=false;
    navigation(data,page);
    filters(data,page);
    const isBoard=page.kind==="board", isOverview=page.kind==="overview";
    $("insights").hidden=!isOverview;
    if (isOverview) overview(data,page);
    else $("insights").replaceChildren();
    const list=$("list");
    list.replaceChildren();
    if (isOverview || isBoard) {
      const title=node("h2",isBoard?"办理进度":"申请明细");
      if (isBoard) title.append(node("small",data.total>25?"按本页记录分组，点击卡片查看详情":"点击卡片查看详情"));
      list.append(title);
    }
    if (data.items.length) {
      list.append(isBoard ? board(data,page) : table(data));
    } else {
      list.append(node("div",filtered() ? "没有符合条件的申请，试试清除筛选。" :
        "当前页面暂无可查看的申请。","as-none"));
    }
    $("pager").hidden=!offset && data.total<=25;
    $("prev").disabled=!offset;
    $("next").disabled=offset+25>=data.total;
    $("pager").querySelector("small").textContent="第 "+(offset/25+1)+" 页";
    $("notice").textContent="仅显示本次发布后的申请。历史审批进度可在原应用的「我的申请」查看。";
  }

  function clearView() {
    $("detail").close();
    detailSeq++;
    $("workspace").hidden=true;
    $("problem").hidden=true;
    $("new").hidden=true;
    $("description").hidden=true;
    $("scope").textContent=$("version").textContent="";
    $("title").textContent="正在加载…";
    document.title="业务台账 · ForgeMind";
    for (const name of ["pages","description","list","content","insights"]) $(name).replaceChildren();
  }

  function load(start=0,delay=0) {
    clearTimeout(timer);
    const current=++seq;
    offset=start;
    $("count").textContent="正在加载…";
    $("workspace").setAttribute("aria-busy","true");
    timer=setTimeout(async()=>{
      try {
        const params={q:$("query").value.trim(),offset,status:$("status").value,mine:$("mine").checked};
        if (location.hash) params.page=decodeURIComponent(location.hash.slice(1));
        const data=await get(params);
        if (current!==seq) return;
        if (start && !data.items.length) return load();
        show(data);
      } catch (e) {
        if (current!==seq) return;
        clearView();
        $("title").textContent="暂时无法查看";
        $("message").textContent=e.message;
        $("problem").hidden=false;
      } finally {
        if (current===seq) $("workspace").removeAttribute("aria-busy");
      }
    },delay);
  }

  function openPage() {
    // A page named "list" or "mine" can also be a DOM fragment target.
    // Restore the page header after browser fragment navigation.
    window.scrollTo(0,0);
    clearView();
    reset();
    load();
  }
  $("home").href=app+"/records";
  $("query").oninput=()=>load(0,180);
  $("status").onchange=$("mine").onchange=()=>load();
  $("refresh").onclick=()=>load(offset);
  $("clear").onclick=()=>{ reset();load(); };
  $("next").onclick=()=>load(offset+25);
  $("prev").onclick=()=>load(Math.max(0,offset-25));
  $("close").onclick=()=>$("detail").close();
  $("detail").onclose=()=>{detailSeq++;$("content").replaceChildren();};
  window.addEventListener("hashchange",openPage);
  window.addEventListener("pageshow",e=>{if(e.persisted)openPage();});
  openPage();
})();
