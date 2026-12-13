# 用 Webhook 和定时任务运行已发布的工作流

本例把发票请求交给「工单分流」，可以在本机完成，无需模型、群机器人或业务接口。团队模式下请用管理员身份创建触发器。

## 接收第一个事件

1. 在项目根目录运行 `pnpm dev` 或 `cargo run --locked -- start`。已经启动 Studio 时直接打开[工作流模板](http://127.0.0.1:18788/#templates)。
2. 选择「工单分流 → 创建草稿」，点击「发布 → 确认发布」。
3. 进入[自动化](http://127.0.0.1:18788/#automations)，选择「新建触发器」。名称填「发票分流」，工作流选刚才发布的版本，触发方式选「Webhook 事件」，完成通知保持「不发送」。点击「创建并启用」。
4. 保存弹窗里的 POST 地址，把仅显示一次的密钥存入调用端的密钥管理器。**每个触发器有自己的密钥，持有者可以运行该版本并读取其结果。** 请勿使用管理员令牌代替。
5. 在另一个 Bash 终端运行下面的命令。按提示输入密钥，把地址中的 `1` 换成弹窗中显示的触发器编号。

```bash
read -r -s -p 'Webhook key ' HOOK_SECRET
printf '\n'
send_invoice_event() {
  printf 'Authorization: Bearer %s\n' "$HOOK_SECRET" |
    curl -sS -X POST 'http://127.0.0.1:18788/hooks/1' \
      -H @- -H 'Content-Type: application/json' \
      -H 'Idempotency-Key: invoice-001' \
      -d '{"question":"开具发票"}'
  printf '\n'
}
send_invoice_event
send_invoice_event
unset HOOK_SECRET
```

第一次应返回 `status: "succeeded"`，`answer` 包含「财务组」。第二次的 `duplicate` 为 `true`，事件编号 `event_id` 和运行编号 `id` 都与第一次一致。在「自动化 → 刷新记录」中可看到一条记录，点运行编号查看执行详情。

### 调用端重试和审批

- 请求体只接受 JSON 字段 `question`，去掉首尾空白后为 1 至 4000 字，整个请求体上限 32 KiB。`Idempotency-Key` 用 1 至 128 个不含空格的可见 ASCII 字符，例如工单系统的事件编号。
- 每个新事件使用新编号。请求超时、连接中断或收到 HTTP 429 后，稍后用**原编号和原输入**重试。去重按触发器隔离，在服务重启和重置密钥后仍有效。
- 收到 HTTP 200 后检查 `status`。运行未保存时 `id` 可以为空。`processing` 表示处理中，`waiting` 表示等待人工审批。管理员或审核员在「人工审批」核对请求并决定是否继续。用同一请求再次查询即可取得最新结果。
- `succeeded` 返回 `answer`，结构化输出还可返回 `structured_output`。`failed` 或 `rejected` 请检查详情，`removed` 表示运行记录已删除。服务中断时外部操作可能已执行，先核对业务系统，避免换编号重复写入。
- HTTP 401 请检查密钥和触发器编号。409 请检查是否暂停、是否重新发布过，或同一编号是否提交了不同输入。使用「接入说明」可找回地址。密钥丢失时选择「重置密钥」，原密钥立即失效。
- 触发器绑定**创建时的那一次发布**。修改草稿不影响触发器，撤回或重新发布会使其失效，即使版本号相同也需新建触发器。删除触发器会清除对应的去重和通知记录，已开始的运行会继续，历史和待审批申请仍保留。

## 设置固定间隔或每天运行

在「新建触发器」选择同一工作流，固定输入填「开具发票」。用「固定间隔」设为 1 分钟，一分钟后点击「刷新记录」检查结果，验证后可以暂停。生产环境可以选 1 至 10080 分钟，或选「每天定时」并设置一个 UTC+8 时间，例如 09:00。

首次运行在一个间隔后或下一个指定时刻。暂停再启用会从启用时间重新计算。浏览器可以关闭，Studio 服务需要运行。重启时错过的多个时刻合并为最近一次。同一定时任务尚在运行或等待审批时，不会叠加新的运行。已开始但中断的事件不会自动重放。

定时输入和运行记录保存在工作区。请勿在输入、触发器名称中放密钥。模型调用和业务查询会访问已配置的服务，写入操作仍需审批。

## 发送群通知

审批节点与触发器可以分别选择下表中的机器人。在画布的审批节点配置渠道，或用[对话修改](editing.md)输入「审批通过后通知飞书」。审批通过时发送运行编号与审批状态，不含执行结果。拒绝时跳过。可在人工审批记录查看发送状态。触发器的「完成通知」等到运行结束再发送。两项同时开启时，同一次运行可能产生两条不同的消息。

按平台的官方文档创建群机器人，通过部署环境注入下表中的变量，再重启 Studio。每个平台对应一个群地址。机器人地址本身含有密钥，请勿写入仓库、工作流、截图或日志。

| 平台 | Webhook 地址环境变量 | 地址格式 | 机器人启用加签时 |
| --- | --- | --- | --- |
| [飞书自定义机器人](https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot?lang=zh-CN) | `FORGEMIND_FEISHU_WEBHOOK` | `https://open.feishu.cn/open-apis/bot/v2/hook/<key>` | `FORGEMIND_FEISHU_SECRET` |
| [钉钉自定义机器人](https://open.dingtalk.com/document/orgapp/custom-bot-to-send-group-chat-messages) | `FORGEMIND_DINGTALK_WEBHOOK` | `https://oapi.dingtalk.com/robot/send?access_token=<key>` | [加签密钥](https://open.dingtalk.com/document/orgapp/customize-robot-security-settings)放在 `FORGEMIND_DINGTALK_SECRET` |
| [企业微信群机器人](https://developer.work.weixin.qq.com/document/path/91770) | `FORGEMIND_WECOM_WEBHOOK` | `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=<key>` | 无需额外变量 |

1. 在「自动化 → 群机器人配置」检查地址是否已配置。这里只做地址检查，不会发送测试消息。启用关键词限制时可使用 `ForgeMind`，启用签名时请校准服务器时间。
2. 新建触发器，在「完成通知」选择目标平台。默认消息包括触发器名称、运行编号或事件编号和状态。可以选「只通知失败和拒绝」。只有在群成员有权查看业务数据时才选「成功时附上结果文本」。
3. 用无敏感信息的输入测试。审批中的运行会等到审批拒绝或执行结束后再通知。只有该触发器产生的运行才会通知。消息按 UTF-8 限制在 2000 字节，超长截断。
4. 在「刷新记录」查看群通知状态。「接口已接收」表示平台接口返回成功。「未确认」时先核对群内消息，再检查签名、关键词、限流和网络。发送超时为 10 秒，禁用代理和重定向，通知不会自动重试，发送失败不改变工作流结果。

## 部署和管理 API

本机默认只监听 `127.0.0.1`。项目的 `compose.yaml` 已传入上述五个变量，配置后用 `docker compose up -d studio` 更新容器。默认映射至宿主机回环地址，工作区持久化在 `/data` 数据卷。需要其他系统从外部触发时，使用受控 HTTPS 反向代理，仅按需开放触发路径。设置 `FORGEMIND_ORIGIN` 为完整 HTTPS 来源，不带路径，并开启团队模式。代理需保留原始 Host、Authorization 和 Idempotency-Key。请避免记录密钥和业务输入。

`/hooks/{id}` 使用触发器的 Bearer 密钥。管理端 `/api/automations` 使用 `X-ForgeMind: 1`，团队模式还需管理员会话或管理员 Bearer 令牌。发送 JSON 时设置 `Content-Type: application/json`。

| 请求 | 用途 |
| --- | --- |
| `GET /api/automations` | 返回 `automations`、最近 100 条 `events` 和可用渠道 `bots` |
| `POST /api/automations` | 创建并启用，返回 `id`，Webhook 额外返回一次性展示的 `secret` |
| `PUT /api/automations/{id}` | 提交 `{"enabled":false}` 暂停，或提交 `{"enabled":true}` 启用 |
| `POST /api/automations/{id}/rotate` | 重置 Webhook 密钥并返回新密钥 |
| `DELETE /api/automations/{id}` | 删除触发器和对应事件 |

创建示例如下。把 `workflow` 和 `release` 换成 `GET /api/state` 的 `flows` 中同一条记录的 `id` 和 `published_revision`。

```json
{
  "name": "发票分流",
  "workflow": 1,
  "release": "替换为 published_revision",
  "kind": "webhook"
}
```

`kind` 还可选 `interval` 或 `daily`，两者均需 `question` 和整数 `minutes`。前者填间隔分钟，后者填 UTC+8 零点起的分钟数，09:00 对应 540。选填 `bot` 可用 `feishu`、`dingtalk`、`wecom`，省略则不通知。设置 `failures_only` 或 `include_result` 为 `true` 可调整通知内容。

## 离线验证

```bash
cargo test --locked automation::
cargo build --locked
python3 -B tests/automation.py
node tests/automation.cjs
```

最后一项需安装 Playwright 和 Chrome。两项集成测试都使用临时工作区和本机模拟机器人，无需配置真实密钥。仅测试进程设置 `FORGEMIND_ALLOW_LOCAL_BOTS=1` 来允许本机回环模拟地址。
