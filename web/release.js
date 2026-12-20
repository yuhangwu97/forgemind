"use strict";
// All writes stay on the existing admin publication endpoint. A review
// request never contains a client-supplied replacement flow.
const releaseDesk=(()=>{
  const latest=w=>w.release?.history[0];
  const pending=w=>latest(w)?.status==="pending"?latest(w):undefined;
  const admin=()=>state.me.role==="admin";
  const labels=()=>({
    pending:ui("待发布审核","Awaiting release"),returned:ui("已退回","Returned"),
    superseded:ui("版本已变化","Outdated"),published:ui("已发布","Published"),
  });
  function shelf(flows){
    const list=flows.filter(w=>pending(w)||latest(w)?.status==="returned"||latest(w)?.status==="superseded");
    if(!list.length)return "";
    const rows=list.map(w=>{
      const r=latest(w);
      return '<div class="release-row"><div class="grow"><b>'+esc(w.flow.name)+' · v'+r.version+
        '</b><small>'+labels()[r.status]+' · '+esc(r.author)+' · '+esc(r.decision||r.note)+'</small></div>'+
        btn(admin()&&pending(w)?ui("审核发布","Review"):ui("查看草稿","View draft"),"chevron-right","release-open:"+w.id,"border")+'</div>';
    }).join("");
    return '<details class="release-shelf" '+(list.some(pending)?"open":"")+'><summary>'+
      ui("应用发布","Releases")+" · "+list.length+"</summary>"+rows+"</details>";
  }
  function history(w){
    const rows=w.release?.history||[];
    return rows.length?'<details class="release-history"><summary>'+ui("近期发布申请","Recent release requests")+'</summary>'+
      rows.map(r=>'<p>v'+r.version+" · "+esc(r.author)+" · "+new Date(r.requested*1000).toLocaleString()+" · "+
        labels()[r.status]+"<br>"+esc(r.note)+(r.decision?"<br>"+ui("退回意见 · ","Reason · ")+esc(r.decision):"")+"</p>").join("")+"</details>":"";
  }
  function checklist(w){
    const r=w.release||{}, request=pending(w),nodes=w.flow.graph?.nodes||[];
    const ids=new Set(nodes.flatMap(n=>n.tool_ids||[n.tool_id]).filter(Boolean));
    for (const step of w.flow.delivery || []) ids.add(step.tool_id);
    const bound=[...ids].map(id=>registeredTool(id));
    const trial={confirm:ui("等待经办人办结","Awaiting completion"),overdue:ui("后续操作超期","Overdue"),check:ui("后续操作待核对","Verify follow-up"),succeeded:ui("已完成","Completed"),failed:ui("失败","Failed"),waiting:ui("待审批","Awaiting approval"),
      rejected:ui("未通过","Declined"),processing:ui("处理中","Processing")}[r.trial]||ui("暂无记录","Not run yet");
    const affected=[r.in_flight&&ui(r.in_flight+" 份在途申请",r.in_flight+" open requests"),
      r.linked&&ui(r.linked+" 个上游入口",r.linked+" upstream apps"),
      r.automations&&ui(r.automations+" 个自动任务",r.automations+" automations")].filter(Boolean);
    const impacts=affected.length?'<p class="release-warning">'+ui("重新发布将影响 ","Publishing affects ")+affected.join(" · ")+
      ui("。请先办结在途申请，换版后重新关联。",". Finish open work and reconnect after publishing.")+"</p>":"";
    const detail=bound.map(t=>{
      const flag=!t || (t.requires_token&&!t.has_token)?ui("缺少连接或授权","Missing access"):
        t.connection?.state==="error"?ui("续期失败，请重新连接","Renewal failed. Reconnect"):
        t.connection?.state==="due"?ui("下次使用时续期","Renews on demand"):
        t.method!=="GET"?ui("审批后写入","Write after approval"):
        !t.last_probe?ui("尚未验证查询","Not checked"):t.last_probe.ok?ui("查询已验证","Verified"):ui("查询验证失败","Check failed");
      return '<span>'+esc(t?.name||"—")+' · '+flag+"</span>";
    }).join("");
    const stages=nodes.find(n=>n.kind==="approval")?.stages||[];
    return '<div class="release-check">'+(request?'<p><b>'+esc(request.author)+' · '+ui("申请发布","Release request")+'</b><br>'+esc(request.note)+'</p>':"")+
      '<strong>'+ui("发布前核对","Preflight")+'</strong><div>'+ui("本版最近试运行 · ","Last trial · ")+trial+"</div>"+
      (stages.length?'<div>'+stages.map(s=>esc(s.label)+(state.me.team?" · "+esc(s.reviewers?.length?ui("会签 ","Joint ")+s.reviewers.join(" / "):s.reviewer==="@manager"?ui("直属主管","Line manager"):s.reviewer||ui("任一审批员","Any reviewer")):"")).join(" → ")+'</div>':"")+
      (detail?'<div class="release-ops">'+detail+"</div>":"")+deliveryDesk.releaseSummary(w)+applicationStudio.preflight(w)+impacts+history(w)+"</div>";
  }
  function success(w){
    const link="/app/"+w.id+(w.flow.workspace?.pages?.length?"/records":"");
    showDialog(ui("应用已发布","Published"),'<h2>'+esc(w.flow.name)+" · v"+w.version+'</h2><p class="desc">'+
      (entry.handoff_only?ui("员工从上一步回执继续办理。","Start from the preceding receipt."):
        ui("授权同事已可从「我的应用」办理，链接仅在能访问本工作区的网络内有效。","Available in My apps. This link requires access to your workspace network."))+
      '</p><a class="blue" href="'+link+'" target="_blank" rel="noopener">'+ui("打开应用","Open app")+' ↗</a>',
      btn(ui("复制链接","Copy link"),"copy","appUrl:"+w.id,"border")+btn(ui("完成","Done"),"","close","primary"));
  }
  function footer(w){
    return (pending(w)?btn(ui("退回修改","Return"),"","release-return","border"):"")+
      btn(pending(w)?ui("同意并发布","Approve & publish"):ui("确认发布","Publish"),"upload","on","primary");
  }
  function open(returning){
    if(dirty)throw Error(ui("请先保存修改。","Save changes first."));
    const waiting=pending(entry)&&!returning;
    showDialog(returning?ui("退回发布申请","Return release request"):ui("申请发布","Request release"),
      '<h2>'+esc(f.name)+" · v"+entry.version+"</h2>"+checklist(entry)+
      (waiting?'<p>'+ui("管理员可从业务工作台处理。更改草稿后需要重新申请。","Review is pending. Changes require a new request.")+'</p>':
      field(returning?ui("需要修改的内容","What needs to change"):ui("用途、试运行结果和使用范围","Purpose, trial and audience"),
        '<textarea id="release-note" rows="3" maxlength="400" required></textarea>',
        ui("内容对工作区设计人员可见，请勿填写凭据或客户隐私。","Visible to workspace editors. Omit credentials and personal data."))),
      btn(ui("关闭","Close"),"","close","border")+(waiting?"":btn(returning?ui("确认退回","Return"):ui("提交管理员审核","Submit for review"),"send",returning?"release-decline":"release-send","primary")));
  }
  async function action(a){
    if(!a.startsWith("release-"))return false;
    if(dirty)throw Error(ui("请先保存修改。","Save changes first."));
    if(a.startsWith("release-open:")){
      const id=Number(a.split(":")[1]);
      if (!canReplaceInput("")) return true;
      await refresh(id);
      if(entry.id!==id)throw Error(ui("草稿已变化，请刷新。","Draft changed. Refresh."));
      mode="graph"; setTestInput("");
      await navigate(1);
      if(admin()&&pending(entry))publication();
      else if(!admin())open(false);
    }
    if(a==="release-submit"||a==="release-return")open(a==="release-return");
    if(a==="release-send"||a==="release-decline"){
      const note=$("release-note").value.trim(), decline=a==="release-decline";
      if(!note)throw Error(ui("请填写说明。","Enter a note."));
      await api("/flows/"+entry.id+(decline?"/return-release":"/release-review"),"POST",
        decline?{note,review:pending(entry).id}:{version:entry.version,previous:entry.published_revision||"",note});
      $("dialog").close(); await refresh(); await navigate(13);
      notify(decline?ui("已退回修改","Returned"):ui("已提交发布申请","Submitted for review"));
    }
    return true;
  }
  return {pending,shelf,checklist,footer,success,action};
})();
