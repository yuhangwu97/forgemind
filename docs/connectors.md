# 企业连接器接入

库存助手可以读取企业 ERP 或 SQLite 库存快照。CRM 支持按客户编号查询。企业库存和审批使用下文约定的网关接口，具体厂商的字段、签名、身份和账务规则由网关适配。接入前请先与 ERP、CRM 负责人核对契约并在沙箱验证。

## 选择数据源

| 目标 | 选择 | 数据与权限 |
| --- | --- | --- |
| 在不改业务系统的情况下查看缺口 | SQLite 库存快照 | 只读。仅 `readers` 中的管理员、编辑可查当前租户的库存 |
| 提交调拨或采购审批 | ERP 网关 | 授权管理员、编辑发起申请，授权管理员、审核员按岗审批，原单与回执由 ERP 保存 |
| 按编号查客户 | CRM 网关 | 授权管理员、编辑仅查看编号、名称、状态及负责人 |
| 向群里发送工作流结果 | [原有飞书通知](automation.md#发送群通知) | 由工作流审批节点或自动化触发器发送，默认关闭 |

一个工作区最多配置一个库存源和一个 CRM。建议先用单独的沙箱工作区接入。停用模拟 ERP，避免向用户同时展示模拟订单和真实订单。审批场景请使用[团队模式](team.md)，单机账号不能批准自己的企业申请。

## 配置示例

在[已有 DSH 配置文件](dsh.md)中增加 `connectors`。示例中的域名、成员名和环境变量名均需替换。应用地址只能由管理员在服务端配置，外部服务须使用 HTTPS。环回 HTTP 仅适合本机调试。可保留网关路径前缀。

```json
{
  "tenant": "shop",
  "connectors": [
    {
      "id": "warehouse",
      "kind": "erp",
      "name": "仓库与采购",
      "baseURL": "https://erp.example.org/forge",
      "keys": {
        "lin": "ERP_LIN_KEY",
        "chen": "ERP_CHEN_KEY",
        "wei": "ERP_WEI_KEY"
      }
    },
    {
      "id": "accounts",
      "kind": "crm",
      "name": "客户档案",
      "baseURL": "https://crm.example.org/forge",
      "keys": { "lin": "CRM_LIN_KEY" }
    }
  ]
}
```

`keys` 左侧是 ForgeMind 成员名，右侧是服务进程读取的环境变量名。每名成员在同一连接器下须有独立凭据，管理员也需单独授权。单机查询使用成员名 `local`。不要把令牌值写进配置文件、仓库、工作流或聊天消息。

给启动进程注入凭据，使用私有配置文件的绝对路径启动。变更配置或轮换密钥后需重启。

```sh
FORGEMIND_TEAM=1 FORGEMIND_DSH_DEMO=0 \
FORGEMIND_DSH_CONFIG="$HOME/.config/forgemind/shop.json" \
./scripts/start-dsh.sh
```

### 使用只读数据库

将 ERP 条目替换为下方条目，使用独立的库存快照文件。空白路径、相对路径和前端传入的 SQL 均不支持。连接检测会按当前成员权限读取快照并校验数据。

```json
{
  "id": "stock_snapshot",
  "kind": "sqlite",
  "name": "可用库存快照",
  "path": "/srv/inventory/stock.sqlite3",
  "readers": ["lin"]
}
```

由数据提供方准备以下表结构。一个租户最多 500 条，作为库存助手可查询的商品清单。建议在源端做好预聚合并原子替换快照。请使用独立只读文件，避免在生产交易库上直接执行查询。

```sql
CREATE TABLE forgemind_stock (
  tenant TEXT NOT NULL,
  sku TEXT NOT NULL,
  name TEXT NOT NULL,
  east INTEGER NOT NULL,
  west INTEGER NOT NULL,
  minimum INTEGER NOT NULL,
  reserve INTEGER NOT NULL,
  unit_cents INTEGER,
  revision TEXT NOT NULL,
  PRIMARY KEY (tenant, sku)
);
```

ForgeMind 按 `tenant` 绑定查询参数，只读取固定列。读完关闭连接。表中的 `unit_cents` 对应库存接口的 `unitCents`。SQLite 快照用于只读分析，无需提供审批与在途状态，不提供建单、审批或写回能力。

## REST 网关契约

每个请求使用成员对应的 `Authorization: Bearer …`，附带 `X-ForgeMind-Tenant` 和 `X-ForgeMind-Member`。网关必须通过凭据解析身份，核对租户和成员，按成员与资源复验权限。不得仅凭这两个请求头放行。只接受 JSON 对象响应。单次请求超时 10 秒，响应体上限 512 KiB，不跟随重定向。响应不要包含任何凭据。

| 端点 | 调用条件与响应 |
| --- | --- |
| `GET /health` | 使用当前成员凭据，返回 `{"ok":true}`。不创建业务单 |
| `GET /customers/{customerId}` | CRM 精确匹配，返回 `{"id":"AC-54","name":"示例客户","status":"跟进中","owner":"lin"}`，负责人可省略 |
| `GET /stock` | 返回 `{"items":[…]}`，仅含当前成员可见的库存 |
| `POST /orders` | 根据最新库存版本和报价创建待审批申请，返回单个订单对象 |
| `GET /orders` | 返回 `{"items":[…]}`，仅含当前成员有权查看的订单。编辑只能查看本人提交的单 |
| `GET /orders/{runId}` | 按业务单号查最新状态和回执 |
| `GET /orders/by-request/{requestId}` | 提交后未拿到单号时，申请人按原请求号查回 |
| `POST /orders/{runId}/decision` | 核对权限、阶段和幂等键，处理本次决定，返回更新后的订单对象 |

客户编号、单号及请求号只使用 ASCII 字母、数字、下划线、短横线和点，最长 128 字符，首字符不能为点。每个列表最多 500 条，超限时拒绝整批，避免用不完整数据生成建议。没有分页拼接。错误可用 401、403、404、409、412 表示凭据失效、权限不足、未找到、冲突或前置条件变化，网关错误正文不会原样转发到浏览器。

### 库存与建议

```json
{
  "items": [
    {
      "sku": "HDMI-2M", "name": "HDMI 高清线 2 米",
      "east": 3, "west": 9, "minimum": 12, "reserve": 8,
      "unitCents": 3900, "revision": "v8",
      "pending": false, "ordered": false
    }
  ]
}
```

数量为非负整数，金额为人民币分。SKU 在同一响应内不区分大小写且须唯一。东仓需要补足到 `minimum`，西仓调出后保留 `reserve`。示例中缺 9 件，西仓最多调出 1 件，建议整批采购 9 件，金额 351 元。无有效报价时可将 `unitCents` 设为 `null`。库存、报价、安全库存或保留量变化时，网关须更新字符串 `revision`。

**ERP 必须为每行返回 `pending` 和 `ordered`。** 两个字段覆盖该租户、目标仓库和 SKU 下所有成员的申请。`pending` 表示已有审批或执行中的补货单，`ordered` 表示已下采购单且仍有在途数量。只接受 JSON 的 `true` 或 `false`。缺失、为空或类型错误时，ForgeMind 拒绝整批数据。任一字段为真时暂停生成可提交的补货建议。

即使申请人看不到同事的原单，库存接口仍应反映该单占用。请勿在库存响应里附带他人的身份或单号。可见单号从按权限过滤的订单列表获取，不能用该列表代替全局占用检查。

### 提交和审批

提交仅创建待审批申请。调拨使用 `method: "transfer"` 且省略 `totalCents`。采购提交的 `totalCents` 是整单金额。ERP 网关必须在一个原子事务内处理以下事项。

1. 按认证租户和 `requestId` 唯一登记，请求头 `Idempotency-Key` 须与正文请求号一致。重复请求只有在原申请人、SKU、版本和业务参数全部一致时才可返回原单。申请人或参数不同则拒绝。
2. 对相同租户、目标仓库和 SKU 串行检查当前 `revision`，确保同一版本最多用于一次建单。同时检查所有在审、执行中和在途采购。即使更换了请求号、申请人或版本，也不能绕过仍有效的占用。版本失效或存在占用时返回 409 或 412。
3. 重新核对权限、报价、库存、保留量、数量、金额和预算。创建待审批单、登记占用、推进版本与保存回执须同时生效。若 ERP 支持多组仓库，还须将仓库组合纳入唯一范围。
4. 采购下单时将 `pending` 占用原子转换为 `ordered` 占用。入库或确认取消后才能解除在途占用。调拨完成时同步变更实物库存与占用。拒绝、撤回或确认无业务写入的失败可释放占用。占用变化须更新版本，结果未知时先查原单。

```json
{
  "sku": "HDMI-2M", "revision": "v8", "method": "purchase",
  "quantity": 9, "totalCents": 35100, "requestId": "req-901"
}
```

订单详情和列表项共用下面的格式。下例是采购初审后的财务待办。首笔申请须返回 `pending_approval`、第一阶段和空 `history`。时间字段 `created` 为 Unix 秒，审批事件 `at` 为 Unix 毫秒，按事件时间从早到晚排列，不能早于创建时间。权限标志针对本次查询者计算，缺省不允许操作。

```json
{
  "runId": "order-901", "requestId": "req-901", "owner": "lin",
  "scenario": "purchase", "sku": "HDMI-2M", "quantity": 9, "totalCents": 35100,
  "created": 1780000000, "status": "pending_approval", "stage": "finance",
  "canReview": true, "canWithdraw": false,
  "history": [
    { "user": "chen", "role": "buyer", "action": "approve", "at": 1780000005000 }
  ]
}
```

- 调拨先由 `keeper` 核准。采购先经 `buyer`，再由另一名 `finance` 复核。申请人禁止自批。网关须把实际岗位权限绑定到身份。
- 处理前 ForgeMind 回读原单。决定请求正文如 `{"requestId":"req-901","stage":"finance","decision":"approve","comment":"已核对预算"}`。决定支持 `approve`、`reject` 和 `withdraw`。仅申请人可撤回。每个阶段使用 `{runId}.{stage}` 作为 `Idempotency-Key`。
- 网关须原子校验未处理阶段、原申请及操作人的最新权限。再次收到同一阶段的决定时先核对原决定、操作人和参数，禁止重复写入，冲突时返回 409。

### 审批回执如何确认

`POST /orders/{runId}/decision` 返回决定生效时的完整订单。原单的 `runId`、`requestId`、`owner`、`created`、`scenario`、`sku`、`quantity`、`totalCents` 均不可改变。原有 `history` 各条的 `user`、`role`、`action`、`at` 和 `comment` 应按原顺序完整保留。返回的历史须恰好追加一条本次决定。如下例，`user` 为登录成员，`role` 为处理前的阶段，`action` 等于本次 `decision`。撤回时 `user` 必须是申请人，`role` 仍填写被撤回的审批阶段。

```json
{ "user": "wei", "role": "finance", "action": "approve", "at": 1780000015000, "comment": "已核对预算" }
```

| 操作 | 决定生效后的状态 | 下一阶段 |
| --- | --- | --- |
| 采购初审 `buyer` 通过 | `pending_approval` | `finance` |
| 仓管 `keeper` 或财务 `finance` 通过 | `running` 或 `completed` | 无 |
| 拒绝 | `rejected` | 无 |
| 撤回 | `withdrawn` | 无 |

除 `pending_approval` 外的状态不带 `stage`。只有成功完成的 `completed` 订单须带非空 `reference` 和全部审批历史，其余状态省略 `reference`。执行失败可查回 `failed`，临时处理中可查回 `running`。采购成功代表下单，入库由 ERP 后续确认。

即使上游返回 HTTP 200，原样回显、历史缺失、错误人员或阶段、状态不匹配的决定回执仍会被拒绝。遇到超时、冲突或异常回执时，请先用原请求号或单号核对，避免换号重复建单。只有上游能确认库存和采购最终状态。

## 飞书通知范围

工作流审批和自动化完成通知复用 [ForgeMind 的飞书机器人配置](automation.md#发送群通知)。独立 ERP 申请不会自动推送到群。上线前请确认接收群、数据可见范围、审批职责和消息授权，沙箱联调可保持通知关闭。
