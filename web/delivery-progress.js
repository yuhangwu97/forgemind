"use strict";

// Only public names, groups, receipt IDs, deadlines and completion status.
// Never render callback credentials, internal instructions or operator notes.
const deliveryProgress = (() => {
  function render(host, progress) {
    if (!progress.steps?.length) return;
    const en=window.fmLang==="en";
    const t = (zh,english) => en ? english : zh;
    const section = document.createElement("section");
    const caption = document.createElement("strong");
    const count=progress.steps.filter(p=>["done","skipped"].includes(p.status)).length;
    caption.textContent = t("后续办理进度","Follow-up progress")+" · "+count+"/"+progress.steps.length;
    section.append(caption);
    const list = document.createElement("ol");
    list.className="review-steps fulfillment";
    let group=0;
    for (const step of progress.steps) {
      if (!step.parallel) group++;
      const row=document.createElement("li");
      const state=({done:step.confirm?t("已确认办结","Confirmed"):t("已取得回执","Receipt received"),
        skipped:t("不符合条件，已跳过","Skipped by rule"),scheduled:t("等待定时启动","Scheduled"),
        check:t("待管理员核对","Needs verification"),
        confirm:t("待确认办结","Awaiting completion"),
        overdue:t("超期，待管理员核实","Overdue, awaiting verification"),
        pending:t("未开始","Pending"),running:t("执行中","Running")})[step.status];
      row.className = ["done","skipped"].includes(step.status) ? "done" : step.status==="pending" ? "" : "active";
      const time=step.status==="scheduled"&&step.start_at ?
        t("计划启动 ","Scheduled ")+new Date(step.start_at*1000).toLocaleString(en?"en-GB":"zh-CN",{hour12:false}) :
        step.due_at && step.status!=="done" ?
        t("截止 ","Due ")+new Date(step.due_at*1000).toLocaleString(en?"en-GB":"zh-CN",{hour12:false}) : "";
      row.textContent=[t("第 "+group+" 组","Group "+group),step.name,state,step.reference,time].filter(Boolean).join(" · ");
      list.append(row);
    }
    section.append(list);
    const hints={
      check:t("主单已创建，请等待管理员核对后续操作，无需重新提交。","The main record exists. Wait for verification without submitting again."),
      confirm:t("任务已送达，正在等待办结确认。同一组全部完成后才会继续。","Work was assigned. All tasks in the group must finish before the next starts."),
      overdue:t("办结已超期，请联系管理员核实。已有的回执仍然有效，无需重复申请。","Completion is overdue. Ask an administrator to verify it without reapplying."),
    };
    if (hints[progress.status]) {
      const hint=document.createElement("p");
      hint.textContent=hints[progress.status];
      section.append(hint);
    }
    host.append(section);
  }
  return {render};
})();
