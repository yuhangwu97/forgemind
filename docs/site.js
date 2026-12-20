"use strict";

// Preserve links to the previous interactive editor.
if (["#flow-demo", "#edit-demo", "#workflow", "#preview", "#features"].includes(location.hash)) {
  location.replace("./workflows.html" + location.hash);
}

const $ = (id) => document.getElementById(id);
const en = new URLSearchParams(location.search).get("lang") === "en";
const t = (zh, english) => en ? english : zh;
const repo = "https://github.com/yuhangwu97/forgemind/blob/main/";
const guide = repo + (en ? "docs/studio.en.md" : "docs/studio.md");
if (en) {
  document.documentElement.lang = "en";
  document.title = "ForgeMind · Self-hosted AI workflow studio";
  for (const item of document.querySelectorAll("[data-en]")) item.textContent = item.dataset.en;
  for (const item of document.querySelectorAll("[data-doc]")) item.href = guide;
  const screen = document.querySelector(".screen");
  screen.href = screen.querySelector("img").src = "./topology-en.png";
  screen.querySelector("img").alt = "Preview a workflow edit in ForgeMind Studio";
  $("language").textContent = "中文";
  $("language").lang = $("language").hreflang = "zh-CN";
}
const setLanguageLink = () => {
  $("language").href = (en ? "./" : "?lang=en") + location.hash;
};
setLanguageLink();
window.addEventListener("hashchange", setLanguageLink);

