"use strict";

const dashboard = (() => {
  let data;
  async function load(days = data?.days ?? 7, workflow = data?.workflow) {
    const scope = workflow ? "&workflow=" + workflow : "";
    data = await api("/dashboard?days=" + days + scope);
  }

  const number = (n) =>
    n == null ? "—" : n.toLocaleString(fmLang === "en" ? "en-US" : "zh-CN");
  const stamp = (epoch) =>
    new Date((epoch + data.offset) * 1000)
      .toISOString()
      .slice(5, 16)
      .replace("T", " ");
  const day = (i) =>
    stamp(data.start + 86400 * i)
      .slice(0, 5)
      .replace("-", "/");
  const step = (r) => {
    const kind = fmText(nodes[r.step]?.[0]) || ui("未知步骤", "Unknown step");
    return esc(r.node ? kind + " · " + r.node : kind);
  };
  function filters() {
    const options = [["", ui("全部工作流", "All workflows")]];
    const live = new Set();
    for (const w of state.flows) {
      live.add(w.id);
      options.push([w.id, "#" + w.id + " · " + w.flow.name]);
    }
    // A historical run can outlive its workflow.
    for (const w of data.workflows) {
      if (!live.has(w.id)) {
        live.add(w.id);
        options.push([
          w.id,
          "#" + w.id + " · " + w.name + ui("（历史）", " (historical)"),
        ]);
      }
    }
    if (data.workflow && !live.has(data.workflow))
      options.push([data.workflow, "#" + data.workflow]);
    return `<div class="dash-filters">
      ${select("dash-workflow", options, data.workflow || "")}
      <div class="dash-range" role="group" aria-label="${ui("统计周期", "Date range")}">
        ${[7, 30]
          .map(
            (n) =>
              `<button data-do="dashboard:days:${n}" aria-pressed="${data.days === n}">${ui("近 " + n + " 天", n + " days")}</button>`,
          )
          .join("")}
      </div>
    </div>`;
  }
  function metrics() {
    const declined = Math.max(0,data.totals.rejected-data.operations.returned);
    const t = data.totals;
    const rate =
      data.success_rate == null
        ? "—"
        : (100 * data.success_rate).toFixed(1) + "%";
    const rows = [
      [
        "activity",
        ui("运行总数", "Total runs"),
        number(t.total),
        ui(
          `待审批 ${t.waiting} · 处理中 ${t.processing} · 拒绝 ${declined}`,
          `${t.waiting} waiting · ${t.processing} active · ${declined} rejected`,
        ),
      ],
      [
        "circle-check",
        ui("执行成功率", "Success rate"),
        rate,
        ui(
          `成功 ${t.succeeded} · 失败 ${t.failed}`,
          `${t.succeeded} succeeded · ${t.failed} failed`,
        ),
      ],
      [
        "timer",
        ui("平均执行耗时", "Mean runtime"),
        data.avg_ms == null ? "—" : time(Math.round(data.avg_ms)),
        ui(
          `${data.measured} 次计时 · 不含审批等待`,
          `${data.measured} timed · Excludes review wait`,
        ),
      ],
      [
        "layers",
        ui("已记录 Token", "Reported tokens"),
        number(data.tokens),
        ui(
          `${data.reported} / ${t.total} 次有用量记录`,
          `${data.reported} of ${t.total} runs reported usage`,
        ),
      ],
    ];
    return `<div class="dash-metrics">${rows
      .map(
        ([icon, title, value, hint]) =>
          `<section><span>${I(icon)}${title}</span><strong>${value}</strong><small>${hint}</small></section>`,
      )
      .join("")}</div>`;
  }
  function readout(i) {
    const d = data.daily[i];
    const other = d.total - d.succeeded - d.failed;
    return ui(
      `${day(i)}　共 ${d.total} 次 · 成功 ${d.succeeded} · 失败 ${d.failed} · 其他 ${other}`,
      `${day(i)}　${d.total} runs · ${d.succeeded} succeeded · ${d.failed} failed · ${other} other`,
    );
  }
  function trend() {
    const peak = Math.max(...data.daily.map((d) => d.total));
    const bars = data.daily.map((d, i) => {
      const label =
        data.days === 7 || (i % 7 === 0 && i < 28) || i === data.days - 1;
      const heights = [d.succeeded, d.failed, d.total - d.failed - d.succeeded];
      return `<button type="button" data-day="${i}" aria-label="${readout(i)}" aria-pressed="${i === data.days - 1}">
        ${heights.map((n) => `<span style="height:${(100 * n) / peak}%"></span>`).join("")}
        ${label ? `<small>${day(i)}</small>` : ""}
      </button>`;
    });
    return `<section class="dash-trend">
      <div class="dash-heading"><h3>${ui("每日运行", "Daily runs")}</h3>
      <div class="dash-legend"><span>${ui("成功", "Succeeded")}</span><span>${ui("失败", "Failed")}</span><span>${ui("其他", "Other")}</span></div></div>
      <div class="dash-chart">
        <div class="dash-axis"><small>${number(peak)}</small><small>0</small></div>
        <div class="dash-bars" style="--days:${data.days}">${bars.join("")}</div>
      </div>
      <p id="dash-day">${readout(data.days - 1)}</p>
    </section>`;
  }
  function runLink(r, title, subtitle, value) {
    return `<button class="dash-link" data-do="record:${r.id}">
      <span class="grow"><b class="trunc">${title}</b><small class="trunc">${subtitle}</small></span>
      <span class="dash-value">${value}</span>${I("chevron-right")}
    </button>`;
  }
  const flow = (r) => `${esc(r.name)} · v${r.version}`;
  function backlog() {
    const { total, oldest } = data.backlog;
    const items = oldest.map((r) => {
      const minutes = Math.floor(Math.max(0, data.now - r.created) / 60);
      const wait =
        minutes < 1
          ? ui("不足 1 分钟", "< 1 min")
          : minutes < 60
            ? minutes + ui(" 分钟", " min")
            : minutes < 1440
              ? Math.floor(minutes / 60) + ui(" 小时", " h")
              : Math.floor(minutes / 1440) + ui(" 天", " d");
      return runLink(
        r,
        flow(r),
        "#" + r.id + " · " + stamp(r.created),
        esc(wait),
      );
    });
    return `<section class="dash-backlog">
      <div class="dash-heading"><h3>${ui("待审批", "Awaiting review")} <span>${number(total)}</span></h3>
      ${state.me.role === "admin" ? btn(ui("全部审批", "All approvals"), "arrow-up-right", "nav:7", "blue") : ""}</div>
      <small>${ui("所有日期 · 最早的 3 条", "All dates · Oldest 3")}</small>
      ${items.join("") || empty(ui("目前没有待审批申请", "No requests awaiting review"))}
    </section>`;
  }
  function empty(text) {
    return `<div class="dash-empty">${I("circle-check")}${text}</div>`;
  }
  function failures() {
    const groups = data.failure_nodes.map(({ count, latest: r }) =>
      runLink(
        r,
        step(r),
        flow(r) + " · #" + r.id,
        number(count) + ui(" 次", count === 1 ? " failure" : " failures"),
      ),
    );
    const runs = data.recent_failures.map((r) =>
      runLink(r, "#" + r.id + " · " + flow(r), step(r), stamp(r.created)),
    );
    const none = empty(
      ui("这段时间没有执行失败的记录", "No failed runs in this period"),
    );
    return `<div class="dash-failures">
      <section><h3>${ui("高频失败节点", "Most frequent failures")}</h3>
        <small>${ui("按工作流版本和最后一步分组，点击查看最近一次失败", "Grouped by workflow version and last step. Open the latest failure.")}</small>
        ${groups.join("") || none}
      </section>
      <section><div class="dash-heading"><h3>${ui("最近失败", "Recent failures")}</h3>
        ${runs.length ? btn(ui("查看全部失败", "View all failures"), "arrow-up-right", "dashboard:failures", "blue") : ""}</div>
        <small>${ui("点击记录查看错误和运行轨迹", "Select a run to inspect its error and trace.")}</small>
        ${runs.join("") || none}
      </section></div>`;
  }
  function operations() {
    const b=data.operations;
    if(!b.requests && !b.open.oldest.length) return "";
    const duration=s=>s==null?"—":s<60?Math.round(s)+ui(" 秒"," s"):s<3600?
      Math.floor(s/60)+ui(" 分钟"," min"):s<86400?(s/3600).toFixed(1)+ui(" 小时"," h"):(s/86400).toFixed(1)+ui(" 天"," d");
    const metrics=[
      [ui("审批申请","Requests"),b.requests,ui("退回 ","Returned ")+b.returned+ui(" · 重新提交 "," · Revised ")+b.revised],
      [ui("平均审批用时","Mean review time"),duration(b.mean_review_seconds),ui("已作出决定 ","Decisions ")+b.decisions+ui(" · 转交 "," · Transfers ")+b.transfers],
      [ui("写入成功","Successful writes"),b.writes,ui("已发起下一步 ","Follow-ups started ")+b.continued],
      [ui("当前待处理","Open work"),b.open.waiting+b.open.edit+b.open.check,ui("审批 ","Review ")+b.open.waiting+ui(" · 修改 "," · Edits ")+b.open.edit+ui(" · 核对 "," · Check ")+b.open.check]
    ];
    const kind={check:ui("核对写入","Verify write"),edit:ui("待申请人修改","Needs changes"),waiting:ui("待审批","In review")};
    return '<section class="dash-business"><div class="dash-heading"><h3>'+ui("业务办理","Business operations")+'</h3><small>'+
      ui("按申请创建时间统计，待处理包含此前积压。","By submission date. Open work includes older requests.")+'</small></div>'+
      '<div class="dash-business-grid">'+metrics.map(([label,value,hint])=>'<div><span>'+label+'</span><b>'+esc(value)+'</b><small>'+hint+'</small></div>').join("")+'</div>'+
      b.open.oldest.map(r=>runLink(r,kind[r.kind]+" · "+esc(r.name),"#"+r.id+" · "+stamp(r.created)+(r.stage?" · "+esc(r.stage):""),ui("已提交 ","Age ")+duration(Math.max(0,data.now-r.created)))).join("")+'</section>';
  }
  function render() {
    const period = day(0) + " – " + day(data.days - 1);
    const scope =
      state.me.role === "editor"
        ? ui("我的运行", "My runs")
        : ui("工作区运行", "Workspace runs");
    const selected = state.flows.find((w) => w.id === data.workflow);
    const noRuns = `<section class="dash-empty">${I("activity")}
      ${ui("所选时段没有运行记录。", "No runs in this period.")}
      ${
        selected
          ? btn(
              ui("打开所选工作流", "Open selected workflow"),
              "workflow",
              "pick:" + selected.id,
              "border",
            )
          : data.workflow
            ? btn(
                ui("查看全部工作流", "Show all workflows"),
                "filter",
                "dashboard:workflow:",
                "border",
              )
            : btn(
                ui("选择工作流", "Choose a workflow"),
                "workflow",
                "switch",
                "border",
              )
      }
      </section>`;
    return `<div id="dash" class="page" translate="no">
      <header><div><h2>${ui("办理与执行概览","Workflow overview")}</h2><p class="desc">${scope} · ${period} · UTC+8</p></div>${filters()}</header>
      ${operations()}
      ${metrics()}
      <div class="dash-overview">${data.totals.total ? trend() : noRuns}${backlog()}</div>
      ${data.totals.total ? failures() : ""}
      <p class="dash-note">${ui("按记录创建日期统计。成功率和平均耗时只计成功或失败的运行。Token 合计不含缺失值。", "Grouped by creation date. Rate and runtime use succeeded and failed runs only. Missing usage is excluded from the token total.")}</p>
    </div>`;
  }
  function bind() {
    const picker = $("dash-workflow");
    picker.setAttribute("aria-label", ui("按工作流筛选", "Filter by workflow"));
    picker.addEventListener("change", () => {
      const id = picker.value;
      picker.value = data.workflow || "";
      dispatch("dashboard:workflow:" + id);
    });
    const bars = all("#dash [data-day]");
    bars.forEach((bar, i) => {
      bar.tabIndex = i === bars.length - 1 ? 0 : -1;
      function highlight() {
        const previous = q('#dash [data-day][aria-pressed="true"]');
        previous.tabIndex = -1;
        previous.setAttribute("aria-pressed", "false");
        bar.tabIndex = 0;
        bar.setAttribute("aria-pressed", "true");
        $("dash-day").textContent = readout(i);
      }
      bar.addEventListener("keydown", (e) => {
        const next = {
          ArrowLeft: i - 1,
          ArrowRight: i + 1,
          Home: 0,
          End: bars.length - 1,
        }[e.key];
        if (bars[next]) {
          e.preventDefault();
          bars[next].focus();
        }
      });
      bar.addEventListener("focus", highlight);
      bar.addEventListener("mouseenter", highlight);
      bar.addEventListener("click", highlight);
    });
  }
  async function action(a) {
    if (!a.startsWith("dashboard:")) return false;
    const [, field, value] = a.split(":");
    const filters = q("#dash .dash-filters");
    filters.inert = true;
    try {
      if (field === "failures") {
        const name = $("dash-workflow").selectedOptions[0].textContent;
        await navigate(5, {
          status: "failed",
          workflow: data.workflow,
          start: data.start,
          end: data.now,
          label: `${name} · ${day(0)} – ${stamp(data.now)} UTC+8`,
        });
        return true;
      }
      if (field === "days") await load(Number(value));
      else await load(data.days, Number(value) || null);
      last = null;
      showSide("");
      $("surface").innerHTML = render();
      bind();
      const active =
        field === "days"
          ? q('.dash-range [aria-pressed="true"]')
          : $("dash-workflow");
      active.focus({ preventScroll: true });
    } finally {
      filters.inert = false;
    }
    return true;
  }
  return { load, render, bind, action };
})();
