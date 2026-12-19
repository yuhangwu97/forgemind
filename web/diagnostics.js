"use strict";

// Only the server can propose a change. Model text is displayed as plain text.
const diagnostics = (() => {
  let session;
  const title = () => ui("调试助手", "Debug assistant");
  const button = (r) =>
    (r.status === "failed" || (!r.status && r.error)) && r.id
      ? btn(title(), "wrench", "diagnose:" + r.id, "primary")
      : "";
  const path = (s) => "/runs/" + s.run.id + "/diagnose";

  function close() {
    if (!session) return true;
    if (session.saving) return false;
    session.controller.abort();
    session = null;
    $("dialog").close();
    return true;
  }

  document.getElementById("dialog").addEventListener("cancel", (event) => {
    if (!session) return;
    event.preventDefault();
    close();
  });

  function nodeIndex(flow, d) {
    if (!flow.graph) return ["input", ...flow.steps, "output"].indexOf(d.step);
    const i = flow.graph.nodes.findIndex((n) => n.id === d.node_id);
    return i === -1 ? -1 : i + 1;
  }

  function render(s) {
    const { run, data: d } = s;
    const fix = d.fix;
    const locate =
      d.current_version === d.version && nodeIndex(run.flow, d) >= 0;
    const compare = d.has_snapshot && d.current_version > d.version;
    const step = fmText(nodes[d.step]?.[0]) || d.step;
    const diff = fix
      ? `<section class="diag-fix">
      <h3>${I("wrench")}${esc(fix.label)}</h3>
      <div class="diag-diff"><code>${esc(fix.before)}</code>${I("chevron-right")}<code>${esc(fix.after)}</code></div>
      <p>${esc(fix.explanation)}</p>
      <small>${ui("确认后会创建新草稿，保留已发布版本。", "Saving creates a new draft and keeps the published version.")}</small>
      <label><input id="diag-input" type="checkbox">${ui("将原输入填入试运行，稍后手动发送", "Fill in the original input for a manual retry")}</label>
    </section>`
      : "";
    const ai = d.ai_advice
      ? `<h3>${I("spark")}${ui("AI 建议 · 仅供参考", "AI suggestions · verify before use")}</h3>
         <p class="diag-output">${esc(d.ai_advice)}</p><small>${esc(state.provider.model)}${d.tokens == null ? "" : " · " + d.tokens + " tokens"}</small>`
      : `<button data-do="diagnose-ai" class="border">${I("spark")}${ui("请 AI 分析", "Ask AI")}</button>
         <small>${esc(state.provider.model)} · ${esc(state.provider.base)}</small>
         <small>${ui("仅发送问题分类、通用排查提示、步骤和修复类型、相关检索方式。原始输入、报错及节点名称留在本地。", "Only categories, generic guidance, step and fix types, and relevant search mode are sent. Raw inputs, errors and node names stay local.")}</small>`;
    const checked = $("diag-input")?.checked;
    const scroll = q("#dialog .scroll").scrollTop;
    showDialog(
      title(),
      `<div id="diagnosis" translate="no">
      <div class="diag-meta">${esc(run.flow.name)} · v${d.version} · #${d.id}</div>
      <h3>${I("activity")}${esc(step)}${d.node_id ? `<code>${esc(d.node_id)}</code>` : ""}</h3>
      <p>${esc(d.cause)}</p>
      <p class="diag-advice">${esc(d.advice)}</p>
      ${d.warning ? `<p class="diag-warning">${esc(d.warning)}</p>` : ""}
      ${diff}
      <section class="diag-ai" aria-live="polite">${ai}</section>
      </div>`,
      (compare
        ? btn(
            ui("对比当前草稿", "Compare with draft"),
            "layers",
            "diagnose-compare",
            "border",
          )
        : "") +
        (locate
          ? btn(
              ui("定位节点", "Locate node"),
              "focus",
              "diagnose-locate",
              "border",
            )
          : "") +
        (fix
          ? btn(
              ui("确认修复并保存草稿", "Save fix as draft"),
              "check",
              "diagnose-save",
              "primary",
            )
          : btn(ui("关闭", "Close"), "", "close", "border")),
    );
    if (checked && $("diag-input")) $("diag-input").checked = true;
    q("#dialog .scroll").scrollTop = scroll;
  }

  async function analyze(s, mode) {
    if (mode === "ai") {
      const b = q('[data-do="diagnose-ai"]');
      b.disabled = true;
      b.textContent = ui("分析中…", "Analyzing…");
      q("#dialog .panelfoot").inert = true;
    }
    try {
      const data = await api(
        path(s),
        "POST",
        {
          mode,
          language: fmLang,
          expected_provider: mode === "ai" ? state.provider : undefined,
        },
        s.controller.signal,
      );
      if (s !== session) return;
      s.data = data;
      render(s);
    } catch (error) {
      if (s !== session) return;
      if (s.data) render(s);
      else
        $("diagnosis").textContent = ui(
          "本地诊断未完成，请关闭后重试。",
          "Could not diagnose this run. Close and retry.",
        );
      throw error;
    }
  }

  async function openDraft(s, action) {
    const d = s.data;
    const save = action === "diagnose-save";
    if (dirty)
      throw Error(ui("请先保存当前修改。", "Save your changes first."));
    const refill = save && $("diag-input").checked;
    const change = d.workflow !== entry.id;
    const next = refill ? s.run.question : change ? "" : buffer;
    if (!canReplaceInput(next)) return;
    let saved;
    if (save) {
      s.saving = true;
      $("dialog").inert = true;
      try {
        saved = await api(path(s) + "/confirm", "POST", {
          confirm: true,
          version: d.version,
          proposal: d.fix.proposal,
        });
      } finally {
        s.saving = false;
        $("dialog").inert = false;
      }
    }
    close();
    mode = "graph";
    await refresh(d.workflow);
    const matches =
      entry.id === d.workflow &&
      entry.version === (saved?.version ?? d.current_version);
    if (change || (refill && matches))
      setTestInput(matches ? next : "", refill && matches);
    await navigate(1);
    if (!matches) {
      notify(
        ui(
          "工作流已变更，请核对最新版本。",
          "Workflow changed. Check the latest version.",
        ),
      );
      return;
    }
    if (saved) {
      focusStart();
      showSide("chat");
      notify(ui("修复已保存为草稿 v", "Fix saved as draft v") + saved.version);
      return;
    }
    if (action === "diagnose-compare") {
      await workflowVersions.action("versions", d.version);
      return;
    }
    const i = nodeIndex(f, d);
    if (i < 0) return;
    showSide("node" + i);
    const node = q(`#graph .node[data-idx="${i}"]`);
    if (!node) return;
    if (scale < 0.7) {
      z *= 0.92 / scale;
      fit();
    }
    const area = $("canvas").getBoundingClientRect();
    const box = node.getBoundingClientRect();
    dx += area.left + (area.width - box.width) / 2 - box.left;
    dy += area.top + (area.height - box.height) / 2 - box.top;
    fit();
  }

  async function action(a) {
    if (a.startsWith("diagnose:") && a === "diagnose:" + last?.id) {
      session = { run: last, controller: new AbortController() };
      showDialog(
        title(),
        `<div id="diagnosis" role="status">${ui("正在定位失败节点…", "Locating the failed step…")}</div>`,
      );
      await analyze(session, "local");
    } else if (!session) return false;
    else if (a === "close") close();
    else {
      q("#dialog .dialogError")?.remove();
      if (a === "diagnose-ai") await analyze(session, "ai");
      else if (
        ["diagnose-locate", "diagnose-save", "diagnose-compare"].includes(a)
      )
        await openDraft(session, a);
      else return false;
    }
    return true;
  }
  return { action, button, close, isSaving: () => Boolean(session?.saving) };
})();
