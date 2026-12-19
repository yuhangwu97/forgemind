"use strict";

// Retrieval settings are shared by the flow editor and the independent
// document search panel. Index refreshes must not reload an edited draft.
let hits = [],
  keyword = "";
const retrievalNames = { keyword: "关键词", semantic: "语义", hybrid: "混合" };
let testSettings,
  indexTimer,
  indexing = false;

function resetRetrieval() {
  testSettings = null;
  hits = [];
}

function missingIds(ids) {
  const known = new Set(state.docs.map((d) => d.id));
  return ids.filter((id) => !known.has(id));
}
function retrievalLabel(flow, snapshot = false) {
  const ids = flow.document_ids || [];
  const missing = snapshot ? [] : missingIds(ids);
  const scope = missing.length
    ? `缺失 ${missing.length} 份`
    : ids.length
      ? `指定 ${ids.length} 份`
      : "全部文档";
  return `${retrievalNames[flow.retrieval || "keyword"]} · ${scope}`;
}
function docChoices(ids) {
  const selected = new Set(ids);
  const missing = missingIds(ids).map((id) => ({
    id,
    name: "文档已删除或不存在",
    missing: true,
  }));
  return (
    [...missing, ...state.docs]
      .map(
        (d) =>
          `<label class="doc-choice ${d.missing ? "error" : ""}"><input type="checkbox" value="${d.id}" ${selected.has(d.id) ? "checked" : ""}><span class="grow">${esc(d.name)}</span><small>#${d.id}</small></label>`,
      )
      .join("") || "<small>还没有可选文档，请先导入资料。</small>"
  );
}
function readRetrieval() {
  const limited = $("docscope").value === "selected";
  return {
    retrieval: $("retrieval").value,
    top_k: +$("topk").value,
    document_ids: limited
      ? all("#doclist input:checked").map((el) => +el.value)
      : [],
    limited,
  };
}
function scopeWarning({ limited, document_ids: ids }) {
  if (limited && !ids.length)
    return "请至少勾选一份文档。如需检索全库，请选择「全部文档」。";
  if (missingIds(ids).length)
    return "已选文档缺失，请取消勾选缺失项，重新指定范围。";
  return "";
}
function checkedRetrieval() {
  const form = readRetrieval();
  const warning = scopeWarning(form);
  if (warning) throw Error(warning);
  const { retrieval, document_ids, top_k } = form;
  return { retrieval, document_ids, top_k };
}
function vectorWarning(settings) {
  if ((settings.retrieval || "keyword") === "keyword") return "";
  const e = state.embedding;
  if (!e?.enabled) return "向量服务未启用，请切换到关键词检索。";
  if (!e.available) return "向量服务离线，请恢复服务或切换到关键词检索。";
  const ids = settings.document_ids || [];
  if (
    state.docs.some(
      (d) => (!ids.length || ids.includes(d.id)) && d.indexed < d.chunks,
    )
  )
    return e.running || indexing
      ? "所选范围的向量正在生成，请稍后再试或切换到关键词检索。"
      : state.me.role === "admin"
        ? "所选范围的向量不完整，请到知识库补齐向量或切换到关键词检索。"
        : ui(
            "所选范围的向量不完整，请联系管理员补齐或切换到关键词检索。",
            "Ask an administrator to complete indexing or switch to keyword search.",
          );
  return "";
}
function updateRetrieval() {
  if (!$("retrieval")) return;
  if ($("retrieveFields") && $("kind"))
    $("retrieveFields").hidden =
      !kinds[+$("kind").value][1].includes("retrieve") &&
      !f.document_ids?.length;
  const settings = readRetrieval();
  const warning = scopeWarning(settings);
  $("doclist").hidden = !settings.limited;
  $("scopeHint").textContent =
    warning ||
    (settings.limited
      ? `已选 ${settings.document_ids.length} 份。只检索所选文档，不包含新增文档。`
      : "包括今后导入的文档。");
  $("scopeHint").classList.toggle("error", !!warning);
  const problem = vectorWarning(settings);
  $("retrievalHint").textContent =
    problem ||
    {
      keyword: "中英文全文匹配，按 BM25 排序，适合名称和编号。",
      semantic: "查找含义相近的片段，适合换一种说法提问。",
      hybrid: "结合关键词与语义检索，兼顾精确匹配与近义表达。",
    }[settings.retrieval];
  $("retrievalHint").classList.toggle("error", !!problem);
}
function retrievalFields(settings) {
  const ids = settings.document_ids || [];
  const limited = settings.limited ?? !!ids.length;
  return `<div class="retrieval">
  <div class="search-pair">${field("检索方式", select("retrieval", Object.entries(retrievalNames), settings.retrieval || "keyword"))}${field(
    "Top K",
    select(
      "topk",
      Array.from({ length: 8 }, (_, i) => [i + 1, i + 1]),
      settings.top_k,
    ),
  )}</div>
  <small id="retrievalHint" aria-live="polite"></small>
  ${field(
    "文档范围",
    select(
      "docscope",
      [
        ["all", "全部文档"],
        ["selected", "指定文档"],
      ],
      limited ? "selected" : "all",
    ),
  )}
  <div id="doclist" role="group" aria-label="指定文档" ${limited ? "" : "hidden"}>${docChoices(ids)}</div>
  <small id="scopeHint" aria-live="polite"></small>
  </div>`;
}
function rankInfo(h) {
  return [
    h.keyword_rank == null ? "" : `关键词第 ${h.keyword_rank} 名`,
    h.similarity == null ? "" : `余弦相似度 ${Number(h.similarity).toFixed(3)}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

function testPanel() {
  testSettings ??= { ...f };
  return (
    panelHead("检索测试") +
    `<div class="scroll">${field("查询内容", `<textarea id="query" rows="2" placeholder="输入关键词或问题">${esc(keyword)}</textarea>`)}${retrievalFields(testSettings)}<div class="flex">${btn("测试检索", "search", "test", "primary")}<small>仅用于测试，不改工作流</small></div><div class="line"></div><div id="hits" aria-live="polite">${hits.length ? hitResults() : ""}</div></div>`
  );
}
function hitResults() {
  return `<small>命中 ${hits.length} 个片段</small>${hits
    .map((h, i) =>
      item(
        esc(h.name) + " · 第 " + h.chunk + " 段",
        (rankInfo(h) ? rankInfo(h) + "<br>" : "") + esc(h.text.slice(0, 175)),
        "file-text",
        "hit:" + i,
      ),
    )
    .join("")}`;
}

function indexStatus() {
  const e = state.embedding;
  const running = indexing || e?.running;
  const ready = e?.available && e.total === e.indexed;
  const text = !e?.enabled
    ? "未启用"
    : running
      ? "正在生成向量"
      : !e.available
        ? "服务离线"
        : !e.total
          ? "等待导入"
          : ready
            ? "已就绪"
            : "待补齐";
  const note = !e?.enabled
    ? "设置 FORGEMIND_EMBED_PORT 后重启。Mac 启动器自动配置。关键词检索仍可使用。"
    : !e.available
      ? "请检查向量模型服务，恢复后刷新状态。关键词检索仍可使用。"
      : `${esc(e.model)} · ${e.indexed} / ${e.total} 个片段${!ready ? " · 可先用关键词检索" : ""}`;
  return `<div class="vector-status"><div class="grow"><div class="flex"><b>向量索引</b>${tag(text, ready && e.total && !running)}</div>
    <small>${note}</small>${e?.error ? `<small class="error">${esc(e.error)}</small>` : ""}</div>
    <div class="flex">${ib("refresh-cw", "indexRefresh", "刷新索引状态")}${state.me.role === "admin" ? `<button class="border" data-do="index" ${!e?.enabled || !e.available || running || ready ? "disabled" : ""}>${I("layers")}补齐向量</button>` : ""}</div></div>`;
}
function scheduleIndexRefresh(force = false) {
  clearTimeout(indexTimer);
  if (force || state.embedding?.running || indexing) {
    indexTimer = setTimeout(() => refreshIndex().catch(failure), 1500);
  }
}
async function refreshIndex() {
  // Do not re-render forms or replace the current workflow while editing.
  const current = state;
  const next = await api("/state?scope=index");
  if (current !== state) return;
  const docsChanged =
    next.docs.length !== state.docs.length ||
    next.docs.some(
      (d, i) =>
        d.id !== state.docs[i].id || d.created_at !== state.docs[i].created_at,
    );
  state.embedding = next.embedding;
  state.docs = next.docs;
  if (docsChanged) {
    if ($("doclist")) {
      const selected = all("#doclist input:checked").map((el) => +el.value);
      $("doclist").innerHTML = docChoices(selected);
    }
    hits = [];
    if ($("hits")) $("hits").replaceChildren();
    if (tab === 2) {
      const filter = $("filter")?.value;
      $("surface").innerHTML = knowledge();
      if (filter && $("filter")) {
        $("filter").value = filter;
        $("filter").dispatchEvent(new Event("input", { bubbles: true }));
      }
    } else drawGraph();
  }
  if ($("indexStatus")) {
    $("indexStatus").innerHTML = indexStatus();
    for (const d of state.docs) {
      const el = $("count-" + d.id);
      if (el) el.textContent = vectorCount(d);
    }
  }
  if ($("chatWarning"))
    $("chatWarning").textContent =
      scopeWarning({ document_ids: f.document_ids || [] }) || vectorWarning(f);
  updateRetrieval();
  scheduleIndexRefresh();
}
function vectorCount(d) {
  return state.embedding?.enabled
    ? `${d.indexed ?? 0} / ${d.chunks}`
    : "未启用";
}
async function fillVectors() {
  if (indexing || state.embedding?.running) return;
  indexing = true;
  $("indexStatus").innerHTML = indexStatus();
  scheduleIndexRefresh();
  let result;
  try {
    result = await api("/index", "POST", {});
  } finally {
    indexing = false;
    await refreshIndex();
  }
  notify(`本次补齐 ${result.indexed} 个片段`);
}
function knowledge() {
  const docs = state.docs;
  return page(
    "本地知识库",
    `${docs.length} 份文档 · ${docs.reduce((a, d) => a + d.chunks, 0)} 个片段 · 当前工作区共享`,
    `<div id="indexStatus" aria-live="polite">${indexStatus()}</div>` +
      (docs.length
        ? `<label class="search">${I("search")}<input type="search" id="filter" placeholder="搜索文档名称" aria-label="搜索文档名称"></label>` +
          table(
            ["文档名称", "ID", "分段", "向量进度", "大小", "更新时间", "操作"],
            docs.map((d) => [
              linkTitle(d.name, "file-text", "doc:" + d.id),
              "#" + d.id,
              d.chunks,
              `<span id="count-${d.id}">${vectorCount(d)}</span>`,
              Math.ceil(d.size / 1024) + " KB",
              date(d.created_at),
              btn("删除", "", "removeDoc:" + d.id),
            ]),
          ) +
          '<p class="empty" id="empty" hidden>没有匹配的文档。</p>'
        : `<div class="empty">导入资料后可查看正文、检索片段，并在工作流中引用。</div>${btn("导入入门指南", "book-open", "guide", "border")}`),
  );
}

function importDialog() {
  showDialog(
    "导入知识库",
    field(
      "选择文件",
      '<input type="file" id="files" multiple accept=".md,.markdown,.txt,.pdf">',
      "支持 UTF-8 文本、Markdown 和带文字的 PDF。每份 ≤10 MiB，正文 ≤8 MiB。成功后同名文档将被替换。" +
        (state.embedding?.enabled
          ? "导入后后台生成向量，关键词检索可立即使用。"
          : ""),
    ) + '<p id="progress"></p>',
    btn("取消", "", "close", "border") +
      btn("导入并索引", "upload", "add", "primary"),
  );
}
async function upload(files) {
  if (!files.length) throw Error("请选择文档");
  const failed = [];
  let ok = 0;
  for (const file of files) {
    if ($("progress")) $("progress").textContent = "正在处理 " + file.name;
    const data = new FormData();
    data.append("file", file);
    try {
      await api("/docs", "POST", data);
      ok++;
    } catch (e) {
      failed.push(file.name + " · " + e.message);
    }
  }
  $("dialog").close();
  hits = [];
  keyword = "";
  last = null;
  await refresh();
  await navigate(tab);
  if (ok && state.embedding?.enabled) scheduleIndexRefresh(true);
  if (failed.length)
    showDialog(
      `已导入 ${ok} 个文件`,
      `<p class="error">${esc(failed.join("\n"))}</p>`,
    );
  else notify(`已导入 ${ok} 个文件`);
}
function docExcerpt(hit) {
  showDialog(
    "检索片段",
    `<b>${esc(hit.name)} · 第 ${hit.chunk} 段</b><p class="sm">${rankInfo(hit)}</p><div class="line"></div><p translate="no" class="story">${esc(hit.text)}</p>`,
    (state.docs.some((d) => d.id === hit.id)
      ? btn("查看当前原文", "file-text", "doc:" + hit.id, "border")
      : "<small>原文已删除，当前为运行快照。</small>") +
      btn("关闭", "", "close", "primary"),
  );
}

function knowledgeInput(t) {
  if (t.id === "kind" && $("kindhint")) {
    $("kindhint").textContent = kinds[+t.value][2];
    updateRetrieval();
  }
  if (t.closest(".retrieval")) updateRetrieval();
  if (side === "search" && (t.id === "query" || t.closest(".retrieval"))) {
    keyword = $("query").value;
    testSettings = readRetrieval();
    hits = [];
    $("hits").replaceChildren();
    return true;
  }
  if (t.id === "filter") {
    let count = 0;
    all("tbody tr").forEach((row) => {
      row.hidden = !row.cells[0].textContent
        .toLowerCase()
        .includes(t.value.toLowerCase());
      if (!row.hidden) count++;
    });
    $("empty").hidden = !!count;
  }
  return false;
}

async function knowledgeAction(key, n) {
  if (
    ["index", "import", "add", "guide", "removeDoc"].includes(key) &&
    state.me.role !== "admin"
  )
    throw Error("当前角色没有此权限");
  switch (key) {
    case "import":
      importDialog();
      break;
    case "index":
      fillVectors().catch(failure);
      break;
    case "indexRefresh":
      await refreshIndex();
      notify("已刷新索引状态");
      break;
    case "add":
      {
        const files = [...$("files").files];
        const duplicates = files
          .map((d) => d.name.trim())
          .filter(
            (name, i, all) =>
              state.docs.some((d) => d.name === name) ||
              all.indexOf(name) !== i,
          );
        if (
          duplicates.length &&
          !confirm("确认替换以下同名文档？\n" + duplicates.join("\n"))
        )
          break;
        await upload(files);
      }
      break;
    case "guide": {
      const name = "ForgeMind-入门指南.md";
      if (
        state.docs.some((d) => d.name === name) &&
        !confirm("将替换同名文档，继续？")
      )
        break;
      const response = await fetch("/guide.md");
      if (!response.ok) throw Error("入门指南读取失败");
      await upload([new File([await response.text()], name)]);
      break;
    }
    case "doc": {
      const d = await api("/docs/" + n);
      showDialog(
        esc(d.doc.name),
        `<p class="sm">${d.doc.chunks} 个片段 · ${date(d.doc.created_at)}</p><div class="line"></div><p translate="no" class="story">${esc(d.body)}</p>`,
      );
      break;
    }
    case "src":
      docExcerpt(last.hits[n]);
      break;
    case "hit":
      docExcerpt(hits[n]);
      break;
    case "test": {
      const testButton = q('[data-do="test"]');
      testButton.disabled = true;
      const settings = testSettings;
      const query = (keyword = $("query").value);
      hits = [];
      $("hits").textContent = "正在检索…";
      try {
        if (!query.trim()) throw Error("请输入查询内容。");
        const { retrieval, document_ids, top_k } = checkedRetrieval();
        const result = await api("/search", "POST", {
          query,
          k: top_k,
          retrieval,
          document_ids,
        });
        if (settings !== testSettings || keyword !== query || !$("hits")) break;
        hits = result;
        $("hits").innerHTML = hits.length
          ? hitResults()
          : "<p class='muted'>所选范围没有匹配片段，请调整查询内容或文档范围。</p>";
      } catch (e) {
        if (settings === testSettings && keyword === query && $("hits"))
          $("hits").innerHTML = `<p class="error">${esc(e.message)}</p>`;
      } finally {
        testButton.disabled = false;
        if (state.embedding?.running) refreshIndex().catch(failure);
      }
      break;
    }
    case "removeDoc":
      if (
        confirm(
          "删除此文档和检索索引？指定此文档的工作流需要重新配置范围。已有运行记录中的快照会保留。",
        )
      ) {
        await api("/docs/" + n, "DELETE");
        hits = [];
        last = null;
        await refresh();
        await navigate(2);
      }
      break;
    default:
      return false;
  }
  return true;
}
