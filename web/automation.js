"use strict";

// Only administrators can use the management API. Secret material from a new
// hook is confined to its one-time dialog and never becomes part of this state.
const autoText = (zh, en) => (window.fmLang === "en" ? en : zh);
const autoStatus = (status) =>
  autoText(
    reviewLabels[status] || "处理中",
    {
      waiting: "Waiting for approval",
      processing: "Processing",
      rejected: "Rejected",
      succeeded: "Succeeded",
      failed: "Failed",
    }[status] || "Processing",
  );
let automationData;
const botNames = {
  feishu: autoText("飞书", "Feishu"),
  dingtalk: autoText("钉钉", "DingTalk"),
  wecom: autoText("企业微信", "WeCom"),
};
async function loadAutomations() {
  const [data, workspace] = await Promise.all([
    api("/automations"),
    api("/state"),
  ]);
  automationData = {
    ...data,
    flows: workspace.flows.filter((f) => f.published_revision),
  };
}
function automationPage() {
  const { automations, events, flows } = automationData;
  const schedule = (a) =>
    a.kind === "webhook"
      ? "Webhook"
      : a.kind === "daily"
        ? autoText("每天 ", "Daily at ") +
          String(Math.floor(a.minutes / 60)).padStart(2, "0") +
          ":" +
          String(a.minutes % 60).padStart(2, "0") +
          " (UTC+8)"
        : autoText("每 ", "Every ") + a.minutes + autoText(" 分钟", " min");
  const row = (a) => {
    const f = flows.find((f) => f.id === a.workflow);
    const active = a.enabled && a.current;
    const button = (label, cmd, cls = "") =>
      btn(label, "", cmd + ":" + a.id, cls);
    return (
      '<div class="auto-line"><div class="grow"><div class="flex"><b translate="no">' +
      esc(a.name) +
      "</b>" +
      tag(
        !a.current
          ? autoText("发布已失效", "Release expired")
          : active
            ? autoText("已启用", "Enabled")
            : autoText("已暂停", "Paused"),
        active,
      ) +
      "</div><p>" +
      esc(schedule(a)) +
      " · " +
      (a.current
        ? esc(f?.published_name || autoText("工作流", "Workflow"))
        : autoText("工作流", "Workflow")) +
      " #" +
      a.workflow +
      " · v" +
      a.version +
      (a.bot
        ? " · " +
          botNames[a.bot] +
          (a.failures_only
            ? autoText("仅异常通知", " \u00b7 Alerts")
            : a.include_result
              ? autoText("含结果通知", " \u00b7 With result")
              : autoText("状态通知", " \u00b7 Status"))
        : "") +
      "</p>" +
      (!a.current
        ? autoText(
            '<small class="error">已撤回或重新发布，请为新版本创建触发器。</small>',
            '<small class="error">The publication changed. Create a trigger for the new release.</small>',
          )
        : a.kind !== "webhook"
          ? autoText(
              "<details><summary>查看定时输入</summary><pre>",
              "<details><summary>Scheduled input</summary><pre>",
            ) +
            esc(a.question) +
            "</pre></details>" +
            (active
              ? autoText("<small>下次计划　", "<small>Next run  ") +
                date(a.next_at) +
                "</small>"
              : "")
          : "") +
      '</div><div class="auto-controls">' +
      (a.current && a.kind === "webhook"
        ? button(autoText("接入说明", "Instructions"), "hookInfo", "border") +
          button(autoText("重置密钥", "Rotate key"), "resetHook")
        : "") +
      (a.current
        ? button(
            active ? autoText("暂停", "Pause") : autoText("启用", "Enable"),
            "toggleAuto",
            "blue",
          )
        : "") +
      button(autoText("删除", "Delete"), "dropAuto", "error") +
      "</div></div>"
    );
  };
  const delivery = {
    off: autoText("未设置", "Off"),
    pending: autoText("等待结果", "Waiting"),
    sending: autoText("发送中", "Sending"),
    sent: autoText("接口已接收", "Accepted"),
    skipped: autoText("已跳过", "Skipped"),
    failed: autoText("未确认", "Unconfirmed"),
  };
  const recent = events.length
    ? table(
        [
          autoText("触发时间", "Triggered at"),
          autoText("触发器", "Trigger"),
          autoText("运行状态", "Status"),
          autoText("群通知", "Notification"),
          autoText("运行", "Run"),
        ],
        events.map((e) => [
          date(e.created),
          esc(
            automations.find((a) => a.id === e.trigger_id)?.name ||
              "#" + e.trigger_id,
          ),
          tag(
            e.status === "removed"
              ? autoText("记录已删除", "Removed")
              : autoStatus(e.status),
            e.status === "succeeded",
          ) +
            (e.error
              ? '<small class="error">' + esc(e.error) + "</small>"
              : ""),
          delivery[e.delivery] +
            (e.delivery_error
              ? '<small class="error">' + esc(e.delivery_error) + "</small>"
              : ""),
          e.run_id && e.status !== "removed"
            ? btn(
                "#" + e.run_id,
                "chevron-right",
                "autoRun:" + e.run_id,
                "blue",
              )
            : "—",
        ]),
      )
    : autoText(
        '<p class="empty">暂无触发记录。</p>',
        '<p class="empty">No events yet.</p>',
      );
  return page(
    autoText("触发器", "Triggers"),
    autoText(
      "自动运行指定的已发布版本。工作流重新发布后，旧触发器自动失效。",
      "Run a specific publication automatically. Publishing again invalidates its existing triggers.",
    ),
    '<div class="automation">' +
      (automations.map(row).join("") ||
        '<p class="empty">' +
          (flows.length
            ? autoText(
                "创建 Webhook 接收事件，或按计划发送固定输入。",
                "Create a webhook or run a fixed input on a schedule.",
              )
            : autoText(
                "请先在工作流中发布要自动执行的版本。",
                "Publish a workflow before setting up a trigger.",
              )) +
          "</p>") +
      '<details class="auto-help"><summary>' +
      I("chevron-right", "chev") +
      autoText(" 群机器人配置</summary>", " Group bot settings</summary>") +
      autoText(
        "<p>在服务启动前设置对应环境变量，重启后生效。请勿把密钥填在任务名称或输入中。</p>",
        "<p>Set these environment variables before starting Studio. Restart after changes. Keep secrets out of names and inputs.</p>",
      ) +
      automationData.bots
        .map(
          (b) =>
            "<p>" +
            esc(botNames[b.name]) +
            "　<code>FORGEMIND_" +
            b.name.toUpperCase() +
            "_WEBHOOK</code>　" +
            tag(
              b.available
                ? autoText("已配置", "Configured")
                : autoText("未配置或地址无效", "Missing or invalid URL"),
              b.available,
            ) +
            "</p>",
        )
        .join("") +
      autoText(
        "<p>可选加签使用 FORGEMIND_FEISHU_SECRET 或 FORGEMIND_DINGTALK_SECRET。消息包含关键词 ForgeMind。</p></details>",
        "<p>For optional signing, set FORGEMIND_FEISHU_SECRET or FORGEMIND_DINGTALK_SECRET. Messages contain the keyword ForgeMind.</p></details>",
      ) +
      autoText(
        '<div class="spread"><h3>最近触发记录</h3>',
        '<div class="spread"><h3>Recent events</h3>',
      ) +
      btn(autoText("刷新记录", "Refresh history"), "refresh-cw", "reloadAuto") +
      "</div>" +
      recent +
      "</div>",
    btn(autoText("新建触发器", "New trigger"), "plus", "newAuto", "primary"),
  );
}

