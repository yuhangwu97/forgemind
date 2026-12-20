"use strict";

// The server catalog owns methods, endpoints and operation IDs. The market
// only describes the use case and offers next steps for existing bindings.
const nativeMarketplace = (() => {
  const vendors = {
    feishu: () => ({
      example: ui("读取客户资料，审批后写入多维表格", "Look up a customer and add a reviewed row to Base"),
      setup: ui("准备企业自建应用的 App ID 和 App Secret。按所选操作开通多维表格、部门、审批或任务权限，并将目标表格共享给应用。", "Grant only the needed Base, contact, approval or task permissions. Share the target table with the app."),
    }),
    wecom: () => ({
      example: ui("核对主部门，确认新同事是否已激活账号", "Check a new hire’s main department and activation status"),
      setup: ui("准备 CorpID 和自建应用 Secret，检查可信 IP 与通讯录可见范围。核对成员时须能读取其主部门。", "Use a CorpID and custom app Secret. Check trusted IPs and directory visibility, including the member’s main department."),
    }),
    dingtalk: () => ({
      example: ui("核对报销审批进度和结论，决定是否转交财务", "Check the approval decision before routing a claim to finance"),
      setup: ui("准备企业内部应用的 AppKey 和 AppSecret，开通审批实例读取权限。", "Use an internal app’s AppKey and AppSecret with approval instance read access."),
    }),
  };
  const supports = id => Object.hasOwn(vendors, id);
  const checked = t => t?.last_probe?.ok && t.last_probe.kind === "passed" &&
    t.last_probe.declared_fields > 0 && t.last_probe.matched_fields === t.last_probe.declared_fields;
  const status = (items, available) => {
    if (!items.length) return ui("未接入", "Connect");
    const blocked = items.filter(t => !available(t)).length;
    if (blocked) return ui(blocked+" 项待授权", blocked+" need access");
    const reads = items.filter(t => t.method === "GET");
    if (!reads.length) return ui("写入需审批", "Reviewed writes");
    if (reads.some(t => t.last_probe && !checked(t))) return ui("请检查查询", "Check access");
    const count = reads.filter(checked).length;
    return ui(count+"/"+reads.length+" 项查询已验证", count+"/"+reads.length+" reads verified");
  };
  function cards(families, available) {
    const cards = Object.keys(vendors).map(id => {
      const family = families[id];
      const items = tools.filter(t => family.actions.includes(t.preset));
      return `<button data-do="presetOpen:${id}" class="native-card">
        <span class="native-head">${I(family.icon,"blue")}<b>${family.name}</b>
          <small>${status(items,available)}</small></span>
        <span class="native-case">${vendors[id]().example}</span>
        <span class="native-ops">${family.caption}${I("chevron-right","muted")}</span>
      </button>`;
    }).join("");
    return `<section id="nativeMarket" aria-labelledby="nativeTitle">
      <div class="native-title"><b id="nativeTitle">${ui("企业连接器市场","Enterprise connectors")}</b>
      <small>${ui("选择操作 · 授权 · 验证查询 · 去搭建","Choose actions · Authorize · Verify · Build")}</small></div>
      <div class="native-cards">${cards}</div></section>`;
  }
  function guide(id) {
    return supports(id) ? `<p class="native-guide">${vendors[id]().setup}</p>` : "";
  }
  const isTable = op => op==="bitable_get" || op==="bitable_create";
  const mappingSummary = t => !t.bitable ? "" : `<small class="base-summary">${esc(t.bitable.table_id)} · ${t.bitable.fields.map(f=>
    esc(t.method==="GET"?f.column+" → "+f.alias:f.alias+" → "+f.column)).join("　")}</small>`;
  function tableSetup() {
    return `<section id="base-setup" hidden>
      <div class="spread"><b>${ui("连接一张数据表","Connect a table")}</b>
        <small>${ui("仅登记所选操作和字段","Only selected columns and actions")}</small></div>
      ${field(ui("表格链接或多维表格标识","Base link or app token"),
        '<input id="base-app" autocomplete="off" maxlength="2048" spellcheck="false" placeholder="https://…feishu.cn/base/…?table=tbl…">',
        ui("粘贴独立多维表格链接可自动填入编号。知识库链接请改填原始多维表格标识。不要填写应用密钥或访问令牌。","Paste a standalone Base link. For a wiki, use the underlying app token. Never paste credentials."))}
      <div class="tool-pair">
        ${field(ui("数据表编号","Table ID"),'<input id="base-id" autocomplete="off" maxlength="100" placeholder="tbl…" spellcheck="false">')}
        ${field(ui("在工作台显示为","Display name"),`<input id="base-name" autocomplete="off" maxlength="40" placeholder="${ui("例如，客户跟进","e.g. Customer follow-up")}">`)}
      </div>
      <div class="spread"><b>${ui("哪些列可以使用？","Which columns can be used?")}</b>
        <button type="button" class="blue" id="base-add">${I("plus")}${ui("添加字段","Add column")}</button></div>
      <small>${ui("按飞书原列名填写。业务字段留空时沿用列名。所有勾选列都需要有值。查询可访问这张表中应用可见的记录。","Use exact Feishu names. Leave the alias blank to keep the name. Every selected field needs a value. Reads can access any row available to the app in this table.")}</small>
      <div id="base-fields"></div>
      <p class="native-guide" id="base-review" role="status"></p>
    </section>`;
  }
  function refreshTable(boxes) {
    const root=$("base-setup");
    if(!root) return;
    const active = action=>boxes.some(b=>b.value===action && b.checked);
    const read=active("bitable_get"),write=active("bitable_create");
    root.hidden=!read&&!write;
    if(root.hidden) return;
    const rows=() => all("#base-fields .base-row");
    const update=()=>{
      const fields=rows();
      let reads=0,writes=0;
      for(const row of fields) {
        const r=row.querySelector("[name=base-read]"), w=row.querySelector("[name=base-write]");
        r.disabled=!read;
        w.disabled=!write;
        if(r.checked&&read)reads++;
        if(w.checked&&write)writes++;
        row.querySelector("button").disabled=fields.length===1;
      }
      $("base-add").disabled=fields.length>=16;
      $("base-review").textContent=[
        read&&ui(`查询 ${reads} 列`,`Read ${reads}`),
        write&&ui(`审批后新增一行，写入 ${writes} 列`,`Create after review, ${writes} columns`),
        ui("接入后范围固定，其他列不会传给后续流程。","Scope stays fixed. Other columns stay out of the workflow.")
      ].filter(Boolean).join(" · ");
    };
    const add=()=>{
      if(rows().length>=16)return;
      const row=document.createElement("div");
      row.className="base-row";
      row.innerHTML=`<input name="base-column" autocomplete="off" maxlength="40" aria-label="${ui("飞书列名","Feishu column")}" placeholder="${ui("飞书列名","Feishu column")}">
        <input name="base-alias" autocomplete="off" maxlength="40" aria-label="${ui("业务字段","Alias")}" placeholder="${ui("业务字段（可选）","Alias (optional)")}">
        <select name="base-kind" aria-label="${ui("列类型","Column type")}">
          <option value="string">${ui("文本","Text")}</option><option value="number">${ui("数字","Number")}</option><option value="boolean">${ui("复选框","Checkbox")}</option>
        </select>
        <label><input type="checkbox" name="base-read" ${read?"checked":""}>${ui("查询","Read")}</label>
        <label><input type="checkbox" name="base-write" ${write&&!read?"checked":""}>${ui("写入","Write")}</label>
        <button type="button" class="ib" aria-label="${ui("删除字段","Remove column")}">${I("x")}</button>`;
      row.querySelector("button").onclick=()=>{row.remove();refreshTable(boxes);};
      $("base-fields").append(row);
      update();
      if(rows().length>1)row.querySelector("input").focus();
    };
    $("base-fields").onchange=update;
    $("base-add").onclick=add;
    // Do not replace the input when a partially typed URL first matches /base/… .
    $("base-app").oninput=e=>{
      if(e.inputType==="insertFromPaste") parseTableLink();
    };
    $("base-app").onblur=parseTableLink;
    root.oninput=()=>root.querySelector("[aria-invalid]")?.removeAttribute("aria-invalid");
    if(!rows().length)add();else update();
  }
  function parseTableLink() {
    const input=$("base-app"),raw=input.value.trim();
    if(!raw.startsWith("https://"))return;
    let link;
    try { link=new URL(raw); } catch { return; }
    const match=link.pathname.match(/^\/base\/([A-Za-z0-9]{1,100})\/?$/);
    if(!match||link.username||link.password||link.port||
        !(link.hostname==="feishu.cn"||link.hostname.endsWith(".feishu.cn")))return;
    input.value=match[1];
    const table=link.searchParams.get("table")||"";
    $("base-id").value=/^tbl[A-Za-z0-9]{1,97}$/.test(table)?table:"";
  }
  function invalid(input,message) {
    $("base-setup").querySelector("[aria-invalid]")?.removeAttribute("aria-invalid");
    input.setAttribute("aria-invalid","true");
    input.focus();
    throw Error(message);
  }
  function readTable(actions) {
    if(!actions.some(isTable))return;
    parseTableLink();
    const app_token=$("base-app").value.trim(),table_id=$("base-id").value.trim(),name=$("base-name").value.trim();
    if(!/^[a-zA-Z0-9]{1,100}$/.test(app_token))
      invalid($("base-app"),ui("请填写飞书独立多维表格链接或表格标识。知识库链接请换成原始表格标识。","Enter a standalone Feishu Base link or its app token. Wiki links need the underlying app token."));
    if(!/^tbl[a-zA-Z0-9]{1,97}$/.test(table_id))
      invalid($("base-id"),ui("请补充 tbl 开头的数据表编号，或重新粘贴包含 table 参数的链接。","Enter the tbl… ID or paste a link with a table parameter."));
    if(!name)invalid($("base-name"),ui("请给数据表填写显示名称。","Give the table a display name."));
    const aliases=new Set(),columns=new Set();
    const fields=all("#base-fields .base-row").map((row,i)=>{
      const field=k=>row.querySelector("[name=base-"+k+"]");
      const column=field("column").value.trim(),alias=field("alias").value.trim()||column;
      const read=actions.includes("bitable_get")&&field("read").checked;
      const write=actions.includes("bitable_create")&&field("write").checked;
      if(!column||(!read&&!write))invalid(!column?field("column"):field("read").disabled?field("write"):field("read"),ui(`请填写第 ${i+1} 行列名并选择查询或写入。`,`Set a name and scope for row ${i+1}.`));
      if(!/^[\p{L}\p{N}_]+$/u.test(alias)||/^(?:id|record_id|body|path|query|fields)$/i.test(alias))
        invalid(field("alias"),ui(`请为第 ${i+1} 行设置业务字段，如「客户名称」。`,`Set a simple alias for row ${i+1}.`));
      if(columns.has(column))invalid(field("column"),ui(`第 ${i+1} 行的飞书列名重复。`,`Duplicate column on row ${i+1}.`));
      if(aliases.has(alias.toLowerCase()))invalid(field("alias"),ui(`第 ${i+1} 行的业务字段重复。`,`Duplicate alias on row ${i+1}.`));
      columns.add(column);
      aliases.add(alias.toLowerCase());
      return {column,alias,kind:field("kind").value,read,write};
    });
    if(actions.includes("bitable_get")&&!fields.some(f=>f.read)||actions.includes("bitable_create")&&!fields.some(f=>f.write))
      throw Error(ui("每项操作至少需勾选一列。","Select at least one column for each action."));
    if(tools.some(t=>actions.includes(t.preset)&&t.bitable?.app_token===app_token&&t.bitable.table_id===table_id))
      throw Error(ui("此表已有选中的操作。请使用已接入的操作，或仅勾选新的操作。","This operation is already connected on this table. Select only new actions."));
    return {app_token,table_id,name,fields};
  }
  function existing(op, available) {
    if (!supports(op.system)) return "";
    return tools.filter(t => t.preset === op.id).map(t=>bound(t,available)).join("");
  }
  function bound(tool, available) {
    const read = tool.method === "GET";
    const verified = checked(tool);
    const usable = available(tool);
    const actions = [btn(usable ? ui("管理授权","Manage") : ui("连接授权","Authorize"),
      "", "hubConnect:"+tool.id, "blue")];
    if (usable && read) actions.push(btn(verified ? ui("重新验证","Recheck") : ui("验证查询","Verify"),
      "activity","hubProbe:"+tool.id,"border"));
    if (usable && (!read || verified)) actions.push(btn(ui("加入已选","Select"),"plus","nativePick:"+tool.id,"border"));
    if (usable && read && verified) actions.push(design(tool));
    const summary = !usable ? ui("待授权","Needs access") : !read ? ui("需审批，未试写","Approval required, no test write") :
      verified ? ui("查询已验证","Lookup verified")+" · "+date(tool.last_probe.checked_at) :
      tool.last_probe ? ui("验证未通过","Check failed") : ui("待验证","Verify access");
    return `<div class="native-bound"><small>${tool.bitable?esc(tool.bitable.name)+" · "+esc(tool.bitable.table_id)+" · ":""}${esc(summary)}</small><div class="hub-actions">${actions.join("")}</div></div>`;
  }
  function design(t) {
    return btn(ui("用此查询搭建","Build with lookup"),"spark","nativeDesign:"+t.id,"primary");
  }
  function hint(t) {
    if (t.preset === "bitable_get") return ui("请输入该表内一条获准访问的记录编号（rec 开头）。请确保选定列均有值并符合指定类型。","Enter a rec… ID for this table. Each selected column needs a value of the expected type.");
    if (t.preset === "wecom_member") return ui("使用实际成员账号和主部门。主部门不符或不可见时不会返回成员状态。","Use the account and its main department. A mismatch or hidden department returns no status.");
    if (t.preset === "feishu_department") return ui("选择组织通讯录中对该应用可见的部门。","Choose a department the app can access.");
    return "";
  }
  return {cards, guide, existing, design, hint, checked, supports,tableSetup,refreshTable,readTable,mappingSummary,isTable};
})();