// The public demo is entirely local. Sample results are illustrative and
// never call a model, access a workspace or post an approval.
const examples = {
  sales: {
    prompt: t("云杉科技想试用 20 个席位。整理客户信息，等我确认后创建试用工单。",
      "Pine Labs wants to try 20 seats. Extract the details and ask me before opening a trial ticket."),
    steps: [
      [t("提取客户", "Read lead"), t("云杉科技", "Pine Labs")],
      [t("整理需求", "Prepare request"), t("20 个试用席位", "20 trial seats")],
      [t("人工确认", "Review"), t("核对客户与席位", "Verify lead and seats")],
      [t("创建工单", "Create ticket"), t("等待授权", "Awaiting approval")],
    ],
    review: t("向工单系统提交「云杉科技 · 20 个试用席位」？", "Open a ticket for Pine Labs with 20 trial seats?"),
    success: t("试用工单已创建", "Trial ticket created"),
    receipt: t("工单 FM-1024 已记录客户名称和席位数，可交给销售跟进。", "Ticket FM-1024 includes the company and seat count for the sales team."),
    result: "FM-1024",
    example: "examples/sales-intake.yaml",
  },
  expense: {
    prompt: t("提交上周出差的高铁票，合计 680 元，附凭证编号，交财务审核。",
      "Submit a ¥680 train fare with the receipt number for finance to review."),
    steps: [
      [t("登记费用", "Expense claim"), t("差旅交通", "Train fare")],
      [t("整理凭证", "Receipt details"), "TR-0618 · ¥680"],
      [t("财务审核", "Finance review"), t("核对金额与用途", "Check amount and use")],
      [t("留存结论", "Record decision"), t("等待审核", "Awaiting review")],
    ],
    review: t("差旅交通费 ¥680，凭证 TR-0618。是否通过？", "Approve ¥680 in travel expenses against receipt TR-0618?"),
    success: t("费用申请已通过", "Expense approved"),
    receipt: t("已保存财务审核结论，付款仍由财务系统办理。", "The decision is recorded. Payment remains with the finance system."),
    result: t("审批通过", "Approved"),
    example: "src/market.rs",
  },
  support: {
    prompt: t("客户反馈订单 FM2048 包裹破损。查到订单后，把情况发给我审核，再创建售后工单。",
      "Look up order FM2048 for a damaged parcel. Ask for approval before creating a support ticket."),
    steps: [
      [t("查询订单", "Find order"), "FM2048"],
      [t("整理反馈", "Customer report"), t("运输中破损", "Damaged parcel")],
      [t("客服审核", "Team review"), t("核对售后方案", "Check proposed action")],
      [t("售后跟进", "Open ticket"), t("等待授权", "Awaiting approval")],
    ],
    review: t("为订单 FM2048 创建破损核实工单？", "Open a damage investigation for FM2048?"),
    success: t("售后工单已创建", "Support ticket created"),
    receipt: t("工单 CS-2048 已关联原订单，等待客服核实。不会自动退款。", "CS-2048 is linked to the order. A support agent will review it before any refund."),
    result: "CS-2048",
    example: "examples/order-approval.yaml",
  },
  knowledge: {
    prompt: t("从《员工手册》里帮我找一下，申请出差要交什么材料？",
      "Find the documents needed for a business trip in our employee handbook."),
    steps: [
      [t("读取问题", "Read question"), t("出差申请", "Business trips")],
      [t("限定范围", "Choose sources"), t("员工手册", "Employee handbook")],
      [t("检索原文", "Search text"), t("命中 1 个片段", "One match")],
      [t("返回出处", "Show source"), t("第 3 章 · 差旅", "Ch. 3 · Travel")],
    ],
    success: t("已找到申请材料清单", "Checklist found"),
    receipt: t("《员工手册》示例原文第 3 章「出差前，请提交行程安排与费用预算」。",
      "Sample handbook, chapter 3 — “Submit an itinerary and cost estimate before your trip.”"),
    example: "examples/source-lookup.yaml",
  },
};
const contracts = [
  { id: "HT-101", project: "A", remaining: 3 },
  { id: "HT-102", project: "A", remaining: 0 },
  { id: "HT-103", project: "B", remaining: 6 },
];
let selected = contracts[0];
function contractCase({ id, project, remaining }) {
  const mismatch = project !== "A";
  const reason = mismatch
    ? t("需求属于项目 A，合同属于项目 B。请换成同一项目的合同。", "The request belongs to project A and the contract to project B. Choose a contract for project A.")
    : !remaining
      ? t("这份合同的服务次数已用尽。请核对续约情况或换一份合同。", "This contract has no visits left. Check its renewal or choose another contract.")
      : "";
  return {
    prompt: t("客户要改上门时间。项目一致、服务次数有余量时，交给主管确认后建单。",
      "A customer wants to reschedule a visit. Ask the manager to approve a ticket only if the project matches and visits remain."),
    steps: [
      [t("查询需求", "Request"), t("CX-204 · 项目 A", "CX-204 · Project A")],
      [t("核对合同", "Contract"), t("项目 "+project+" · 剩余 "+remaining+" 次", "Project "+project+" · "+remaining+" visits left")],
      [t("主管确认", "Manager review"), t("核对改约需求", "Check visit change")],
      [t("创建交付单", "Create ticket"), t("等待批准", "Awaiting approval")],
    ],
    reason,
    review: t(id+" 属于项目 A，还有 "+remaining+" 次服务。是否创建改约交付单？",
      id+" is for project A with "+remaining+" visits left. Open a rescheduling ticket?"),
    success: t("交付单已创建", "Ticket created"),
    receipt: t("交付单 DL-204 已关联 CX-204，可用这个单号登记回访。", "Ticket DL-204 links to CX-204. Use its ID to register a follow-up."),
    result: "DL-204",
    example: "docs/execution.md",
  };
}
for (const item of contracts) {
  const button = document.createElement("button");
  const terms = document.createElement("span");
  terms.textContent = t("项目 ", "Project ") + item.project + " · " + item.remaining + t(" 次", " visits");
  button.append(item.id, terms);
  button.setAttribute("aria-pressed", String(item === selected));
  button.onclick = () => {
    selected = item;
    for (const option of $("contracts").querySelectorAll("button"))
      option.setAttribute("aria-pressed", String(option === button));
    render();
  };
  $("contracts").append(button);
}
let scenario = "contract";
const cases = document.querySelectorAll("[data-case]");
function render(decision) {
  const isContract = scenario === "contract";
  $("contracts").hidden = !isContract;
  const current = isContract ? contractCase(selected) : examples[scenario];
  const ineligible = Boolean(current.reason);
  const readOnly = !current.review;
  const waiting = !ineligible && !readOnly && !decision;
  const stopped = decision === "reject";
  $("prompt").textContent = current.prompt;
  $("nodes").replaceChildren();
  current.steps.forEach(([title, value], i) => {
    const node = document.createElement("li");
    const mark = document.createElement("span");
    const name = document.createElement("strong");
    const detail = document.createElement("small");
    const pending = waiting && i >= 2;
    const blocked = (stopped || ineligible) && i >= 2;
    if (ineligible && i === 1) {
      node.className = "mismatch";
      mark.textContent = "!";
    } else {
      node.className = blocked ? "blocked" : pending ? (i === 2 ? "review" : "idle") : "done";
      mark.textContent = pending ? "0" + (i + 1) : blocked ? "–" : "✓";
    }
    name.textContent = title;
    detail.textContent = i < 2 || readOnly || waiting ? value
      : ineligible ? t("未执行","Skipped") : i === 2
      ? (stopped ? t("已拒绝","Rejected") : t("已通过","Approved"))
      : (stopped ? t("未执行","Skipped") : current.result);
    node.append(mark, name, detail);
    $("nodes").append(node);
  });
  $("state").textContent = ineligible ? t("条件未满足，未送审", "Stopped before review") : waiting ? t("轮到你决定了", "Your decision") :
    stopped ? t("流程已停止", "Workflow stopped") : current.success;
  $("explain").textContent = ineligible ? current.reason : waiting ? current.review : stopped
    ? t("已记录拒绝，未执行后续动作。可以重新试跑，比较两条路径。", "Decision recorded. No further action was taken. Try again to compare outcomes.")
    : current.receipt;
  $("approve").hidden = $("reject").hidden = !waiting;
  $("reset").hidden = ineligible || waiting || readOnly;
  $("sample").hidden = !(readOnly || (isContract && !waiting));
  $("sample").href = repo + current.example;
}
for (const button of cases) {
  button.onclick = () => {
    for (const item of cases) item.setAttribute("aria-pressed", String(button === item));
    scenario = button.dataset.case;
    render();
  };
}
for (const action of ["approve", "reject", "reset"]) {
  $(action).onclick = () => {
    render(action === "reset" ? undefined : action);
    $(action === "reset" ? "approve" : "reset").focus({preventScroll:true});
  };
}
render();
document.querySelector(".sandbox").hidden = false;

