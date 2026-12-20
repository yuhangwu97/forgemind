"use strict";
// The Studio and published apps send the same typed input through their
// existing run endpoints. This module has no access to tool registrations.
const inputFields = (() => {
  const ui = (zh, en) => window.fmLang === "en" ? en : zh;
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
  const labels = {
    plan_id:"服务合同号", item:"服务项目", issue:"客户问题", resolution:"处理方案",
    invoice_id:"发票号", cost_center:"成本中心", purpose:"报销事由",
    offer_id:"录用编号", position_id:"岗位编号", mentor:"入职导师", start_date:"入职日期",
    employee:"员工姓名", department:"部门", vacancies:"空缺名额",
    contract_id:"合同编号",level:"服务等级",remaining:"剩余次数",department_id:"企业微信部门编号",parentId:"上级部门编号",
    instance_id:"飞书审批实例编号", processInstanceId:"钉钉审批实例编号", task_guid:"飞书任务 GUID",
    delivery_id:"交付单号", id: "编号", title: "标题", name: "名称", goal: "目标", criteria: "验收条件",
    description: "说明", amount: "金额", quantity: "数量", message: "消息",
    email: "邮箱", reason: "原因", date: "日期", status: "状态", content: "内容",
    request_id: "需求编号", customer_id: "客户编号", project_id: "项目编号", order_id: "订单编号",
  };
  const english = {
    order_id:"Order ID", plan_id:"Service agreement", issue:"Customer issue", resolution:"Proposed resolution",
    invoice_id:"Invoice ID", cost_center:"Cost center", purpose:"Claim purpose",
    offer_id:"Offer ID", position_id:"Position ID", mentor:"Mentor", start_date:"Start date",
  };
  const label = ({ name, display }) => {
    if (display?.label) return display.label;
    const base = name.replace(/_\d+$/, "");
    const suffix = base === name ? "" : "（" + name.slice(base.length+1) + "）";
    const en = Object.hasOwn(english, base) ? english[base] + (suffix ? " " + name.slice(base.length+1) : "") : name;
    return ui(Object.hasOwn(labels, base) ? labels[base]+suffix : name, en);
  };
  function optionsOf(field) {
    if (field.display?.control === "select") return field.display.options || [];
    return field.schema.enum || (field.type === "boolean" ? [true, false] : null);
  }
  function control(field, index) {
    const { name, schema, type, required, display } = field;
    const style = display?.control || "auto";
    const min = Math.max(display?.min_chars || 0, schema.minLength || 0);
    const attrs = 'id="arg-' + index + '" autocomplete="off" ' + (required ? "required" : "");
    const options = optionsOf(field);
    const limit = Math.min(schema.maxLength ?? 4000, 4000);
    const prompts = {
      issue: ui("客户遇到了什么问题？", "What happened?"),
      resolution: ui("打算如何处理，预计什么时候完成？", "How and when will you resolve this?"),
      purpose: ui("说明用途和发生时间", "Explain the expense and when it occurred"),
      mentor: ui("填写负责带教的同事", "Enter the name of the mentor"),
      start_date: ui("例如 2027-03-01", "YYYY-MM-DD"),
    };
    let hint = "";
    let input;
    if (options) {
      input = '<select ' + attrs + '><option value="">' + ui("请选择", "Choose…") + '</option>' +
        options.map((v, i) => '<option value="' + i + '">' + esc(v) + '</option>').join("") + '</select>';
    } else if (style === "date" || (style === "auto" && name === "start_date" && type === "string" && schema.minLength === 10 && schema.maxLength === 10)) {
      input = '<input type="date" min="1000-01-01" max="9999-12-31" ' + attrs + '>';
    } else if (type === "number" || type === "integer") {
      input = '<input type="number" ' + attrs + ' step="' + (type === "integer" ? "1" : "any") + '"' +
        (schema.minimum != null ? ' min="' + esc(schema.minimum) + '"' : "") +
        (schema.maximum != null ? ' max="' + esc(schema.maximum) + '"' : "") + '>';
    } else if (type === "array" || type === "object") {
      hint = schema.items?.type === "string" ? ui("每行填写一项", "One item per line")
        : ui("按接口要求填写 JSON", "Enter JSON matching the schema");
      input = '<textarea rows="3" maxlength="4000" ' + attrs + '></textarea>';
    } else {
      const rules = attrs + ' maxlength="' + limit + '" minlength="' + min + '"';
      const words = Object.hasOwn(prompts, name) ? ' placeholder="' + esc(prompts[name]) + '"' : "";
      const long = ["content", "message", "description", "goal", "issue", "resolution", "purpose"].includes(name);
      input = style === "textarea" || (style === "auto" && limit > 180 && (long || (schema.maxLength && !Object.hasOwn(english,name))))
        ? '<textarea rows="2" ' + rules + words + '></textarea>' : '<input ' + rules + words + '>';
    }
    if (display) {
      const detail = [
        display.help,
        min > 1 && !options && !["date","number"].includes(style) && name !== "start_date"
          ? ui("至少 "+min+" 字","At least "+min+" characters") : "",
        display.extra ? ui("仅用于内部审批","For internal review") : "",
      ].filter(Boolean).join(" · ");
      return '<label class="field fm-field fm-'+(display.width === "half" ? "half" : "full")+'" data-field="'+index+'"><span>' +
        esc(label(field))+(required ? '<em aria-hidden="true"> *</em>' : ui("（选填）", " (optional)"))+
        '</span>'+input+(detail ? "<small>"+esc(detail)+"</small>" : "")+'</label>';
    }
    const suffix = required ? "" : ui("（选填）", " (optional)");
    return '<label class="field"><span>' + esc(label(field) + suffix) +
      (name === label(field) || Object.hasOwn(english,name) ? "" : ' <code>' + esc(name) + '</code>') +
      '</span>' + input + (hint ? '<small>' + hint + '</small>' : "") + '</label>';
  }
  // The preview, trial and published page share this rendering path.
  function markup(form) {
    if (!form.input_fields.some(f => f.display)) return form.input_fields.map(control).join("");
    const parts = ['<div class="fm-business-form">'];
    if (form.description) parts.push('<div class="fm-description">'+esc(form.description)+'</div>');
    let section;
    for (const [i, field] of form.input_fields.entries()) {
      const current = field.display?.section || "";
      if (current !== section) {
        if (section != null) parts.push('</div>');
        parts.push('<div class="fm-section">');
        if (current) parts.push('<b class="fm-heading">'+esc(current)+'</b>');
        section = current;
      }
      parts.push(control(field, i));
    }
    return parts.join("")+'</div></div>';
  }
  function visible(form, field) {
    const rule = field.display?.when;
    if (!rule) return true;
    const i = form.input_fields.findIndex(f => f.name === rule.field);
    const selected = $("arg-"+i)?.value;
    return i >= 0 && !!selected && optionsOf(form.input_fields[i])?.[Number(selected)] === rule.equals;
  }
  function reveal(form) {
    const root = $("arg-0")?.closest(".fm-business-form");
    if (!root) return;
    form.input_fields.forEach((field, i) => {
      const row = root.querySelector('[data-field="'+i+'"]');
      if (row) row.hidden = !visible(form,field);
    });
    for (const group of root.querySelectorAll(".fm-section"))
      group.hidden = !group.querySelector(".fm-field:not([hidden])");
  }
  function bind(form) {
    const root = $("arg-0")?.closest(".fm-business-form");
    if (root) {
      root.onchange = () => reveal(form);
      reveal(form);
    }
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
    const min = Math.max(field.display?.min_chars || 0, field.schema.minLength || 0);
    if ([...raw].length < min) invalid(ui("请至少填写 "+min+" 字", "Enter at least "+min+" characters"));
    return raw;
  }
  function questionFor(form) {
    const values = Object.create(null);
    form.input_fields.forEach((field, i) => {
      if (visible(form,field)) values[field.name] = read(field, i);
    });
    const question = form.input_format === "text" ? values[form.input_fields[0].name] : JSON.stringify(values);
    if ([...question].length > 4000) throw Error(ui("输入合计超过 4000 字。", "Input exceeds 4,000 characters."));
    return question;
  }
  // Preserve the exact request separately. Show simple fields as text only.
  function summary(raw, form) {
    let values;
    try { values = JSON.parse(raw); } catch { return null; }
    if (!values || typeof values !== "object" || Array.isArray(values)) return null;
    const pairs = Object.entries(values);
    if (!pairs.length || pairs.length > (form ? 40 : 12)) return null;
    const scalar = (v) => typeof v === "string" || typeof v === "boolean" ||
      (Number.isFinite(v) && (!Number.isInteger(v) || Number.isSafeInteger(v)));
    const rows = [];
    for (const [name, value] of pairs) {
      if (!scalar(value) && !(Array.isArray(value) && value.every(scalar))) return null;
      const text = Array.isArray(value) ? value.map((item) => "• " + item).join("\n") : String(value);
      const display = form?.input_fields?.find(f => f.name === name)?.display ||
        form?.fields?.find(f => f.name === name);
      rows.push([label({ name, display }), text || "—"]);
    }
    return rows;
  }
  function populate(form, values, locked) {
    form.input_fields.forEach((field,i)=>{
      if(!Object.hasOwn(values,field.name)) return;
      const el=$("arg-"+i),value=values[field.name],options=optionsOf(field);
      if(options) {
        const at=options.findIndex(option=>option===value);
        el.value = at >= 0 ? String(at) : "";
      } else if (Array.isArray(value) && field.schema.items?.type==="string") el.value=value.join("\n");
      else el.value=typeof value==="object" ? JSON.stringify(value) : String(value);
      if(field.name===locked) {
        el.readOnly=true;
        if(options) el.disabled=true;
      }
    });
    reveal(form);
  }
  // A sample is a suggestion, never a reservation. An edited or reopened
  // form must not accept a late response from an earlier lookup.
  function bindSamplePicker(form, scenario, button, note, onPick) {
    const [key, prefix] = ({
      service:["order_id","O"], expense:["invoice_id","I"], onboarding:["offer_id","H"],
    })[scenario] || [];
    const input = $("arg-" + form.input_fields.findIndex(f => f.name === key));
    if (!input || !prefix || input.readOnly || input.disabled || input.tagName === "SELECT" || input.type === "date") {
      button.hidden = true;
      return;
    }
    let generation = 0;
    const clear = () => {
      generation++;
      note.textContent = "";
      button.disabled = false;
    };
    input.addEventListener("input", clear);
    button.onclick = async () => {
      const before = input.value, current = ++generation;
      const active = () => current === generation && button.closest("dialog")?.open &&
        input.isConnected && input.value === before && !input.readOnly && !input.disabled;
      button.disabled = true;
      note.textContent = ui("正在确认未用编号…","Checking sample IDs…");
      try {
        const response = await fetch("/api/scenarios/used-samples", {
          headers: {"X-ForgeMind":"1"}, cache:"no-store", redirect:"error",
        });
        if (!response.ok) throw Error();
        const {used} = await response.json();
        if (!Array.isArray(used)) throw Error();
        if (!active()) return;
        // 102 is intentionally ineligible and I-103 exceeds the usual limit.
        for (let n=104; n<=120; n++) {
          const id = prefix + "-" + n;
          if (id === before || used.includes(id)) continue;
          input.value = id;
          onPick();
          note.textContent = ui("已选用 ","Selected ") + id + (prefix === "I" ?
            ui("，票面 880 元。仍会核对预算和上限。"," for CNY 880. Limits still apply.") :
            ui("。其余信息未更改。",". Other inputs are unchanged."));
          return;
        }
        note.textContent = ui("没有其他未登记的示例编号。请查看已办记录。","No other unused sample IDs. Review the existing records.");
      } catch {
        if (active()) note.textContent = ui("暂时无法确认可用编号，请刷新后重试。","Cannot check available IDs. Refresh and try again.");
      } finally {
        if (current === generation) button.disabled = false;
      }
    };
    return clear;
  }
  return { label, control, markup, bind, questionFor, summary, populate, bindSamplePicker };
})();
