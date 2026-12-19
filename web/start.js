"use strict";

// Offer a first run without taking returning users out of their workspace.
const quickStart = (() => {
  const key = "fm.skipQuickStart";
  const previousSelection = localStorage.getItem("selected");
  function firstVisit() {
    return (
      !location.hash &&
      !previousSelection &&
      !localStorage.getItem(key) &&
      state.me.role === "admin" &&
      !tools.length &&
      !state.docs.length &&
      state.flows.length === 2 &&
      state.flows.every(
        (w, i) => w.id === i + 1 && w.version === 1 && !w.published,
      )
    );
  }
  function dismiss() {
    localStorage.setItem(key, "1");
  }

  const { normal, low, missing } = orderPractice.orders;
  const cases = [normal, low, missing];
  let selected = normal;
  const quantity = ({ stock }) =>
    stock == null
      ? ui("查无订单", "No match")
      : ui(stock + " 件", stock + " units");
  function label(item) {
    if (item === missing) return ui("订单不存在", "Order not found");
    return item === low ? ui("库存不足", "Low stock") : ui("库存充足", "In stock");
  }

  function diagram() {
    const node = (icon, title, extra = "") =>
      `<div class="start-node">${I(icon)}<b>${title}</b>${extra ? `<span>${extra}</span>` : ""}</div>`;
    const next = ' <span class="start-wire"></span> ';
    return `<div class="start-path">
       ${node("search", ui("查询订单", "Find order"), selected.id)}
       ${next}
       ${
         selected === missing
           ? node("flag", ui("未找到订单，结束", "No match · stop"))
           : node("box", ui("查询库存", "Check stock"), quantity(selected)) +
             next +
             node("list-tree", ui("库存低于 5 件？", "Fewer than 5 units?")) +
             `<div class="start-split">
          <div class="${selected === low ? "is-route" : ""}"><span>${ui("是", "Yes")}</span>${node("circle-check", ui("人工审批", "Review"))}</div>
          <div class="${selected === normal ? "is-route" : ""}"><span>${ui("否", "No")}</span>${node("flag", ui("返回库存", "Return stock"))}</div>
        </div>`
       }
    </div>`;
  }

  function render() {
    const installed = orderPractice.select(tools);
    const available = state.me.role === "admin" || installed;
    const link = (
      action,
      icon,
      title,
      desc,
    ) => `<button data-do="${action}" class="start-task">
      ${I(icon)}<span><b>${title}</b><small>${desc}</small></span>${I("chevron-right")}</button>`;
    const hint =
      state.me.role === "admin" && !installed
        ? ui(
            "会添加缺少的本地练习工具，保存草稿和运行记录。",
            "Adds missing practice tools and saves the draft and run.",
          )
        : ui(
            "保存草稿和运行记录。已有相同草稿时会复用。",
            "Saves the run and reuses an identical draft if available.",
          );
    const result = ui("预期路径", "Expected path");
    $("surface").innerHTML = `<div id="start-page" translate="no">
      <header><h2>${ui("从一笔订单开始", "Start with an order")}</h2>
        <p>${ui("选择一个场景，看看工作流如何根据库存决定下一步。", "Choose a scenario to see how stock changes the next step.")}</p>
      </header>
      <div class="start-demo">
       <div class="start-pick">
         <div class="start-label">${I("workflow")}${ui("订单处理", "Order processing")} <span>${ui("本地模拟", "Local demo")}</span></div>
         <p>${ui("无需模型，不连接真实业务系统。", "No model or live business connection required.")}</p>
         <div class="start-orders" role="group" aria-label="${ui("选择订单", "Choose an order")}">
            ${cases
              .map(
                (
                  item,
                  i,
                ) => `<button data-do="start-case:${i}" aria-pressed="${item === selected}">
              <span class="start-radio"></span><b>${label(item)}</b><span>${item.id}</span><small>${quantity(item)}</small></button>`,
              )
              .join("")}
         </div>
         ${
           available
             ? btn(
                 ui("试运行这笔订单", "Run this order"),
                 "play",
                 "start-run",
                 "primary",
               )
             : btn(
                 ui("选择其他模板", "Browse templates"),
                 "layers",
                 "templates",
                 "primary",
               )
         }
         <small id="start-note" role="status">${available ? hint : ui("需要管理员先添加本地练习工具。也可从「工单分流」模板开始。", "Ask an admin to add practice tools or try the ticket routing template.")}</small>
         <div id="start-error" role="alert" class="error"></div>
       </div>
       <div class="start-preview" aria-live="polite">
         <div class="start-caption">${result}</div>
         <div id="start-figure">${diagram()}</div>
         <p id="start-outcome"></p>
       </div>
      </div>
      <h3>${ui("处理业务申请", "Handle requests")}</h3>
      <div class="start-tasks">
       ${link("nav:12", "box", ui("查询库存", "Check inventory"), ui("查看缺口，核对并提交补货建议", "Review shortages and request replenishment"))}
       ${link("nav:13", "blocks", ui("应用市场", "App market"), ui("采购、报销、请假与售后申请", "Purchasing, expenses, leave and support"))}
       ${link("nav:7", "circle-check", ui("审批与收货", "Reviews & receiving"), ui("查看审批、采购交期和收货记录", "Track reviews, deliveries and receipts"))}
      </div>
      <h3>${ui("用自己的业务开始", "Build your own workflow")}</h3>
      <div class="start-tasks">
       ${link("designer", "spark", ui("描述需求", "Describe a task"), ui("用一句话生成工作流", "Turn a sentence into a draft"))}
       ${link("templates", "layers", ui("浏览模板", "Browse templates"), ui("从现成流程修改", "Adapt a ready-made workflow"))}
       ${
         state.me.role === "admin"
           ? link(
               "start-docs",
               "book-open",
               ui("导入资料", "Add documents"),
               ui("上传文档并检索原文", "Upload and search your files"),
             )
           : link(
               "nav:2",
               "book-open",
               ui("查找资料", "Search documents"),
               ui("在知识库中检索原文", "Find source passages"),
             )
       }
      </div>
    </div>`;
    updateOutcome();
  }
  function updateOutcome() {
    $("start-outcome").textContent =
      selected === missing
        ? ui("预计停止处理，不再查询库存。", "Stops before checking stock.")
        : selected === low
          ? ui(
              "预计暂停等待审批，通过后创建模拟工单。",
              "Pauses for review before creating a simulated ticket.",
            )
          : ui(
              "预计直接返回库存数量，无需审批。",
              "Returns the quantity without review.",
            );
  }

  async function run() {
    const order = selected.id;
    if (!canReplaceInput(order)) return;
    const box = $("start-page");
    const note = $("start-note");
    const oldNote = note.textContent;
    const error = $("start-error");
    error.textContent = "";
    box.setAttribute("aria-busy", "true");
    for (const b of box.querySelectorAll("button")) b.disabled = true;
    try {
      note.textContent = ui(
        "正在准备本地练习…",
        "Preparing the local workflow…",
      );
      const flow = await orderPractice.plan(designerAction.practicePlan);
      const expected = JSON.stringify(flow);
      const existing = state.flows.find(
        (w) => !w.published && JSON.stringify(w.flow) === expected,
      );
      const saved = existing || (await api("/flows", "POST", { flow }));
      await refresh(saved.id);
      if (entry.id !== saved.id || JSON.stringify(f) !== expected)
        throw Error(
          ui(
            "草稿已变更，本次未运行。请回到画布核对。",
            "The draft changed. Review it on the canvas before running.",
          ),
        );
      activeChat = last = null;
      setTestInput(order);
      mode = "graph";
      await navigate(1);
      focusStart();
      await execute(order);
    } catch (e) {
      if (!box.isConnected) throw e;
      note.textContent = oldNote;
      error.textContent = fmText(e.message);
    } finally {
      box.removeAttribute("aria-busy");
      for (const b of box.querySelectorAll("button")) b.disabled = false;
    }
  }

  async function action(a) {
    if (tab !== 11 || !a.startsWith("start-")) return false;
    if (a.startsWith("start-case:")) {
      selected = cases[Number(a.split(":")[1])];
      all(".start-orders button").forEach((b, i) =>
        b.setAttribute("aria-pressed", String(cases[i] === selected)),
      );
      $("start-figure").innerHTML = diagram();
      updateOutcome();
    } else if (a === "start-run") await run();
    else if (a === "start-docs") {
      await navigate(2);
      importDialog();
    }
    return true;
  }

  return { firstVisit, dismiss, render, action };
})();
