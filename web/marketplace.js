"use strict";

// The server catalog owns methods, endpoints and operation IDs. The market
// only describes the use case and offers next steps for existing bindings.
const nativeMarketplace = (() => {
  const vendors = {
    feishu: () => ({
      example: ui("核对入职部门，按审批结果创建带教任务", "Check the team and assign a reviewed onboarding task"),
      setup: ui("准备企业自建应用的 App ID 和 App Secret。按所选操作开通部门、审批或任务权限。", "Use a custom app's App ID and App Secret. Grant only the required contact, approval or task permissions."),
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
  function existing(op, available) {
    if (!supports(op.system)) return "";
    const tool = tools.find(t => t.preset === op.id);
    if (!tool) return "";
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
    return `<div class="native-bound"><small>${esc(summary)}</small><div class="hub-actions">${actions.join("")}</div></div>`;
  }
  function design(t) {
    return btn(ui("用此查询搭建","Build with lookup"),"spark","nativeDesign:"+t.id,"primary");
  }
  function hint(t) {
    if (t.preset === "wecom_member") return ui("使用实际成员账号和主部门。主部门不符或不可见时不会返回成员状态。","Use the account and its main department. A mismatch or hidden department returns no status.");
    if (t.preset === "feishu_department") return ui("选择组织通讯录中对该应用可见的部门。","Choose a department the app can access.");
    return "";
  }
  return {cards, guide, existing, design, hint, checked, supports};
})();
