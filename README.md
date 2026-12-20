[![ForgeMind · AI Workflow Studio](docs/forgemind.svg)](https://yuhangwu97.github.io/forgemind/)

<div align="center">

# 把一句业务需求，变成同事能直接办理的应用

**[在线试跑](https://yuhangwu97.github.io/forgemind/#demo)**　·　[体验流程编辑（英文）](https://yuhangwu97.github.io/forgemind/workflows.html#edit-demo)　·　[本地启动](#本地启动)　·　[使用手册](docs/studio.md)　·　[English](README.en.md)

</div>

**客户说合同里还剩两次服务，今天能安排吗？** 客户经理只需填一张表。ForgeMind 同时查需求台账和服务合同，核对项目编号与剩余次数。合同属于别的项目时，申请会在送审前停下。条件满足后，主管初审、交付团队会签，系统再建单。客户经理点开回执就能登记回访，交付单号已经填好。

**主管可以自己定规则，先看几个例子会怎么走，再交给团队。**

> **你说**　查一下客户需求和合同，符合条件就转交付。
>
> **流程顾问帮你梳理**　哪些系统能查？合同次数为零怎么办？两个系统都有项目编号，用哪个建单？谁来签字？
>
> **试算一次**　把需求的项目填成 A，合同的项目填成 B，次数填 2。预览会标出哪条规则没通过。试算不会查询客户数据或创建单据。

![流程顾问逐条试算办理条件。即使合同有余量，项目编号不同也不会送审](docs/contract-check.png)

ForgeMind 是可自托管的 AI 工作流平台。连接器中心把业务系统里的操作列给你选，设计器展示每轮变化，审批人看到实际要发出的请求。遇到写入异常，先查原单，可以登记已有单号，也可以在确认未写入后重新送审。

**[搭建这套跨系统应用](docs/execution.md)**　·　[配置企业连接和续期](docs/connectors.md#管理授权与续期)　·　[发布给指定团队](docs/team.md#申请发布与退回)　·　[查审批积压和节省工时](docs/operations.md)

[换份合同，看看哪一步会停下 →](https://yuhangwu97.github.io/forgemind/#demo) 官网使用浏览器内的示例数据，无需注册、安装或模型密钥。接入自己的系统需要启动工作区。

## 你的团队每天在重复做什么？

| 同事的需求 | 在 ForgeMind 里怎么做 |
| --- | --- |
| 销售想把试用申请交给客服 | [提取客户和席位数](examples/sales-intake.yaml)，审批后调用工单接口，返回工单号 |
| 客服需要处理破损包裹 | [查询订单与物流](examples/order-approval.yaml)，把客户反馈和处理方案交给人工复核 |
| 新同事想知道出差申请要交什么 | [检索员工手册](examples/source-lookup.yaml)，返回命中的原文。接入模型后可[基于资料回答](examples/knowledge-router.yaml) |
| 财务和人事需要统一的申请入口 | 从工作台安装费用报销、请假或销售折扣模板，填写表单，跟进审批记录 |
| 运营想让系统自动接收业务事件 | 用 [Webhook 或定时任务](docs/automation.md)触发已发布的版本，按需发送结果通知 |
| 仓管和采购想共用一张单 | 通过可选的 [DSH 接入](docs/dsh.md)，从补货建议、分级审批一直跟进到分批入库 |

![ForgeMind 业务工作台，提供对话创建、已发布应用、连接器中心和审批入口](docs/studio-home.png)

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
