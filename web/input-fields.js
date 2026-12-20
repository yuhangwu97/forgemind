"use strict";
// The Studio and published apps send the same typed input through their
// existing run endpoints. This module has no access to tool registrations.
const inputFields = (() => {
  const ui = (zh, en) => window.fmLang === "en" ? en : zh;
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
  const labels = {
    contract_id:"合同编号",level:"服务等级",remaining:"剩余次数",department_id:"企业微信部门编号",parentId:"上级部门编号",
    instance_id:"飞书审批实例编号", processInstanceId:"钉钉审批实例编号", task_guid:"飞书任务 GUID",
    delivery_id:"交付单号", id: "编号", title: "标题", name: "名称", goal: "目标", criteria: "验收条件",
    description: "说明", amount: "金额", quantity: "数量", message: "消息",
    email: "邮箱", reason: "原因", date: "日期", status: "状态", content: "内容",
    request_id: "需求编号", customer_id: "客户编号", project_id: "项目编号", order_id: "订单编号",
  };
  const label = ({ name }) => {
    const base = name.replace(/_\d+$/, "");
    const suffix = base === name ? "" : "（" + name.slice(base.length+1) + "）";
    return ui(Object.hasOwn(labels, base) ? labels[base]+suffix : name, name);
  };
  function optionsOf(field) {
    return field.schema.enum || (field.type === "boolean" ? [true, false] : null);
  }
  function control(field, index) {
    const { name, schema, type, required } = field;
    const attrs = 'id="arg-' + index + '" autocomplete="off" ' + (required ? "required" : "");
    const options = optionsOf(field);
    const limit = Math.min(schema.maxLength ?? 4000, 4000);
    let hint = "";
    let input;
    if (options) {
      input = '<select ' + attrs + '><option value="">' + ui("请选择", "Choose…") + '</option>' +
        options.map((v, i) => '<option value="' + i + '">' + esc(v) + '</option>').join("") + '</select>';
    } else if (type === "number" || type === "integer") {
      input = '<input type="number" ' + attrs + ' step="' + (type === "integer" ? "1" : "any") + '"' +
        (schema.minimum != null ? ' min="' + esc(schema.minimum) + '"' : "") +
        (schema.maximum != null ? ' max="' + esc(schema.maximum) + '"' : "") + '>';
    } else if (type === "array" || type === "object") {
      hint = schema.items?.type === "string" ? ui("每行填写一项", "One item per line")
        : ui("按接口要求填写 JSON", "Enter JSON matching the schema");
      input = '<textarea rows="3" maxlength="4000" ' + attrs + '></textarea>';
    } else {
      const rules = attrs + ' maxlength="' + limit + '" minlength="' + (schema.minLength || 0) + '"';
      input = limit > 180 && (schema.maxLength || ["content", "message", "description", "goal"].includes(name))
        ? '<textarea rows="2" ' + rules + '></textarea>' : '<input ' + rules + '>';
    }
    const suffix = required ? "" : ui("（选填）", " (optional)");
    return '<label class="field"><span>' + esc(label(field) + suffix) +
      (name === label(field) ? "" : ' <code>' + esc(name) + '</code>') +
      '</span>' + input + (hint ? '<small>' + hint + '</small>' : "") + '</label>';
  }
  function read(field, index) {
    const el = $("arg-" + index);
    const raw = el.value.trim();
    function invalid(message) {
      el.focus();
      throw Error(label(field) + " · " + message);
    }
    if (!el.reportValidity()) invalid(ui("请核对输入", "Check the value"));
    if (!raw) {
      if (field.required) invalid(ui("请填写", "Required"));
      return undefined;
    }
    const options = optionsOf(field);
    if (options) return options[Number(raw)];
    if (field.type === "number" || field.type === "integer") {
      const n = Number(raw);
      if (!Number.isFinite(n) || (field.type === "integer" && !Number.isSafeInteger(n)))
        invalid(ui("数值超出范围", "Number out of range"));
      return n;
    }
    if (field.type === "array" && field.schema.items?.type === "string") {
      const items = raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      const { minLength = 0, maxLength = 4000 } = field.schema.items;
      if (items.some((s) => [...s].length < minLength || [...s].length > maxLength))
        invalid(ui(`每项应为 ${minLength} 到 ${maxLength} 个字符`, `Use ${minLength}–${maxLength} characters per item`));
      return items;
    }
    if (field.type === "array" || field.type === "object") {
      let value;
      try { value = JSON.parse(raw); } catch { invalid(ui("请检查 JSON", "Invalid JSON")); }
      if (!value || typeof value !== "object" || Array.isArray(value) !== (field.type === "array"))
        invalid(ui("需要 JSON 类型", "Expected JSON type") + " " + field.type);
      return value;
    }
    return raw;
  }
  function questionFor(form) {
    const values = Object.create(null);
    form.input_fields.forEach((field, i) => { values[field.name] = read(field, i); });
    const question = form.input_format === "text" ? values[form.input_fields[0].name] : JSON.stringify(values);
    if ([...question].length > 4000) throw Error(ui("输入合计超过 4000 字。", "Input exceeds 4,000 characters."));
    return question;
  }
  // Preserve the exact request separately. Show simple fields as text only.
  function summary(raw) {
    let values;
    try { values = JSON.parse(raw); } catch { return null; }
    if (!values || typeof values !== "object" || Array.isArray(values)) return null;
    const pairs = Object.entries(values);
    if (!pairs.length || pairs.length > 12) return null;
    const scalar = (v) => typeof v === "string" || typeof v === "boolean" ||
      (Number.isFinite(v) && (!Number.isInteger(v) || Number.isSafeInteger(v)));
    const rows = [];
    for (const [name, value] of pairs) {
      if (!scalar(value) && !(Array.isArray(value) && value.every(scalar))) return null;
      const text = Array.isArray(value) ? value.map((item) => "• " + item).join("\n") : String(value);
      rows.push([label({ name }), text || "—"]);
    }
    return rows;
  }
  function populate(form, values, locked) {
    form.input_fields.forEach((field,i)=>{
      if(!Object.hasOwn(values,field.name)) return;
      const el=$("arg-"+i),value=values[field.name],options=optionsOf(field);
      if(options) {
        const at=options.findIndex(option=>option===value);
        if(at>=0) el.value=String(at);
      } else if (Array.isArray(value) && field.schema.items?.type==="string") el.value=value.join("\n");
      else el.value=typeof value==="object" ? JSON.stringify(value) : String(value);
      if(field.name===locked) {
        el.readOnly=true;
        if(options) el.disabled=true;
      }
    });
  }
  return { label, control, questionFor, summary, populate };
})();
