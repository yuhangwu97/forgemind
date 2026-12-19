# AI 生成工作流

[返回中文首页](../README.md) · [English quick start](studio.en.md#design-a-workflow-from-a-sentence) · [打开本机生成器](http://127.0.0.1:18788/#designer)

## 从需求到草稿

1. 在「业务工作台」点「描述需求」。首次体验可以选择「试用订单流程」，默认按本地规则生成。管理员点击后会在工作区注册三个可复用的模拟工具。练习工单不连接外部系统，审批和运行轨迹保存在当前工作区。
2. 描述要查询的对象、判断条件和后续操作。例如「查询订单，按商品编号查库存。库存低于 5 时，审批后创建工单，否则返回库存」。也可以选择知识库问答，生成检索、总结和人工审核节点。
3. 展开「选择接口」，只保留允许使用的工具，最多选择一个写入目标。需要接入系统时，点「连接与授权」，完成配置后点「继续设计」，再勾选新增接口。当前页面会暂存原需求，刷新后清空。AI 模式调用当前配置的对话模型。本地规则模式按工具名、常见业务词和字段匹配，适用于练习和名称明确的简单任务。模型出错时不会自动切换模式。
4. 在预览中逐项展开工具和条件，核对请求目标、变量、条件未命中的去向。调整需求、生成方式或接口会清除旧预览。重新生成会保留手填的名称和试运行输入。同一配置重新生成失败时仍可查看上次预览。确认关闭后会放弃弹窗内容，并取消浏览器等待中的预览请求。保存会新建独立的未发布草稿，试运行输入仅留在当前页面。
5. 先用测试数据试运行。写入前工作流暂停，审批人检查完整请求，通过后才继续。要把工作流交给其他人使用，另行发布。触发器也需要单独配置。

生成草稿后，可以用[对话修改](editing.md)把库存阈值从 5 改为 10，用库存为 8 的练习订单 `FM4096` 对比修改前后的结果。练习工具只使用模拟数据，另外配置的群机器人会在审批通过后发送真实消息。

## 从项目需求到交付单

产品经理在 [LoopForge](https://github.com/yuhangwu97/loopforge) 里记了一条客户需求。实施人员需要沿用项目和标题，补充验收条件，请负责人批准后再建单。这里的读写请求会访问真实服务。请使用独立的测试项目和授权凭据，避免把试跑数据写入正式项目。

1. **准备一条记录。** 在 LoopForge 0.3.0 的项目里添加知识条目，记下条目编号。确认该实例允许查询知识和创建交付单。两个服务都在本机运行时，示例接口前缀为 `http://127.0.0.1:8848/api/v1`。
2. **接入两项操作。** 管理员从「连接业务系统 → 导入 OpenAPI」选择 [project-delivery.yaml](../examples/project-delivery.yaml)。按实际服务修改前缀，预览并勾选「查询项目知识」「创建交付单」，保留完整响应。分别为两个工具设置有相应权限的 Bearer 令牌，重启后需重新设置。只在核对过的可信地址上使用令牌。
3. **描述需求。** 勾选这两个接口，输入「查询项目知识，沿用所属项目和标题，补充目标和验收条件，人工审批通过后创建交付单并返回结果。」点「生成预览」。也可以选择「用所选接口起草」，再改成团队的说法。
4. **填写业务信息。** 点「保存并填写参数」。编号填知识条目 ID，目标填「客户可以自行查询处理进度」，验收条件每行一项。运行时先执行查询，只把编号发给查询接口。生成器将返回的 `project_id` 和 `title` 与表单里的 `goal` 和 `criteria` 组合成建单请求。查询失败或已映射字段缺失时停止。
5. **核对与执行。** 选择「运行至审批」。在[团队工作区](team.md)中，编辑发起、审批员或管理员核对写入目标和完整参数。拒绝会停止本次运行。选择「通过并执行」后，检查审批详情中的 HTTP 状态和交付单编号，再到原项目核对标题和验收条件。创建交付单不会自动发起研发任务。
6. **交给同事。** 管理员在画布发布当前版本。支持的多参数工作流会在独立应用页提供「填写申请」。提交后点「查看进度」获取原单结果。此例返回交付单 ID，工具令牌、审批备注和内部请求预览不进入发布回执。

换成客服或销售场景时，可以把查询改成客户查询，把写入改成创建跟进任务。用同名字段传递客户编号，把截止日期和跟进内容交给发起人填写。至少需要一个明确的上游映射或判断条件，避免查询后忽略结果。跨系统字段名不一致或复杂嵌套需要在画布核对映射。

**如何判断写入结果**　普通 HTTP 写入会保留请求幂等键、收到的状态码及最多 8 KiB 的响应摘录。HTTP 202 仅代表受理，最终状态到原系统确认。顶层 JSON 的 `success: false` 或 `ok: false` 会按失败处理。超时、中断、结果解析失败或写入后其他步骤报错，都应先核对原系统。重复审批同一次运行会被拒绝，重新提交表单会创建新运行。

## 换成自己的接口

在「业务工具」导入 OpenAPI 或 Swagger，或注册 HTTP、MCP 工具。给工具起有区分度的名字，说明用途。导入器读取成功响应中声明的 JSON 字段，支持本地引用和嵌套对象。数组作为一个字段保留，每个操作最多保存 64 个路径。已有注册不会被替换。

例如订单查询返回 `{"data":{"found":true,"sku":"SKU-7"}}`，下一步库存查询要求 `sku`。生成器会把 `/data/sku` 提取为变量，并在调用库存查询前将它填进输入。响应中声明了 `found` 时，后续调用只在找到记录时执行。服务若为未命中情况省略了已映射字段，流程会因字段缺失停止。

| 预览遇到的情况 | 处理方式 |
| --- | --- |
| 老工具没有响应声明，或有两个同名字段 | 在来源工具旁输入下一步使用的 JSON Pointer，例如 `/data/sku`。如果工具已配置结果路径 `/data`，这里填 `/sku` |
| 下游请求需要多个参数 | 按上游响应字段与下游必填参数名匹配，生成保留数字、布尔、数组类型的 JSON。存在不同位置的同名参数或需要组装嵌套对象时，在画布手动配置 |
| 查询结果需要数值判断 | 写清「库存低于 5」或「金额大于 1000」。可在最后一次查询旁指定要比较的数值路径。等于阈值时走否则分支，运行时遇到非数字会停止 |
| 提示缺少写入接口 | 先注册并勾选目标接口，明确写出「创建工单」「更新记录」等动作。一个工作流最多有一次人工审批和一个写入工具 |
| 选择了不合适的接口 | 缩小候选范围，明确名称与顺序，重新生成。缺少凭据时由管理员在工具管理中设置 |
| 仅需检索资料 | 使用「仅检索知识库」，运行时返回检索内容。生成答案还需要模型，知识库范围可在画布调整 |

一次生成最多 32 个处理节点。当前设计器面向顺序调用、可选的单个严格数值条件和末端写入。否则分支返回已知数据。复杂条件、循环式任务和多次写入需要拆分或人工设计。自然语言可能被误解，预览尤其要核对写入目标、阈值、单位和提交内容。

## 数据与权限

- 管理员和编辑可以生成和保存草稿。只有管理员能安装练习工具。只运行成员和审批成员不能调用生成器。团队工作区的数据由成员共享。
- 模型收到需求，以及候选工具的临时编号、名称、方法、简短说明和字段名。生成器不把工具注册 URL、令牌、请求体模板、历史记录、文档原文或业务样例作为目录属性发送。请勿把敏感内容写进名称、说明或需求。模型服务本身使用已配置的认证。
- 模型仅能推荐候选编号和内置步骤。后端根据真实注册信息生成节点、绑定字段并检查审批路径。不会接受模型提供的新地址、脚本或任意可执行图。生成时不调用业务工具，预览本身不落库。
- 试运行会实际访问绑定的业务接口。只允许经确认的只读操作配置为 GET。若有生成节点，运行时相应输入、检索资料或接口结果会进入配置的模型。使用本地规则生成草稿只影响设计阶段。
- 拒绝审批会终止本次运行。写入超时或连接中断后先在业务系统核对结果，避免重复提交。回退版本时请恢复升级前的工作区备份。

## API

Send `X-ForgeMind: 1` and `Content-Type: application/json`. Team mode also requires a personal Bearer token. Admins may call `POST /api/designer/practice` with `{}` to register or reuse the three local simulation tools. It returns their registrations. Read candidate IDs with `GET /api/tools`.

Call `POST /api/designer/preview` with a JSON body. This model-free example generates a knowledge search graph without registering tools.

```sh
curl -fsS http://127.0.0.1:18788/api/designer/preview \
  -H 'X-ForgeMind: 1' -H 'Content-Type: application/json' \
  -d '{"requirement":"Search the knowledge base, summarize the answer and request human review.","mode":"local","language":"en","tool_ids":[]}'
```

| Field | Meaning |
| --- | --- |
| `requirement` | Required. 1–1000 characters after trimming |
| `mode` | `ai` by default, or `local` for deterministic matching |
| `language` | `zh` by default, or `en` |
| `tool_ids` | Optional allowlist of up to 64 registered IDs. An empty list disables tool selection. By default real tools take precedence over practice tools. Mixed lists are rejected |
| `pointers` | Optional object keyed by selected tool ID. Each value is a JSON Pointer relative to that tool's delivered text |
| `expected_provider` | Optional copy of `provider` from `GET /api/state`. A mismatch in AI mode returns HTTP 409 before contacting the model |

Inspect `flow`, `warnings`, `sample`, `source` and `tokens` in the response. The optional form uses `input_format` and `input_fields`. When the format is `json`, serialize the filled object as the string `question` in the run request. A saved draft or published app may return a reconstructed `input_form`. If absent, use the normal text input. Call `POST /api/flows` with `{"flow": ...}` only after review. Use `POST /api/flows/{id}/run` to run the resulting draft. Preview, save and execution are separate.
