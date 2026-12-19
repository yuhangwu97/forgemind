# AI 生成工作流

[返回中文首页](../README.md) · [English quick start](../README.en.md#design-a-workflow-from-a-sentence) · [打开本机生成器](http://127.0.0.1:18788/#designer)

## 从需求到草稿

1. 在「工作流」点「AI 生成」。首次体验可以选择「试用订单流程」，默认按本地规则生成。管理员点击后会在工作区注册三个可复用的模拟工具。练习工单不连接外部系统，审批和运行轨迹保存在当前工作区。
2. 描述要查询的对象、判断条件和后续操作。例如「查询订单，按商品编号查库存。库存低于 5 时，审批后创建工单，否则返回库存」。也可以选择知识库问答，生成检索、总结和人工审核节点。
3. 展开「候选接口」，只保留允许使用的工具。AI 模式调用当前配置的对话模型。本地规则模式按工具名、常见业务词和字段匹配，适用于练习和名称明确的简单任务。模型出错时不会自动切换模式。
4. 在预览中逐项展开工具和条件，核对请求目标、变量、条件未命中的去向。调整需求、生成方式或接口会清除旧预览。重新生成会保留手填的名称和试运行输入。同一配置重新生成失败时仍可查看上次预览。确认关闭后会放弃弹窗内容，并取消浏览器等待中的预览请求。保存会新建独立的未发布草稿，试运行输入仅留在当前页面。
5. 先用测试数据试运行。写入前工作流暂停，审批人检查完整请求，通过后才继续。要把工作流交给其他人使用，另行发布。触发器也需要单独配置。

生成草稿后，可以用[对话修改](editing.md)把库存阈值从 5 改为 10，用库存为 8 的练习订单 `FM4096` 对比修改前后的结果。练习工具只使用模拟数据，另外配置的群机器人会在审批通过后发送真实消息。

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

Inspect `flow`, `warnings`, `sample`, `source` and `tokens` in the response. Call `POST /api/flows` with `{"flow": ...}` only after reviewing it. Use `POST /api/flows/{id}/run` to test the resulting draft. All three actions are separate.
