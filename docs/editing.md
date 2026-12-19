# 对话修改已保存的工作流

[返回首页](../README.md) · [打开本机工作台](http://127.0.0.1:18788/#edit) · [English walkthrough](../README.en.md#edit-a-workflow-in-two-turns) · [API](#api)

## 修改节点与连线

打开一份已保存的工作流，选择「AI 修改」。在「节点与连线」中点选节点，从下拉菜单选择操作即可填入一句要求。点击「预览修改」后，查看「待确认的修改」「修改后」「原流程」。多轮操作共享同一份预览，点「撤销上轮」退回上一步。关闭对话会放弃修改。

第一次体验可以在[生成器](http://127.0.0.1:18788/#designer)点「试用对话修改」。管理员首次点击会注册三个本地练习工具。系统用本地规则预览一份单步订单查询。点「保存草稿并开始对话」后，编辑器沿用预览时的生成方式，可随时切换为 AI。按[订单示例](../README.md#从查订单到低库存审批)逐步操作。

| 目的 | 单轮示例 |
| --- | --- |
| 从已注册接口添加查询 | 在 n1 后添加工具“练习 · 库存查询” |
| 继续修改刚加的节点 | 在刚才的节点后添加条件，库存低于 10 时进入人工审批，否则直接输出 |
| 插入检索、生成或审批 | 在 n2 前增加人工审批 |
| 增加文本处理 | 在 n2 后添加模板“订单 {{question}}，商品 {{vars.sku}}” |
| 调整文本判断 | 将 check 的条件改成包含“退货” |
| 调换分支 | 交换 n10 的是和否分支 |
| 修改一个出口 | 将 n10 的否分支连接到 output |
| 同时调整多条连线 | 将 check 的是分支连接到 service；将 check 的否分支连接到 finance |
| 删除普通节点并衔接前后节点 | 删除节点 n3 |
| 删除条件并保留一个出口 | 删除节点 n10，保留是分支 |

示例各自独立。实际操作时按当前预览中的编号或唯一节点名称定位。每轮处理一个结构要求，多条连线可用分号分隔，最多 8 条，一起校验。删除条件前需指明保留哪条分支，另一端仍有节点时请先重连，避免遗留不可达的节点。直接修改分支后请复核所有会进入审批或写入的路径。

### 自动映射与限制

- 新增工具时，根据声明的上游输出和下游必填参数选择唯一来源，复用可用变量或插入映射、文本模板及 JSON 节点。可以通过 `{{vars.sku}}` 引用变量。识别到订单响应的 `found` 标志时，练习流程会先检查订单存在，再查库存。数据缺失或实际类型与声明不一致仍可能导致运行失败。
- 重连后检查每条可达路径。只在某一分支定义的变量不能直接用于合流后的模板。来源重复、缺少声明、同名参数冲突等情况需先在画布明确配置。只有输入来源发生变化且能确定映射时才修复已有工具参数。
- 新增写入工具会插入或复用其前置审批。每张图最多 32 个节点、一个审批和一个写入工具。循环、孤立节点、直接连到写入的旁路及断开的变量引用都不能通过预览。练习接口与真实接口需分开。
- 首次结构调整会将普通固定步骤转换为可编辑的节点图。包含动态检索决策 `plan` 的固定流程仅支持设置修改。新增节点支持已注册工具、文本模板、检索、生成、条件与审批。复杂自定义 JSON、Agent 配置等仍可使用画布。

## 用同一笔订单对比结果

1. 第一次体验时，管理员可打开[生成器](http://127.0.0.1:18788/#designer)，点「试用订单流程 → 生成预览 → 保存草稿并打开画布」。也可以选用已有的库存流程。请先保存画布或 YAML 中尚未提交的修改。
2. 在练习草稿试运行 `FM4096`。这笔订单的库存是 8，原条件为库存小于 5，直接返回结果。
3. 点「AI 修改」，输入「把库存阈值改成 10」并按回车，再输入「审批通过后通知飞书」。每轮预览更新同一份差异。Shift + Enter 换行。「撤销上轮」或输入「撤销」可退回上一份预览。
4. 在差异下方试填库存 8，观察新旧分支。再填 10，两个版本都会直接返回。这里仅比较跳转路径，不会查询订单、创建工单或通知群聊。
5. 点「确认并保存」。工作流编号不变，草稿版本加一。再次试运行 `FM4096`，会收到人工审批请求。若要对外生效，仍需管理员单独发布。

**使用真实群机器人前请确认接收范围。** 练习工单只写入模拟数据。若配置了通知，批准练习请求也会发送真实群消息。只想查看分支效果时可停在预览，或在试运行中拒绝申请。

## 能修改哪些内容

| 已有设置 | 示例 | 限制 |
| --- | --- | --- |
| 数值分支 | 把库存阈值改成 10，再单独发送「再改成 12」 | 小于或大于，等于走另一条分支。多个条件匹配时需写明节点编号 |
| 比较方向 | 库存高于 20 时才审批 | 改变条件，保留两条连线的目的地 |
| 审批通知 | 审批通过后通知飞书、改成钉钉、关闭通知 | 已有审批节点，单选飞书、钉钉、企业微信或关闭 |
| 审批说明 | 把审批说明改成“请确认订单” | 使用完整的新说明 |
| 工作流名称 | 把工作流改名为“库存预警” | 最多 64 字 |
| 检索数量 | 把检索数量改成 6 | 有检索步骤时，1 到 8 |
| 模型温度 | 把温度改成 0.3 | 有生成步骤时，0 到 2 |

一次只指定一种数值设置。注册接口、变更凭据请使用业务工具管理页。对话不能跳过审批或直接发布。已有草稿版本的待审申请在保存后无法通过，请先处理或重新提交。编辑者只看到自己的待审数量，共享草稿的版本变化也会影响其他人的旧草稿申请。已发布的快照及其待审批运行保持不变。

## 机器人配置和回执

按[群通知配置](automation.md#发送群通知)设置服务端环境变量。飞书使用 `FORGEMIND_FEISHU_WEBHOOK`，启用签名时还需 `FORGEMIND_FEISHU_SECRET`。配置后重启，并提交新的申请。不要将密钥或群地址写进对话。界面只检查配置是否可用，不会主动发消息验证群地址。

人工通过后，通知和后续业务步骤分别执行。正文形如 `ForgeMind · 运行 #2 · 审批已通过`，不包含订单数据、审批意见或写入结果。消息仅表明审批决定。需要知道工单是否创建成功时请查看运行记录。已启用触发器完成通知的流程可能另发一条结果通知。

审批记录的 `approval.notification_status` 可能为 `waiting`、`sending`、`sent`、`skipped`、`unconfigured`、`changed`、`failed` 或 `unknown`。平台接收时标记 `sent`。拒绝时跳过，待审期间更换机器人不会把旧申请发给新群。未配置、发送失败或发送中断不会自动重发。请先核实群消息和实际业务结果。

## API

Administrators and editors can preview and confirm. Use the same authenticated account throughout. Send `Content-Type: application/json` and `X-ForgeMind: 1`, plus `Authorization: Bearer <personal-token>` in team mode. Use the saved draft ID and version from `GET /api/state`. The examples assume workflow 3 at version 1.

For graph operations use the same endpoints and replace `instruction` with a request such as `Add an approval before n2`, `Swap branches of check`, `Connect check otherwise to output` or `Delete node n3`. Use IDs from the latest preview. Multiple connections separated by semicolons are validated as a single change. Graph planning sends your instruction and the current step types to the selected model. The server resolves actual nodes, tools, edges and field paths locally. Keep secrets out of the instruction.

The diff can contain `add_node` and `delete_node` with full node objects on the affected side, `rewire` with the old and new destinations for `next` or `otherwise`, `condition` with operator and value, and `mapping` with field arrays. Treat proposals as opaque. Confirmation replays the signed operations and checks the resulting draft against the preview fingerprint before saving.

**1. Preview the first turn** with `POST /api/flows/3/edits/preview`.

```json
{"version":1,"mode":"ai","instruction":"把库存阈值改成 10"}
```

AI mode sends the current instruction and a compact catalog of editable settings to your configured model. The catalog can include variable names, condition values, comparisons and notification channels. It omits tool URLs, credentials, stored prompts, documents and run history. Keep sensitive information out of your request. Pass `expected_provider` from the current state to detect a provider change. Use `"mode":"local"` to parse supported phrases without a model. AI errors do not silently switch modes.

**2. Continue** at the same endpoint. Copy the previous response's `proposal` into the request.

```json
{"version":1,"mode":"ai","instruction":"审批通过后通知飞书","proposal":"<first proposal>"}
```

Review `changes` against the saved draft and `last_changes` against the preceding turn. Each change identifies its operation, target and values before and after. The response also includes the proposed `flow`, `turn`, `source`, `tokens`, the visible `pending_approvals` count and optional `notification` channel and readiness. Preview does not save a draft or invoke business tools. Undo by selecting an earlier response. Discard by dropping the proposals.

**3. Confirm** only after review with `POST /api/flows/3/edits/confirm`.

```json
{"version":1,"proposal":"<second proposal>","confirm":true}
```

The server replays the signed operations against the original draft, validates it and checks its version during save. Success returns `{"id":3,"version":2}`. A stale draft returns HTTP 409. Refresh and review the changes again. A valid proposal is bound to a user, workflow, draft version and server process. Each preview lasts 30 minutes from issue. Restarting Studio invalidates outstanding proposals. The signed proposal contains readable edit values. Keep them private and out of logs. Each instruction permits 1–1,000 characters, with up to 20 turns per proposal chain.