const local = $("commands").textContent;
const setup = $("setup").textContent;
const modes = document.querySelectorAll("[data-mode]");
const copy = $("copy").querySelector("span");
const copyLabel = copy.textContent;
$("guide").href = guide;
let timer;
for (const button of modes) {
  button.onclick = () => {
    for (const item of modes) item.setAttribute("aria-pressed", String(item === button));
    const team = button.dataset.mode === "docker";
    $("commands").textContent = team ? local.replace("cargo run --locked -- start",
      "docker compose up -d --build\ndocker compose ps") : local;
    $("setup").textContent = team
      ? t("需要 Docker Compose。等待服务健康后，按团队部署说明获取管理员令牌并创建成员。", "Use Docker Compose. Once healthy, follow the team guide to retrieve the admin token and add members.")
      : setup;
    $("guide").href = team ? repo + "docs/team.md" : guide;
    copy.textContent = copyLabel;
  };
}
$("copy").hidden = false;
$("copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText($("commands").textContent);
    copy.textContent = t("已复制", "Copied");
  } catch {
    const range = document.createRange();
    range.selectNodeContents($("commands"));
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    copy.textContent = t("请手动复制", "Select and copy");
  }
  clearTimeout(timer);
  timer = setTimeout(() => { copy.textContent = copyLabel; }, 2400);
};
