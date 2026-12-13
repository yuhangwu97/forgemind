# 用 JSON 调用多参数接口

[示例接口文档](../examples/parameters.yaml) 包含按仓库查询库存、修改订单两个操作。使用普通工具节点即可完成练习，无需配置模型。请只使用虚构数据，ForgeMind 会保存运行输入和审批内容。

## 本机试跑

1. 在项目目录执行 `python3 -B examples/business-api.py`。示例服务监听 `http://127.0.0.1:18793`，按 Ctrl+C 停止并清空模拟数据。端口占用时可加 `--port 0`，将终端打印的完整地址填到导入窗口的「服务器前缀」。
2. 打开「业务工具 → 导入 OpenAPI」，选择 `examples/parameters.yaml`，点击「预览操作」。勾选两个操作，展开「查看字段与类型」核对参数，保留完整响应，点击「导入所选工具」。
3. 在「查询仓库库存」旁点击「创建工作流」。用下面的 JSON 替换试运行框中的样例，发送后查看返回的 `data.available`，应为 `12`。

```json
{
  "path": {"warehouse": "east"},
  "query": {"id": 42, "labels": ["sale", "retail"]}
}
```

这次请求为 `GET /stock/east?id=42&labels=sale&labels=retail`。也可输入 `{"warehouse":"east","id":42,"labels":["sale","retail"]}`，系统会按字段名分配参数。

## 核对并批准一笔写入

回到「业务工具」，在「修改订单」旁点击「创建工作流」。发送以下内容，打开待审批请求。

```json
{
  "path": {"account": "east", "order": 13},
  "query": {"notify": false},
  "body": {
    "recipient": {"name": "示例客户", "note": null},
    "items": [
      {"sku": "S1", "qty": 3},
      {"sku": "S2", "qty": 4, "status": "ready"}
    ]
  }
}
```

预览应显示 `PATCH /accounts/east/orders/13?notify=false` 和实际 JSON 正文。第一项的 `status` 会补为 `new`，第二项保留 `ready`。数值、布尔和空值保持原类型。

- 点击「拒绝」会结束运行，接口不会收到写入请求。
- 点击「通过并执行」后，示例服务会在内存中登记一次变更，首次返回的 `data.id` 为 `C-001`。打开 [本机变更记录](http://127.0.0.1:18793/order-changes) 核对结果。使用其他端口时请同步更换地址。
- 每次运行都会使用单独的 `Idempotency-Key`。遇到超时或中断，先核对外部结果，同一业务操作重新发起运行会得到新的键。

## 接入自己的服务

导入预览只在本机解析 JSON 或 YAML。注册工具和生成审批预览都不需要业务服务在线。**GET 试运行和批准写入会请求实际地址**。先在测试环境核对地址、参数和响应，再接入生产服务。示例服务不会向真实用户发送通知。

在「注册 HTTP 工具」中勾选「按 JSON 字段映射多个参数」也可手动定义映射。下面的示例适用于 `GET /stock/{warehouse}`。直接通过本地工具 API 注册时，将同一对象放入 `request_schema`，不要同时设置 `input_field`、`body_template` 或启用 `path_param`。

```json
{
  "path": {
    "type": "object",
    "properties": {"warehouse": {"type": "string"}},
    "required": ["warehouse"]
  },
  "query": {
    "type": "object",
    "properties": {
      "id": {"type": "integer", "minimum": 1},
      "labels": {"type": "array", "items": {"type": "string"}, "explode": true}
    },
    "required": ["id"]
  }
}
```

- 一个参数组直接接收该组的 JSON。多个组建议按 `path`、`query`、`body` 分组。同名字段必须分组。上一节点也可以输出符合该结构的 JSON 文本。原有单字段工具继续接收普通文本。
- `path` 接收必填标量，每个占位符应独占一个路径段。路径值不可包含斜杠、反斜杠、百分号、点段或控制字符。`query` 支持标量或一维标量数组，默认重复参数名，`explode: false` 使用逗号分隔。
- POST、PUT、PATCH 可带嵌套对象或数组请求体。支持具名字段、必填项、基础类型、枚举、标量默认值、常量、可空值、数值上下界和字符串长度。未知字段、错误类型、缺少必填项会在调用前拦截。
- 支持文档内 `$ref` 和字段互不重复的对象 `allOf`。不解析远程引用、递归结构、任意键字典、联合分支、动态请求头、文件上传或表单。映射最多 10 层、128 个结构节点、24 KiB，每个输入数组最多 256 项。具体业务约束仍由目标服务校验。
- 只连接可信的 HTTPS 或本机回环 HTTP。令牌单独设置，避免将凭据放入文档、字段默认值、工作流或试运行文本。需要单个响应字段时，可将「响应提取位置」设为 `/data/available` 或 `/data/id`。
