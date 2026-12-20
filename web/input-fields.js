"use strict";
// The Studio and published apps send the same typed input through their
// existing run endpoints. This module has no access to tool registrations.
const inputFields = (() => {
  const ui = (zh, en) => window.fmLang === "en" ? en : zh;
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
  const labels = {
    open_department_id:"飞书部门编号", userid:"企业微信成员账号",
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
    open_department_id:"Feishu department ID", userid:"WeCom user ID",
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
  // Approval rows have a fixed shape, so the editor, published form and
  // approval view share integer arithmetic and the same limits.
  const rowControl = display => ["items","attachment"].includes(display?.control);
  const maxRows = display => display.control === "items" ? 20 : 5;
  const money = cents => Math.floor(cents / 100) + "." + String(cents % 100).padStart(2,"0");
  function parseCount(text) {
    return /^\d{1,4}$/.test(text) && +text > 0 ? +text : null;
  }
  function parseCents(text) {
    const match = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(text);
    return match ? Number(match[1])*100 + Number((match[2] || "").padEnd(2,"0")) : null;
  }
  function validReference(text, host) {
    const segment = part => /^[a-zA-Z0-9._~-]+$/.test(part) && part !== "." && part !== "..";
    if (!host) return text.length <= 96 && segment(text);
    const prefix = "https://" + host + "/";
    return text.length <= 360 && text.startsWith(prefix) && text.slice(prefix.length).split("/").every(segment);
  }
  function rowColumns(display) {
    if (display.control === "attachment") return [
      ["title",ui("附件名称","Title")],
      ["reference",display.attachment_host ? ui("文档链接","Document URL") : ui("档案编号","Archive ID")],
    ];
    const columns = [["item",ui("项目名称","Item")],["quantity",ui("数量","Qty"),"numeric"]];
    if (display.priced) columns.push(["unit_price_cents",ui("单价（元）","Unit price (CNY)"),"decimal"]);
    return columns;
  }
  function rowMarkup(display, value = {}) {
    // Native maxlength silently clips pasted amounts and IDs. Validate the complete input instead.
    const cells = rowColumns(display).map(([name,title,mode]) => {
      const raw = value[name];
      const text = name === "unit_price_cents" && Number.isSafeInteger(raw) ? money(raw) : raw ?? "";
      const hint = name === "reference" && display.attachment_host ? "https://"+display.attachment_host+"/…" : title;
      return '<label class="fm-cell"><span>'+title+'</span><input data-cell="'+name+'" autocomplete="off" '+
        (mode ? 'inputmode="'+mode+'" ' : "")+'placeholder="'+esc(hint)+'" value="'+esc(text)+'"></label>';
    });
    if (display.priced) cells.push('<div class="fm-subtotal"><span>'+ui("小计","Amount")+'</span><output>—</output></div>');
    return '<div class="fm-entry" role="group">'+cells.join("")+
      '<button type="button" data-line="remove">'+ui("删除","Remove")+'</button></div>';
  }
  function rowsMarkup(field,index) {
    const d = field.display, items = d.control === "items";
    const instruction = items ? d.priced
      ? ui("按元填写单价，最多两位小数。合计仅供核对。","Use up to two decimal places. Totals are for review only.")
      : ui("数量填写 1 至 9999 的整数。","Use whole quantities from 1 to 9,999.")
      : d.attachment_host
        ? ui("仅登记 "+d.attachment_host+" 的 HTTPS 文档链接，不带参数。请确认审批人有访问权限。",
          "Use plain HTTPS links on "+d.attachment_host+" without parameters. Check reviewer access.")
        : ui("仅登记已有档案编号，不上传文件。编号使用字母、数字或 . _ - ~。",
          "Reference a file already in your archive. Use letters, digits or . _ - ~. No file upload.");
    const headings = rowColumns(d).map(([,name])=>'<span>'+name+'</span>').join("");
    return '<div class="field fm-field fm-full" role="group" data-field="'+index+'" aria-labelledby="arg-label-'+index+'">'+
      '<span id="arg-label-'+index+'">'+esc(label(field))+(field.required ? '<em aria-hidden="true"> *</em>' : ui("（选填）"," (optional)"))+'</span>'+
      '<small>'+esc([d.help,instruction,ui("仅用于内部审批","Internal review only")].filter(Boolean).join(" · "))+'</small>'+
      '<div id="arg-'+index+'" class="fm-rows '+(items ? (d.priced ? "fm-priced" : "fm-quantities") : "fm-documents")+'">'+
      '<div class="fm-entry-head" aria-hidden="true">'+headings+(d.priced ? '<span>'+ui("小计","Amount")+'</span>' : "")+'</div>'+
      '<div class="fm-entries">'+rowMarkup(d)+'</div><div class="fm-row-footer">'+
      '<button type="button" data-line="add">＋ '+(items ? ui("添加一行","Add row") : ui("添加引用","Add reference"))+'</button>'+
      '<small data-size>1 / '+maxRows(d)+'</small><strong role="status"></strong></div></div></div>';
  }
  function totals(rows,priced) {
    const count = rows.reduce((n,row)=>n+row.quantity,0);
    const amount = priced ? rows.reduce((n,row)=>n+row.quantity*row.unit_price_cents,0) : 0;
    return ui("数量 ","Qty ")+count+(priced ? ui(" · 合计 ¥"," · Total ¥")+money(amount) : "");
  }
  function readRows(field, el, checking) {
    const d = field.display, items = d.control === "items";
    const entries = el.querySelectorAll(".fm-entry");
    const rows=[], refs=new Set();
    let complete=true;
    function invalid(input,i,message) {
      complete = false;
      if (!checking) return;
      input.focus();
      throw Error(label(field)+ui(" 第 "+(i+1)+" 行 · "," row "+(i+1)+" · ")+message);
    }
    entries.forEach((entry,i)=>{
      const [title,second,third]=entry.querySelectorAll("input");
      const name=title.value.trim(), value=second.value.trim();
      const remove=entry.querySelector("[data-line=remove]");
      remove.setAttribute("aria-label",ui("删除第 "+(i+1)+" 行","Remove row "+(i+1)));
      entry.setAttribute("aria-label",ui("第 "+(i+1)+" 行","Row "+(i+1)));
      if (d.priced) entry.querySelector("output").textContent="—";
      if (!name && !value && !third?.value.trim() && entries.length===1 && !field.required) return;
      if (!name || [...name].length>80 || /[\u0000-\u001f\u007f-\u009f]/.test(name))
        return invalid(title,i,ui("请填写 1 至 80 字的名称，勿使用控制字符","Use 1–80 characters without control characters"));
      if (items) {
        const quantity=parseCount(value);
        if (!quantity) return invalid(second,i,ui("数量须为 1 至 9999 的整数","Enter a whole quantity from 1 to 9,999"));
        const row={item:name,quantity};
        if (d.priced) {
          const cents=parseCents(third.value.trim());
          if (cents===null) return invalid(third,i,ui("单价为 0 至 999999.99 元，最多两位小数","Use a price from 0 to 999999.99 with up to two decimals"));
          row.unit_price_cents=cents;
          entry.querySelector("output").textContent="¥"+money(cents*quantity);
        }
        rows.push(row);
      } else {
        if (!validReference(value,d.attachment_host))
          return invalid(second,i,d.attachment_host
            ? ui("请使用指定域名的 HTTPS 文档链接，最多 360 字符，路径只含字母、数字或 / . _ - ~","Use the allowed HTTPS host and a path using letters, digits or / . _ - ~")
            : ui("请核对档案编号，最多 96 字符","Check the archive ID (up to 96 characters)"));
        if (refs.has(value)) return invalid(second,i,ui("请勿重复引用同一份附件","Duplicate reference"));
        refs.add(value);
        rows.push({title:name,reference:value});
      }
    });
    const max=maxRows(d);
    el.querySelector("[data-line=add]").disabled=entries.length>=max;
    el.querySelector("[data-size]").textContent=entries.length+" / "+max;
    el.querySelector("strong").textContent=complete && items && rows.length ? totals(rows,d.priced) : "";
    return rows.length ? rows : undefined;
  }
  function bindRows(field,index) {
    const el=$("arg-"+index), list=el.querySelector(".fm-entries");
    el.oninput=()=>readRows(field,el,false);
    el.onclick=e=>{
      const key=e.target.closest("[data-line]")?.dataset.line;
      if (!key) return;
      const entry=e.target.closest(".fm-entry");
      const sibling=entry?.nextElementSibling || entry?.previousElementSibling;
      if (key==="remove") entry.remove();
      if (!list.childElementCount || (key==="add" && list.childElementCount < maxRows(field.display)))
        list.insertAdjacentHTML("beforeend",rowMarkup(field.display));
      readRows(field,el,false);
      (sibling || list.lastElementChild).querySelector("input").focus();
    };
    readRows(field,el,false);
  }
  // Text only, even for a document link. Never request a third-party preview.
  function reviewValue(display,value) {
    if (!rowControl(display) || !Array.isArray(value) || !value.length || value.length>maxRows(display)) return null;
    const valid=value.every(v=>v && typeof v==="object" && (display.control==="attachment"
      ? typeof v.title==="string" && typeof v.reference==="string" && validReference(v.reference,display.attachment_host)
      : typeof v.item==="string" && Number.isSafeInteger(v.quantity) && v.quantity>=1 && v.quantity<=9999 &&
        (!display.priced || (Number.isSafeInteger(v.unit_price_cents) && v.unit_price_cents>=0 && v.unit_price_cents<=99999999))));
    if (!valid) return null;
    if (display.control==="attachment") return value.map((r,i)=>(i+1)+". "+r.title+" · "+r.reference).join("\n");
    return [totals(value,display.priced),...value.map((r,i)=>(i+1)+". "+r.item+" × "+r.quantity+
      (display.priced ? " · "+ui("单价 ","Unit ")+"¥"+money(r.unit_price_cents)+" · "+ui("小计 ","Subtotal ")+"¥"+money(r.quantity*r.unit_price_cents) : ""))].join("\n");
  }
  function control(field, index) {
    if (rowControl(field.display)) return rowsMarkup(field,index);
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
        field.department_shared ? ui("获权的同部门同事可见","Shared with eligible department colleagues")
          : display.extra ? ui("仅在应用内使用","Used within this app") : "",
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
      form.input_fields.forEach((field,i)=>{ if (rowControl(field.display)) bindRows(field,i); });
      root.onchange = () => reveal(form);
      reveal(form);
    }
  }
  function read(field, index) {
    const el = $("arg-" + index);
    if (rowControl(field.display)) return readRows(field,el,true);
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
    const length=[...question].length;
    if (length > 4000) throw Error(ui("超过总长度上限，请再精简至少 "+(length-4000)+" 字。", "Shorten your input by at least "+(length-4000)+" characters."));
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
      const display = form?.input_fields?.find(f => f.name === name)?.display ||
        form?.fields?.find(f => f.name === name);
      const details = reviewValue(display,value);
      if (!details && !scalar(value) && !(Array.isArray(value) && value.every(scalar))) return null;
      const text = details || (Array.isArray(value) ? value.map((item) => "• " + item).join("\n") : String(value));
      rows.push([label({ name, display }), text || "—"]);
    }
    return rows;
  }
  function populate(form, values, locked) {
    form.input_fields.forEach((field,i)=>{
      if(!Object.hasOwn(values,field.name)) return;
      const el=$("arg-"+i),value=values[field.name],options=optionsOf(field);
      if (rowControl(field.display)) {
        if (reviewValue(field.display,value)) {
          el.querySelector(".fm-entries").innerHTML=value.map(row=>rowMarkup(field.display,row)).join("");
          readRows(field,el,false);
        }
        return;
      }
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
  return { label, control, markup, bind, questionFor, summary, reviewValue, populate, bindSamplePicker };
})();
