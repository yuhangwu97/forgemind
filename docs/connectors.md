# 企业连接器接入

## 在连接器中心选择业务操作

[打开连接器中心](http://127.0.0.1:18788/#tools)。要查飞书部门、企业微信成员状态或钉钉审批，先从[企业连接器市场](#免写接口的六个预置连接器)授权。已有客服、报销或入职系统可[接入业务网关](#按场景接入业务网关)。其他服务可导入 OpenAPI、注册 HTTP 操作或接入 MCP。

管理员和编辑可搜索系统、用途或操作名称，勾选候选操作后点「用所选操作设计」。一次设计可以用多个查询，在主流程指定一个写入目标。例如先从客户台账查需求，再到交付系统建单。[按两轮对话完成这个例子](designer.md#跨系统办理客户需求)。

## 按场景接入业务网关

如果团队已有[兼容三场景约定的服务](../examples/department-gateway.yaml)，管理员只需核对服务前缀、选择业务范围并授权。无需上传接口文档。不确定字段能否匹配时，先请接口负责人对照[网关接入说明](department-services.md#企业接口接入与导入演练)。供应商原生接口、其他路径或字段格式需由企业网关适配，或走下方的 OpenAPI 导入与通用流程设计。

1. 在「连接器中心 → 接入业务网关」填写服务前缀，例如 `https://gateway.example.com/business`。远程地址使用 HTTPS，本机独立服务可使用回环 HTTP。演练台账和演练下游服务的地址不能作为企业网关。
2. 勾选需要的业务，点「检查范围」。展开「核对接口地址和收发字段」检查每项操作。检查与登记都不会请求业务接口。已有同方法、同地址、同契约的操作会复用原编号和现有授权。若存在冲突或重复操作，请先核对原连接。
3. 对缺少授权的操作，填写专用令牌或选择服务器托管授权。确认服务地址、数据范围和审批后建单权限再点「确认接入」。授权只应用于本次选定且缺少授权的操作。同域下的其他前缀和今后新增的操作不会自动获得权限。
4. 在「验证与搭建」选择业务，分别填入两个获准读取的真实编号。点「验证两项查询」会向所选系统各发送一次 GET，只展示状态、匹配字段数和检查时间。连接器中心的网关分组可重新进入此页。写权限需要在独立测试环境验证。
5. 点「去搭建」即可将匹配的两项查询和一项写入带到工作台。发布前，管理员要在当前授权下验证流程使用的业务网关查询。服务重启、重新授权或首次把普通 HTTP 操作纳入网关管理后，需要重新验证。

| 业务 | 第一个编号 | 第二个编号 | 审批通过后 |
| --- | --- | --- | --- |
| 客户服务 | 订单号 | 服务合同号 | 建服务工单 |
| 费用报销 | 发票号 | 成本中心 | 登记报销单 |
| 员工入职 | 录用编号 | 岗位编号 | 登记入职单 |

**读取与回执约定**　查询成功需要 HTTP 200，返回的业务编号应与输入一致，且声明字段齐全。金额按整数元传递。只将约定字段传入后续流程。建单返回 HTTP 201、非空字符串 `id` 和 `status: open` 才确认已登记。响应若同时含有失败标记、业务错误或未识别的 `code`，系统会阻止继续办理。收到异常状态或缺少回执请先[核对原单](operations.md#核对写入结果)，避免重复写入。网关负责再次校验权限、数据归属与业务状态，并根据请求中的 `Idempotency-Key` 去重。

### 服务器托管授权

手工填写的令牌仅在本次服务进程内生效。需要跨重启恢复时，部署人员可在运行 ForgeMind 的主机上准备专用 JSON 文件，使用绝对路径设置进程环境变量 `FORGEMIND_GATEWAY_FILE`。在 macOS 或 Linux 上用私有目录和仅服务用户可读的普通文件，例如权限为 0600。请勿使用链接或将文件放入仓库、日志或截图。以下内容仅展示结构。

```json
[
  {
    "base_url": "https://gateway.example.com/business",
    "scenarios": ["expense"],
    "token": "REPLACE_WITH_SERVICE_TOKEN"
  }
]
```

- 文件最多 64 KiB，可配置 32 个不同的服务前缀。场景标识为 `service`、`expense` 和 `onboarding`。每个前缀只配置一次。令牌至少 8 位，不带 `Bearer` 前缀。该文件包含明文凭据，请通过已有密钥管理设施受控挂载。
- 只有服务端已为所填前缀和待授权场景配置令牌，确认页才提供托管选项。首次绑定需要管理员明确确认。工作区只记录操作编号、服务前缀、场景与托管状态。重启时逐项复核地址、参数、返回字段与授权范围，再恢复符合条件的绑定。
- 启动时未指定文件，原托管操作显示「待恢复托管授权」。移除授权文件中的某个场景后，重启才生效。凭据轮换前请处理在途审批。无需继续托管时，在对应操作点「解除托管」，该操作重启后也不会自动恢复。要撤销上游访问能力，还需在服务端撤销实际凭据。

## 免写接口的六个预置连接器

1. 管理员在「企业连接器市场」选择飞书、钉钉或企业微信，勾选团队需要的操作。这三家使用固定的官方地址。折叠区「更多预置服务」中的三项需要已有服务，填写地址时只保留协议、主机和端口。非本机服务须使用 HTTPS。
2. 企业应用选择「企业应用授权 · 自动续期」，保存时先向官方服务申请访问令牌。没有应用密钥时，选「使用已有令牌或稍后授权」，填企业签发的访问令牌，也可先留空。自建服务使用专用令牌。手动令牌模式只登记配置，不调用外部服务。令牌框不填 `Bearer` 前缀、应用密钥、账号密码或机器人 Webhook。
3. 选择查询并成功配置授权后，系统打开验证窗口。输入一个获准访问的编号，点「发送只读查询」。验证只显示状态和字段匹配情况。写入操作不会试发，首次真实办理前请在沙箱核对实际请求。
4. 验证通过后选「用此查询搭建」，或点「继续选操作」组合其他系统。下次打开市场，卡片显示授权和查询验证进度。已登记的操作可单独管理授权、重新验证或加入已选。更换授权后重新验证。
5. 编辑勾选已接入的操作，在设计器描述流程。员工使用管理员发布的应用，无需接触访问令牌。管理员在「操作详情」核对绑定地址。已登记的同方法、同地址操作不能被预置覆盖或悄悄更换授权。

| 系统 | 准备与用途 | 流程取得的字段 |
| --- | --- | --- |
| 飞书 | 使用企业应用 `tenant_access_token`。按[审批实例编号](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/approval-v4/instance/get)查审批名称和状态，或按任务 GUID 查任务。应用须有相应权限与数据可见范围 | 审批返回 `title`、`status`，任务返回 `id`、`title` |
| 飞书多维表格 | 在「飞书」勾选[按编号查询或审批后新增](#接入飞书多维表格)。每张数据表分别设置授权和允许读写的列 | 查询返回 `id` 和勾选的字段，新增只返回新记录的 `id` |
| 飞书部门 | 选择[获取单个部门信息](https://open.feishu.cn/document/server-docs/contact-v3/department/get)。使用应用可见范围内的开放部门编号。请确认通讯录基础信息及部门名称读取权限，如 `contact:contact.base:readonly` 和 `contact:department.base:readonly` | `id`、`name`。核对返回的开放部门编号，不返回人员信息 |
| 飞书任务写入 | 在「创建飞书任务」中预设当前应用下负责人的 Open ID，格式为 `ou_…`。审批后把标题和说明写入任务，并指派给此人。每个连接固定一位负责人，提交人不能改派。详见[任务权限和幂等机制](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/task-v2/overview) | `id` 为任务 GUID，`title` 为任务标题 |
| 钉钉 | 填写有审批读取权限的企业应用 accessToken，输入[审批实例编号](https://open.dingtalk.com/document/development/get-details-single-approval-instance)。使用 `x-acs-dingtalk-access-token` 请求头。请同时核对流程状态和审批结论 | `title`、`status`、`decision`。暂无结论时为 `UNKNOWN` |
| 企业微信 | 选择[获取单个部门详情](https://developer.work.weixin.qq.com/document/path/95352)，填写团队可查询的部门编号和企业微信应用 access_token。应用需有部门和名称可见权限 | `id`、`name`、`parentId`。不返回部门负责人和成员 |
| 企业微信成员状态 | 企业自建应用需有[读取成员](https://developer.work.weixin.qq.com/document/path/90196)权限，成员及其主部门都须可见。按成员账号和主部门核对 | `id`、`department_id`、`status`。不会带回手机号、头像或邮箱 |
| 客户需求台账 | [启动本地只读服务](designer.md#管理员准备两个系统)，按需求编号查询。默认地址为 `http://127.0.0.1:18873` | `project_id`、`title` |
| LoopForge | 在已连接项目的服务中查知识条目或经审批创建交付单。默认地址为 `http://127.0.0.1:8848`，按实际端口修改 | 查询返回 `project_id`、`title`，创建还返回 `id` |
| 客户回访台账 | [独立回访服务](../examples/customer-followup.mjs)默认监听 `127.0.0.1:18886`，按交付单号和回访计划登记待办。不会向客户发送消息 | `id`、`delivery_id` |

**例子**　在客户需求台账勾选「查询客户需求」，在飞书勾选「创建飞书任务」，点「用所选操作设计」。输入「根据需求编号查客户需求，沿用标题，补充任务说明，交给交付负责人审批，通过后创建飞书任务并返回编号」。核对表单只要求编号和说明，提交人无需重复录入标题。审批人应复核飞书接收人和实际任务内容，批准后才会创建真实任务。

**授权范围**　每个操作使用管理员设置的共享服务身份。请为团队配置最小数据范围的专用应用，避免把个人令牌共享给整个工作区。应用凭据与访问令牌只在服务进程内存中保留，服务重启或主动清空后需要重新授权。应用授权会在调用时自动续期。手动令牌过期后须自行更新。飞书任务负责人 Open ID 属于连接配置，工作区内有权查看连接的人员可见。使用不同租户时请分开部署工作区。

**如何判断成功**　预置读取和写入校验 HTTP 状态、业务回执与预期字段。飞书要求 `code=0`，钉钉要求 `success=true`，随后只保留表中业务字段，舍弃审批表单、附件和评论。外部审批查询本身不会批准 ForgeMind 中的申请，也不会自动阻止后续动作，请在流程中明确处理不通过的情况。飞书创建任务时额外传入原请求幂等键作为 `client_token`。供应商去重有时间和身份限制，异常后仍应[核对原单](operations.md#核对写入结果)。

### 接入飞书多维表格

例如销售主管希望按客户线索编号查询客户名称，审批后把跟进内容登记到另一张表。管理员先准备两张可供联调的测试表，同一张表也可以同时接入两种操作。

1. 管理员为自建应用开通记录读取或新增权限，仅共享业务所需的表和行。连接使用应用身份，填表人持有记录编号不等于拥有飞书账号权限。请把应用能读取的范围控制在业务允许公开给该流程的范围内。
2. 到「连接器中心 → 飞书」，勾选「查询飞书多维表格记录」。粘贴带有 `?table=tbl…` 的独立多维表格链接，页面会提取表格标识和数据表编号。知识库内的表格需手填原始多维表格标识。表格标识是资源地址的一部分，会显示给有权查看操作的成员。不要在此处填写访问令牌或应用密钥。
3. 显示名称填「客户线索」。列名逐字填飞书表头，例如「客户名称」。业务字段可沿用列名，也可以用「客户」对应工作台中的字段。选「文本」，勾选「查询」。保存并完成授权后，使用目标表内获准读取的 `rec…` 编号验证查询。
4. 再次进入「飞书」，选「新增飞书多维表格记录」，填写跟进表的地址和名称。分别添加「客户名称」和「跟进内容」两列，勾选「写入」。将「客户名称」对应为上一步的业务字段「客户」。同表同时接入时各列也要分别勾选读写用途。接入后每项操作都保留独立范围。
5. 勾选这两项操作，点「用所选操作设计」。说明「先查客户线索，沿用客户名称，由填写人补充跟进内容，交给主管审批，批准后新增跟进记录」。确认来源映射、审批人、目标表和实际列名后再试运行。终审通过会真实新增记录，请在测试表按返回编号核对结果。

**使用范围**　一次选择 1 至 16 个字段，支持文本、数字、复选框。查询列须有对应类型的值，写入列全部必填。文本最长 2000 字。人员、附件、关联记录等复杂列暂不支持。审批后新增属于通用工作流中的主写入操作，不直接用作[后续任务网关](delivery.md)。

![登记一张示例跟进表，分别选择允许查询与写入的列，实际读写还需要授权](bitable-setup.png)

**接口约定**　工作台把查询登记为只读操作，实际请求由预置适配器发送到飞书的[批量获取记录](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/bitable-v1/app-table-record/batch_get)接口。每次仅传一个记录编号。该只读接口使用 POST，访问受限、目标缺失、编号不符或字段不匹配时停止。未勾选的列不传给工作流。[新增记录](https://open.feishu.cn/document/server-docs/docs/bitable-v1/app-table-record/create)仅发送获准列，使用与审批运行绑定的 `client_token`。必须收到成功业务码和有效记录编号。回执不明时应先去飞书核实原记录，切勿直接重新申请。

管理员也可用 `POST /api/tools/presets` 登记同一张表的查询和新增。下方仅为结构示例，不包含授权资料。查询保存 `title`，新增保存 `title` 和 `description`。每项操作的地址、读写范围和参数均由服务端限定。

```json
{
  "system": "feishu",
  "actions": ["bitable_get", "bitable_create"],
  "bitable": {
    "app_token": "bascnExampleDemo",
    "table_id": "tblDemo123",
    "name": "客户线索",
    "fields": [
      {"column": "客户名称", "alias": "title", "kind": "string", "read": true, "write": true},
      {"column": "跟进内容", "alias": "description", "kind": "string", "write": true}
    ]
  }
}
```

## 管理授权与续期

管理员只需为同一系统选择要共用授权的操作、填写一套应用凭据。审批业务写入仍需逐笔核对，应用授权不会自动通过审批。

| 接入路径 | 所需资料 | 授权请求 |
| --- | --- | --- |
| [飞书企业自建应用](https://open.feishu.cn/document/server-docs/authentication-management/access-token/tenant_access_token_internal) | App ID 和 App Secret | 由服务端申请租户访问令牌 |
| [钉钉企业内部应用](https://open.dingtalk.com/document/development/obtain-the-access-token-of-an-internal-app) | AppKey 和 AppSecret | 由服务端申请企业内部应用 accessToken |
| [企业微信自建应用](https://developer.work.weixin.qq.com/document/path/91039) | 企业 CorpID 和应用 Secret | 由服务端申请应用 access_token。检查可信 IP、可见范围和企业网络出口的查询串脱敏 |
| 企业网关 | Client ID、Client Secret，可选权限范围 | 同源的 [OAuth 2.0 客户端凭据模式](https://www.rfc-editor.org/rfc/rfc6749.html#section-4.4) |

在已接入操作点「连接授权」或「管理授权」，勾选本次共用新授权的操作。首次换取访问令牌成功后才替换所选项，其他操作不受影响。新增操作不会自动继承旧授权。更换企业应用前应核对业务数据范围和在途审批。新旧租户请使用独立工作区。

- **已授权 · 自动续期** 表示可以获取应用令牌。具体业务权限和编号仍须用「验证查询」确认。列表显示最近查询检查的时间、状态和授权是否需要处理。检查结果只在进程中保留，重新绑定后清除。不保存查询内容、业务响应和上游报错正文。
- **下次调用自动续期** 表示令牌接近过期或已过期。仅在实际查询或执行写入时按需续期。共用同一授权的操作复用一次换取结果。预览流程不会请求授权服务。
- **授权异常** 时，先核对应用是否仍有效，再点「管理授权 → 检查并续期」。共用该授权的操作都会使用最新结果，短时间内的重复检查可能复用刚换取的令牌。续期失败后暂停使用失效令牌，十秒后可重试。若已更新密钥，请重新填写并授权所选操作。
- **手动令牌或撤销本项** 只影响当前操作。其他共用该授权的操作仍有效。如需彻底撤销，请同时在授权方停用或轮换凭据。写入异常仍要[先查原单](operations.md#核对写入结果)，续期不会重放业务写入。

### 通过企业网关接入金蝶、用友等系统

适用于企业已有 HTTP 网关的场景。ForgeMind 没有内置针对特定金蝶或用友版本的原生登录协议。由网关适配账套、组织、会话、权限与业务错误。管理员在「查看自定义接口接入方式」导入本企业 OpenAPI 文件，勾选实际需要的操作并启用令牌。在「连接授权」选择同一业务系统，确认真实地址后配置 OAuth 或手动令牌。

OAuth 模式限制为普通 HTTP 工具与同源授权服务。协议、主机和端口都必须一致，路径可选 `/oauth/token`、`/oauth2/token` 或 `/connect/token`。远程网关使用 HTTPS，HTTP 仅限本机回环演练。授权请求采用 `client_secret_basic` 和 `grant_type=client_credentials`，返回 JSON 需含 `access_token`、值为 `Bearer` 的 `token_type` 和以秒为单位的 `expires_in`。跨域认证中心、扫码登录和按最终用户委托的授权流程需要另行接入。

### 管理员接口

- `POST /api/tools/gateway` 首次传 `base_url` 和 `scenarios` 获取操作清单与 `revision`。确认时在原参数上加 `confirm: true` 和原 `revision`。存在待授权项时二选一传入 `token` 或 `managed: true`。全部已有授权时省略两者。确认时再次核对操作和授权状态，发生变化须重新检查。
- `PUT /api/tools/connection` 接收 `system`、`tool_ids` 与 `application`。系统标识为 `feishu`、`dingtalk`、`wecom` 或 `oauth2`，仅对选中的 1 至 64 个兼容操作生效。应用字段为 `client_id`、`client_secret`，网关还须指定 `token_url`，可传空格分隔的 `scope`。凭据只在确认可信的管理员会话中填写。
- `POST /api/tools/{id}/refresh` 检查该操作共用的应用授权。`GET /api/tools` 中的 `connection` 提供授权状态、剩余有效秒数、上次授权检查时间与共用操作数。`last_probe` 提供当前进程最近一次只读验证的结果。这些接口不返回访问令牌或应用密钥。
- 为飞书、钉钉、企业微信安装预置操作时，可向 `POST /api/tools/presets` 传入同样的 `application` 参数，不能同时提供手动令牌。

**登记预置操作**　`GET /api/tools/presets` 返回系统和操作列表。`POST /api/tools/presets` 只接受单个系统的指定操作，整批登记成功才设置令牌。下面示例登记只读查询，令牌可稍后在界面设置。

```json
{"system":"register","origin":"http://127.0.0.1:18873","actions":["request"]}
```

**飞书部门范围**　登记 1 至 64 个允许共享的开放部门编号，使用 `od-` 开头的 `open_department_id`。下方是格式示例，接入时请换成实际编号。查询时从清单选择一项，流程只会得到匹配的部门名称和编号。

```json
{"system":"feishu","actions":["feishu_department"],"department_ids":["od-example"]}
```

**企业微信部门范围**　安装时列出 1 至 64 个不同部门编号，每个编号为不带前导零的 1 至 15 位正整数。飞书与企业微信的清单都会对设计者以及使用该选择框的申请人可见。只选择允许整个工作区共享的部门。已保存的范围固定，若需更换请先停用旧授权，核对依赖流程再重新接入。

```json
{"system":"wecom","actions":["department","wecom_member"],"department_ids":["8","12"]}
```

核对成员时填写 `userid` 和 `department_id`。账号支持 1 至 64 位英文字母、数字、点、下划线、连字符或 `@`。请求按账号查单个成员，ForgeMind 再核对返回的账号与主部门。主部门不匹配、不可见或状态未知时不返回成员数据。只在 `status` 等于 `ACTIVE` 时走「已激活」分支。其余值为 `DISABLED`（已禁用）、`INACTIVE`（未激活）和 `LEFT`（已退出）。账号激活不代表已经完成入职，正式运行的输入和结果会保存在运行记录里。

企业微信的手动令牌须逐项设置，应用授权可以共用。企业标识和应用密钥按协议在官方 `/cgi-bin/gettoken` 查询串中发送。查询部门或成员时，服务端只向 `qyapi.weixin.qq.com` 的 `/cgi-bin/department/get` 或 `/cgi-bin/user/get` 添加访问令牌。请在出口审计系统屏蔽 URL 查询串。应用不跟随重定向，不使用系统代理，不自动重试。只接受 HTTP 200、JSON、`errcode=0` 且业务字段核对通过的结果。请同时在企业微信限制自建应用的通讯录可见范围。

## 维护已接入的操作

| 任务 | 操作和边界 |
| --- | --- |
| 给系统起名 | 按协议、主机、端口分组。名称仅用于展示，核对时仍看实际目标地址。同域下有多个业务系统时请核对路径和操作，不要仅凭组名授权 |
| 为多个操作授权 | 在同一来源下勾选使用相同令牌和鉴权方式的操作再确认。手工令牌只在进程内存中保存，重启后需要重新配置。服务器托管操作须先解除托管才能更换授权 |
| 验证查询 | 管理员输入获准查询的编号后发送一次真实查询。飞书多维表格使用限定的只读 POST，其余预置查询使用 GET。会显示状态、耗时和字段匹配情况。只读验证不会尝试写入或调用 MCP，重启服务或更换该操作的授权会清除验证状态 |
| 找出连接问题 | 查看「待授权」「验证未通过」。对照业务系统确认权限、地址和编号。部分字段匹配时，仍应检查后续步骤依赖的字段是否齐全 |
| 返回设计器 | 从「连接与授权」进入后，可调整勾选再继续原对话。预览核对读写顺序、传递字段及审批后才执行的操作 |

**系统与验证接口**　`PUT /api/tools/system` 传 `tool_id`、`origin` 和 `name`。批量登记使用 `PUT /api/tools/tokens`，传 `origin`、`tool_ids` 和 `token`，空令牌为撤销。一次最多 64 个操作，全部校验通过后再更新。`POST /api/tools/{id}/probe` 的 `input` 是字符串，多参数操作使用序列化后的 JSON。按 `ok`、`kind` 和 `http_status` 判断结果。探测接口不会返回业务正文。

## DSH 专用网关

库存助手可以读取企业 ERP 或 SQLite 库存快照。CRM 支持按客户编号查询。企业库存和审批使用下文约定的网关接口，具体厂商的字段、签名、身份和账务规则由网关适配。接入前请先与 ERP、CRM 负责人核对契约并在沙箱验证。

## 选择数据源

| 目标 | 选择 | 数据与权限 |
| --- | --- | --- |
| 在不改业务系统的情况下查看缺口 | SQLite 库存快照 | 只读。仅 `readers` 中的管理员、编辑可查当前租户的库存 |
| 提交调拨或采购审批 | ERP 网关 | 授权管理员、编辑发起申请，授权管理员、审核员按岗审批，原单与回执由 ERP 保存 |
| 跟进交期、分批验收 | 支持采购履约的 ERP 网关 | 采购员按原单更新交期，仓管员登记合格和拒收数量，ERP 过账并留存收货回执 |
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
| `GET /orders` | 返回 `{"items":[…]}`，仅含当前成员有权查看的订单。编辑可查本人申请及获单独授权的采购单 |
| `GET /orders/{runId}` | 按业务单号查最新状态和回执 |
| `GET /orders/by-request/{requestId}` | 提交后未拿到单号时，申请人按原请求号查回 |
| `POST /orders/{runId}/decision` | 核对权限、阶段和幂等键，处理本次决定，返回更新后的订单对象 |
| `POST /orders/{runId}/track` | 可选。采购跟进交期，返回追加本次跟进记录的完整订单 |
| `POST /orders/{runId}/receive` | 可选。仓库登记一张送货单，返回包含本次入库回执的完整订单 |

客户编号、单号及请求号只使用 ASCII 字母、数字、下划线、短横线和点，最长 128 字符，首字符不能为点。每个列表最多 500 条，超限时拒绝整批，避免用不完整数据生成建议。没有分页拼接。错误可用 401、403、404、409、412 表示凭据失效、权限不足、未找到、冲突或前置条件变化，网关错误正文不会原样转发到浏览器。

### 库存与建议

```json
{
  "items": [
    {
      "sku": "HDMI-2M", "name": "HDMI 高清线 2 米",
      "east": 3, "west": 9, "minimum": 8, "reserve": 8,
      "unitCents": 3900, "revision": "v8",
      "pending": false, "ordered": false, "inbound": 0,
      "demand": {
        "sales": [3, 2, 4, 3, 2, 3, 4],
        "leadDays": 3, "safety": 3, "pack": 1, "supplier": "远达线材"
      }
    }
  ]
}
```

数量为非负整数，金额为人民币分，无有效报价时可将 `unitCents` 设为 `null`。SKU 在同一响应内不区分大小写且须唯一。影响建议的库存、销量、报价、供应商、交期、包装、在途和占用等变化时，网关须更新字符串 `revision`。

- `demand` 可选。提供时，`sales` 填最近连续 1 至 90 天每日实际销量，零销售日也要填 0。`leadDays` 为采购交期天数，`pack` 为最小整包件数，二者为正整数。`safety` 为额外安全量，`supplier` 为非空供应商名称。
- 东仓目标库存取 `minimum` 与 `ceil(sum(sales) × leadDays / sales.length) + safety` 中的较大值。缺少 `demand` 时只用 `minimum`。扣除东仓现货 `east` 和已知在途量 `inbound` 后得到净缺口，最低为 0。
- 若西仓保留 `reserve` 后足够调出，按净缺口调拨。否则整批采购，按 `pack` 向上取整，缺省每包 1 件。上例日均销量 3 件，目标 12 件，东仓缺 9 件，西仓只能调出 1 件，建议采购 9 件，金额 351 元。
- 已下单时可附带 `"inbound": 9, "expectedDate": "2026-05-31"`。在途量大于 0 时 `ordered` 必须为真。预计到货日期使用真实日历日期 `YYYY-MM-DD`。不支持在途明细的网关仍须返回全局占用标志。

**ERP 必须为每行返回 `pending` 和 `ordered`。** 两个字段覆盖该租户、目标仓库和 SKU 下所有成员的申请。`pending` 表示已有审批或执行中的补货单，`ordered` 表示已下采购单且仍有在途数量。只接受 JSON 的 `true` 或 `false`。缺失、为空或类型错误时，ForgeMind 拒绝整批数据。任一字段为真时暂停生成可提交的补货建议。

即使申请人看不到同事的原单，库存接口仍应反映该单占用。请勿在库存响应里附带他人的身份或单号。可见单号从按权限过滤的订单列表获取，不能用该列表代替全局占用检查。

### 提交和审批

提交仅创建待审批申请。调拨使用 `method: "transfer"` 且省略 `totalCents`。采购提交的 `totalCents` 是整单金额。ERP 网关必须在一个原子事务内处理以下事项。

1. 按认证租户和 `requestId` 唯一登记，请求头 `Idempotency-Key` 须与正文请求号一致。重复请求只有在原申请人、SKU、版本和业务参数全部一致时才可返回原单。申请人或参数不同则拒绝。
2. 对相同租户、目标仓库和 SKU 串行检查当前 `revision`，确保同一版本最多用于一次建单。同时检查所有在审、执行中和在途采购。即使更换了请求号、申请人或版本，也不能绕过仍有效的占用。版本失效或存在占用时返回 409 或 412。
3. 重新核对权限、报价、库存、保留量、数量、金额和预算。创建待审批单、登记占用、推进版本与保存回执须同时生效。若 ERP 支持多组仓库，还须将仓库组合纳入唯一范围。
4. 采购下单时将 `pending` 占用原子转换为 `ordered` 占用。全部合格入库或确认取消后才能解除在途占用。调拨完成时同步变更实物库存与占用。拒绝、撤回或确认无业务写入的失败可释放占用。占用变化须更新版本，结果未知时先查原单。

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

### 采购跟进与到货入库

采购单的 `status: "completed"` 表示 ERP 已下单，`reference` 为采购单号。此时东仓现货保持不变。支持后续操作的网关在审批回执、订单列表和详情的同一订单内附带 `fulfillment`。初始版本为 1，`remaining` 等于采购量，`received` 和 `rejected` 为 0，状态为 `ordered`，两份历史为空。旧网关可省略该对象，仍能查单和审批，无法在 ForgeMind 跟进或登记入库。

管理员、审核员、编辑都需要独立的 ERP 授权。网关按当前成员对本单的权限返回 `canTrack` 和 `canReceive`，只有布尔值 `true` 放行。每次写入前 ForgeMind 以此成员身份回读原单，网关写入时仍须复验。编辑查看其他人提交的采购单及完整审批历史，需要上述任一授权，或在 `fulfillment` 内显式返回 `canView: true`。

收齐时网关可同时关闭两项操作权限。若省略 `canView`，受委派的编辑仍能拿到自己本次收齐的回执，后续查单需网关保留 `canView: true`。订单列表应同步按此规则过滤。

**采购跟进**。在 `POST /orders/order-901/track` 提交最新承诺日期，交期未变时须填写跟进情况。

```json
{
  "runId": "order-901", "requestId": "track-901-1", "version": 1,
  "expectedDate": "2026-06-01", "note": "供应商确认分批送货"
}
```

**仓库验收**。一张送货单对应一次 `POST /orders/order-901/receive`。合格数和拒收数均为非负整数，合计至少 1 件，不能超过当前待收数量。拒收须注明原因，可整批拒收。送货单号去首尾空格后最多 80 字，同一采购单按 Unicode NFKC 规范化后忽略首尾空格和大小写查重。备注最多 500 字。

```json
{
  "runId": "order-901", "requestId": "receive-901-1", "version": 2,
  "deliveryNo": "DN-001", "accepted": 4, "rejected": 1, "note": "一件插头损坏，请补送"
}
```

两个接口都返回完整订单，顶层 `requestId` 始终是原申请号。下例仅展示这两次操作后仓管员看到的 `fulfillment`。采购量 9 件，合格入库 4 件，拒收 1 件待补送，连同尚未送达的 4 件仍有 5 件待收。

```json
{
  "supplier": "远达线材", "expectedDate": "2026-06-01", "version": 3,
  "status": "partial", "received": 4, "remaining": 5, "rejected": 1,
  "canView": true, "canTrack": false, "canReceive": true,
  "updates": [
    {
      "requestId": "track-901-1", "user": "chen", "at": 1780000020000,
      "expectedDate": "2026-06-01", "note": "供应商确认分批送货"
    }
  ],
  "receipts": [
    {
      "requestId": "receive-901-1", "user": "lin", "at": 1780272000000,
      "reference": "GR-901-1", "deliveryNo": "DN-001",
      "accepted": 4, "rejected": 1, "note": "一件插头损坏，请补送",
      "before": 3, "after": 7
    }
  ]
}
```

网关须在同一事务内完成以下操作。

1. 核对原单、登录人、权限、请求体与路径中的 `runId`。履约操作使用独立 `requestId`，限 1 至 64 个 ASCII 字母、数字、短横线或下划线，须与 `Idempotency-Key` 相同。按租户去重，只有同一操作人、原单、动作、原版本和参数相同才能返回原回执，冲突返回 409。
2. 对新操作核对未收齐的采购单及当前 `version`。保留采购单号、供应商、金额、数量、审批历史及全部已有事件，每次只向相应数组末尾追加一条当前操作人的记录，`version` 加 1。事件 `at` 用 Unix 毫秒，按发生时间递增，不能早于采购复核。只跟进时更新交期，库存保持不变。
3. 收货时生成本单内唯一的入库凭证号 `reference`。记录本次事务的东仓现货 `before` 和 `after`，两者差值等于本次合格数量。同步更新累计合格量、累计拒收量、库存版本、在途和占用。`remaining = quantity - received`。拒收不入库，补送使用新送货单号。
4. 未收到合格品保持 `ordered`，部分入库为 `partial`。累计合格量等于采购量后转为 `received`，释放占用并停止跟进和收货。

超时或收到异常回执时，先用 `GET /orders/{runId}` 查本次操作的 `requestId`，保留原请求号和原参数。旧状态回显、篡改历史、数量失衡或操作人不符均不会被当作成功。网关应支持查回已提交的结果，避免重复过账。

## 飞书通知范围

工作流审批和自动化完成通知复用 [ForgeMind 的飞书机器人配置](automation.md#发送群通知)。独立 ERP 申请不会自动推送到群。上线前请确认接收群、数据可见范围、审批职责和消息授权，沙箱联调可保持通知关闭。
