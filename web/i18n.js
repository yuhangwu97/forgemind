"use strict";
window.fmEnglish = Object.create(null);
window.fmPatterns = [];
window.fmLang = "zh";
try {
  if (localStorage.getItem("fm.language") === "en") window.fmLang = "en";
} catch {}
document.documentElement.lang = window.fmLang === "en" ? "en" : "zh-CN";
document.addEventListener("click", (event) => {
  const control = event.target.closest("[data-language]");
  if (!control) return;
  if (window.fmLanguageGuard && !window.fmLanguageGuard()) return;
  localStorage.setItem("fm.language", window.fmLang === "en" ? "zh" : "en");
  location.reload();
});
function fmText(input) {
  if (window.fmLang !== "en" || typeof input !== "string") return input;
  const key = input.trim();
  let value = window.fmEnglish[key];
  if (!value) {
    for (const [regex, replacement] of window.fmPatterns) {
      if (regex.test(key)) {
        value = key.replace(regex, replacement);
        break;
      }
    }
  }
  return value ? input.replace(key, () => value) : input;
}
// Match only UI labels. Keep prompts, user messages, source text and JSON literal.
(() => {
  const ignore =
    'script,style,code,pre,textarea,[translate="no"],.answer,.question,.excerpt,.doc,.dialogData,.flowbtn,.space,.story.user-content';
  const published = location.pathname.startsWith("/app/");
  function localize(node) {
    if (node.nodeType === 3) {
      if (
        !published &&
        node.parentElement &&
        !node.parentElement.closest(ignore)
      ) {
        const next = fmText(node.data);
        if (next !== node.data) node.data = next;
      }
      return;
    }
    if (node.nodeType !== 1) return;
    if (node.hasAttribute("data-language")) {
      const label = window.fmLang === "en" ? "中文" : "English";
      if (node.textContent !== label) node.textContent = label;
      return;
    }
    if (
      window.fmLang !== "en" ||
      (node.matches(ignore) && node.tagName !== "TEXTAREA")
    )
      return;
    if (!published)
      for (const attr of ["title", "aria-label", "placeholder"]) {
        if (!node.hasAttribute(attr)) continue;
        const a = node.getAttribute(attr),
          b = fmText(a);
        if (a !== b) node.setAttribute(attr, b);
      }
    for (const child of node.childNodes) localize(child);
  }
  document.addEventListener("DOMContentLoaded", () => {
    localize(document.body);
    if (window.fmLang === "en" && !published)
      document.title = "ForgeMind Studio";
    new MutationObserver((events) => {
      for (const e of events) {
        if (e.type === "characterData") localize(e.target);
        else for (const child of e.addedNodes) localize(child);
      }
    }).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
})();
Object.assign(window.fmEnglish, {
  工作流: "Workflows",
  智能体: "Agents",
  知识库: "Knowledge base",
  "API 与 MCP": "API & MCP",
  模型服务: "Model provider",
  运行记录: "Run history",
  人工审批: "Approvals",
  自动化: "Automations",
  团队成员: "Team",
  导航: "Navigation",
  构建: "Build",
  服务与监测: "Operate",
  本地运行时: "Local runtime",
  退出: "Sign out",
  使用指南: "User guide",
  浅色模式: "Light mode",
  深色模式: "Dark mode",
  关闭: "Close",
  关闭侧栏: "Close panel",
  登录团队工作区: "Sign in to your workspace",
  "使用管理员分配的个人访问令牌。请勿将令牌发给其他人。":
    "Use the personal access token issued by your administrator. Keep it private.",
  访问令牌: "Access token",
  登录: "Sign in",
  请使用有效的访问令牌登录: "Sign in with a valid access token.",
  "审批口令（已启用时填写）": "Approval passphrase (if enabled)",
  登录后继续: "Sign in to continue",
  当前角色没有此权限: "Your role does not have this permission.",
  知识库助手: "Knowledge assistant",
  知识库检索: "Search documents",
  用户输入: "Input",
  用户问题: "User question",
  模型选择工具: "Tool selection",
  检索决策: "Retrieval plan",
  生成回答: "Generate",
  输出结果: "Output",
  回答与来源: "Answer and sources",
  命中片段: "Matching passages",
  知识库问答: "Document Q&A",
  原文检索: "Source lookup",
  直接生成: "Direct generation",
  "自主检索 Agent": "Retrieval agent",
  "先查资料，未命中时不调用模型":
    "Search first. Skip generation if there are no matches.",
  "模型调用工具决定是否检索，并生成检索词":
    "Let the model decide when and how to search.",
  "直接返回命中原文，无需对话模型":
    "Return matching passages without a chat model.",
  "仅调用模型，不读文档": "Use the model without document retrieval.",
  生成: "Generate",
  检索: "Retrieve",
  语义: "Semantic",
  混合: "Hybrid",
  关键词: "Keyword",
  模板: "Templates",
  工作流模板: "Workflow templates",
  编排: "Settings",
  保存: "Save",
  保存版本: "Save version",
  工作流编排: "Workflow settings",
  工作流配置: "Workflow configuration",
  "下载 YAML": "Download YAML",
  切换工作流: "Switch workflow",
  新建工作流: "New workflow",
  删除当前工作流: "Delete workflow",
  新工作流: "New workflow",
  工作流名称: "Workflow name",
  执行方式: "Execution mode",
  温度: "Temperature",
  输入问题: "Ask a question",
  系统提示词: "System prompt",
  检索方式: "Search mode",
  文档范围: "Document scope",
  指定文档: "Selected documents",
  全部文档: "All documents",
  文档已删除或不存在: "Document missing or deleted",
  "还没有可选文档，请先导入资料。": "Import documents first.",
  搜索文档名称: "Search by document name",
  "每次运行独立处理一个问题。": "Runs are independent unless you start a chat.",
  "原文检索不调用对话模型。": "Source lookup does not call the chat model.",
  "模型通过工具调用，在搜索知识库与直接回答之间选择。该步骤会增加一次模型调用。":
    "A separate model call decides whether to search or respond directly.",
  "所有检索节点共用检索设置，生成节点共用系统提示词和温度。":
    "Search nodes share retrieval settings. Generation nodes share the system prompt and temperature.",
  "包括今后导入的文档。": "Includes documents added later.",
  "中英文全文匹配，按 BM25 排序，适合名称和编号。":
    "BM25 full-text search for Chinese and English names and identifiers.",
  "查找含义相近的片段，适合换一种说法提问。":
    "Match the meaning of a question even when the wording differs.",
  "结合关键词与语义检索，兼顾精确匹配与近义表达。":
    "Combine keyword and semantic search for exact and related matches.",
  "向量服务未启用，请切换到关键词检索。":
    "Embeddings are disabled. Use keyword search.",
  "向量服务离线，请恢复服务或切换到关键词检索。":
    "Restore the embedding service or use keyword search.",
  "所选范围的向量正在生成，请稍后再试或切换到关键词检索。":
    "Indexing is in progress. Try again later or use keyword search.",
  调整流程: "Edit workflow",
  修改地址: "Update address",
  补开发票: "Request invoice",
  咨询售后: "Ask about support",
  查看回答和检索来源: "View answer and sources",
  "本地 API": "Local API",
  查看发布与调用方式: "View publishing options",
  运行会调用实际业务接口: "This run calls business APIs",
  此流程含人工审批: "This workflow requires approval",
  未绑定: "Unbound",
  请检查工具配置: "Check tool configuration",
  "查询可能直接发送当前文本，请检查数据范围。":
    "A query may send the current text. Check what it contains.",
  "进入审批后暂停，通过后继续执行。":
    "Execution pauses at the approval step and resumes once approved.",
  试试条件成立时的路径: "Try the matching branch",
  试试没有匹配时的路径: "Try the fallback branch",
  "先添加资料，再问一个需要查阅原文的问题。":
    "Add a document, then ask a question about its contents.",
  "按画布连线执行，运行轨迹会显示实际经过的节点。":
    "Follow the connections on the canvas and inspect the actual path in the trace.",
  导入我的文档: "Import documents",
  "支持 Markdown、TXT 和含文字的 PDF": "Markdown, TXT and searchable PDF",
  试用入门指南: "Try the sample guide",
  导入一份真实的本地说明文档: "Import a local sample document",
  入门指南: "Getting started",
  "单个文档上限为多少？": "What is the file size limit?",
  填入示例问题: "Insert sample question",
  查看知识库: "View knowledge base",
  查看检索片段: "View source",
  查看审批: "Review",
  查看当前原文: "View current document",
  "原文已删除，当前为运行快照。": "Document deleted. Showing the run snapshot.",
  创建: "Create",
  从模板创建: "Use template",
  名称: "Name",
  给工作流起个名字: "Name your workflow",
  "继承当前工作流的提示词、温度、检索方式、检索上限与文档范围。":
    "Inherits the current prompt, temperature, retrieval mode, result limit and document scope.",
  "工作流执行中…": "Running workflow…",
  "输入问题…": "Ask a question…",
  试运行问题: "Test input",
  "会话记忆 · Enter 发送": "Memory on · Enter to send",
  "单次问答 · Enter 发送": "Single turn · Enter to send",
  发送问题: "Send",
  "运行结束后可查看轨迹。": "The trace appears after a run.",
  "先发送一个问题，查看各步骤的实际执行情况。":
    "Send a question to see the steps executed.",
  运行: "Run",
  运行配置快照: "Run configuration",
  运行结果: "Result",
  清空当前显示: "Clear view",
  未保存: "Unsaved",
  运行中: "Running",
  试运行: "Test run",
  发布: "Publish",
  已发布: "Published",
  草稿: "Draft",
  检索测试: "Test retrieval",
  导入文档: "Import documents",
  刷新: "Refresh",
  运行轨迹: "Trace",
  复制结果: "Copy result",
  再次运行: "Run again",
  本地工作流: "Local workflow",
  "已暂停，等待人工审批。": "Paused for approval.",
  "正在执行，请勿重复提交。": "Running. Do not submit again.",
  失败: "Failed",
  执行成功: "Succeeded",
  请求失败: "Request failed",
  "无法连接本机运行时，请检查 ForgeMind 服务。":
    "Cannot reach ForgeMind. Check the local service.",
  查询内容: "Query",
  输入关键词或问题: "Enter keywords or a question",
  测试检索: "Test search",
  "仅用于测试，不改工作流": "Test only. Workflow settings stay unchanged.",
  本地知识库: "Local knowledge base",
  向量索引: "Embedding index",
  刷新索引状态: "Refresh index",
  补齐向量: "Index missing passages",
  可先用关键词检索: "Keyword search is available",
  未启用: "Disabled",
  正在生成向量: "Indexing",
  服务离线: "Offline",
  等待导入: "Waiting for documents",
  已就绪: "Ready",
  待补齐: "Incomplete",
  文档名称: "Document",
  分段: "Passages",
  向量进度: "Embeddings",
  大小: "Size",
  更新时间: "Updated",
  操作: "Actions",
  删除: "Delete",
  "没有匹配的文档。": "No matching documents.",
  "导入资料后可查看正文、检索片段，并在工作流中引用。":
    "Import documents to search, read and cite them in workflows.",
  导入入门指南: "Import sample guide",
  "所有工作流共用一个 OpenAI 兼容的 Chat Completions 服务。":
    "All workflows share an OpenAI-compatible Chat Completions endpoint.",
  "填写到 /v1 等服务前缀，不带 /chat/completions。仅本机允许 HTTP。":
    "Include the API prefix such as /v1. Omit /chat/completions. HTTP requires loopback.",
  模型名称: "Model name",
  "已设置，留空可保留": "Leave blank to keep current key",
  本机无需密钥时留空: "Optional for local models",
  "只保存在服务进程内存中。更换地址后不会沿用原密钥。":
    "Kept in memory until restart. Changing the endpoint clears the key.",
  清除当前密钥: "Clear key",
  "模型会收到问题、系统提示词和命中的文档片段。请仅连接你信任的服务。更改模型后，涉及生成的已发布流程需重新发布。":
    "The model receives questions, prompts and matching passages. Use a trusted endpoint. Republish affected workflows after model changes.",
  保存配置: "Save settings",
  测试已保存的连接: "Test connection",
  本机发布: "Published apps",
  "只有已发布的工作流可通过下列入口调用。发布时固定检索方式与文档范围，检索使用范围内的最新内容。":
    "Publishing fixes the workflow version and document scope. Queries read the latest contents of those documents.",
  "应用与 HTTP API": "Apps and HTTP API",
  打开应用: "Open app",
  复制本机链接: "Copy link",
  复制请求: "Copy request",
  撤回发布: "Unpublish",
  "还没有已发布的工作流。": "No workflows published yet.",
  发布当前工作流: "Publish current workflow",
  "MCP · 标准输入输出": "MCP · stdio",
  "保持工作台运行，将以下配置中的服务器添加到本机 MCP 客户端。客户端可调用所有已发布的工具，回答可能包含资料原文。工作流暂停时会返回待审批的运行编号，请到人工审批查看。":
    "Keep Studio running and add this server to your MCP client. It can call published tools and may receive document excerpts. For paused workflows, review the returned run ID in Approvals.",
  复制配置: "Copy configuration",
  最近运行: "Recent runs",
  "最近 200 次 · 点击问题查看当时的回答、引用快照和实际耗时。":
    "Open a question to see the answer, sources and timing for each of the 200 most recent runs.",
  问题: "Question",
  状态: "Status",
  耗时: "Duration",
  时间: "Time",
  "还没有运行记录。": "No runs yet.",
  智能体配置: "Agent settings",
  "配置当前工作流的模型行为和检索策略。切换工作流可以维护不同的助手。":
    "Configure the prompt and search strategy for this workflow. Switch workflows to manage other assistants.",
  "从 OpenAPI、Swagger 或 MCP 接入工具": "Connect via OpenAPI, Swagger or MCP",
  发布到本机: "Publish workflow",
  "本机应用页、API 和 MCP 客户端可调用此版本。以后修改草稿需重新发布。重新发布将使旧发布中的待审批申请失效。":
    "Make this version available to apps, the API and MCP clients. Republish to update it. Republishing invalidates pending requests from the previous release.",
  "使用范围内文档的最新内容。": "Uses current documents in scope.",
  取消: "Cancel",
  确认发布: "Confirm publication",
  导入知识库: "Import documents",
  选择文件: "Select files",
  "导入后后台生成向量，关键词检索可立即使用。":
    "Embeddings run in the background. Keyword search works immediately.",
  导入并索引: "Import and index",
  请选择文档: "Choose a document",
  已复制: "Copied",
  手动复制: "Copy manually",
  画布: "Canvas",
  撤销移动: "Undo move",
  重做移动: "Redo move",
  缩小: "Zoom out",
  恢复缩放: "Reset zoom",
  放大: "Zoom in",
  居中显示: "Center",
  自动布局: "Auto layout",
  居中显示画布: "Center canvas",
  请等待当前运行完成: "Wait for the current run.",
  请先保存当前配置: "Save your changes first.",
  "当前修改尚未保存，确定放弃修改？": "Discard unsaved changes?",
  "放弃本次未保存的修改？": "Discard changes?",
  "撤回发布后，该版本不再接受 API 和 MCP 调用。继续？":
    "Stop API and MCP access to this version?",
  已发布至本机: "Published",
  已撤回: "Unpublished",
  服务配置已保存: "Settings saved",
  请先保存配置: "Save your settings first.",
  "正在请求已保存的模型…": "Contacting model…",
  "正在检索…": "Searching…",
  "请输入查询内容。": "Enter a query.",
  "所选范围没有匹配片段，请调整查询内容或文档范围。":
    "No matches. Change the query or document scope.",
  "删除本次运行记录和引用快照？": "Delete this run and its source snapshot?",
  "问题和命中的资料会交给所填写的服务。确认信任此地址并保存？":
    "Questions and passages will be sent to this endpoint. Trust it and save?",
});
window.fmPatterns.push(
  [/^v(\d+) · 草稿$/, "v$1 · Draft"],
  [/^v(\d+) · 已发布$/, "v$1 · Published"],
  [/^已发布 v(\d+)$/, "Published v$1"],
  [/^人工审批 · (\d+)$/, "Approvals · $1"],
  [/^(\d+) 份文档$/, "$1 documents"],
  [/^(\d+) 份本地文档$/, "$1 local documents"],
  [
    /^(\d+) 份文档 · (\d+) 个片段 · 当前工作区共享$/,
    "$1 documents · $2 passages · Shared workspace",
  ],
  [/^检索来源 · (\d+)$/, "Sources · $1"],
  [/^已保存 v(\d+)$/, "Saved v$1"],
  [/^运行 #(\d+)$/, "Run #$1"],
  [/^命中 (\d+) 个片段$/, "$1 matching passages"],
  [/^关键词 · 全部文档$/, "Keyword · All documents"],
  [/^指定 (\d+) 份$/, "$1 selected"],
  [/^关键词第 (\d+) 名$/, "Keyword rank $1"],
);
Object.assign(window.fmEnglish, {
  打开知识库: "Open knowledge base",
  "1　先导入一份文档": "1　Import a document",
  "打开知识库导入资料。导入后可先做一次检索测试，核对正文片段。":
    "Import a file in Knowledge base. Test a query and inspect the passages before running the workflow.",
  "2　选择工作流": "2　Select a workflow",
  "通过左上角切换。固定检索适合根据资料作答。自主检索额外调用支持工具的模型。原文检索直接展示片段。在编排中设置关键词、语义或混合检索，并指定允许检索的文档。":
    "Use the top-left switcher. Choose fixed search for document Q&A, agent retrieval for model routing, or source lookup for excerpts. In Settings, select keyword, semantic or hybrid search and your document scope.",
  "3　试用条件分支": "3　Test a branch",
  "在「工作流 → 模板」中创建「工单分流」，分别输入“补开发票”和“修改地址”。点击节点修改规则、插入步骤或重新连线。保存版本后试运行。":
    "Create a ticket routing draft from Templates. Try “invoice” and “change address”. Click nodes to edit rules or reconnect steps. Save a version before testing.",
  "4　运行与核对": "4　Run and inspect",
  "发送问题，核对回答、引用和轨迹。默认单次运行。选择「新建会话」可让模型参考之前成功的问答。":
    "Check the answer, citations and trace. Runs are independent by default. Choose New chat to use earlier successful turns.",
  "5　接入业务 API": "5　Connect APIs",
  "在「业务工具」导入 OpenAPI、连接 MCP 或手动注册接口。在画布中插入「多工具 Agent」「变量映射」或「结构化输出」。写入前请在「人工审批」核对请求，试运行也可能操作外部系统。":
    "In Business tools, import OpenAPI, connect MCP or register an endpoint. Add an agent, field mapping or JSON output on the canvas. Inspect proposed writes in Human review. Test runs can call real services.",
  "6　自动运行": "6　Automate a workflow",
  "发布工作流后，在「自动化」绑定发布版本，选择 Webhook、按间隔或每日定时，可选群机器人通知。重新发布后请创建新的触发器。":
    "Publish, then bind a webhook, interval or daily trigger in Automations. Add a group notification if needed. Create a new trigger after republishing.",
  "记录会保存问题、回答、命中的原文片段与流程快照。删除资料后，已有快照仍保留，需在运行记录中单独删除。":
    "History includes inputs, answers, source passages and workflow snapshots. Delete snapshots separately from their source documents.",
  "设置 FORGEMIND_EMBED_PORT 后重启。Mac 启动器自动配置。关键词检索仍可使用。":
    "Set FORGEMIND_EMBED_PORT and restart, or use the Mac launcher. Keyword search remains available.",
  "删除此文档和检索索引？指定此文档的工作流需要重新配置范围。已有运行记录中的快照会保留。":
    "Delete this document and index? Update workflows that reference it. Saved run snapshots will remain.",
  "仅使用经过核实的业务数据。": "Only use verified business data.",
  "只根据提供的资料回答。": "Use only the provided sources.",
  "只使用已核实的业务信息。": "Use only verified business information.",
  "请用简洁的中文回应。": "Respond concisely in English.",
  "你是资料助手。用简洁的中文回答，保留原文中的关键名称、数字和操作步骤。":
    "Give a concise answer in English. Preserve important names, numbers and steps from the sources.",
  "{{vars.customer}} · 来自{{vars.source}}":
    "{{vars.customer}} · via {{vars.source}}",
  "商品 {{vars.sku}} 可用库存为 {{vars.qty}} 件":
    "{{vars.sku}} has {{vars.qty}} units in stock",
  "试用申请 · {{vars.customer}} · {{vars.seats}} 个席位":
    "Trial · {{vars.customer}} · {{vars.seats}} seats",
  "核对客户名称、席位数量和目标系统。批准后创建试用工单。":
    "Verify the customer, seat count and destination before creating the trial ticket.",
  "共找到 {{count}} 个相关片段\n{{context}}":
    "Found {{count}} passages\n{{context}}",
  "没有匹配的原文。请尝试具体名称或编号。":
    "No matches. Try a specific name or ID.",
  "没找到与“{{question}}”相关的资料。请补充产品名称、编号或文档中的关键词。":
    "No sources matched “{{question}}”. Add a product name, ID or keyword.",
  "顾客反馈：{{question}}\n处理参考：{{text}}":
    "Customer request · {{question}}\nReference · {{text}}",
  "请核对订单号、客户反馈和接口地址。若缺少必要信息，请拒绝本次申请。通过后将创建一条售后工单。":
    "Verify the order, feedback and destination. Reject incomplete requests. Approval creates a support ticket.",
  "工单创建结果 · {{text}}": "Ticket result · {{text}}",
  发票: "invoice",
  "财务组 · 请补充订单号和开票抬头":
    "Finance · Provide the order number and billing name",
  "客服组 · 请补充产品名称和问题描述":
    "Support · Provide the product name and issue",
  "处理建议 · {{text}}\n原始请求 · {{question}}":
    "Suggested action · {{text}}\nOriginal request · {{question}}",
  "先用订单号 FM1024 查订单，再用订单返回的 sku 查询库存":
    "Look up order FM1024, then use its sku to check stock.",
});
window.fmPatterns.push(
  [/^本地工作流 · #(\d+)$/, "Local workflow · #$1"],
  [/^原文检索 · #(\d+)$/, "Source lookup · #$1"],
  [
    /^(检索设置 · )?(关键词|语义|混合) · (全部文档|指定 \d+ 份) · Top (\d+)$/,
    (_, start, mode, scope, k) =>
      (start ? "Retrieval · " : "") +
      fmText(mode) +
      " · " +
      fmText(scope) +
      " · Top " +
      k,
  ],
  [/^检索来源 · (\d+)$/, "Sources · $1"],
);
// Translate the bundled recipes only while creating a new draft. Uploaded
// YAML, persisted workflows and run results always retain their original text.
function builtinRecipe(recipe) {
  if (fmLang !== "en") return recipe;
  const copy = JSON.parse(JSON.stringify(recipe), (_, v) =>
    typeof v === "string" ? fmText(v) : v,
  );
  copy.sample = copy.sample
    .replace("云杉工作室", "Sparrow Studio")
    .replace("试用", "Trial")
    .replace("设计", "Design")
    .replace("官网", "Web");
  return copy;
}

// Shared by the workspace and the reviewer-only portal. The text payload is
// the exact, fixed message used by automation::approval_notice.
window.fmBotName = (bot) =>
  ({
    feishu: fmLang === "en" ? "Feishu" : "飞书",
    dingtalk: fmLang === "en" ? "DingTalk" : "钉钉",
    wecom: fmLang === "en" ? "WeCom" : "企业微信",
  })[bot] || "";
window.fmApprovalNotice = (approval, id) => {
  if (!approval?.notify) return null;
  const t = (zh, en) => (fmLang === "en" ? en : zh);
  const state = approval.notification_status;
  const label = {
    waiting: t("通过后将发送群消息，拒绝不发送。", "Approving sends this group message. Rejecting skips it."),
    unconfigured: t("提交时未配置有效机器人，本次不发送通知。", "No valid bot was configured at submission. This run will not send a message."),
    skipped: t("已拒绝，未发送通知。", "Rejected. No message sent."),
    sending: t("正在发送审批通知。", "Sending approval notice."),
    sent: t("机器人已接收审批通知。", "The bot accepted the approval notice."),
    changed: t("机器人配置已变更，本次不发送通知。", "Bot settings changed. This notice is skipped."),
    failed: t("通知未确认送达，请核对群消息。系统不会重发。", "Delivery was not confirmed. Check the group before taking action. No automatic retry."),
    unknown: t("发送时服务中断，请核对群消息。系统不会重发。", "Delivery was interrupted. Check the group. No automatic retry."),
  }[state];
  return {
    title: t("审批通知", "Approval notice") + " · " + fmBotName(approval.notify),
    label,
    warning: ["unconfigured", "changed", "failed", "unknown"].includes(state),
    text: state === "skipped" ? "" : "ForgeMind · 运行 #" + id + " · 审批已通过",
  };
};
