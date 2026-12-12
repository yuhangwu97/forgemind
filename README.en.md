# ForgeMind Studio

[中文文档](README.md) · [Examples](examples) · [Release history](https://github.com/yuhangwu97/forgemind/tags)

A local Rust workflow editor for document search, AI agents and human-reviewed business operations. The binary serves its own web UI on loopback and stores documents, workflow versions and run history in SQLite. The current UI is in Simplified Chinese.

![A stock lookup, field mapping and typed JSON response in ForgeMind](docs/inventory.png)

## Start locally

Install a current Rust stable toolchain and a C compiler. No model, Node.js or Docker is needed for the first example.

```sh
git clone https://github.com/yuhangwu97/forgemind.git
cd forgemind
cargo run --locked -- start
```

Open [the template library](http://127.0.0.1:18788/#templates), pick **客户数据标准化** (normalize customer data) and click **创建草稿**. Send the prefilled sample to flatten a nested JSON document. The array and the number retain their original types. Open the workflow's YAML view to inspect the mapping.

## Connect a service

1. In a second terminal in the same checkout, run `python3 -B examples/business-api.py`. The example listens on `127.0.0.1:18793` and stores fictional tickets in memory.
2. In [业务工具](http://127.0.0.1:18788/#tools), load the sample definition or import [business-openapi.yaml](examples/business-openapi.yaml). Preview the operations, check all three and keep the response pointers empty. Click **导入所选工具** to register them.
3. Open **订单库存回执** and bind the order lookup followed by the inventory lookup. Click **创建草稿** and send `FM1024`. The first response supplies SKU `SKU-7` and the second returns 12 available units. Unknown orders take a separate path.
4. Choose **销售线索登记** and bind the ticket creation tool. Click **创建草稿** and send the prefilled sample. Review the proposed request in [人工审批](http://127.0.0.1:18788/#approvals). Approve or reject it, then inspect the [practice tickets](http://127.0.0.1:18793/tickets).
5. To try MCP, connect to `http://127.0.0.1:18793/mcp`. Inspect `stock_lookup` and its `sku` argument. After verifying this practice tool is read-only, enable the read-only checkbox, click **注册工具** and bind it to **库存报告**. Create a draft and send `SKU-7`.

For model-based routing, set an OpenAI-compatible chat endpoint and a model supporting function calls in **模型服务**. The **多工具查询助手** example can choose between registered read-only tools, use one result in the next call and stop early. For predictable routing use the fixed order example above. See the [Chinese reference](README.md) for the Apple Silicon model setup, retrieval settings, input limits and HTTP contract.

## Operating boundaries

- Run on a trusted single-user computer. Local clients share access. Keep the Studio port private. HTTP tools and external models may receive business data, even during a test run.
- Bearer credentials are held in memory. Re-enter them after restart. Do not put credentials into a URL, template or prompt. Inputs, approvals, outputs and document excerpts can persist in the local database.
- MCP uses Streamable HTTP for outbound calls. Tools default to requiring approval. Only grant unattended access to verified read-only operations. Studio also exposes published workflows to MCP clients over stdio with `forgemind mcp`.
- Writes require an approval node immediately before the tool. A workflow can have one approval gate. If an accepted write times out or the process stops, verify the external state before submitting another run.
- `FORGEMIND_HOME` selects the data directory. `FORGEMIND_PORT` overrides the Studio port. `FORGEMIND_APPROVER_TOKEN` enables an optional reviewer passphrase. This does not establish separate user accounts.
- Run `sh scripts/test.sh` with Python 3 and Cargo for the Rust and isolated integration suites. The optional browser suite also needs Chrome, Playwright and a local chat model.

Source is public. No project license has been added. Third-party notices remain with their respective components.
