"use strict";

// The server derives a form from this exact draft and the registered schemas.
// The graph remains the only executable definition. No sample is submitted.
const runForm = (() => {
  const { label, control, questionFor } = inputFields;
  const toolList = (flow) => flow.graph.nodes.filter(isToolNode);
  function supported(form, flow) {
    return form?.input_fields?.length > 0 && toolList(flow).every((n) => {
      const tool = registeredTool(n.tool_id);
      return tool && !orderPractice.isDemo(tool) && !dshTool(tool);
    });
  }
  function available() {
    return !inspectingRun() && !dirty && !activeChat && supported(entry.input_form, f);
  }
  function open() {
    if (!available()) throw Error(ui("请先保存并打开当前草稿。", "Save and open the draft first."));
    if (["waiting", "processing"].includes(last?.status)) return openReview(last.id);
    const { input_fields } = entry.input_form;
    const nodes = toolList(f);
    const writes = nodes.some(writesData);
    const internal = f.workspace?.internal === true;
    const groups = nodes.map((n) => {
      const t = registeredTool(n.tool_id);
      const fields = f.form ? "" : input_fields.map((field, i) => field.tool_id === t.id ? control(field, i) : "").join("");
      const action = writesData(n) ? ui("批准后执行", "After approval") : ui("查询", "Read");
      return '<section><b>' + esc(t.name) + '</b><span class="pill">' + action +
        '</span><small>' + esc(toolMethod(t) + " " + toolTarget(t)) + '</small>' + fields + '</section>';
    }).join("");
    const body = f.form ? inputFields.markup(entry.input_form) +
      (groups ? "<details><summary>"+ui("核对业务系统和操作","Review connected systems")+"</summary>"+groups+"</details>" : "") : groups;
    const missing = nodes.map((n) => registeredTool(n.tool_id)).find((t) => t.requires_token && !t.has_token);
    const warning = missing ? esc(missing.name) + ui(" 缺少授权，请联系管理员配置令牌。", " needs credentials from an admin.") :
      internal ? ui("试运行会在工作区留下记录并进入审批。只想检查填写规则，可到设计表单页面点「试填」。",
        "A trial run saves the request and starts review. Use the form designer to check fields without submitting.") :
      writes ? ui("运行会访问真实系统。写入前将暂停，审批人可以核对实际请求。",
        "This contacts live systems. Writes pause for a reviewer to check the request.")
      : ui("运行会访问所列服务，输入会保存在运行记录中。", "This calls the listed services. Inputs are saved in history.");
    showDialog(f.form ? ui("试运行申请", "Try request") : ui("填写运行参数", "Run with a form"),
      '<div id="run-fields" translate="no"><h3>' + esc(f.name) + ' · v' + entry.version +
      '</h3><p class="' + (missing ? "error" : "sm") + '">' + warning + '</p>' + body + '</div>',
      btn(ui("取消", "Cancel"), "", "close", "border") +
      (missing ? btn(ui("查看接口", "View tools"), "plug", "nav:6", "primary")
        : btn(writes || internal ? ui("运行至审批", "Run to approval") : ui("开始运行", "Run"), "play", "submitForm", "primary")));
    inputFields.bind(entry.input_form);
    q("#run-fields input, #run-fields textarea, #run-fields select")?.focus();
  }
  async function submit() {
    if (!available() || !$("run-fields") || busy) return;
    const form = entry.input_form;
    const question = questionFor(form);
    if (!canReplaceInput(question)) return;
    $("dialog").close();
    setTestInput(question, true);
    await execute(question);
    if (last?.status === "waiting" && last.approval) await openReview(last.id);
  }
  return { supported, available, label, open, submit };
})();
