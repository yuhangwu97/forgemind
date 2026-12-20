# ForgeMind 前后端代码导览

工作台使用普通 JavaScript 脚本和同源 HTTP 接口。Rust 编译时把页面、脚本、样式和内置示例嵌入可执行文件，业务数据保存在工作区的 `studio.sqlite3`。修改 `web/` 后需要重新编译。官网使用 `docs/index.html`，与工作台分开。

## 从用户操作定位代码

| 操作 | 浏览器入口 | 接口与服务端处理 |
| --- | --- | --- |
| 打开工作台、切换工作流 | [app.js](../web/app.js) 的 `refresh`、[navigation.js](../web/navigation.js) 的 `navigate` | `GET /api/state` → [workspace.rs](../src/workspace.rs)，`GET /api/tools` → [tools.rs](../src/tools.rs) |
| 业务工作台、安装应用 | [market.js](../web/market.js) 的 `launchpad`、`card` | `GET /api/market` 和 `POST /api/market/{id}` → [market.rs](../src/market.rs)，可选服务状态见 [dsh.rs](../src/dsh.rs) |
| [新建内部应用](applications.md)、调整台账 | [application-studio.js](../web/application-studio.js) | `POST /api/applications/plan` → [planner.rs](../src/applications/planner.rs) 生成建议。保存草稿时由 [applications.rs](../src/applications.rs) 校验 `flow.workspace` 的字段、共享范围与内部审批流程 |
| [设计页面与统计](applications.md#设计同事每天打开的页面) | [page-builder.js](../web/page-builder.js) | [pages.rs](../src/applications/pages.rs) 校验页面、选择可见导航、汇总筛选后的数据 |
| [查看业务台账](team.md#台账权限与历史进度) | [records.js](../web/records.js) | `GET /api/published/{id}/records` → [applications.rs](../src/applications.rs) 按发布批次、身份和部门过滤，按列表和详情分别返回字段 |
| 主管搭建三类跨系统应用 | [scenarios.js](../web/scenarios.js) | [scenarios.rs](../src/designer/scenarios.rs) 处理 `/api/scenarios` 的选择、试算和保存。[brief.rs](../src/designer/scenarios/brief.rs) 解析需求，[catalog.rs](../src/designer/scenarios/catalog.rs) 定义操作、规则与示例 |
| [设计表单](forms.md)、试填与保存 | [form-builder.js](../web/form-builder.js)、[input-fields.js](../web/input-fields.js) | `PUT /api/flows/{id}` 保存 `flow.form`。[forms.rs](../src/forms.rs) 校验字段并在执行前剔除仅供审批的答案。[details.rs](../src/forms/details.rs) 校验明细和附件引用 |
| [接入业务网关](connectors.md#按场景接入业务网关) | [enterprise.js](../web/enterprise.js) | `POST /api/tools/gateway` → [gateway.rs](../src/tools/gateway.rs) 预览范围和确认授权。[workflows.rs](../src/workflows.rs) 发布时检查查询验证结果 |
| [审批后执行](delivery.md) | [delivery.js](../web/delivery.js)、[inbox.js](../web/inbox.js) | `GET /api/delivery/options/{id}` → [delivery.rs](../src/delivery.rs) 筛选目标。[approvals.rs](../src/approvals.rs) 终审后依据主单回执交给 [journal.rs](../src/delivery/journal.rs) 分组派发，等待各项回执或办结确认 |
| [跨天办理与外部办结确认](delivery.md#用外部系统确认一项办结) | [delivery.js](../web/delivery.js)、[delivery-progress.js](../web/delivery-progress.js) | [tickets.rs](../src/delivery/tickets.rs) 处理 `POST /api/delivery/{id}/ticket` 签发临时凭据与 `POST /api/delivery/{id}/complete` 确认办结 |
| 查询任务回执、核对中断步骤 | [delivery-progress.js](../web/delivery-progress.js)、[delivery.js](../web/delivery.js) | `GET /api/delivery`、`POST /api/delivery/{id}/resolve` → [recovery.rs](../src/delivery/recovery.rs)，演练查单走 `GET /api/delivery/{id}/lookup` |
| 主管办理看板、申请人进度 | [case-board.js](../web/case-board.js)、[published.js](../web/published.js) | [sandbox.rs](../src/designer/scenarios/sandbox.rs) 连接[演练服务](../examples/department-services.mjs)，管理员可登记办理依据。申请人由 [approvals.rs](../src/approvals.rs) 核对身份，通过已确认写入的单号读取进度 |
| 我的申请、历史进度只读 | [published.js](../web/published.js) | [workflows.rs](../src/workflows.rs) 查询 `/api/published/{id}/requests`，[approvals.rs](../src/approvals.rs) 读取单笔进度。历史版本由 [applications.rs](../src/applications.rs) 的 `archive` 返回摘要 |
| 我的应用、发布范围与回执接续 | [app-library.js](../web/app-library.js)、[workspace.js](../web/workspace.js)、[published.js](../web/published.js) | [directory.rs](../src/directory.rs) 处理 `/api/apps`、成员资料和回执关联，[execution.rs](../src/execution.rs) 校验提交 |
| 对话澄清、条件与会签 | [designer.js](../web/designer.js)、[graph.js](../web/graph.js)、[inbox.js](../web/inbox.js) | [guide.rs](../src/designer/guide.rs) 补齐选择，[compiler.rs](../src/designer/compiler.rs) 生成流程，[stages.rs](../src/approvals/stages.rs) 处理多级审批与转交 |
| 顾问建议与条件试算 | [designer.js](../web/designer.js) | `POST /api/designer/advice`、`POST /api/designer/rehearse` → [候选与试算](../src/designer/advisor.rs)、[模型建议](../src/model/advisor.rs) |
| 企业应用授权与续期 | [connectors.js](../web/connectors.js) | `PUT /api/tools/connection` → [connection.rs](../src/tools/connection.rs) |
| 跨系统核对、并发与重试 | [graph.js](../web/graph.js)、[trial.js](../web/trial.js) | [graph.rs](../src/graph.rs) 校验字段来源和路径，[queries.rs](../src/runtime/queries.rs) 调度独立查询 |
| 发布审核与退回 | [release.js](../web/release.js) | [release.rs](../src/release.rs) 记录版本和意见，[workflows.rs](../src/workflows.rs) 在发布事务内复核 |
| 调岗、停用影响与工时估算 | [workspace.js](../web/workspace.js)、[dashboard.js](../web/dashboard.js) | [organization.rs](../src/directory/organization.rs)、[value.rs](../src/dashboard/value.rs) |
| [企业连接器市场](connectors.md#免写接口的六个预置连接器) | [marketplace.js](../web/marketplace.js)、[connectors.js](../web/connectors.js) | `/api/tools/presets` → [presets.rs](../src/tools/presets.rs)、[bitable.rs](../src/tools/bitable.rs) 和 [wecom.rs](../src/tools/wecom.rs) |
| 快速开始、预览订单 | [start.js](../web/start.js)、[practice.js](../web/practice.js)、[designer.js](../web/designer.js) | `POST /api/designer/practice` → [practice.rs](../src/practice.rs)，`POST /api/designer/preview` → [designer.rs](../src/designer.rs) |
| 从接口生成运行表单 | [input-fields.js](../web/input-fields.js)、[run-form.js](../web/run-form.js)、[published.js](../web/published.js) | [编译器](../src/designer/compiler.rs)生成字段映射，[form.rs](../src/designer/form.rs)从草稿和发布快照还原输入契约 |
| 模板、画布、YAML | [workflow.js](../web/workflow.js)、[graph.js](../web/graph.js)、`app.js` 的 `saveFlow` | `/api/templates`、`/api/flows`、`/api/flows/{id}` → [workflows.rs](../src/workflows.rs) 和 [drafts.rs](../src/drafts.rs) |
| 对话修改、确认修复 | [editing.js](../web/editing.js)、[diagnostics.js](../web/diagnostics.js) | `/api/flows/{id}/edits/…` → [editing.rs](../src/editing.rs)，`/api/runs/{id}/diagnose` 及其确认接口 → [diagnostics.rs](../src/diagnostics.rs) |
| 恢复或复制历史版本 | [versions.js](../web/versions.js) | `/api/flows/{id}/versions` → [versions.rs](../src/versions.rs)，读取服务端快照并写入草稿 |
| 试运行、发布、使用应用 | [trial.js](../web/trial.js)、[published.js](../web/published.js) | `PUT /api/flows/{id}/publish` → `workflows.rs`，草稿与发布应用的 `/run` → [execution.rs](../src/execution.rs) → [runtime.rs](../src/runtime.rs) |
| 会话和人工审批 | [workspace.js](../web/workspace.js)、[tools.js](../web/tools.js)、[team.js](../web/team.js) | `/conversations` 相关路由 → [conversation.rs](../src/conversation.rs)，`POST /api/runs/{id}/decision` → [approvals.rs](../src/approvals.rs) |
| 看板与记录 | [dashboard.js](../web/dashboard.js)、[history.js](../web/history.js) | `GET /api/dashboard` → [dashboard.rs](../src/dashboard.rs)，`GET /api/runs` 及详情 → [history.rs](../src/history.rs) |
| 导入、检索、补齐索引 | [knowledge.js](../web/knowledge.js) | `/api/docs`、`/api/search`、`/api/index` → [documents.rs](../src/documents.rs)，分段和检索分别见 [rag.rs](../src/rag.rs)、[retrieval.rs](../src/retrieval.rs) |
| 业务工具与自动化 | [connectors.js](../web/connectors.js)、[automation.js](../web/automation.js) | [openapi.rs](../src/openapi.rs)、[mcp_client.rs](../src/mcp_client.rs)、[automation.rs](../src/automation.rs) |

## 改动时需要一起核对的地方

- **页面与资源**　[index.html](../web/index.html) 决定脚本加载顺序，[web.rs](../src/web.rs) 注册静态资源，`app.js` 最后启动工作台。页面编号还用于已有的 `data-do="nav:…"`，调整菜单排序时保留原编号。菜单、页面加载、渲染和直达链接集中在 `navigation.js`。
- **身份与可见范围**　[main.rs](../src/main.rs) 组装路由和中间件，[auth.rs](../src/auth.rs) 按身份、请求方法和路由模板授权。工作台的管理员与编辑、独立门户的审批员与运行成员使用不同入口。记录、看板和调试在进入数据库线程前确定可见范围。详见[团队权限](team.md)。
- **草稿与发布**　传入 JSON 或 YAML 时先保留文档范围、检索方式是否显式指定，再做校验。确认对话修改和诊断修复时，由服务端重算变更。写事务内复核版本、文档和工具绑定，版本快照随写入一起提交。恢复会生成新版本，复制会生成独立工作流，发布快照只有显式发布时才会改变。
- **执行与回执**　预览、保存、运行、审批是独立操作。练习工具沿用保留地址并在本地执行，真实工具和已配置通知需单独核对。会话请求中断时先读取已保存的运行状态，避免重复提交。详见[审批与恢复](studio.md#审批与恢复)。
- **两个系统的契约**　[业务网关](../examples/department-gateway.yaml)查询并创建主单。[任务接口](../examples/operations-gateway.yaml)接收原单号、主单号和办理说明，按目标返回独立回执。[本机任务中心](../examples/operations-desk.mjs)按请求号和同一队列内的主单号防重。
- **状态与查询**　旧记录的状态缺失或为空时，`history.rs` 的 `STATUS_SQL` 依据错误字段推断状态。看板、列表、详情和诊断共同使用该规则。历史筛选先限定可见数据，再按编号分页。审批队列有独立排序和数量规则。详见[看板与运行记录](operations.md)。
