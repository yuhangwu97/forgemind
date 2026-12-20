"use strict";

// The receipt endpoint projects just the public name, status and reference.
const deliveryProgress = (() => {
  function render(host, progress) {
    if (!progress.steps?.length) return;
    const t = (zh,en) => window.fmLang==="en" ? en : zh;
    const section = document.createElement("section");
    const caption = document.createElement("strong");
    caption.textContent = t("系统执行回执","System receipts");
    section.append(caption);
    const list = document.createElement("ol");
    list.className="review-steps fulfillment";
    for (const step of progress.steps) {
      const row=document.createElement("li");
      const state=({done:t("已取得回执","Receipt received"),check:t("待管理员核对","Needs verification"),
        pending:t("未开始","Pending"),running:t("执行中","Running")})[step.status];
      row.className = step.status==="done" ? "done" : step.status==="pending" ? "" : "active";
      row.textContent=[step.name, state, step.reference].filter(Boolean).join(" · ");
      list.append(row);
    }
    section.append(list);
    if (progress.status==="check") {
      const hint=document.createElement("p");
      hint.textContent=t("主单已创建，请等待管理员核对后续操作，无需重新提交。","The main record exists. Wait for verification without submitting again.");
      section.append(hint);
    }
    host.append(section);
  }
  return {render};
})();
