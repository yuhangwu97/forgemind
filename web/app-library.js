"use strict";

// One personal catalog on the employee portal and the Studio home page.
// Only the server decides which apps and recent requests belong here.
const appLibrary = (() => {
  const t = (zh,en) => window.fmLang === "en" ? en : zh;
  const create = (tag, label, cls) => {
    const el = document.createElement(tag);
    el.textContent = label || "";
    if (cls) el.className=cls;
    return el;
  };
  const states = {
    waiting:t("审批中","In review"), rejected:t("已拒绝","Declined"),
    returned:t("待我修改","Needs edits"), failed:t("执行异常","Check result"),
    confirm:t("待办结","Awaiting completion"),overdue:t("已超期","Overdue"),check:t("待核对","Check required"),
    done:t("已取得回执","Receipts in"),running:t("执行中","Running"),pending:t("等待执行","Pending"),
    succeeded:t("已完成","Complete"), processing:t("执行中","Processing"),
    accepted:t("已受理","Accepted"), reconciled:t("已核对","Verified")
  };
  function mount(root, items, call) {
    if (!root) return;
    root.replaceChildren();
    root.classList.add("app-library");
    if (!items.length) {
      root.append(create("p",t("暂无可用应用。请联系管理员确认分发范围。","No apps available. Ask an admin to check your access.")));
      return;
    }
    const bar=create("div","","library-bar"), list=create("div","","library-list"),
      filters=create("div","","library-tabs"), query=create("input"), error=create("div","","library-error");
    let mode="all";
    query.type="search";
    query.placeholder=t("搜索已发布应用","Find a published app");
    query.setAttribute("aria-label", query.placeholder);
    error.setAttribute("role","alert");
    list.setAttribute("aria-live","polite");
    bar.append(filters,query);
    root.append(bar,error,list);
    const match = (a,key) => key==="all" || (key==="saved" ? a.favorite : !!a.recent);
    const tabs = [["all",t("全部","All")],["saved",t("收藏","Favorites")],["recent",t("最近使用","Recent")]];
    const buttons = tabs.map(([key])=>{
      const b=create("button");b.type="button";b.onclick=()=>{mode=key;render()};filters.append(b);return b;
    });
    function render(){
      tabs.forEach(([key,label],i)=>{
        buttons[i].setAttribute("aria-pressed",String(mode===key));
        buttons[i].textContent=label+"  "+items.filter(a=>match(a,key)).length;
      });
      const data=items.filter(a=>match(a,mode) && a.name.toLowerCase().includes(query.value.trim().toLowerCase()));
      data.sort((a,b)=>(mode==="recent"?0:Number(b.favorite)-Number(a.favorite)) || (b.recent||0)-(a.recent||0) || b.id-a.id);
      list.replaceChildren();
      if (!data.length) list.append(create("p",query.value ? t("没有匹配的应用","No matching apps")
        : mode==="saved"?t("点击应用右侧的星标，即可收藏。","Use the star on an app to save it."):t("提交申请后，常用应用会出现在这里。","Apps appear here after submission.")));
      for (const app of data) {
        const card=create("div","","library-card"),link=create("a",app.name,"library-open");
        const application="/app/"+app.id;
        link.href=application+(app.has_pages?"/records":"");link.translate=false;
        const star=create("button",app.favorite?"★":"☆","library-star");
        star.type="button";
        star.setAttribute("aria-pressed",String(app.favorite));
        star.title=(app.favorite?t("取消收藏","Unfavorite"):t("收藏","Favorite"))+" · "+app.name;
        star.setAttribute("aria-label",star.title);
        star.onclick=async()=>{
          star.disabled=true;error.textContent="";
          try{
            const result=await call("published/"+app.id+"/favorite","PUT",{favorite:!app.favorite});
            app.favorite=result.favorite;render();
          } catch(e) {error.textContent=e.message;star.disabled=false;}
        };
        const row=create("div","","library-info");
        row.append(create("small","v"+app.version));
        if(app.has_workspace) {
          const records=create("a",app.has_pages?t("填写申请","Apply"):t("业务台账","Records"));
          records.href=application+(app.has_pages?"":"/records");
          if(app.handoff_only&&app.has_pages) records.hidden=true;
          row.append(records);
        }
        if(app.run) {
          const progress=create("a","#"+app.run+" · "+(states[app.status]||t("查看进度","View progress")));
          progress.href=application+"?request="+app.run;
          if(app.status==="returned") progress.className="needs-update";
          row.append(progress);
        } else row.append(create("small",app.handoff_only?t("从上一步进入","From previous step"):t("打开办理","Open app")));
        card.append(link,star,row);list.append(card);
      }
    }
    query.oninput=render;
    render();
  }
  return {mount};
})();
