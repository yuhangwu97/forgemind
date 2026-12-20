[![ForgeMind · AI Workflow Studio](docs/forgemind.svg)](https://yuhangwu97.github.io/forgemind/)

<div align="center">

# 把一句业务需求，变成同事能直接办理的应用

**[在线试跑](https://yuhangwu97.github.io/forgemind/#demo)**　·　[体验流程编辑（英文）](https://yuhangwu97.github.io/forgemind/workflows.html#edit-demo)　·　[本地启动](#本地启动)　·　[使用手册](docs/studio.md)　·　[English](README.en.md)

</div>

**一张 680 元的发票，为什么还要来回问三个人？** 在 ForgeMind 里，员工填发票号、成本中心和事由。系统查发票和部门预算，先拦住重复报销、部门不符和超额申请。需要补充路线时，主管可以退回原单。员工改好重提，财务终审后才占用预算。

> **主管说**　报销单笔上限 2000 元，先主管审批，再由财务复核。

主管可以在工作台确认规则和人选，拿几笔样例试算。确认结果符合制度后，再把表单发布给指定团队。ForgeMind 可自托管，支持本地规则和可选的 AI 流程顾问。

![主管从客户服务、费用报销或员工入职开始搭建业务应用](docs/scenario-workspace.png)

## 主管怎样搭建第一个应用

| 从哪件事开始 | 送审前核对 | 终审通过后 | 主管还要跟进 |
| --- | --- | --- | --- |
| 客户服务 | 订单是否有效，合同是否属于同一客户，次数是否足够 | 建服务工单，扣减服务次数 | 服务处理、客户回访 |
| 费用报销 | 发票是否用过，部门是否一致，预算和单笔限额是否足够 | 建报销单，占用部门预算 | 财务复核、核对入账 |
| 员工入职 | 候选人是否接受录用，岗位部门和名额是否匹配 | 建入职单，占用岗位名额 | 账号准备、设备交付、入职培训 |

**在 Mac 上动手试一笔。** 准备 Node.js 24.9 或更新版本。打开 Apple 芯片 Mac 预览包中的「启动三场景演练.command」，也可在装好 [Rust 编译环境](#本地启动)的源码目录执行 `./启动三场景演练.command`。演练使用独立本机台账，不需要模型密钥。

1. 在[主管工作台](http://127.0.0.1:18900/#market)输入上面那句话，点「帮我搭建」。确认两项查询、一个写入操作、限额和审批顺序。
2. 点「试算办理结果」，对照正常、超预算和部门不符三种结果。试算不会创建单据。保存草稿后从「管理」试运行或发布。
3. 从已发布的表单「填写申请」，到「审批中心」处理。打开「跟进业务办理」，登记已完成的事项。申请人可在「我的申请」查看进度。

![主管能看出哪一笔已办结，哪一笔还在等设备交付](docs/scenario-progress.png)

个人演练可以自行逐级审批。演练只更新示例台账，回访、付款和开通账号仍需实际经办人处理。团队工作区由管理员授权系统和审核发布，审批人员按权限办理。接入企业系统时，目标接口负责最终校验、写入和后续业务状态。

**[三场景示例和接入指南](docs/department-services.md)**　·　[导入网关操作](examples/department-gateway.yaml)　·　[发布给指定团队](docs/team.md#申请发布与退回)　·　[查审批积压和节省工时](docs/operations.md)

[在线试一份合同 →](https://yuhangwu97.github.io/forgemind/#demo) 官网使用浏览器内的示例数据，无需注册。想用自己的业务规则，还可以[从零搭建合同核对流程](docs/execution.md)，或[管理企业连接与续期](docs/connectors.md#管理授权与续期)。

## 你的团队每天在重复做什么？

| 同事的需求 | 在 ForgeMind 里怎么做 |
| --- | --- |
| 销售想把试用申请交给客服 | [提取客户和席位数](examples/sales-intake.yaml)，审批后调用工单接口，返回工单号 |
| 客服需要处理破损包裹 | [查询订单与物流](examples/order-approval.yaml)，把客户反馈和处理方案交给人工复核 |
| 新同事想知道出差申请要交什么 | [检索员工手册](examples/source-lookup.yaml)，返回命中的原文。接入模型后可[基于资料回答](examples/knowledge-router.yaml) |
| 财务和人事需要统一的申请入口 | 从工作台安装费用报销、请假或销售折扣模板，填写表单，跟进审批记录 |
| 运营想让系统自动接收业务事件 | 用 [Webhook 或定时任务](docs/automation.md)触发已发布的版本，按需发送结果通知 |
| 仓管和采购想共用一张单 | 通过可选的 [DSH 接入](docs/dsh.md)，从补货建议、分级审批一直跟进到分批入库 |

## 从一句需求到团队应用

1. **搭流程。** 点[帮我梳理](docs/designer.md#先问流程顾问)，用对话补齐需求，也能选「按步骤搭建」或从[现成模板](docs/studio.md#业务模板库)开始。按步骤搭建无需模型，生成预览不会调用业务接口。
2. **改规则。** 直接说「把审批门槛从 5 改成 10」。[对比调整前后的分支](docs/editing.md)，用同一组数据试算，再决定是否保存。
3. **接系统。** 从飞书、钉钉、企业微信等预置操作开始，由管理员配置授权。其他系统可导入 OpenAPI、Swagger，或注册 HTTP 和 MCP 工具。可把上一步的客户编号、数量等字段[传给下一个接口](docs/parameters.md)。
4. **交给团队。** 把确认过的版本[发布为独立页面、API 或 MCP 工具](docs/studio.md#发布与调用)。同事使用已发布版本，编辑者可以继续改草稿。遇到异常，从[运行记录](docs/operations.md)找到具体步骤和审批回执。

<details>
<summary>查看实际界面中的对话修改和差异预览</summary>

![在对话中添加查询、修改条件并预览工作流差异](docs/topology.png)

[试用图形编辑器（英文）](https://yuhangwu97.github.io/forgemind/workflows.html#flow-demo) · [生成器能力与限制](docs/designer.md)

</details>

## 本地启动

准备 Git、Rust stable、Cargo 和 C 编译器。前端随 Rust 编译，工作区使用 SQLite。首次构建需要下载依赖。

```sh
git clone https://github.com/yuhangwu97/forgemind.git
cd forgemind
cargo run --locked -- start
```

打开 [本机工作台](http://127.0.0.1:18788/)，点击 **试跑订单**。先选 `FM4096` 看直接返回结果，再选 `FM2048` 看流程如何停下来等待审批。内置演练使用本机模拟工具，无需配置模型或真实业务凭据。

也可以点击 **从模板开始 → 工单分流**，或在 **描述需求** 中选择本地规则。使用 AI 生成、问答或向量检索时，按用途[配置模型服务](docs/model-routes.md)。

<details>
<summary>用 Docker Compose 启动团队工作区</summary>

在源码目录运行以下命令。若本机版占用默认端口，请先停掉它或指定其他端口。

```sh
docker compose up -d --build
docker compose ps
```

等待服务健康后，按[团队部署说明](docs/team.md)获取管理员令牌，给成员分配编辑、审批或运行权限。请勿把个人工作区直接暴露给外部用户。

</details>

## 深入了解

- [工作流手册](docs/studio.md) · [示例文件](examples/) · [版本与故障排查](docs/operations.md)
- [企业连接器](docs/connectors.md) · [团队部署与权限](docs/team.md) · [前后端代码导览](docs/code-map.md)
- [提交问题或建议](https://github.com/yuhangwu97/forgemind/issues) · [发布记录](https://github.com/yuhangwu97/forgemind/releases)

**使用边界**　官网只做模拟。工作台试运行会访问绑定的工具，外部模型会收到相应输入。首次接入建议使用测试系统。内部审批模板只保存审批结果，付款、退款等外部动作需要另行接入。当前主分支为 `0.10.0-dev`，项目源码公开可见，尚未附带项目级许可。详见[交付范围](docs/studio.md#交付范围)。
