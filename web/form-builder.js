"use strict";

// Edit a versioned copy. The selected connector fields never change identity.
// New fields are review notes, projected out on the server before execution.
const formBuilder = (() => {
  const action = (key, caption, icon = "", style = "") =>
    '<button type="button" data-fb="'+key+'" class="'+style+'">'+(icon ? I(icon) : "")+caption+'</button>';
  const textBox = (key, caption, value, limit, placeholder = "") =>
    field(caption, '<input data-prop="'+key+'" value="'+esc(value)+'" maxlength="'+limit+'" placeholder="'+esc(placeholder)+'">');
  const pick = (key, rows, active) => select("fb-"+key, rows, active).replace("<select ", '<select data-prop="'+key+'" ');
  const original = field => ({
    name:field.name, label:inputFields.label({name:field.name}), width:"full",
    required:field.system_required ?? field.required, help:"", section:"", control:"auto",
  });
  const rows = f => ["items","attachment"].includes(f.control);
  const allowed = v => ["string","boolean","integer","number"].includes(v.type) ||
    (v.type==="array" && v.display?.extra && rows(v.display));
  const order = (fields, from, to) => fields.splice(to,0,fields.splice(from,1)[0]);

  async function open(id, scenario, afterSave) {
    if ($("form-builder")) return;
    if (dirty) throw Error(ui("请先保存流程，再设计表单。","Save the workflow first."));
    const item = (await api("/state")).flows.find(w => w.id === Number(id));
    const source = item?.input_form;
    if (source?.input_format !== "json" || !source.input_fields?.length ||
        source.input_fields.length > 40 || !source.input_fields.every(allowed))
      throw Error(ui("当前流程需要平铺的业务字段。请先在流程中核对连接操作。","This editor requires a flat, typed input form."));
    const base = source.input_fields.filter(f => !f.display?.extra);
    const clean = () => ({ description:"", fields:base.map(original) });
    let design = structuredClone(item.flow.form || clean());
    // A deleted column's sharing rule must not follow a newly added field.
    const reserved = new Set(design.fields.map(f=>f.name));
    const before = JSON.stringify(design);
    const changed = () => before !== JSON.stringify(design);
    const internal = !!item.flow.workspace?.internal;
    const review = item.flow.graph.nodes.some(n => n.kind === "approval") &&
      !item.flow.graph.nodes.some(n => ["agent","generate","agent_tool"].includes(n.kind));
    const preset = ({
      expense:[ui("出行方式","Travel mode"),[ui("公共交通","Public transit"),ui("自驾","Driving")],ui("行驶路线","Route")],
      onboarding:[ui("办公方式","Work location"),[ui("现场办公","Office"),ui("远程办公","Remote")],ui("设备寄送安排","Equipment delivery")],
      service:[ui("服务方式","Service method"),[ui("线上处理","Remote"),ui("上门服务","On-site")],ui("预约时段","Time slot")],
    })[scenario];
    let selected = 0, compact = false, trial = false, saving = false, dragFrom;
    let model;
    const modal = document.createElement("dialog");
    modal.id = "form-builder";
    modal.setAttribute("aria-labelledby","fb-title");
    modal.setAttribute("translate","no");
    modal.innerHTML =
      '<div class="fb-top"><div><h2 id="fb-title">'+ui("设计业务表单","Form designer")+
      '</h2><small>'+esc(item.flow.name)+' · v'+item.version+'</small></div>'+
      '<div class="fb-tabs">'+action("edit",ui("编辑布局","Layout"))+action("trial",ui("试填","Try form"),"play")+
      '</div>'+action("close",ui("关闭","Close"),"x")+'</div>'+
      '<div class="fb-main"><div class="fb-sheet"><div class="fb-tools"><span id="fb-hint"></span>'+
      '<div class="fb-tabs">'+action("large",ui("电脑","Desktop"))+action("small",ui("手机","Mobile"))+'</div></div>'+
      '<div class="fb-page"><h3>'+esc(item.flow.name)+'</h3><div id="fb-preview"></div></div>'+
      '<div class="fb-add">'+(review ? action("add",ui("添加字段","Field"),"plus","border")+
        action("items",ui("明细表","Line items"),"plus","border")+
        action("attachment",ui("附件引用","File references"),"plus","border")+
        (preset ? action("preset",ui("示例 · ","Example · ")+preset[0]+ui("联动"," rule"),"spark","blue") : "") : "")+
      '</div></div><div id="fb-settings"></div></div>'+
      '<div class="fb-bottom"><div id="fb-message" role="status"></div>'+
      (item.flow.form && !internal ? action("reset",ui("恢复默认表单","Remove design")) : "")+
      action("save",ui("保存为新版本","Save version"),"save","primary")+'</div>';
    document.body.append(modal);
    const preview = $("fb-preview"), settings = $("fb-settings");
    const current = () => design.fields[selected];
    const definition = f => base.find(b => b.name === f.name);
    function announce(message = "", error = false) {
      const box = $("fb-message");
      box.classList.toggle("error",error);
      box.textContent = message || ui("仅保存草稿。发布后同事才能使用新表单。","Only a draft is saved. Publish to update the team's form.");
    }
    function draw() {
      model = {
        description:design.description, input_format:"json",
        input_fields:design.fields.map(display => {
          const given = definition(display);
          return { type:rows(display) ? "array" : "string", schema:{type:"string",maxLength:1000}, ...given,
            department_shared:!rows(display) && !!item.flow.workspace?.shared?.includes(display.name),
            name:display.name, required:!!(given?.system_required ?? given?.required) || !!display.required, display };
        }),
      };
      preview.innerHTML = inputFields.markup(model);
      modal.classList.toggle("fb-trial",trial);
      modal.classList.toggle("fb-compact",compact);
      $("fb-hint").textContent = trial
        ? ui("只在本页试填，不提交申请。","Try without submitting.")
        : ui("点选字段修改，拖动调整次序。","Select to edit or drag to reorder.");
      for (const [key, active] of Object.entries({edit:!trial,trial,large:!compact,small:compact}))
        modal.querySelector('[data-fb="'+key+'"]').setAttribute("aria-pressed",String(active));
      if (trial) {
        inputFields.bind(model);
        return;
      }
      for (const row of preview.querySelectorAll(".fm-field")) {
        const i = +row.dataset.field;
        row.classList.toggle("fb-selected",i === selected);
        row.draggable = true;
        row.tabIndex = 0;
        row.setAttribute("role","button");
        for (const control of row.querySelectorAll("input,textarea,select,button")) control.tabIndex = -1;
        if (design.fields[i].when) {
          const hint = document.createElement("small");
          hint.textContent = ui("选择「","Shown for “")+design.fields[i].when.equals+ui("」时显示","”");
          row.append(hint);
        }
      }
    }
    function inspect() {
      if (trial) {
        settings.innerHTML = '<h3>'+ui("以申请人的身份试填","Try as an applicant")+'</h3><p>'+
          ui("选择不同选项，核对联动和必填提示。试填内容不会保存，也不会发送到业务系统。",
            "Check conditions and required fields here. Answers stay on this page.")+'</p>'+
          action("validate",ui("检查填写结果","Check answers"),"check","primary")+
          action("edit",ui("返回编辑","Edit layout"))+'<p id="fb-result" role="status"></p>';
        return;
      }
      const f = current(), spec = definition(f);
      const required = !!(spec?.system_required ?? spec?.required);
      const choices = [["auto",ui("自动匹配","Automatic")]];
      const scalarText = !spec || spec.type === "string";
      if (scalarText && !spec?.schema.enum) {
        choices.push(["text",ui("单行文本","Text")],["textarea",ui("多行文本","Paragraph")]);
        if ((spec?.schema.minLength || 0) <= 10 && (spec?.schema.maxLength ?? 4000) >= 10)
          choices.push(["date",ui("日期","Date")]);
      }
      if (scalarText) choices.push(["select",ui("下拉选择","Dropdown")]);
      if (f.extra) choices.push(["items",ui("明细表","Line items")],["attachment",ui("附件引用","File references")]);
      const condition = design.fields.filter(d => d !== f && d.control === "select" && !d.when && d.options?.length);
      const source = condition.find(d => d.name === f.when?.field);
      const shared = item.flow.workspace?.shared?.includes(f.name);
      const warning = shared ? (rows(f)
        ? ui("明细和附件不支持部门共享，保存时将移出共享范围。","Rows and references will be removed from department sharing on save.")
        : ui("该字段对获权的同部门同事可见。修改用途后请重新核对共享范围。","This field is shared with eligible department colleagues. Review access when changing its use.")) :
        internal ? ui("仅在当前应用内登记，按应用权限查看。","Kept within this app and subject to its permissions.") :
        f.extra ? ui("保存在申请记录中，连接器不会收到。","Stored with the request. Excluded from connector inputs.")
        : ui("已连接业务系统。调整标题和布局不会改变对应关系。","Linked field. Editing its label preserves the mapping.");
      settings.innerHTML =
        '<div class="fb-pick">'+select("fb-jump",design.fields.map((d,i)=>[i,(i+1)+" · "+d.label]),selected)+
        action("up",ui("上移","Up"))+action("down",ui("下移","Down"))+'</div>'+
        '<p class="fb-source">'+esc(warning)+'</p>'+
        textBox("label",ui("字段标题","Label"),f.label,40)+
        '<div class="fb-columns">'+field(ui("填写方式","Control"),pick("control",choices,f.control))+
        (rows(f) ? '<small class="fb-source">'+ui("自动占满整行","Full width")+'</small>' :
          field(ui("布局","Width"),pick("width",[["full",ui("独占一行","Full")],["half",ui("半行","Half")]],f.width)))+'</div>'+
        (f.control==="items" ? '<label class="fb-required"><input data-prop="priced" type="checkbox" '+(f.priced?"checked":"")+'>'+
          ui("填写单价，自动计算小计与总额","Collect price and show totals")+'</label>'+
          '<p class="fb-source">'+ui("每行填写项目和数量，最多 20 行。启用单价后，自动按元汇总金额。","Up to 20 items and quantities. Enable unit prices to show totals in CNY.")+'</p>' : "")+
        (f.control==="attachment" ? field(ui("凭证来源","Reference type"),pick("storage",[
          ["code",ui("企业档案编号","Archive ID")],["link",ui("企业文档链接","Document URL")]],
          f.attachment_host==null ? "code" : "link"),
          ui("只登记引用，不上传文件。请先给审批人开通原文档的访问权限。","References only. Grant reviewers access in the document system."))+
          (f.attachment_host!=null ? textBox("attachment_host",ui("允许的文档域名","Allowed document host"),f.attachment_host,253,"docs.example.com") : "") : "")+
        (f.control === "select" ? field(ui("下拉选项，每行一个","One choice per line"),
          '<textarea rows="3" data-prop="options">'+esc((f.options || []).join("\n"))+'</textarea>',
          spec?.schema.enum ? ui("可选值为 ","Allowed values · ")+esc(spec.schema.enum.join("、")) : "") : "")+
        textBox("help",ui("填写提示","Hint"),f.help,160,ui("说明同事应当填什么","What should someone enter?"))+
        textBox("section",ui("所属分组","Section"),f.section,32,ui("相邻同名分组会合并","Same adjacent titles combine"))+
        '<div class="fb-columns"><label class="fb-required"><input data-prop="required" type="checkbox" '+
        (required || f.required ? "checked " : "")+(required ? "disabled" : "")+'>'+
        (required ? ui("系统必填","Required by system") : ui("必填","Required"))+'</label>'+
        (scalarText && !spec?.schema.enum && !rows(f) && !["select","date"].includes(f.control) ?
          field(ui("最低字数","Min length"),'<input type="number" data-prop="min_chars" min="'+Math.max(1,spec?.schema.minLength || 0)+
            '" max="'+Math.min(spec?.schema.maxLength ?? (f.extra ? 1000:4000),4000)+'" placeholder="'+(spec?.schema.minLength || 0)+'" value="'+(f.min_chars ?? "")+'">') : "")+'</div>'+
        (f.extra ? field(ui("何时显示","Show when"),pick("condition",[["",ui("始终显示","Always")], ...condition.map(d => [d.name,d.label])], source?.name || ""),
          condition.length ? "" : ui("先添加下拉字段，即可按选择结果显示此项。","Add a dropdown to show this field conditionally."))+
          (source ? field(ui("选择了","Equals"),pick("equals",[
            ...(!source.options.includes(f.when.equals) ? [["",ui("请重新选择","Select again")]] : []),
            ...source.options.map(v => [v,v])],f.when.equals)) : "")+
          (f.when && !source ? action("unconditional",ui("条件已失效，改为始终显示","Remove invalid condition"),"rotate-ccw","blue") : "")+
          (design.fields.length>1 ? action("remove",ui("删除字段","Remove field"),"minus","error") : "") : "")+
        '<div class="fb-instructions">'+textBox("description",ui("表单顶部说明","Form instructions"),design.description,200,
          ui("例如，提交前请核对发票原件","Remind the applicant what to prepare"))+'</div>';
      settings.querySelector('[data-fb="up"]').disabled = !selected;
      settings.querySelector('[data-fb="down"]').disabled = selected === design.fields.length-1;
    }
    function render(scroll = false) {
      announce();
      inspect();
      draw();
      settings.scrollTop = 0;
      if (scroll) preview.querySelector(".fb-selected")?.scrollIntoView({block:"nearest"});
    }
    function choose(index) {
      if (trial || index < 0 || index >= design.fields.length) return;
      selected = index;
      render(true);
    }
    function move(from,to) {
      if (from === to || to < 0 || to >= design.fields.length) return;
      order(design.fields,from,to);
      choose(to);
    }
    function extra(label, values = {}) {
      let next = 1;
      while (reserved.has("extra_"+next)) next++;
      reserved.add("extra_"+next);
      const field = {name:"extra_"+next,label,control:"text",width:"full",
        required:false,section:internal ? "" : ui("审批补充","Review details"),help:"",extra:true,...values};
      design.fields.push(field);
      return field;
    }
    function addRows(control) {
      if (design.fields.length >= 40) return announce(ui("最多 40 项","Up to 40 fields"),true);
      const items=control==="items";
      const title=items ? (({
        expense:ui("费用明细","Expense items"),service:ui("服务明细","Service items"),
        onboarding:ui("设备清单","Equipment list")
      })[scenario] || ui("项目明细","Line items")) : ui("附件引用","File references");
      let label=title;
      for (let i=2;design.fields.some(f=>f.label===label);i++) label=title+" "+i;
      extra(label,{control,...(items && scenario==="expense" ? {priced:true} : {})});
      choose(design.fields.length-1);
      settings.querySelector('[data-prop="label"]').select();
    }
    function add(two) {
      if (design.fields.length+(two ? 2:1) > 40) return announce(ui("最多 40 项","Up to 40 fields"),true);
      if (two) {
        if (design.fields.some(f=>f.label === preset[0] || f.label === preset[2]))
          return announce(ui("已有同名示例字段，请直接修改。","These labels already exist."),true);
        const parent = extra(preset[0],{control:"select",required:true,options:preset[1]});
        extra(preset[2],{control:"textarea",required:true,when:{field:parent.name,equals:preset[1][1]}});
      } else {
        extra(ui("补充说明 ","Additional details ")+(design.fields.filter(f=>f.extra).length+1));
      }
      choose(design.fields.length-(two ? 2:1));
      settings.querySelector('[data-prop="label"]').select();
    }
    function edit(t) {
      const f = current(), key = t.dataset.prop;
      const source = design.fields.find(d => d.name === t.value);
      if (key === "description") design.description = t.value;
      else if (key === "required") f.required = t.checked;
      else if (key === "priced") f.priced = t.checked;
      else if (key === "storage") {
        if (t.value==="link") f.attachment_host="";
        else delete f.attachment_host;
      } else if (key === "attachment_host") f.attachment_host=t.value.trim().toLowerCase();
      else if (key === "min_chars") {
        if (t.value) f.min_chars = Number(t.value);
        else delete f.min_chars;
      } else if (key === "options") f.options = t.value.split(/\r?\n/).map(v=>v.trim()).filter(Boolean);
      else if (key === "condition") {
        if (source) f.when = {field:source.name,equals:source.options[0]};
        else delete f.when;
      } else if (key === "equals") f.when.equals = t.value;
      else if (key === "control") {
        f.control = t.value;
        if (t.value === "select") f.options = [...(definition(f)?.schema.enum || [])];
        else delete f.options;
        if (["select","date"].includes(f.control) || rows(f)) delete f.min_chars;
        if (rows(f)) f.width="full";
        if (f.control!=="items") delete f.priced;
        if (f.control!=="attachment") delete f.attachment_host;
      } else if (["label","help","section","width"].includes(key)) f[key] = t.value;
      if (key === "label") $("fb-jump").options[selected].textContent = (selected+1)+" · "+f.label;
      if (["condition","control","storage"].includes(key)) inspect();
      announce();
      draw();
    }
    function validated() {
      const draft = structuredClone(design);
      draft.description = draft.description.trim();
      const labels = new Set();
      for (const [i,f] of draft.fields.entries()) {
        const fail = message => { choose(i); throw Error(message); };
        f.label = f.label.trim();
        f.section = f.section.trim();
        f.help = f.help.trim();
        if (!f.label || labels.has(f.label)) fail(ui("请填写不重复的字段标题。","Enter a unique label."));
        labels.add(f.label);
        if (f.attachment_host!=null && (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(f.attachment_host) ||
            f.attachment_host.split(".").some(part=>!part || part.length>63 || part.startsWith("-") || part.endsWith("-"))))
          fail(ui("请填写文档域名，例如 docs.example.com，无需填写协议或路径。","Enter only the document host, such as docs.example.com."));
        if (f.control === "select" && (!f.options?.length || f.options.length > 32 ||
            f.options.some(v=>[...v].length>80) || new Set(f.options).size !== f.options.length))
          fail(ui("请设置 1 至 32 个不同选项，每项不超过 80 字。","Use 1–32 distinct choices of up to 80 characters."));
        if (f.when && !draft.fields.some(d=>d.name === f.when.field && d.control === "select" && !d.when && d.options?.includes(f.when.equals)))
          fail(ui("关联选项已经变化，请重新选择显示条件。","Update the conditional field to use an existing option."));
        const schema = definition(f)?.schema;
        if (f.min_chars != null && (!Number.isInteger(f.min_chars) || f.min_chars < Math.max(1,schema?.minLength||0)
            || f.min_chars > Math.min(schema?.maxLength ?? (f.extra ? 1000:4000),4000)))
          fail(ui("请核对最低字数和字段长度限制。","Check the minimum and field length limit."));
      }
      return draft;
    }
    function close() {
      if (!saving && (!changed() || confirm(ui("放弃尚未保存的表单修改？","Discard unsaved form changes?")))) modal.close();
    }
    async function save(reset) {
      if (saving) return;
      if (reset && !confirm(ui("恢复默认表单将移除自定义字段和规则，并保存为新草稿。继续吗？","Remove the custom form and rules in a new draft?"))) return;
      if (reset && internal) return;
      const value = reset ? null : validated();
      const flow = {...item.flow,form:value};
      if (flow.workspace) {
        const keep = new Set((value?.fields || base).map(f=>f.name));
        flow.workspace = {...flow.workspace};
        for(const page of flow.workspace.pages||[]){
          page.columns=page.columns.filter(name=>keep.has(name));
          if (!keep.has(page.group_by)||value?.fields.some(f=>f.name===page.group_by && (rows(f)||f.control==="textarea")))page.group_by="";
        }
        for (const key of ["columns","details","shared"]) {
          const names = flow.workspace[key];
          if (Array.isArray(names)) flow.workspace[key]=names.filter(name=>keep.has(name) &&
            (key!=="shared" || !value?.fields.some(f=>f.name===name && rows(f))));
        }
      }
      saving = modal.inert = true;
      announce(ui("保存中…","Saving…"));
      try {
        await api("/flows/"+item.id,"PUT",{version:item.version,flow});
        modal.close();
        $("dialog").close();
        try {
          await refresh(item.id);
          await navigate(tab);
          if (afterSave) await afterSave(item.id);
          else if (scenario && tab === 13) await scenarioStudio.action("scenario:manage:"+scenario);
          notify(ui("已保存草稿 v","Saved draft v")+(item.version+1)+ui("，可试运行或发布。",". Ready for trial or publication."));
        } catch {
          notify(ui("已保存，请刷新工作台查看。","Saved. Reload the workspace to review."));
        }
      } finally {
        saving = modal.inert = false;
      }
    }
    function click(key) {
      switch(key) {
        case "close": return close();
        case "up": return move(selected,selected-1);
        case "down": return move(selected,selected+1);
        case "add": return add(false);
        case "items": case "attachment": return addRows(key);
        case "preset": return add(true);
        case "unconditional": delete current().when; return render();
        case "remove":
          if (!current().extra || design.fields.length===1) return;
          if (design.fields.some(f => f.when?.field === current().name))
            return announce(ui("其他字段依赖这项选择，请先调整它们的显示条件。","Remove dependencies on this field first."),true);
          design.fields.splice(selected,1);
          return choose(Math.min(selected,design.fields.length-1));
        case "small": case "large":
          compact = key === "small";
          modal.classList.toggle("fb-compact",compact);
          for (const name of ["small","large"])
            modal.querySelector('[data-fb="'+name+'"]').setAttribute("aria-pressed",String(key===name));
          return;
        case "trial": case "edit":
          if ((key==="trial") === trial) return;
          if (!trial) validated();
          trial = key==="trial";
          return render();
        case "validate":
          try {
            inputFields.questionFor(model);
            $("fb-result").textContent = ui("填写检查通过。未查询或提交业务数据。","Input check passed. No data sent.");
          } catch(error) {
            $("fb-result").textContent = error.message;
          }
          return;
        case "save": case "reset": return save(key==="reset");
      }
    }
    function protect(e) {
      if (changed() || saving) { e.preventDefault(); e.returnValue=""; }
    }
    window.addEventListener("beforeunload",protect);
    modal.onclose = () => {
      window.removeEventListener("beforeunload",protect);
      modal.remove();
    };
    modal.oncancel = e => { e.preventDefault(); close(); };
    modal.onclick = async e => {
      const key = e.target.closest("[data-fb]")?.dataset.fb;
      const row = e.target.closest(".fm-field");
      try {
        if (key) await click(key);
        else if (!trial && row) { e.preventDefault(); choose(+row.dataset.field); }
      } catch(error) {
        announce(error.status === 409 ? ui("草稿已经更新。请关闭设计器并重新打开，以免覆盖其他人的修改。","Draft changed. Reopen before saving.") : error.message,true);
      }
    };
    modal.onkeydown = e => {
      if (!trial && e.target.matches(".fm-field") && ["Enter"," "].includes(e.key)) {
        e.preventDefault();
        choose(+e.target.dataset.field);
        settings.querySelector('[data-prop="label"]').focus();
      }
    };
    settings.oninput = e => {
      if (e.target.dataset.prop && e.target.tagName !== "SELECT") edit(e.target);
    };
    settings.onchange = e => {
      if (e.target.id === "fb-jump") choose(+e.target.value);
      else if (e.target.tagName === "SELECT" && e.target.dataset.prop) edit(e.target);
    };
    preview.ondragstart = e => {
      const row = e.target.closest(".fm-field");
      if (!row || trial) return;
      dragFrom = +row.dataset.field;
      e.dataTransfer.setData("text/plain",String(dragFrom));
    };
    preview.ondragend = () => { dragFrom = undefined; };
    preview.ondragover = e => { if (dragFrom != null) e.preventDefault(); };
    preview.ondrop = e => {
      e.preventDefault();
      const row = e.target.closest(".fm-field");
      if (dragFrom != null && row) move(dragFrom,+row.dataset.field);
      dragFrom = undefined;
    };
    render();
    modal.showModal();
  }
  return {open};
})();
