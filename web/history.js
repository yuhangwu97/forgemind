"use strict";

// Keep the cursor stack separate from the shell and from the approvals queue.
// The extra row tells us whether there is another page without a total count.
const runHistory = (() => {
  const size = 50;
  let cursors = [],
    rows = [],
    more = false,
    filters = { query: "", status: "", scope: null },
    fromDashboard = false,
    timer,
    request;

  function cancelSearch() {
    clearTimeout(timer);
    request?.abort();
    request = null;
  }

  async function fetchRows(next, { query, status, scope }, signal) {
    let url = "/runs?limit=" + (size + 1);
    if (next.length) url += "&before_id=" + next.at(-1);
    if (scope) {
      url += `&start=${scope.start}&end=${scope.end}`;
      if (scope.workflow) url += "&workflow=" + scope.workflow;
    }
    if (status) url += "&status=" + encodeURIComponent(status);
    if (query) url += "&q=" + encodeURIComponent(query);
    return api(url, "GET", undefined, signal);
  }

  function commit(result, next, applied) {
    filters = applied;
    cursors = next;
    rows = result.slice(0, size);
    more = result.length > size;
  }

  function formFilters() {
    return {
      query: $("run-search").value,
      status: $("run-status").value,
      scope: filters.scope,
    };
  }

  async function load(move = "refresh", scope = null) {
    cancelSearch();
    const controls = $("run-controls");
    const applied =
      move === "first" || move === "clear"
        ? { query: "", status: scope?.status || "", scope }
        : controls
          ? formFilters()
          : filters;
    const reset =
      ["first", "clear", "latest"].includes(move) ||
      applied.query !== filters.query ||
      applied.status !== filters.status;
    const next = reset ? [] : cursors.slice();
    if (!reset && move === "older" && more) next.push(rows.at(-1).id);
    if (move === "newer") next.pop();
    if (controls) {
      controls.inert = true;
      setBusy(true);
    }
    try {
      let result = await fetchRows(next, applied);
      // The last record on the current page might have been removed.
      if (!result.length && next.length) {
        next.pop();
        result = await fetchRows(next, applied);
      }
      commit(result, next, applied);
      if (move === "first") fromDashboard = Boolean(scope);
    } catch (error) {
      if (controls) {
        $("run-search").value = filters.query;
        $("run-status").value = filters.status;
        setBusy(false);
      }
      throw error;
    } finally {
      if (controls) controls.inert = false;
    }
  }

  // Escape each fragment separately. Search terms are literal text.
  function matched(value) {
    const term = filters.query;
    if (!term) return esc(value);
    const asciiLower = (s) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
    const i = asciiLower(value).indexOf(asciiLower(term));
    if (i < 0) return esc(value);
    const end = i + term.length;
    return (
      esc(value.slice(0, i)) +
      "<mark>" +
      esc(value.slice(i, end)) +
      "</mark>" +
      esc(value.slice(end))
    );
  }

  function row(r) {
    const pending = ["waiting", "processing"].includes(r.status);
    const owner = state.me.team
      ? " · " + matched(r.owner) + (r.reviewer ? " → " + esc(r.reviewer) : "")
      : "";
    const action = r.can_recover ? btn(ui("核对回执", "Verify"), "", "review:" + r.id, "blue") : pending || r.return_note || r.revision_of || r.linked
      ? btn("查看审批", "", "review:" + r.id, "blue")
      : state.me.role === "admin"
        ? btn("删除", "", "removeRun:" + r.id)
        : "";
    return `<li class="run-row" data-status="${esc(r.status)}">
      <button class="run-open" data-do="record:${r.id}">
        <span class="run-info" translate="no">
          <strong class="trunc">${matched(r.question_summary || r.question) || "#" + r.id}</strong>
          <small class="trunc">${matched("#" + r.id)} · ${matched(r.name)} · v${r.version}${owner}</small>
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
      ${at > 2 ? button("latest", ui("首页", "First"), false) : ""}
      ${button("newer", ui("上一页", "Newer"), at === 1)}
      <span class="sm">${ui("第 " + at + " 页", "Page " + at)}</span>
      ${button("older", ui("下一页", "Older"), !more)}
    </div>`;
  }

  function hasFilters() {
    return Boolean(filters.query || filters.status || filters.scope);
  }

  function count() {
    return ui(`本页 ${rows.length} 条`, `${rows.length} on this page`);
  }

  function results() {
    if (!rows.length)
      return `<p class="empty" id="run-empty">${
        hasFilters()
          ? ui(
              "没有匹配的记录。请调整关键词或清除筛选。",
              "No matches. Change your search or clear the filters.",
            )
          : fmText("还没有运行记录。")
      }</p>`;
    return `<ul id="run-list">${rows.map(row).join("")}</ul>
            ${more || cursors.length ? pager() : ""}`;
  }

  function render() {
    const options = [
      ["", ui("全部状态", "All statuses")],
      ...Object.entries(reviewLabels).map(([value, name]) => [
        value,
        fmText(name),
      ]),
    ];
    return page(
      "最近运行",
      ui(
        "点开记录，查看办理结果、查询耗时和重试情况。",
        "Open a run to review results, lookup times and retries.",
      ),
      `${
        fromDashboard
          ? `<div class="run-context">
          ${btn(ui("返回看板", "Back to dashboard"), "layout-dashboard", "nav:10", "blue")}
          <span translate="no">${filters.scope ? esc(filters.scope.label) : ui("全部日期与工作流", "All dates and workflows")}</span>
        </div>`
          : ""
      }
       <div class="run-filters" id="run-controls">
          <label class="search">${I("search")}
            <input id="run-search" type="search" maxlength="4000" value="${esc(filters.query)}"
              aria-label="${ui("搜索所有可见运行", "Search all visible runs")}"
              placeholder="${ui("搜索运行编号、工作流、问题或成员", "Search by run ID, workflow, question or user")}">
          </label>
          ${select("run-status", options, filters.status)}
          <button class="blue" id="run-clear" data-do="history:clear" ${hasFilters() ? "" : "hidden"}>${ui("清除筛选", "Clear filters")}</button>
          <small id="run-count" role="status">${count()}</small>
       </div>
       <div id="run-results">${results()}</div>`,
      `<div id="run-top">${more || cursors.length ? pager() : ""}</div>`,
    );
  }

  function setBusy(busy) {
    $("run-count").textContent = busy ? ui("正在查找…", "Searching…") : count();
    $("run-clear").hidden = !busy && !hasFilters();
    $("run-results").inert = $("run-top").inert = busy;
  }

  // Search independently of the global click queue so people can keep typing.
  // Only replace the result region, preserving input focus, selection and IME.
  function search(delay = 300) {
    const input = $("run-search");
    const applied = formFilters();
    cancelSearch();
    if (applied.query === filters.query && applied.status === filters.status) {
      setBusy(false);
      return;
    }
    setBusy(true);
    timer = setTimeout(async () => {
      if (tab !== 5 || input !== $("run-search")) return;
      const controller = (request = new AbortController());
      const current = () =>
        request === controller && tab === 5 && input === $("run-search");
      try {
        const result = await fetchRows([], applied, controller.signal);
        if (!current()) return;
        commit(result, [], applied);
        last = null;
        showSide("");
        $("run-results").innerHTML = results();
        $("run-top").innerHTML = more ? pager() : "";
        setBusy(false);
      } catch (error) {
        if (!current()) return;
        $("run-count").innerHTML =
          `${esc(error.message)} ${btn(ui("重试", "Retry"), "", "history:retry", "blue")}`;
      } finally {
        if (request === controller) request = null;
      }
    }, delay);
  }

  function bind() {
    const input = $("run-search");
    input.addEventListener("compositionstart", cancelSearch);
    input.addEventListener("compositionend", () => search());
    input.addEventListener("input", (event) => {
      if (!event.isComposing) search(input.value ? 300 : 0);
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing && !request) search(0);
    });
    $("run-status").setAttribute(
      "aria-label",
      ui("按运行状态筛选", "Filter by run status"),
    );
    $("run-status").addEventListener("change", () => search(0));
  }

  async function action(move) {
    if (move === "retry") return search(0);
    await load(move);
    last = null;
    showSide("");
    $("surface").innerHTML = render();
    bind();
    $("surface").scrollTop = 0;
    if (move === "clear") $("run-search").focus();
  }
  return { load, render, bind, action };
})();
