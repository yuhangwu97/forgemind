"use strict";

// The catalog describes requirements. Only the server compiles them into a
// workflow. The same selection that was rehearsed must be saved unchanged.
const scenarioStudio = (() => {
  let catalog, session, brief = "", publishedApps = [];
  const copy = {
    service: {
      icon: "wrench", name: "Customer service",
      path: () => ui("核对订单与合同，审批后派单，跟进处理和回访。",
        "Check the order and agreement, approve a ticket and track follow-up."),
      limit: "Minimum remaining visits",
    },
    expense: {
      icon: "file-text", name: "Expense claims",
      path: () => ui("查验发票与部门预算，复核报销金额，跟进财务入账。",
        "Check the invoice against the budget, review the amount and track posting."),
      limit: "Maximum per claim (CNY)",
    },
    onboarding: {
      icon: "layers", name: "Onboarding",
      path: () => ui("核对录用与岗位名额，审批后跟进账号、设备和培训。",
        "Check an offer and vacancy, then track accounts, equipment and training."),
      limit: "Minimum number of open positions",
    },
  };
  const title = item => ui(item.name, copy[item.id].name);
  const demo = item => item.sandbox.length === 3;
  const owner = () => state.me.role === "admin";
  const find = id => catalog.items.find(item => item.id === id);
  const button = (label, icon, key, style = "border") => btn(label, icon, "scenario:" + key, style);
  const list = rows => '<ul class="sc-notes">' + rows.map(text => '<li>' + esc(text) + '</li>').join("") + '</ul>';
  const hasBoard = () => owner() && catalog.items.some(demo);
  async function load() {
    // A missing department connection should not hide other workspace apps.
    catalog = await api("/scenarios").catch(() => null);
  }
  function home() {
    if (!catalog) return `<p class="error">${ui("业务场景暂时无法加载，其他入口仍可使用。", "Scenarios are unavailable. Other tools remain accessible.")} ${btn(ui("刷新","Retry"), "refresh-cw", "refresh", "blue")}</p>`;
    const example = ui("例如，报销单笔上限 2000 元，先主管审批，再由财务复核",
      "Expense claim limit 2000, manager then finance approval");
    return `<div class="sc-intro">
      <div class="spread"><h2>${ui("搭建业务应用","Build a business app")}</h2>
      <div class="flex sc-main-actions">
      ${btn(ui("新建内部应用","New internal app"), "plus", "studio:new", "primary")}
      ${btn(ui("自动执行记录","Action history"), "activity", "delivery:board", "border")}
      ${hasBoard() ? btn(ui("跟进业务办理","Track fulfillment"), "list-tree","case-board","border") : ""}</div></div>
      <label for="sc-brief">${ui("描述你想办的事。内部申请可直接生成表单和台账，客服、报销和入职可连接业务系统。","Describe a request for a form and records. Connect business systems for service, expenses or onboarding.")}</label>
      <div class="sc-request">
        <input id="sc-brief" value="${esc(brief)}" maxlength="1000" autocomplete="off" placeholder="${esc(example)}">
        <label>${select("sc-mode", [["local",ui("本地规则","Local rules")],["ai",ui("AI 顾问","AI advisor")]], "local")}</label>
        ${button(ui("帮我搭建","Plan my app"), "spark", "interpret", "primary")}
      </div>
      <small id="sc-model" hidden>${ui("只将需求与场景说明发给已配置的模型，请勿填写密钥和个人信息。","Sends your brief and scenario descriptions to the configured model. Omit secrets and personal data.")} ${esc(state.provider.model)}</small>
      <p id="sc-feedback" role="status"></p>
      <div class="sc-gallery">${catalog.items.map(item => {
        const n = item.installed.length;
        return `<article>
          <div class="sc-name"><span class="sc-icon sc-${item.id}">${I(copy[item.id].icon)}</span>
            <h3>${esc(title(item))}</h3></div>
          <p>${copy[item.id].path()}</p>
          <div class="sc-open">
            ${button(ui("开始搭建","Set up"),"plus","new:"+item.id, "blue")}
            ${n ? button(ui("管理","Manage")+" · "+n,"","manage:"+item.id) :
              '<small>'+(demo(item) ? ui("可演练","Sandbox") : ui("可先试算","Preview available"))+'</small>'}
          </div></article>`;
      }).join("")}</div>
    </div>`;
  }
  function bind(published) {
    publishedApps = published;
    if (!$("sc-brief")) return;
    $("sc-mode").setAttribute("aria-label", ui("梳理方式","Planning mode"));
    $("sc-mode").onchange = e => { $("sc-model").hidden = e.target.value !== "ai"; };
    $("sc-brief").oninput = e => { brief = e.target.value; $("sc-feedback").textContent = ""; };
    $("sc-brief").onkeydown = e => {
      if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        dispatch("scenario:interpret");
      }
    };
  }
  async function interpret(again = false) {
    const input = again ? $("sc-revise") : $("sc-brief");
    const result = again ? $("sc-reply") : $("sc-feedback");
    const mode = again ? session.proposal.source : $("sc-mode").value;
    const detail = input.value.trim();
    if (!detail) {
      input.focus();
      result.textContent = ui("先说说要办的事，或直接点一个场景的「开始搭建」。","Describe your process or select a scenario below.");
      return;
    }
    const requirement = again ? brief + "\n补充：" + detail : detail;
    if (Array.from(requirement).length > 1000) {
      result.textContent = ui("需求和补充合计最多 1000 字，请回工作台精简原文。","Keep the combined brief within 1,000 characters.");
      return;
    }
    result.textContent = ui("正在梳理条件和审批顺序…","Reviewing rules and sign-offs…");
    const controls = again ? $("sc-setup") : input.parentNode;
    controls.inert = true;
    try {
      const proposal = await api("/scenarios/interpret","POST", {
        requirement, mode, offer_internal: !again, expected_provider: mode === "ai" ? state.provider : undefined,
      });
      if (!input.isConnected || (again && !$("dialog").open)) return;
      brief = requirement;
      $("sc-brief").value = brief;
      result.textContent = "";
      if (proposal.internal) return applicationStudio.fromBrief(mode);
      begin(proposal.scenario, proposal);
    } catch (e) {
      result.textContent = e.message;
    } finally { controls.inert = false; }
  }
  async function useGateway(id, ids) {
    await load();
    if (!catalog) throw Error(ui("请刷新工作台后再连接","Refresh the workspace."));
    const item = find(id);
    if (!item || ids.length !== 3 || ids.some((tool,i) => !item.choices[i].some(c => c.id === tool)))
      throw Error(ui("授权或接口已变化，请重新核对连接。","Connection changed. Review access again."));
    const prior = session?.item.id === id && !session.saved && session.bindings ? session : null;
    if (!prior) begin(id);
    session.item = item;
    session.bindings = [...ids];
    session.live = true;
    render(0);
  }
  function begin(id, proposal) {
    const item = find(id);
    if (!item) throw Error(ui("请在三个场景中选择，也可用「对话创建」设计其他流程。","Choose one of these scenarios, or use Design in chat for other requests."));
    let name = title(item);
    const used = new Set([...item.installed.map(a => a.name), ...state.flows.map(a => a.flow.name)]);
    for (let i = 2; used.has(name); i++) name = title(item) + " " + i;
    session = {
      item, proposal, name,
      limit: proposal?.limit ?? item.limit,
      stages: (proposal?.stages?.length ? proposal.stages : item.stages).map(s => ({ label: s.label })),
      live: false, bindings: ["", "", ""],
    };
    render(0);
  }
  function progress(page) {
    return `<ol class="sc-progress">${[ui("选择系统","Systems"),ui("规则与审批","Rules & review"),ui("试算与保存","Preview & save")].map((text, i) =>
      `<li ${i===page?'aria-current="step"':""}><span>${i < page ? I("check") : i + 1}</span>${text}</li>`).join("")}</ol>`;
  }
  const offline = s => !s.live && !demo(s.item);
  const track = s => s.live ? ui("企业系统","Business systems") :
    offline(s) ? ui("离线试算","Offline preview") : ui("演练数据","Sandbox");
  function render(page) {
    const s = session;
    const content = [systems, policy, rehearsal][page];
    const back = page ? button(ui("上一步","Back"), "", page === 1 ? "systems" : "policy") : "";
    const next = [
      button(ui("设置规则","Set rules"),"chevron-right","policy","primary"),
      button(ui("试算办理结果","Try examples"),"play","preview","primary"),
      offline(s) ? btn(ui("连接器中心","Connectors"),"plug","nav:6","primary")
        : button(ui("保存为草稿","Save draft"),"save","save","primary"),
    ][page];
    showDialog(esc(title(s.item)) + " · " + ui("搭建应用","Set up app"),
      `<div id="sc-setup" translate="no">${progress(page)}${content(s)}</div>`,
      `<small class="grow">${track(s)}</small>` + back + next);
    const root = $("sc-setup");
    root.parentElement.scrollTop = 0;
    if (page === 0) {
      root.querySelectorAll(".sc-switch button").forEach((el, i) => {
        el.setAttribute("aria-pressed", String(Boolean(i) === s.live));
      });
      root.querySelectorAll(".sc-binding select").forEach((el,i) => {
        el.onchange = () => { s.bindings[i] = el.value; };
      });
    }
    if (page === 1) bindStages();
  }
  function suggestions(s) {
    const p = s.proposal;
    if (!p) return "";
    return `<section class="sc-proposal"><b>${p.source === "ai" ? ui("AI 建议","AI suggestion") : ui("本地规则建议","Local suggestion")}</b>
      <p>${esc(p.summary)}</p>
      ${p.questions?.length ? list(p.questions) : ""}
      <details>
        <summary>${I("chevron-right","chev")} ${ui("补充要求","Refine your brief")}</summary>
        <p style="white-space:pre-line">${esc(brief)}</p>
        <textarea id="sc-revise" rows="2" maxlength="1000" placeholder="${ui("只需补充变化，例如改成两级审批","Add just the change, such as two approvals")}" aria-label="${ui("补充要求","Refine your brief")}"></textarea>
        <small>${p.source === "ai"
          ? ui("更新需求会发送给模型并重新选择系统与规则，请勿输入敏感信息。","Updates go to the model and reset your choices. Omit private data.")
          : ui("使用本地规则重新梳理后，需要重新确认系统和审批人。","Replanning locally resets your connection and reviewer choices.")}</small>
        ${button(ui("重新梳理","Update plan"),"rotate-ccw","refine","blue")}
        <p id="sc-reply" role="status"></p>
      </details>
    </section>`;
  }
  function systems(s) {
    const { item, live } = s;
    const selectors = item.systems.map((role,i) => {
      const choices = item.choices[i];
      const label = i < 2 ? ui("查询","Read") : ui("审批后写入","Write after approval");
      const operations = choices.map(o => [o.id, [o.system, o.name].filter(Boolean).join(" · ")]);
      return `<label class="sc-binding"><span>${label}</span><b>${esc(role)}</b>
        ${live ? select("sc-tool-"+i, [["", choices.length ? ui("选择已授权的操作","Choose an authorized action") : ui("暂无匹配的操作","No matching actions")], ...operations], s.bindings[i]) : ""}
      </label>`;
    }).join("");
    let guidance = ui("演练写入只会更新独立演练台账，请使用虚构资料。","Use fictitious data. Approved writes update only sandbox records.");
    if (offline(s)) guidance = ui("可以先试算规则。要保存并试跑，请使用「启动三场景演练.command」启动演练服务，或选择已授权的企业系统。","Preview the rules offline. To save and run, start the sandbox with 启动三场景演练.command or select authorized business systems.");
    if (live) guidance = ui("请选择已获授权的操作。试算不会访问外部系统。保存后的试运行会实际查询，批准后会写入所选系统。","Choose authorized actions. Preview is offline. Running a saved draft calls the systems and writes after approval.");
    const missing = live && item.choices.some(options => !options.length);
    return `${suggestions(s)}
      <div class="sc-switch">
        ${button(demo(item) ? ui("使用演练数据","Use sandbox") : ui("先离线试算","Preview offline"),"play","sandbox",live ? "" : "sc-selected")}
        ${button(ui("连接企业系统","Use business systems"),"plug","live",live ? "sc-selected" : "")}
      </div>
      <p class="sc-help">${guidance}</p>
      ${live && owner() ? button(ui("接入业务网关","Connect a gateway"),"plug","gateway:"+item.id,"blue") : ""}
      <div class="sc-bindings">${selectors}</div>
      ${missing ? `<p class="sc-help">${ui("缺少匹配操作，请管理员接入并授权。","Ask an admin to connect and authorize missing actions.")} ${btn(ui("去连接器中心","Connectors"), "plug", "nav:6", "blue")}</p>` : ""}
      <div class="sc-after"><b>${ui("审批后还需跟进","Follow up after approval")}</b><p>${esc(item.tasks.join(" → "))}</p></div>`;
  }

  function policy(s) {
    const { item } = s;
    return `<div class="sc-controls">
      ${field(ui("应用名称","App name"), `<input id="sc-name" value="${esc(s.name)}" required maxlength="48">`)}
      ${field(esc(ui(item.limit_label, copy[item.id].limit)),
        `<input type="number" inputmode="numeric" id="sc-limit" min="${item.min}" max="${item.max}" step="1" value="${esc(s.limit)}" required>`)}
      </div>
      <div class="sc-constraints"><b>${ui("还需同时满足","Additional requirements")}</b>
        ${list(item.rules)}</div>
      <div id="sc-stages">${stageFields(s)}</div>`;
  }
  const reviewerNames = () => [...new Set(["admin", ...(catalog?.reviewers?.map(row => row.name) || state.reviewers || [])])];
  function stageFields(s) {
    const team = state.me.team;
    const people = reviewerNames();
    const options = [["",ui("任一审批员","Any reviewer")],["@manager",ui("申请人直属主管","Line manager")],
      ["@joint",ui("多人会签","Joint approval")], ...people.map(person => [person, person])];
    const rows = s.stages.map((stage, i) => {
      const prompt = ui("第 "+(i+1)+" 级", "Stage "+(i+1));
      const joint = stage.reviewers != null;
      const current = joint ? "@joint" : stage.reviewer || "";
      return `<div class="sc-stage">
        <b>${i+1}</b>
        <input maxlength="48" required value="${esc(stage.label)}" aria-label="${prompt + ui("名称", " name")}">
        ${team ? `<label><span class="sc-sr">${prompt+ui("审批人"," reviewer")}</span>${select("sc-reviewer-"+i, options, current)}</label>` : ""}
        ${s.stages.length > 1 ? ib("x","scenario:delete:"+i,ui("移除","Remove ")+prompt) : ""}
        ${team && joint ? `<div class="sc-joint"><small>${ui("选择 2–8 人，需全部同意","Select 2–8 people. All must approve.")}</small>
          ${people.map(person => `<label><input type="checkbox" value="${esc(person)}" ${stage.reviewers.includes(person) ? "checked" : ""}>${esc(person)}</label>`).join("")}
        </div>` : ""}
      </div>`;
    }).join("");
    return `<div class="spread"><b>${ui("谁来审批？","Who reviews the request?")}</b>
      ${s.stages.length < 5 ? button(ui("加一级","Add stage"),"plus","add","blue") : ""}</div>
      <p class="sc-help">${team ? ui("各级由不同成员审批，申请人不能自批。级别名称只作说明，请另选审批人。",
        "Use different reviewers across stages. Applicants cannot self-approve. Choose people separately from stage names.") :
        ui("个人工作区可逐级自行确认。需要不同成员处理时，请使用团队工作区。",
          "In a personal workspace you review each step. Use a team workspace to assign people.")}</p>
      ${rows}<small id="sc-roster" role="status"></small>`;
  }
  function readStages() {
    return all("#sc-stages .sc-stage").map(row => {
      const label = row.querySelector("input").value.trim();
      const value = row.querySelector("select")?.value;
      if (value === "@joint") return {
        label, reviewers: [...row.querySelectorAll("input:checked")].map(el => el.value),
      };
      return value ? {label, reviewer:value} : {label};
    });
  }
  function stageIssue(stages) {
    if (stages.some(s => !s.label)) return ui("请填写每一级名称。","Name each stage.");
    if (!state.me.team) return "";
    if (stages.some(s => s.reviewers && (s.reviewers.length < 2 || s.reviewers.length > 8)))
      return ui("会签需指定 2 到 8 名审批人。","Select 2–8 joint reviewers.");
    const people = stages.flatMap(s => s.reviewers || (s.reviewer ? [s.reviewer] : []));
    if (new Set(people).size !== people.length)
      return ui("同一人不能重复审批，请调整人选。","A person can approve only once.");
    if (stages.reduce((sum,s) => sum + (s.reviewers?.length || 1),0) > reviewerNames().length)
      return ui("可用审批人数不足，请减少级次或请管理员添加审批员。","Reduce stages or ask an admin to add reviewers.");
    return "";
  }
  function bindStages() {
    const feedback = () => {
      const message = stageIssue(readStages());
      const tip = $("sc-roster");
      tip.textContent = message;
      tip.classList.toggle("error", Boolean(message));
    };
    const el = $("sc-stages");
    el.oninput = feedback;
    el.onchange = e => {
      if (e.target.tagName === "SELECT") changeStages("update", Number(e.target.id.split("-").at(-1)));
    };
    feedback();
  }
  function changeStages(action, index) {
    const stages = readStages();
    if (action === "add" && stages.length < 5)
      stages.push({label:ui("第 "+(stages.length+1)+" 级复核", "Review "+(stages.length+1))});
    if (action === "delete" && stages.length > 1) stages.splice(index,1);
    session.stages = stages;
    $("sc-stages").innerHTML = stageFields(session);
    bindStages();
    if (action === "add") all("#sc-stages .sc-stage > input").at(-1).select();
    if (action === "update") $("sc-reviewer-"+index).focus();
  }
  function readPolicy(s) {
    s.name = $("sc-name").value.trim();
    s.limit = $("sc-limit").value;
    s.stages = readStages();
  }
  function stageText(stage) {
    const person = stage.reviewer === "@manager" ? ui("直属主管","Line manager") : stage.reviewer;
    const joint = stage.reviewers ? ui("会签 ","Joint ")+stage.reviewers.join("、") : "";
    return stage.label + (state.me.team ? " · " + (joint || person || ui("任一审批员","Any reviewer")) : "");
  }
  async function preview(s) {
    readPolicy(s);
    for (const el of all("#sc-setup input")) if (!el.reportValidity()) return;
    if (!s.name) return $("sc-name").focus();
    const issue = stageIssue(s.stages);
    if (issue) throw Error(issue);
    const request = {
      scenario:s.item.id, name:s.name, limit:Number(s.limit), stages:s.stages,
      tools:s.live ? s.bindings : s.item.sandbox,
    };
    const page = $("sc-setup");
    page.inert = true;
    try {
      const plan = await api("/scenarios/preview", "POST", request);
      if (!page.isConnected || !$("dialog").open || session !== s) return;
      if (plan.sandbox === s.live)
        throw Error(ui("系统类型已变化，请返回重新选择。","Connection mode changed. Recheck your selection."));
      s.request = request;
      s.plan = plan;
      render(2);
    } finally { page.inert = false; }
  }
  const probeSamples = {
    service:["O-101", "P-101"],
    expense:["I-101", "B-101"],
    onboarding:["H-101", "J-101"],
  };
  function canProbe(s) {
    return owner() && !s.live && s.plan?.sandbox === true && demo(s.item)
      && s.request?.tools.length === 3 && s.request.tools.every((id,i) => id === s.item.sandbox[i]);
  }
  function probePanel(s) {
    if (!canProbe(s)) return "";
    const samples = probeSamples[s.item.id].join(" / ");
    return `<section class="sc-probe">
      ${button(ui("验证两项演练查询","Verify both sandbox lookups"),"plug","probe")}
      <small>${ui("可选。只读取演练记录 ","Optional. Reads sandbox samples ")}${samples}${ui("，不建单。"," without creating a record.")}</small>
      <div id="sc-probe-status" role="status"></div>
    </section>`;
  }
  async function probe(s) {
    const result = $("sc-probe-status");
    if (!result || !canProbe(s)) return;
    const control = q('[data-do="scenario:probe"]');
    control.disabled = true;
    result.textContent = ui("核对演练连接…","Checking sandbox connections…");
    try {
      // Only the current server-issued sandbox IDs are eligible. The two GETs
      // use fixed example IDs, never a user's form or the third (write) tool.
      const [available, registered] = await Promise.all([api("/scenarios"), api("/tools")]);
      const current = available.items.find(item => item.id === s.item.id);
      const active = () => result.isConnected && $("dialog").open && session === s;
      if (!active()) return;
      const ids = current?.sandbox || [];
      if (!canProbe(s) || ids.length !== 3 || ids.some((id,i) => id !== s.request.tools[i])
          || ids.slice(0,2).some(id => !registered.some(t => t.id === id && t.method === "GET" && t.has_token))) {
        result.textContent = ui("演练连接已变化，未发送查询。请刷新工作台后重新选择。","Sandbox changed. No lookups sent. Refresh the workspace.");
        return;
      }
      result.textContent = ui("正在读取两项演练记录…","Checking both sandbox lookups…");
      const rows = await Promise.all(probeSamples[s.item.id].map(async (input, i) => {
        const name = esc(current.systems[i]) + " · " + input;
        try {
          const check = await api("/tools/"+encodeURIComponent(ids[i])+"/probe", "POST", { input });
          const {matched_fields:matched,declared_fields:total} = check;
          const ok = check.ok && matched === total && total > 0;
          const label = ok ? ui("已通过","Verified") : ui("请核对连接","Check connection");
          return `<p>${name}<span class="${ok ? "ok" : "error"}">${label} · ${ui("字段匹配 ","Fields ")}${esc(matched)}/${esc(total)}</span></p>`;
        } catch {
          return `<p>${name}<span class="error">${ui("验证失败，请检查授权后重试","Check access and retry")}</span></p>`;
        }
      }));
      if (active()) result.innerHTML = rows.join("");
    } catch {
      result.textContent = ui("无法确认演练连接，未发送查询。请刷新重试。","Sandbox access unavailable. No lookups sent. Refresh and retry.");
    } finally {
      control.disabled = false;
    }
  }
  function rehearsal(s) {
    const { plan } = s;
    const info = offline(s)
      ? ui("离线试算可查看办理结果。要保存，请返回第一步选择企业系统或启动演练服务。","To save, go back and choose business systems or start the sandbox.")
      : ui("以下使用假设数据，不访问业务系统，不创建申请。保存草稿后仍需单独发布。",
        "These examples are hypothetical. No requests or external calls. Publish separately after saving.");
    return `<h3>${esc(s.name)}</h3><p class="sc-help">${info}</p>
      <div class="sc-summary">
        <div><b>${ui("申请人填写","Form")}</b>${esc(plan.fields.map(f => ui(f.label,inputFields.label(f))).join(ui("、",", ")))}</div>
        <div><b>${esc(ui(s.item.limit_label,copy[s.item.id].limit))}</b>${esc(s.limit)}</div>
        <div><b>${ui("审批顺序","Review")}</b>${esc(s.stages.map(stageText).join(" → "))}</div>
      </div>
      <div class="sc-examples">${plan.cases.map(row => `<div>
        ${tag(row.passes ? ui("进入审批","To review") : ui("停止办理","Stopped"),row.passes)}
        <div><b>${esc(row.label)}</b><p>${esc(row.reason)}</p></div>
      </div>`).join("")}</div>
      ${probePanel(s)}
      <details><summary>${I("chevron-right","chev")} ${ui("核对办理步骤","Check workflow steps")}</summary>${list(plan.steps)}</details>`;
  }

  const launchLabel = () => owner() ? ui("发布设置","Publish settings") : ui("申请发布","Request release");
  const stageStatus = app => !app.published ? ui("草稿","Draft") :
    app.published === app.version ? ui("已发布","Published") : ui("草稿有更新","Draft updated");
  function manage(item) {
    const rows = item.installed.map(app => {
      const id = Number(app.id);
      const scope = app.sandbox ? ui("演练创建","Sandbox origin") : ui("企业创建","Business origin");
      const canOpen = publishedApps.some(row => row.id === id && !row.handoff_only);
      return `<section>
        <div class="spread"><b>${esc(app.name)} · v${app.version}</b>${tag(scope+" · "+stageStatus(app), !!app.published)}</div>
        <div class="sc-controls-row">
          ${btn(ui("设计应用","Design app"),"layers","studio:open:"+id,"primary")}
          ${button(ui("设计表单","Design form"),"file-text","form:"+id,"blue")}
          ${btn(ui("审批后执行","After approval"),"list-tree","delivery:plan:"+id,"blue")}
          ${btn(ui("编辑流程","Edit flow"),"workflow","pick:"+id)}
          ${button(ui("试运行","Run trial"),"play","try:"+id)}
          ${button(launchLabel(),"upload","publish:"+id)}
          ${app.published && canOpen ? `<a class="blue" href="/app/${id}${publishedApps.some(row=>row.id===id&&row.has_pages)?'/records':''}" target="_blank" rel="noopener">${ui("打开应用","Open app")} v${app.published} ↗</a>` : ""}
        </div>
      </section>`;
    }).join("");
    session = {item};
    showDialog(esc(title(item))+" · "+ui("管理应用","Manage apps"),
      `<div id="sc-manage" translate="no">${rows}</div>`,
      btn(ui("查看待办","Approvals"),"circle-check","nav:7","border") +
      btn(ui("运营中心","Operations"),"activity","nav:10","border") +
      button(ui("新建应用","New app"),"plus","new:"+item.id,"primary"));
  }
  async function save(s) {
    if (offline(s) || !s.request || s.saved) return;
    const view = $("sc-setup");
    if (!view) return;
    const result = await api("/scenarios/create", "POST", s.request);
    s.saved = result;
    const id = Number(result.workflowId);
    brief = "";
    if (tab === 13) {
      await appMarket.load();
      pages();
    }
    if (!view.isConnected || !$("dialog").open || s !== session) {
      notify(ui("草稿已保存，回到工作台查看。","Draft saved. Find it in the workspace."));
      return;
    }
    const message = s.live
      ? ui("试运行会读取企业数据，终审通过会写入所选业务系统。请先确认已获授权。","A trial reads business data and final approval writes to the selected system. Check access first.")
      : ui("可以先填入一笔演练申请。审批通过会更新演练台账，已使用的编号请换新。","Try a sample request. Final approval updates sandbox records. Use a new ID if already processed.");
    showDialog(ui("草稿已保存","Draft saved"), `<div id="sc-saved" translate="no">
      <h3>${esc(s.name)}　${tag(ui("尚未发布","Unpublished"))}</h3>
      <p>${message}</p><div class="sc-next">
      ${btn(ui("设计应用","Design app"),"layers","studio:open:"+id,"primary")}
      ${button(ui("设计申请表","Design form"),"file-text","form:"+id,"border")}
      ${btn(ui("设置审批后执行","Set up follow-up"),"list-tree","delivery:plan:"+id,"border")}</div><small>${ui("返回业务工作台，点场景上的「管理」可继续试跑和发布。","Use Manage on this scenario in the workspace to run or publish later.")}</small>
      </div>`, btn(ui("查看流程","Edit flow"),"workflow","pick:"+id,"border") +
      button(launchLabel(),"upload","publish:"+id) +
      button(ui("先试运行","Run trial"),"play","try:"+id,"primary"));
  }
  async function openDraft(id, trial) {
    if (!session || !Number.isInteger(id)) return;
    if (dirty) throw Error(ui("请先保存当前流程。","Save current changes first."));
    if (!canReplaceInput("")) return;
    const { item, saved } = session;
    const known = item.installed.find(app => app.id === id);
    if (!known && saved?.workflowId !== id) return;
    await refresh(id);
    if (entry.id !== id) throw Error(ui("应用已变化，请刷新后重试。","Refresh to check for changes."));
    if (!$("dialog").open) return;
    if (!trial) {
      if (owner()) publication();
      else await releaseDesk.action("release-submit");
      return;
    }
    $("dialog").close();
    setTestInput("");
    activeChat = null;
    mode = "graph";
    await navigate(1);
    if (!runForm.available()) {
      notify(ui("当前版本已调整，请核对最新流程再试跑。","The draft has changed. Check the latest version before running."));
      return;
    }
    await runForm.open();
    // A customized draft may use other systems. Never prefill those with
    // sandbox records, even if it originally came from the starter app.
    const ids = entry.flow.graph.nodes.filter(isToolNode).map(n => n.tool_id);
    if (!$("run-fields") || !demo(item) || ids.length !== 3 ||
        ids.some((value, i) => value !== item.sandbox[i])) return;
    const examples = item.samples || [];
    const sample = saved?.question || examples[0]?.question;
    if (!sample) return;
    const root = $("run-fields");
    const note = root.querySelector("p");
    note.textContent = ui("正在使用演练服务。确认后会更新演练记录。首个编号已办理时可改用 104 至 120 之间未使用的编号，保留字母前缀。",
      "Sandbox only. Approval updates sample records. If the first ID was used, keep its prefix and choose an unused number from 104 to 120.");
    inputFields.populate(entry.input_form, sample);
    let clearPicker;
    if (owner() && !state.me.team) {
      note.insertAdjacentHTML("afterend", '<button type="button" class="blue" id="sc-fresh">'+I("rotate-ccw")+
        ui("换个未登记的编号","Find an unused sample ID")+'</button><small id="sc-fresh-note" role="status"></small>');
      clearPicker = inputFields.bindSamplePicker(entry.input_form, item.id, $("sc-fresh"), $("sc-fresh-note"), () => {
        if ($("sc-example")) $("sc-example").selectedIndex = -1;
      });
    }
    if (examples.length > 1) {
      const picker = field(ui("填入演练示例","Load a sample request"),
        select("sc-example", examples.map((row,i) => [i, row.label]), 0));
      note.insertAdjacentHTML("afterend", picker);
      $("sc-example").onchange = e => {
        clearPicker?.();
        inputFields.populate(entry.input_form, examples[Number(e.target.value)].question);
      };
    }
  }
  async function action(a) {
    const [,key,value] = a.split(":");
    if (key === "form") return formBuilder.open(Number(value), session?.item?.id);
    if (key === "gateway" && owner()) return enterpriseGateway.open(value);
    if (key === "interpret") return interpret();
    if (key === "refine") return interpret(true);
    if (key === "new") return begin(value);
    if (key === "manage") {
      await load();
      if (!catalog || !find(value)) throw Error(ui("暂时无法加载应用。","Could not load apps."));
      return manage(find(value));
    }
    if (key === "try" || key === "publish") return openDraft(Number(value), key === "try");
    const s = session;
    if (s && $("as-stages") && ["add","delete"].includes(key)) return changeStages(key,Number(value));
    if (!s || !$("sc-setup")) return;
    switch (key) {
      case "live":
      case "sandbox":
        s.live = key === "live";
        render(0);
        break;
      case "systems":
        readPolicy(s);
        render(0);
        break;
      case "policy":
        if (s.live && s.bindings.some(id => !id)) {
          const first = s.bindings.findIndex(id => !id);
          $("sc-tool-"+first)?.focus();
          throw Error(ui("请为每个步骤选择操作，也可以切换到演练或离线试算。","Choose an action for each step, or try a sandbox or offline preview."));
        }
        render(1);
        break;
      case "add": case "delete": changeStages(key, Number(value)); break;
      case "preview": return preview(s);
      case "probe": return probe(s);
      case "save": return save(s);
    }
  }
  function editStages(stages) {
    session={ stages:structuredClone(stages?.length ? stages : [{label:ui("主管审批","Manager review")}]) };
    $("sc-stages").innerHTML=stageFields(session);
    bindStages();
  }
  const origin=id=>catalog?.items.find(item=>item.installed.some(a=>a.id===id))?.id;
  return { load, home, bind, action, useGateway, editStages,readStages,stageIssue,origin };
})();
