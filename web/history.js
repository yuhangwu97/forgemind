"use strict";

// Keep the cursor stack separate from the shell and from the approvals queue.
// The extra row tells us whether there is another page without a total count.
const runHistory = (() => {
  const size = 50;
  let cursors = [],
    rows = [],
    more = false,
    query = "",
    status = "";

  async function load(move = "refresh") {
    const next = move === "first" ? [] : cursors.slice();
    if (move === "older" && more) next.push(rows.at(-1).id);
    if (move === "newer") next.pop();
    const fetchPage = () =>
      api(
        `/runs?limit=${size + 1}${next.length ? "&before_id=" + next.at(-1) : ""}`,
      );
    let result = await fetchPage();
    // The last record may have been removed by another user.
    if (!result.length && next.length) {
      next.pop();
      result = await fetchPage();
    }
    if (move !== "refresh") query = status = "";
    cursors = next;
    rows = result.slice(0, size);
    more = result.length > size;
  }

  function row(r) {
    const pending = ["waiting", "processing"].includes(r.status);
    const owner = state.me.team
      ? " · " + esc(r.owner) + (r.reviewer ? " → " + esc(r.reviewer) : "")
      : "";
    const action = pending
      ? btn("查看审批", "", "review:" + r.id, "blue")
      : state.me.role === "admin"
        ? btn("删除", "", "removeRun:" + r.id)
        : "";
    return `<li class="run-row" data-status="${esc(r.status)}">
      <button class="run-open" data-do="record:${r.id}">
        <span class="run-info" translate="no">
          <strong class="trunc">${esc(r.question) || "#" + r.id}</strong>
          <small class="trunc">#${r.id} · ${esc(r.name)} · v${r.version}${owner}</small>
        </span>
        ${runTag(r)}
        <span class="run-time">${time(r.ms)}</span>
        <small class="run-date">${date(r.created)}</small>
      </button>${action}
    </li>`;
  }

  function pager() {
    const at = cursors.length + 1;
    const button = (move, label, disabled) =>
      `<button class="border" data-do="history:${move}" ${disabled ? "disabled" : ""}>${label}</button>`;
    return `<div class="run-pager">
      ${at > 2 ? button("first", ui("首页", "First"), false) : ""}
      ${button("newer", ui("上一页", "Newer"), at === 1)}
      <span class="sm">${ui("第 " + at + " 页", "Page " + at)}</span>
      ${button("older", ui("下一页", "Older"), !more)}
    </div>`;
  }

  function render() {
    const filters = [
      ["", ui("全部状态", "All statuses")],
      ...Object.entries(reviewLabels).map(([value, name]) => [
        value,
        fmText(name),
      ]),
    ];
    return page(
      "最近运行",
      ui(
        "点开记录，查看当时的回答、引用和运行轨迹。",
        "Open a run to inspect its answer, sources and trace.",
      ),
      rows.length
        ? `<div class="run-filters">
            <label class="search">${I("search")}
              <input id="run-search" type="search" value="${esc(query)}" aria-label="${ui("搜索本页", "Search this page")}"
                placeholder="${ui("搜索本页的编号、工作流或问题", "Search this page by ID, workflow or question")}">
            </label>
            ${select("run-status", filters, status)}
            <small id="run-count" role="status"></small>
          </div>
          <ul id="run-list">${rows.map(row).join("")}</ul>
          <p class="empty" id="run-empty" hidden>${ui("本页没有匹配的记录。", "No matches on this page.")} ${btn(ui("清除筛选", "Clear filters"), "", "history:clear", "blue")}</p>
          ${more || cursors.length ? pager() : ""}`
        : '<p class="empty">还没有运行记录。</p>',
      more || cursors.length ? pager() : "",
    );
  }

  function filter() {
    query = $("run-search").value;
    status = $("run-status").value;
    const term = query.toLowerCase().trim();
    let count = 0;
    all("#run-list .run-row").forEach((element, i) => {
      const r = rows[i];
      const text = `#${r.id} ${r.name} ${r.question} ${r.owner}`.toLowerCase();
      element.hidden =
        (status !== "" && status !== r.status) || !text.includes(term);
      if (!element.hidden) count++;
    });
    $("run-empty").hidden = count > 0;
    $("run-count").textContent = ui(
      `本页 ${count} / ${rows.length} 条`,
      `${count} of ${rows.length} on this page`,
    );
  }

  function bind() {
    if (!$("run-search")) return;
    $("run-search").addEventListener("input", filter);
    $("run-status").setAttribute(
      "aria-label",
      ui("筛选本页状态", "Filter status on this page"),
    );
    $("run-status").addEventListener("change", filter);
    filter();
  }

  async function action(move) {
    if (move === "clear") {
      $("run-search").value = $("run-status").value = "";
      filter();
      $("run-search").focus();
      return;
    }
    await load(move);
    last = null;
    showSide("");
    $("surface").innerHTML = render();
    bind();
    $("surface").scrollTop = 0;
  }
  return { load, render, bind, action };
})();
