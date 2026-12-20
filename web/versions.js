"use strict";

// Compare saved definitions only. Mutations refer to the selected version;
// the browser never posts the displayed graph back as a replacement.
const workflowVersions = (() => {
  let session;
  const path = (s) => `/flows/${s.id}/versions`;
  const typeName = (kind) => fmText(nodes[kind]?.[0] || kind);
  function sameScope(a, b) {
    const ids = new Set(a);
    return a.length === b.length && b.every((id) => ids.has(id));
  }
  function scopeSummary(ids) {
    if (!ids.length)
      return ui(
        "全部文档，包括以后导入的文档",
        "all documents, including future imports",
      );
    const sample =
      ids
        .slice(0, 4)
        .map((id) => "#" + id)
        .join(", ") + (ids.length > 4 ? ", …" : "");
    return ui(
      `${ids.length} 份指定文档（${sample}）`,
      `${ids.length} selected documents (${sample})`,
    );
  }
  const labels = () => ({
    name: ui("工作流名称", "Workflow name"),
    steps: ui("执行方式", "Steps"),
    top_k: "Top K",
    retrieval: ui("检索方式", "Retrieval"),
    read_policy: ui("查询安排", "Lookup settings"),
    workspace: ui("业务台账与可见范围","Record layout and visibility"),
    form: ui("业务表单", "Form design"),
    delivery: ui("审批后自动执行", "Follow-up actions"),
    document_ids: ui("文档范围", "Document scope"),
    temperature: ui("温度", "Temperature"),
    prompt: ui("提示词", "Prompt"),
    start: ui("起始节点", "Start node"),
    kind: ui("节点类型", "Step type"),
    text: ui("文本模板", "Template"),
    op: ui("判断条件", "Condition"),
    value: ui("比较值", "Value"),
    next: ui("下一节点", "Next"),
    otherwise: ui("否分支", "No branch"),
    tool_id: ui("业务工具", "Tool"),
    tool_ids: ui("候选工具", "Tools"),
    method: ui("请求方法", "Method"),
    max_calls: ui("调用上限", "Call limit"),
    fields: ui("字段映射", "Mappings"),
    notify: ui("审批通知", "Notify"),
  });
  function describe(key, value) {
    if (key === "read_policy") {
      if (!value) return ui("沿用连接器设置", "Use connector defaults");
      const { parallelism, timeout_seconds, retries } = value;
      const mode = parallelism === 1
        ? ui("逐项查询", "One at a time")
        : ui(`最多同时查 ${parallelism} 项`, `Up to ${parallelism} at once`);
      return mode + ui(` · 每次 ${timeout_seconds} 秒 · 重试 ${retries} 次`,
        ` · ${timeout_seconds} s per attempt · Retries ${retries}`);
    }
    if (value == null) return "—";
    if (key === "document_ids") {
      if (!value.length) return ui("全部文档", "All documents");
      const docs = new Map(state.docs.map((d) => [d.id, d.name]));
      return value
        .map(
          (id) =>
            "#" +
            id +
            " · " +
            (docs.get(id) || ui("文档缺失", "Missing document")),
        )
        .join("\n");
    }
    if (key === "retrieval") return fmText(retrievalNames[value] || value);
    if (key === "steps")
      return value.length
        ? value.map(typeName).join(" → ")
        : ui("节点图", "Graph");
    if (key === "kind") return typeName(value);
    if (key === "op" && value === "matches_field")
      return ui("与另一项查询的字段一致", "Matches another lookup field");
    if (key === "op" && value === "at_most_field")
      return ui("金额不超过另一项查询的额度", "Amount does not exceed another lookup field");
    if (key === "form" && Array.isArray(value.fields)) {
      const names = new Map(value.fields.map(f => [f.name, f.label]));
      const controls = {items:ui("明细表","Items"),attachment:ui("档案引用","Reference"),auto:ui("自动","Auto"), text:ui("单行","Text"), textarea:ui("多行","Paragraph"),
        select:ui("下拉","List"), date:ui("日期","Date")};
      return [value.description, ...value.fields.map((f,i) => [
        (i+1)+". "+f.label, f.section, controls[f.control || "auto"],
        f.width==="half" ? ui("半行","Half") : ui("整行","Full"),
        f.priced && ui("含单价与合计","With price and total"),f.attachment_host,
        f.required ? ui("必填","Required") : ui("选填","Optional"),
        f.extra ? ui("内部审批","Review only") : f.name,
        f.min_chars && ui("最少 ","Min ")+f.min_chars, f.options?.join(" / "),
        f.when && names.get(f.when.field)+" = "+f.when.equals+ui(" 时显示"," only"), f.help,
      ].filter(Boolean).join(" · "))].filter(Boolean).join("\n");
    }
    if (key === "workspace") return [
      ...(value.pages||[]).map((p,i)=> pageBuilder.summary([p]).replace("1.",(i+1)+".")+" · "+[p.description,p.columns?.join(" / "),p.group_by&&ui("分组 ","Group ")+p.group_by].filter(Boolean).join(" · ")),
      ui("列表","Columns")+" · "+(value.columns?.join(" / ")||ui("默认前四项","First four")),
      ui("详情","Details")+" · "+(value.details?.join(" / ")||ui("全部","All")),
      ui("同部门共享","Department")+" · "+(value.shared?.join(" / ")||ui("关闭","Off")),
      value.oldest_first ? ui("最早优先","Oldest first") : ui("最新优先","Newest first")
    ].join("\n");
    if (key === "delivery" && Array.isArray(value))
      return value.map((s, i) => (i+1) + ". " + describe("tool_id",s.tool_id) + (s.parallel ? ui(" · 并行"," · Parallel") : "") + (s.confirm ? ui(" · 待办结"," · Wait") : "") + (s.when?" · "+s.when.field+" "+({eq:"=",ne:"≠",present:ui("已填","present"),absent:ui("未填","absent"),contains:ui("包含","contains"),gte:"≥",lte:"≤"}[s.when.op]||s.when.op)+" "+(s.when.value??""):"")
        + (s.delay_minutes?ui(" · 延后 "," · Delay ")+s.delay_minutes+" min":"")
        + (s.timeout_minutes?" · "+s.timeout_minutes+" min":"") + " · " + s.instruction).join("\n");
    if (key === "tool_ids")
      return value.map((id) => describe("tool_id", id)).join("\n");
    if (key === "tool_id") {
      const tool = registeredTool(value);
      return (tool ? tool.name : ui("未绑定", "Missing")) + " · " + value;
    }
    if (key === "fields")
      return value
        .map((pair) => `${pair.name} ← ${pair.pointer ?? pair.value}`)
        .join("\n");
    if (key === "notify") return fmBotName(value) || value;
    if (value === "") return '""';
    return typeof value === "object"
      ? JSON.stringify(value, null, 2)
      : String(value);
  }

  function differences(a, b) {
    const names = labels();
    const changes = [];
    function add(label, key, before, after) {
      if (
        key === "document_ids"
          ? sameScope(before, after)
          : JSON.stringify(before) === JSON.stringify(after)
      )
        return;
      changes.push(
        `<div class="version-delta">
          <strong>${esc(label)}</strong>
          <span class="v-old">${esc(describe(key, before))}</span>
          <span class="v-new">${esc(describe(key, after))}</span>
        </div>`,
      );
    }
    for (const field of [
      "name",
      "steps",
      "retrieval",
      "read_policy",
      "form",
      "workspace",
      "delivery",
      "document_ids",
      "top_k",
      "temperature",
      "prompt",
    ])
      add(names[field], field, a[field], b[field]);
    add(names.start, "start", a.graph?.start, b.graph?.start);
    // A reordered array is not a rewire. Compare by the stable node ID.
    const byId = (flow) => new Map(flow.graph?.nodes.map((n) => [n.id, n]));
    const left = byId(a),
      right = byId(b);
    for (const id of new Set([...left.keys(), ...right.keys()])) {
      const before = left.get(id),
        after = right.get(id);
      if (!before || !after) {
        const action = before ? ui("移除", "Removed") : ui("新增", "Added");
        add(
          `${id} · ${action} ${typeName((before || after).kind)}`,
          "node",
          before,
          after,
        );
        continue;
      }
      for (const field of new Set([
        ...Object.keys(before),
        ...Object.keys(after),
      ])) {
        // A single corrected mapping should not color every unchanged field.
        if (
          field === "fields" &&
          before.kind === after.kind &&
          before.fields?.length === after.fields?.length &&
          before.fields?.every((pair, i) => pair.name === after.fields[i].name)
        ) {
          const key = before.kind === "map" ? "pointer" : "value";
          before.fields.forEach((pair, i) =>
            add(
              `${id} · ${names.fields} · ${pair.name}`,
              key,
              pair[key],
              after.fields[i][key],
            ),
          );
          continue;
        }
        const name =
          field === "next" && after.kind === "branch"
            ? ui("是分支", "Yes branch")
            : names[field] || field;
        add(`${id} · ${name}`, field, before[field], after[field]);
      }
    }
    return changes;
  }

  function badges(s, version) {
    return (
      (version === s.current ? tag(ui("当前", "Current")) : "") +
      (version === s.published ? tag(ui("已发布", "Live"), true) : "")
    );
  }
  function timeline(s) {
    return s.versions
      .map(
        (v) =>
          `<button data-do="version-select:${v.version}" aria-pressed="${v.version === s.selected}">
        <span><b>v${v.version}</b>${badges(s, v.version)}</span>
        <span class="trunc">${esc(v.name)}</span>
        <small>${v.saved_at ? date(v.saved_at) : ui("升级前已存在", "Before upgrade")}</small>
        ${v.restored_from ? `<small>${ui("恢复自", "Restored from")} v${v.restored_from}</small>` : ""}
      </button>`,
      )
      .join("");
  }

  function render(s) {
    const delta = differences(s.left, s.right);
    const choices = s.versions.map(({ version }) => [
      version,
      "v" +
        version +
        (version === s.current ? ui(" · 当前", " · Current") : "") +
        (version === s.published ? ui(" · 已发布", " · Live") : ""),
    ]);
    for (const b of all("#version-list button"))
      b.setAttribute(
        "aria-pressed",
        String(b.dataset.do === "version-select:" + s.selected),
      );
    $("version-panel").innerHTML = `
      <p class="desc">${ui("此处只对比和恢复流程定义。模型绑定请在「模型服务」查看。", "Only flow definitions are compared and restored. Check model bindings in Models.")}</p>
      <div class="v-reference">
        <label for="version-base">${ui("对照版本", "Compare")}</label>
        ${select("version-base", choices, s.base)}
        ${I("chevron-right")}
        <b>${ui("选中", "Selected")} v${s.selected}</b>
        ${badges(s, s.selected)}
      </div>
      <div class="v-title"><b>${esc(s.right.name)}</b>
        <small>${esc(fmText(flowSummary(s.right)))} · ${esc(describe("retrieval", s.right.retrieval))}</small></div>
      ${
        delta.length
          ? `<div class="version-grid">
           <div class="v-head"><b>${ui(`${delta.length} 项差异`, `${delta.length} changes`)}</b><b>v${s.base}</b><b>v${s.selected}</b></div>
           ${delta.join("")}</div>`
          : `<p class="empty">${
              s.versions.length === 1
                ? ui(
                    "目前只有一版。保存下一版后即可对比。",
                    "Save another version to compare changes.",
                  )
                : ui("这两个版本的配置相同。", "The two configurations match.")
            }</p>`
      }
      <details ${s.versions.length === 1 ? "open" : ""}>
        <summary>${I("chevron-right", "chev")} ${ui("完整配置", "Full definition")} · v${s.selected}</summary>
        <pre>${esc(JSON.stringify(s.right, null, 2))}</pre>
      </details>`;
    $("version-panel").scrollTop = 0;
    $("version-base").addEventListener("change", (event) =>
      dispatch("version-base:" + event.target.value),
    );
    $("version-copy").textContent = ui("复制 v", "Copy v") + s.selected;
    $("version-restore").textContent = ui("恢复 v", "Restore v") + s.selected;
    $("version-note").textContent = s.published
      ? ui(
          `恢复将新建草稿，线上 v${s.published} 保持不变。`,
          `Restoring creates a draft. v${s.published} stays live.`,
        )
      : ui(
          "恢复会生成新草稿，旧版本仍保留。",
          "Restoring creates a draft and keeps earlier versions.",
        );
  }

  function lock(s, locked) {
    $("version-layout").inert = locked;
    $("version-copy").disabled = locked || !s.right;
    $("version-restore").disabled =
      locked || !s.right || s.selected === s.current;
    q("#dialog [data-do=close]").disabled = s.saving;
  }
  async function compare(s, base, selected) {
    const load = async (v) => {
      if (v === entry.version) return entry.flow;
      if (v === s.base) return s.left;
      if (v === s.selected) return s.right;
      const data = await api(
        `${path(s)}/${v}`,
        "GET",
        undefined,
        s.controller.signal,
      );
      return data.flow;
    };
    lock(s, true);
    try {
      const [left, right] = await Promise.all([load(base), load(selected)]);
      if (s !== session) return;
      Object.assign(s, { base, selected, left, right });
      render(s);
    } finally {
      if (s === session) {
        if (!s.right)
          $("version-panel").textContent = ui(
            "选择版本以重试。",
            "Select a version to retry.",
          );
        if ($("version-base")) $("version-base").value = s.base;
        lock(s, false);
      }
    }
  }

  async function open(requestedVersion) {
    if (dirty)
      throw Error(ui("请先保存当前修改。", "Save your changes first."));
    const s = (session = {
      id: entry.id,
      saving: false,
      controller: new AbortController(),
    });
    showDialog(
      I("layers", "blue") + ui("版本历史", "Version history"),
      `<div id="version-layout" translate="no">
        <div id="version-list" role="group" aria-label="${ui("选中版本", "Select a version")}"></div>
        <section id="version-panel" aria-live="polite">${ui("读取版本中…", "Loading versions…")}</section>
      </div>
      <section id="version-naming" hidden translate="no">
        <label class="field"><span>${ui("副本名称", "Copy name")}</span>
          <input id="version-name" maxlength="64" autocomplete="off"></label>
        <p class="sm" id="copy-note"></p>
      </section>`,
      `<span id="version-note" role="status"></span>
       <button class="border" id="version-copy" data-do="version-copy" disabled>${ui("复制", "Copy")}</button>
       <button class="primary" id="version-restore" data-do="version-restore" disabled>${ui("恢复", "Restore")}</button>
       <button id="version-back" data-do="version-back" hidden>${ui("返回", "Back")}</button>
       <button class="primary" id="version-create" data-do="version-create" hidden>${ui("创建副本", "Create copy")}</button>`,
    );
    try {
      const data = await api(path(s), "GET", undefined, s.controller.signal);
      if (s !== session) return;
      if (data.current !== entry.version)
        throw Error(
          ui(
            "工作流已更新，请刷新后再查看。",
            "Workflow changed. Refresh before opening history.",
          ),
        );
      Object.assign(s, data);
    } catch (error) {
      if (session === s) close();
      throw error;
    }
    const selected = requestedVersion ?? s.versions[1]?.version ?? s.current;
    $("version-list").innerHTML = timeline(s);
    await compare(s, s.current, selected);
  }

  function hasUnsavedChanges() {
    return Boolean(
      session &&
      (session.saving ||
        (session.copying && $("version-name")?.value !== session.defaultName)),
    );
  }
  function mayDiscard() {
    return (
      !hasUnsavedChanges() ||
      fmConfirm(ui("放弃手填的副本名称？", "Discard the edited copy name?"))
    );
  }
  function close() {
    if (!session) return true;
    if (session.saving || !mayDiscard()) return false;
    session.controller.abort();
    session = null;
    $("dialog").close();
    return true;
  }

  function naming(s, enabled) {
    if (!enabled && !mayDiscard()) return;
    s.copying = enabled;
    $("version-layout").hidden =
      $("version-copy").hidden =
      $("version-restore").hidden =
        enabled;
    $("version-naming").hidden =
      $("version-back").hidden =
      $("version-create").hidden =
        !enabled;
    if (enabled) {
      s.defaultName =
        [...s.right.name].slice(0, 55).join("") + ui(" · 副本", " · Copy");
      $("version-name").value = s.defaultName;
      const scope = scopeSummary(s.right.document_ids);
      $("copy-note").textContent = ui(
        `复制 v${s.selected} 为独立的未发布草稿，保留工具绑定，文档范围为${scope}。不复制运行记录、会话和触发器。`,
        `Copy v${s.selected} to an unpublished draft with its tool bindings and access to ${scope}. Runs, chats and triggers stay with the original.`,
      );
      $("version-note").textContent = "";
      $("version-name").select();
    } else render(s);
  }

  function confirmRestore(s) {
    const current = entry.flow.document_ids;
    const target = s.right.document_ids;
    const parts = [
      ui(
        `将 v${s.selected} 恢复为新草稿 v${s.current + 1}？旧版本和已发布内容保持不变。`,
        `Restore v${s.selected} as draft v${s.current + 1}? Earlier versions and any live release stay unchanged.`,
      ),
    ];
    if (!sameScope(current, target))
      parts.push(
        target.length
          ? ui(
              `文档范围将变为 ${scopeSummary(target)}。`,
              `Scope will change to ${scopeSummary(target)}.`,
            )
          : ui(
              "文档范围将从指定文档扩大到全部文档，包括以后导入的文档。",
              "Scope will expand to all documents, including future imports.",
            ),
      );
    if (s.pending_approvals)
      parts.push(
        ui(
          `本草稿有 ${s.pending_approvals} 条待审申请，恢复后将无法通过。`,
          `Restoring invalidates ${s.pending_approvals} pending draft approval(s).`,
        ),
      );
    if (inputEdited)
      parts.push(
        ui(
          "尚未发送的试运行输入将清空。",
          "Your unsent test input will be cleared.",
        ),
      );
    return fmConfirm(parts.join("\n\n"));
  }

  async function write(s, copy) {
    const body = { version: s.current, confirm: true };
    if (copy) {
      body.name = $("version-name").value.trim();
      if (!body.name) throw Error(ui("请输入副本名称。", "Enter a copy name."));
      if (!canReplaceInput("")) return;
    } else if (s.selected === s.current || !confirmRestore(s)) return;
    s.saving = true;
    lock(s, true);
    $("version-naming").inert =
      $("version-create").disabled =
      $("version-back").disabled =
        true;
    let saved;
    try {
      saved = await api(
        `${path(s)}/${s.selected}/${copy ? "copy" : "restore"}`,
        "POST",
        body,
      );
    } catch (error) {
      s.saving = false;
      lock(s, false);
      $("version-naming").inert =
        $("version-create").disabled =
        $("version-back").disabled =
          false;
      throw error;
    }
    session = null;
    $("dialog").close();
    setTestInput("");
    mode = "graph";
    await refresh(saved.id);
    await navigate(1);
    focusStart();
    notify(
      copy
        ? ui("已创建独立草稿 v1", "Created a new draft v1")
        : ui("已恢复为草稿 v", "Restored as draft v") + saved.version,
    );
  }

  document.getElementById("dialog").addEventListener("cancel", (event) => {
    if (!session) return;
    event.preventDefault();
    close();
  });
  return {
    close,
    hasUnsavedChanges,
    async action(a, requestedVersion) {
      if (a === "versions") {
        try {
          await open(requestedVersion);
        } catch (error) {
          if (error.name !== "AbortError") throw error;
        }
        return true;
      }
      if (!session) return false;
      const s = session;
      const [key, value] = a.split(":");
      q("#dialog .dialogError")?.remove();
      try {
        switch (key) {
          case "close":
            close();
            break;
          case "version-select":
            await compare(s, s.base ?? s.current, Number(value));
            break;
          case "version-base":
            await compare(s, Number(value), s.selected);
            break;
          case "version-copy":
            naming(s, true);
            break;
          case "version-back":
            naming(s, false);
            break;
          case "version-create":
            await write(s, true);
            break;
          case "version-restore":
            await write(s, false);
            break;
          default:
            return false;
        }
      } catch (error) {
        if (error.name !== "AbortError") throw error;
      }
      return true;
    },
  };
})();