function newAutomation() {
  const { flows, bots } = automationData;
  if (!flows.length)
    throw Error(
      autoText(
        "请先发布工作流，再创建触发器。",
        "Publish a workflow before creating a trigger.",
      ),
    );
  showDialog(
    autoText("新建触发器", "New trigger"),
    field(
      autoText("名称", "Name"),
      autoText(
        '<input id="autoName" maxlength="64" placeholder="例如，库存查询">',
        '<input id="autoName" maxlength="64" placeholder="Inventory lookup">',
      ),
    ) +
      field(
        autoText("已发布的工作流", "Published workflow"),
        select(
          "autoFlow",
          flows.map((f) => [
            f.id,
            f.published_name + " · v" + f.published + " · #" + f.id,
          ]),
          entry.id,
        ),
        autoText(
          "将执行真实的查询与模型请求。写入操作仍需人工审批。",
          "Queries and model calls are live. Writes still require approval.",
        ),
      ) +
      field(
        autoText("触发方式", "Trigger type"),
        select(
          "autoKind",
          [
            ["webhook", autoText("Webhook 事件", "Webhook")],
            ["interval", autoText("固定间隔", "Interval")],
            ["daily", autoText("每天定时", "Daily")],
          ],
          "webhook",
        ),
      ) +
      autoText(
        '<p id="autoHookHint" class="story">创建后仅展示一次密钥。调用方通过 POST 提交问题和唯一事件编号。</p>',
        '<p id="autoHookHint" class="story">The key appears once. POST a question and a unique event ID.</p>',
      ) +
      '<div id="autoSchedule" hidden><div id="autoInterval">' +
      field(
        autoText("间隔（分钟）", "Interval in minutes"),
        '<input id="autoMinutes" type="number" min="1" max="10080" value="60">',
        autoText(
          "首次执行在一个间隔之后。",
          "The first run starts after one interval.",
        ),
      ) +
      "</div>" +
      '<div id="autoDaily" hidden>' +
      field(
        autoText("每天执行时间（UTC+8）", "Time of day (UTC+8)"),
        '<input id="autoTime" type="time" value="09:00">',
      ) +
      "</div>" +
      field(
        autoText("固定输入", "Scheduled input"),
        '<textarea id="autoQuestion" rows="3" maxlength="4000"></textarea>',
        autoText(
          "停机期间错过的计划合并为最近一次，等待审批时不叠加。",
          "Only the latest missed run is executed on restart. A pending approval blocks further runs.",
        ),
      ) +
      "</div>" +
      field(
        autoText("完成通知", "Completion notification"),
        select(
          "autoBot",
          [
            ["", autoText("不发送", "None")],
            ...bots
              .filter((b) => b.available)
              .map((b) => [b.name, botNames[b.name]]),
          ],
          "",
        ),
        bots.some((b) => b.available)
          ? autoText(
              "选择后，完成、失败或拒绝时会向群内发送通知。",
              "Send a message on success, failure or rejection.",
            )
          : autoText(
              "需要通知时，请先按「群机器人配置」设置环境变量。",
              "Configure a webhook under Group bot settings first.",
            ),
      ) +
      '<div id="autoNotify" hidden>' +
      field(
        autoText("发送内容", "Message content"),
        select(
          "autoPolicy",
          [
            [
              "status",
              autoText("名称、运行编号和状态", "Name, run ID and status"),
            ],
            [
              "failure",
              autoText("只通知失败和拒绝", "Failures and rejections only"),
            ],
            [
              "result",
              autoText("成功时附上结果文本", "Include result on success"),
            ],
          ],
          "status",
        ),
        autoText(
          "选择附上结果会发出业务数据。请确认群成员有权查看，消息最长 2000 字节。",
          "Sending the result shares business data. Verify group access first. Messages are limited to 2,000 bytes.",
        ),
      ) +
      "</div>",
    btn(autoText("取消", "Cancel"), "", "close", "border") +
      btn(
        autoText("创建并启用", "Create and enable"),
        "check",
        "saveAuto",
        "primary",
      ),
  );
}
function hookDialog(id, secret) {
  const path = location.origin + "/hooks/" + id;
  const command =
    "curl -X POST '" +
    path +
    "' \\\n  -H 'Content-Type: application/json' \\\n  -H \"Authorization: Bearer $HOOK_SECRET\" \\\n  -H 'Idempotency-Key: order-001' \\\n  -d '{\"question\":\"FM1024\"}'";
  showDialog(
    secret
      ? autoText("保存 Webhook 密钥", "Save webhook key")
      : autoText("接入 Webhook", "Webhook instructions"),
    (secret
      ? field(
          autoText("此密钥仅显示一次", "This key appears only once"),
          '<input id="hookSecret" autocomplete="off" readonly value="' +
            esc(secret) +
            '">',
          autoText(
            "请存入调用端的密钥管理器。重置后原密钥立即失效。",
            "Store the key in the calling system. Rotation revokes the previous key immediately.",
          ),
        )
      : "") +
      field(
        autoText("POST 地址", "POST URL"),
        '<input readonly value="' + esc(path) + '">',
      ) +
      autoText(
        "<p>在调用端设置 HOOK_SECRET，再按示例发送。每个新事件使用不同的 Idempotency-Key。同一编号和相同输入再次提交时返回已有状态，审批通过后也可用它查询结果。</p><pre>",
        "<p>Set HOOK_SECRET on the client. Use a new Idempotency-Key for each event. Repeat the same key and input to retrieve its current status and result after approval.</p><pre>",
      ) +
      esc(command) +
      "</pre>",
    (secret
      ? btn(autoText("复制密钥", "Copy key"), "copy", "copyHook", "border")
      : "") + btn(autoText("完成", "Done"), "", "close", "primary"),
  );
}
async function saveAutomation() {
  const flow = automationData.flows.find((f) => f.id === +$("autoFlow").value);
  const kind = $("autoKind").value;
  const bot = $("autoBot").value;
  const policy = bot ? $("autoPolicy").value : "status";
  const minutes =
    kind === "interval"
      ? Number($("autoMinutes").value)
      : kind === "daily"
        ? $("autoTime").valueAsNumber / 60000
        : 0;
  const name = $("autoName").value.trim();
  const question = kind === "webhook" ? "" : $("autoQuestion").value.trim();
  if (!name || (kind !== "webhook" && !question))
    throw Error(
      autoText("请填写名称和定时输入。", "Enter a name and scheduled input."),
    );
  if (
    !Number.isInteger(minutes) ||
    (kind === "interval" && (minutes < 1 || minutes > 10080))
  )
    throw Error(
      autoText(
        "请检查执行时间或间隔。",
        "Check the scheduled time or interval.",
      ),
    );
  const saved = await api("/automations", "POST", {
    name,
    kind,
    workflow: flow.id,
    release: flow.published_revision,
    question,
    minutes,
    bot,
    include_result: policy === "result",
    failures_only: policy === "failure",
  });
  if (saved.secret) hookDialog(saved.id, saved.secret);
  else $("dialog").close();
  await navigate(8);
}
async function automationAction(a) {
  const [key, value] = a.split(":");
  const id = +value;
  switch (key) {
    case "newAuto":
      newAutomation();
      break;
    case "saveAuto":
      await saveAutomation();
      break;
    case "hookInfo":
      hookDialog(id);
      break;
    case "copyHook":
      await copy($("hookSecret").value);
      break;
    case "resetHook":
      if (
        confirm(
          autoText(
            "重置后旧密钥立即失效，确认继续？",
            "Rotate the key now? The old key will stop working immediately.",
          ),
        )
      ) {
        const result = await api("/automations/" + id + "/rotate", "POST", {});
        hookDialog(id, result.secret);
      }
      break;
    case "toggleAuto": {
      const current = automationData.automations.find((t) => t.id === id);
      await api("/automations/" + id, "PUT", { enabled: !current.enabled });
      await navigate(8);
      break;
    }
    case "dropAuto":
      if (
        confirm(
          autoText(
            "删除触发器及其去重和通知记录？已经开始的运行会继续，运行历史和待审批申请仍保留。",
            "Delete the trigger, its deduplication keys and notification history? Active runs, approvals and previous run records will remain.",
          ),
        )
      ) {
        await api("/automations/" + id, "DELETE");
        await navigate(8);
      }
      break;
    case "reloadAuto":
      await navigate(8);
      break;
    case "autoRun": {
      const r = await api("/runs/" + id);
      showDialog(
        autoText("运行 #", "Run #") + id,
        "<b>" +
          esc(r.flow.name) +
          " · v" +
          r.version +
          "</b>　" +
          tag(autoStatus(r.status), r.status === "succeeded") +
          "<pre>" +
          esc(r.question) +
          "</pre>" +
          (r.error
            ? '<p class="error">' + esc(r.error) + "</p>"
            : r.answer
              ? "<pre>" + esc(r.answer) + "</pre>"
              : ""),
        btn(autoText("关闭", "Close"), "", "close", "border") +
          (r.approval
            ? btn(
                r.status === "waiting"
                  ? autoText("审核请求", "Review request")
                  : autoText("审批详情", "Approval details"),
                "circle-check",
                "review:" + id,
                "primary",
              )
            : ""),
      );
      break;
    }
    default:
      return false;
  }
  return true;
}
document.addEventListener("input", (e) => {
  if (e.target.id === "autoKind") {
    const kind = e.target.value;
    $("autoHookHint").hidden = kind !== "webhook";
    $("autoSchedule").hidden = kind === "webhook";
    $("autoInterval").hidden = kind !== "interval";
    $("autoDaily").hidden = kind !== "daily";
  }
  if (e.target.id === "autoBot") $("autoNotify").hidden = !e.target.value;
});
