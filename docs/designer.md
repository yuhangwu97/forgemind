# AI 生成工作流

[返回中文首页](../README.md) · [English quick start](studio.en.md#design-a-workflow-from-a-sentence) · [打开本机生成器](http://127.0.0.1:18788/#designer)

## 从需求到草稿

1. 在「业务工作台」点「对话创建」。首次体验可以选择「试用订单流程」，默认按本地规则生成。管理员点击后会在工作区注册三个可复用的模拟工具。练习工单不连接外部系统，审批和运行轨迹保存在当前工作区。
2. 描述要查询的对象、判断条件和后续操作。例如「查询订单，按商品编号查库存。库存低于 5 时，审批后创建工单，否则返回库存」。也可以选择知识库问答，生成检索、总结和人工审核节点。
3. 展开「调整可用操作」，只保留本次允许使用的操作。可圈选多个候选写入目标，生成前要明确选定其中一个。需要接入系统时，点「连接与授权」，完成配置后点「继续设计」。当前页面暂存原话和预览，刷新后清空。AI 模式可请当前配置的对话模型推荐操作。本地规则模式按工具名、常见业务词和字段匹配。模型出错时不会自动切换模式。
4. 在预览中逐项展开工具和条件，核对请求目标、变量、条件未命中的去向。补充要求或更换接口后点「更新预览」，核对变化再保存。重新生成会保留手填的名称和试运行输入。同一配置重新生成失败时仍可查看上次预览。确认关闭后会放弃弹窗内容，并取消浏览器等待中的预览请求。保存会新建独立的未发布草稿，试运行输入仅留在当前页面。
5. 先用测试数据试运行。写入前工作流暂停，审批人检查完整请求，通过后才继续。要把工作流交给其他人使用，另行发布。触发器也需要单独配置。

生成草稿后，可以用[对话修改](editing.md)把库存阈值从 5 改为 10，用库存为 8 的练习订单 `FM4096` 对比修改前后的结果。练习工具只使用模拟数据，另外配置的群机器人会在审批通过后发送真实消息。

## 先问流程顾问

> 查客户需求和服务合同，符合条件的交给交付部。

1. 点「帮我梳理」。顾问从勾选且已授权的操作中推荐步骤，标出可以带入的字段、需要确认的来源和缺少的连接。若有多个写入目标，先选本次要创建的单据。顾问不会发起业务查询或替你发布。
2. 回答追问，例如「要求项目编号一致、剩余次数大于 0，先由主管审批，再由交付和运营会签」。点「补充并更新」，核对建议的操作。模型可能漏掉条件，最终以你确认的字段、条件和审批人选为准。选择「本地规则」也能继续搭建。
3. 确认「查询客户需求」「查询服务合同」和「创建交付单」。两边都有项目编号，请明确选客户需求的项目编号写入交付单。在「办理条件」里加上两边项目编号必须一致，选择全部满足，并设置剩余次数高于 0。
4. 预览中展开「试算办理条件」，用下表的假设值点「查看会走哪条路」。这一步不调用业务系统、不创建记录。保存草稿后的**试运行**会访问绑定系统，审批通过会真的建单。建议先连接测试环境。

| 客户需求的项目 | 合同项目 | 剩余次数 | 应看到的结果 |
| --- | --- | --- | --- |
| A | B | 2 | 项目编号不一致，停止 |
| A | A | 0 | 服务次数不足，停止 |
| A | A | 2 | 条件满足，可以继续 |

[准备示例服务和核对运行结果](execution.md) · [请管理员审核发布](team.md#申请发布与退回)

## 需求只说了一半，也能继续

假设客服希望把符合条件的客户需求转给交付团队。先在[连接器中心](connectors.md)接入「查询客户需求」和「创建交付单」。输入「帮我处理客户需求，满足条件后办理」，点「生成预览」。也可以直接点「按步骤搭建」，从选择操作开始，不需要配置模型。

| 设计器会问什么 | 业务人员怎么回答 |
| --- | --- |
| 先查什么，最后要做什么 | 选「查询客户需求」，审批通过后选「创建交付单」。有多次查询时按数据依赖逐个添加。只需要查看信息时可以选仅返回结果 |
| 提交给谁确认 | 添加初审和复核。团队工作区可指定审批人、选择「申请人直属上级」，或为某一级选「多人会签」并勾选 2 至 8 名成员。会签全部同意后才到下一级。个人工作区只能演练未指定成员的顺序审批 |
| 什么情况下才继续 | 例如要求「标题包含服务」或「标题包含下载」，选「任一满足」。填写不符合时的提示「仅受理服务与下载相关需求，请联系客户经理」。未满足就直接结束，不会送审或建单 |
| 哪些信息可以直接带入 | 项目编号和标题选查询返回的同名字段，目标和验收条件选「申请人填写」。左右系统字段名不一致时，按实际业务含义选择此前某次查询返回的字段 |

只会追问尚未明确的内容。每次选择后点「确认并继续」，选错可以返回上一步。预览中的「办理条件」「字段来源」「调整操作」可以单独修改。消息里明确写了「标题包含『服务』」这类条件时，仍需要逐项检查比较方式、原值与未命中提示。保存前确认实际写入对象和每个字段来源，尤其注意金额单位、枚举大小写和账号编号。

**条件设置**　支持 1 至 5 项查询字段比较，可选择全部满足或任一满足。[跨系统核对](execution.md)可要求编号相同或金额不超过另一系统返回的预算，含此类核对的多条条件必须全部满足。可用等于、包含、高于、低于。后两项是严格数字比较，等于门槛时不会视作高于或低于。原系统状态或审批结论应填写接口实际返回的值。查询飞书或钉钉审批再写入时，原系统的审批结果与本流程的人工审批各自核对。

**下一张业务表单**　客户需求转交付后还要登记回访时，先接入并发布「登记客户回访」应用。再发布「客户需求转交付单」，在「办完后继续办理」选该应用，把本次回执的 `id` 带入下一张表单的 `delivery_id`。员工补充回访计划并确认提交后，第二张表单独立送审。第一张单据保留原回执，第二张申请失败或被拒绝不会撤销第一张。

## 跨系统办理客户需求

**业务人员**　在工作台打开「我的应用」里的应用，填需求编号、目标、验收条件。系统从客户台账带出项目和标题。提交后可离开页面，回到应用点「我的申请」，查看本人在当前发布中最近 30 条审批申请。再次发布或撤回后，原发布的回执入口失效。申请人可以看到退回修改的要求，内部审批备注和私有连接配置不会出现在回执上。

**流程设计者**　在[连接器中心](connectors.md)勾选客户台账的「查询客户需求」和交付中心的「创建交付单」，点「用所选操作设计」。操作名称不同的团队可以换成自己的名称。

1. 输入「查询客户需求，沿用所属项目和标题，补充目标和验收条件，审批通过后创建交付单并返回结果。」生成预览。检查项目和标题是否来自查询结果，表单是否只剩三项。
2. 继续说「先由客户经理初审，再由交付负责人复核」，点「更新预览」。也可以用「审批顺序：客户经理 → 交付负责人」指定整条顺序。在团队工作区为每级选择不同账号。岗位名称仅用于显示，指定账号才会限制人选。
3. 改错了可点「撤销上轮」，再用「重做」恢复。修改一个已有门槛可以说「把门槛改为 10」。大幅调整流程用「改原文」。页面只保留最近 12 轮预览，关闭或刷新前请保存草稿。
4. 保存后可在画布的「人工审批」节点修改级数和审批人。管理员核对后发布。首级通过只转交下一位，终审通过才调用写入。拒绝即停止。遇到异常，按[原单核对说明](operations.md#核对写入结果)处理。

### 管理员准备两个系统

可直接接入自己的两个 HTTP 服务。仓库同时提供一个本地 SQLite 只读台账示例，配合单独安装的 [LoopForge](https://github.com/yuhangwu97/loopforge) 交付中心。下列命令使用 Node.js 24.9+、SQLite 命令行和 OpenSSL。在独立目录生成一把仅用于台账的密钥，妥善保管，避免将数据写进项目库。

```sh
umask 077
register="$(mktemp -d)"
openssl rand -hex 32 > "$register/key"
# 将 PROJECT_ID 换成已连接的 LoopForge 测试项目编号
sqlite3 "$register/requests.db" "CREATE TABLE requests(request_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL);
INSERT INTO requests VALUES('CX-102','PROJECT_ID','工单更新时展示最新处理进度');"
node examples/request-register.mjs "$register/requests.db" "$register/key"
```

从「连接器中心」选择「客户需求台账」的查询和「LoopForge」的创建交付单，按实际实例调整服务地址。也可导入 [台账查询](../examples/request-register.yaml) 和 [交付单写入](../examples/project-delivery.yaml)。在两个系统下分别配置台账密钥和交付中心的授权令牌。对「查询客户需求」点「验证查询」，输入 `CX-102`，确认项目和标题两个声明字段都匹配。示例只读服务只监听本机 18873 端口，按 Ctrl+C 停止。台账应只包含获准共享给此工作区的数据。

### 用交付回执登记回访

在另一个终端启动[独立回访台账](../examples/customer-followup.mjs)，依赖与上例相同。它只在本机 18886 端口接收登记，不向客户发消息。临时目录适合演练，长期使用请改成受保护的持久目录。

~~~sh
umask 077
ledger="$(mktemp -d)"
openssl rand -hex 32 > "$ledger/key"
node examples/customer-followup.mjs "$ledger/ledger.db" "$ledger/key"
~~~

1. **先发布回访表单。** 在连接器中心添加「客户回访台账」的「登记客户回访」，单独配置刚生成的密钥。用这项操作设计表单，填写交付单号和回访计划，添加人工审批并返回登记编号。发布时勾选「只能从上一步已完成的申请发起」。
2. **再发布交付表单。** 将交付单的编号字段 `id` 作为最终输出。在「办完后继续办理」选择上一步发布的回访表单，把 `id` 对应到 `delivery_id`。给发起人开放两张表单。重新发布会使旧的待审申请和关联入口失效，先处理在途单据。回访表单换版后，需要重新选择并发布上游表单。
3. **让同事从回执办理。** 在交付单审批通过、写入成功后点「继续办理」。仅已核实完成的回执可用，HTTP 202 仅表示已受理。交付单号锁定，补充回访计划后单独送审。退回再提交时仍会核对编号。再次打开交付回执会指向同一张最新申请，回访回执也可追溯上一步和修改前的版本。
4. **遇到失败先查单。** 第二步未成功时，第一步的交付单依然有效。请在[审批中心](operations.md#核对写入结果)确认目标系统是否已经写入，再决定登记已有单号或重新送审。示例台账同一交付单只登记一次。

这个例子可以替换为客户查询转工单、订单转售后等场景。遇到无法匹配的参数先核对字段映射。写入使用提交时的请求快照，重审不会刷新上游数据。

## 从项目需求到交付单

产品经理在 [LoopForge](https://github.com/yuhangwu97/loopforge) 里记了一条客户需求。实施人员需要沿用项目和标题，补充验收条件，请负责人批准后再建单。这里的读写请求会访问真实服务。请使用独立的测试项目和授权凭据，避免把试跑数据写入正式项目。

1. **准备一条记录。** 在 LoopForge 0.3.0 的项目里添加知识条目，记下条目编号。确认该实例允许查询知识和创建交付单。两个服务都在本机运行时，示例接口前缀为 `http://127.0.0.1:8848/api/v1`。
2. **接入两项操作。** 管理员从「连接器中心 → 导入 OpenAPI」选择 [project-delivery.yaml](../examples/project-delivery.yaml)。按实际服务修改前缀，预览并勾选「查询项目知识」「创建交付单」，保留完整响应。分别为两个工具设置有相应权限的 Bearer 令牌，重启后需重新设置。只在核对过的可信地址上使用令牌。
3. **描述需求。** 勾选这两个接口，输入「查询项目知识，沿用所属项目和标题，补充目标和验收条件，人工审批通过后创建交付单并返回结果。」点「生成预览」。也可以选择「用所选接口起草」，再改成团队的说法。
4. **填写业务信息。** 点「保存并填写参数」。编号填知识条目 ID，目标填「客户可以自行查询处理进度」，验收条件每行一项。运行时先执行查询，只把编号发给查询接口。生成器将返回的 `project_id` 和 `title` 与表单里的 `goal` 和 `criteria` 组合成建单请求。查询失败或已映射字段缺失时停止。
5. **核对与执行。** 选择「运行至审批」。在[团队工作区](team.md)中，编辑发起、审批员或管理员核对写入目标和完整参数。拒绝会停止本次运行。选择「通过并执行」后，检查审批详情中的 HTTP 状态和交付单编号，再到原项目核对标题和验收条件。创建交付单不会自动发起研发任务。
6. **交给同事。** 管理员在画布发布当前版本。支持的多参数工作流会在独立应用页提供「填写申请」。提交后点「查看进度」获取原单结果。此例返回交付单 ID，工具令牌、审批备注和内部请求预览不进入发布回执。

换成客服或销售场景时，可以把查询改成客户查询，把写入改成创建跟进任务。用同名字段传递客户编号，把截止日期和跟进内容交给发起人填写。至少需要一个明确的上游映射或判断条件，避免查询后忽略结果。跨系统字段名不一致时可在「字段来源」里指定。复杂嵌套仍需在画布核对映射。

**如何判断写入结果**　普通 HTTP 写入会保留请求幂等键、收到的状态码及最多 8 KiB 的响应摘录。HTTP 202 仅代表受理，最终状态到原系统确认。顶层 JSON 的 `success: false` 或 `ok: false` 会按失败处理。超时、中断、结果解析失败或写入后其他步骤报错，都应先核对原系统。同一轮同一级只接受一次决定。重新提交已办结的表单会产生新申请。

## 换成自己的接口

在「连接器中心」导入 OpenAPI 或 Swagger，或注册 HTTP、MCP 工具。给工具起有区分度的名字，说明用途。导入器读取成功响应中声明的 JSON 字段，支持本地引用和嵌套对象。数组作为一个字段保留，每个操作最多保存 64 个路径。已有注册不会被替换。

例如订单查询返回 `{"data":{"found":true,"sku":"SKU-7"}}`，下一步库存查询要求 `sku`。生成器会把 `/data/sku` 提取为变量，并在调用库存查询前将它填进输入。响应中声明了 `found` 时，后续调用只在找到记录时执行。服务若为未命中情况省略了已映射字段，流程会因字段缺失停止。

| 预览遇到的情况 | 处理方式 |
| --- | --- |
| 老工具没有响应声明，或有两个同名字段 | 在来源工具旁输入下一步使用的 JSON Pointer，例如 `/data/sku`。如果工具已配置结果路径 `/data`，这里填 `/sku` |
| 下游请求需要多个参数 | 按上游响应字段与下游必填参数名匹配，生成保留数字、布尔、数组类型的 JSON。存在不同位置的同名参数或需要组装嵌套对象时，在画布手动配置 |
| 查询结果需要数值判断 | 写清「库存低于 5」或「金额大于 1000」。可在最后一次查询旁指定要比较的数值路径。等于阈值时走否则分支，运行时遇到非数字会停止 |
| 提示缺少写入接口 | 先注册并勾选目标接口，明确写出「创建工单」「更新记录」等动作。一个工作流最多有一个审批节点，支持 1 至 5 级审批、级内会签和一个写入工具 |
| 选择了不合适的接口 | 缩小候选范围，明确名称与顺序，重新生成。缺少凭据时由管理员在工具管理中设置 |
| 仅需检索资料 | 使用「仅检索知识库」，运行时返回检索内容。生成答案还需要模型，知识库范围可在画布调整 |

一次生成最多 32 个处理节点。多项条件在查询之后、审批和写入之前判断。未命中时返回提示，原有单一数值条件也可返回已查得的数据。混合嵌套的「且」与「或」、循环任务及失败补偿需要拆分或人工设计。自然语言可能被误解，预览尤其要核对写入目标、阈值、单位和提交内容。

## 数据与权限

- 管理员和编辑可以生成和保存草稿。只有管理员能安装练习工具。只运行成员和审批成员不能调用生成器。团队工作区的数据由成员共享。
- 模型收到需求，以及候选工具的临时编号、名称、方法、简短说明和字段名。生成器不把工具注册 URL、令牌、请求体模板、历史记录、文档原文或业务样例作为目录属性发送。请勿把敏感内容写进名称、说明或需求。模型服务本身使用已配置的认证。
- 模型仅能推荐候选编号和内置步骤。后端根据真实注册信息生成节点、绑定字段并检查审批路径。不会接受模型提供的新地址、脚本或任意可执行图。生成时不调用业务工具，预览本身不落库。
- 试运行会实际访问绑定的业务接口。只允许经确认的只读操作配置为 GET。若有生成节点，运行时相应输入、检索资料或接口结果会进入配置的模型。使用本地规则生成草稿只影响设计阶段。
- 拒绝审批会终止本次运行。写入超时或连接中断后先在业务系统核对结果，避免重复提交。回退版本时请恢复升级前的工作区备份。

## API

`POST /api/designer/advice` 接收需求、生成方式和候选操作，返回建议、待确认字段和追问。AI 模式需要带回当前模型配置供服务端核对。`POST /api/designer/rehearse` 接收已确认的 `filter` 和按首次出现顺序去重的字段假设值 `values`，返回每条规则的 `matches` 和整体的 `passes`。试算只验证条件，不验证连接权限或外部数据。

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
| `previous_requirement` | On a follow-up turn, send the last preview's `effective_requirement` and the new message in `requirement` |
| `stages` | Keep the previous approval node's stages across turns. Up to five items such as `{"label":"Manager","reviewer":"lead"}`. Reviewer IDs are optional and require team mode |
| `mode` | `ai` by default, or `local` for deterministic matching |
| `language` | `zh` by default, or `en` |
| `tool_ids` | Optional allowlist of up to 64 registered IDs. An empty list disables tool selection. By default real tools take precedence over practice tools. Mixed lists are rejected |
| `pointers` | Optional object keyed by selected tool ID. Each value is a JSON Pointer relative to that tool's delivered text |
| `expected_provider` | Optional copy of `provider` from `GET /api/state`. A mismatch in AI mode returns HTTP 409 before contacting the model |
| `guided` | Set to `true` to allow clarification responses. Omit it for the original one-shot API |
| `answers` | Guided choices. Keep the original request and prior answers when responding to a question |

When `clarification.kind` is present, there is no executable draft. Send the same request again with the additional choice. `operations` asks for `answers.operations`, an ordered subset of allowed tool IDs with at most one final write. For other questions, keep `guide.operations` as `answers.operations` so a model cannot change the chosen systems between answers. Keep the returned `stages` as a top-level field.

- For `review`, set `answers.review_confirmed` to `true` and supply the confirmed stages. A team example is `[{"label":"Manager","reviewer":"@manager"},{"label":"Joint review","reviewers":["finance","delivery"]}]`.
- For `conditions`, choose sources from `guide.sources`. For example, `answers.filter` can be `{"any":false,"rules":[{"source":{"tool_id":"READ_ID","pointer":"/title"},"op":"contains","value":"service"}],"otherwise":"Not eligible for delivery"}`. Replace `READ_ID` with the chosen read ID. Comparisons are `equals`, `contains`, `less_than` and `greater_than`.
- For `bindings`, copy `guide.fields` in order into `answers.bindings`. Each entry has `target`, `field` and `source`. Use an earlier query source object or `null` for user input. The server validates sources against current registrations before compiling.

Inspect `flow`, `warnings`, `sample`, `source` and `tokens` in the response. The optional form uses `input_format` and `input_fields`. When the format is `json`, serialize the filled object as the string `question` in the run request. A saved draft or published app may return a reconstructed `input_form`. If absent, use the normal text input. Call `POST /api/flows` with `{"flow": ...}` only after review. Use `POST /api/flows/{id}/run` to run the resulting draft. Preview, save and execution are separate.
