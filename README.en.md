# ForgeMind Studio 0.6.0

[Website](https://yuhangwu97.github.io/forgemind/) · [中文文档](README.md) · [Examples](examples) · [Release history](https://github.com/yuhangwu97/forgemind/releases)

Build AI workflows around existing APIs. Import OpenAPI and Swagger, connect remote MCP tools, search documents and inspect proposed writes before approval. Rust serves the visual editor and stores workflows, runs and conversations in SQLite. The interface supports English and Simplified Chinese.

![A two-step workflow mapping typed customer data into JSON in ForgeMind](docs/workspace.png)

## Run locally

Install a current stable Rust toolchain and a C compiler. No model or API key is required for your first workflow.

```sh
git clone https://github.com/yuhangwu97/forgemind.git
cd forgemind
cargo run --locked -- start
```

Open [Studio](http://127.0.0.1:18788), choose **English** in the sidebar, then open **Templates**. Choose **Normalize customer data** and create a draft. Send the sample JSON to extract an account name, tag array and seat count. Inspect the JSON output and trace. Switch language before editing because the page reloads. Saved content stays in its original language.

## Deploy for a team

From a checkout with Docker Compose installed, run `docker compose up -d --build`. Wait for `docker compose ps` to show a healthy service. In a trusted terminal, run `docker compose exec studio cat /data/admin.token` to retrieve the private admin token. Sign in at [Studio](http://127.0.0.1:18788/). Use `export FORGEMIND_PORT=18988` before running Compose if 18788 is already in use.

Go to **Team** to issue individual tokens. New tokens are shown once. Revoked accounts lose access on the next request. Browser sessions expire after 12 hours or a restart. HTTP clients send `X-ForgeMind: 1` and `Authorization: Bearer <personal-token>` on API calls. For the local stdio MCP bridge, set `FORGEMIND_ACCESS_TOKEN` and run `forgemind mcp`.

| Role | Access |
| --- | --- |
| Administrator | Configure models, tools, credentials, members and automations. Publish, review and manage runs. |
| Editor | Read shared tools and documents, edit and test drafts, use published apps, view personal runs. |
| Reviewer | Inspect all approval requests and related run details. Approve or reject. |
| Runner | Use all published apps, manage personal chats and check personal approval receipts. |

Compose binds to host loopback. A named volume persists `/data`. For other hosts, configure a TLS reverse proxy that preserves Host and set `FORGEMIND_ORIGIN` to the exact HTTPS origin, for example `https://studio.example.com`. Keep the service port private. Native team mode uses `FORGEMIND_TEAM=1` with a separate `FORGEMIND_HOME`. After team mode is enabled for a workspace it cannot be reopened anonymously. This is one shared workspace. Use separate instances for independent tenants.

## Try the business API

Use the native Studio for the following loopback examples. In Docker, localhost points to the container. Use HTTPS endpoints reachable by the container for your own services.

1. In a second terminal in the checkout, run `python3 -B examples/business-api.py`. It listens on `127.0.0.1:18793` and keeps fictional tickets and order changes in memory.
2. In [Business tools](http://127.0.0.1:18788/#tools), load the bundled definition or upload [business-openapi.yaml](examples/business-openapi.yaml). Preview, select all three operations and import the tools. Keep the response pointers empty.
3. Use the order and inventory template. Bind `订单查询` followed by `库存查询`. Create a draft and send `FM1024`. The first result supplies `SKU-7`. The second returns 12 available units.
4. Use the sales lead template. Bind `创建客服工单`, create a draft and send the prefilled sample. Review the request in [Human review](http://127.0.0.1:18788/#approvals). Inspect the [ticket list](http://127.0.0.1:18793/tickets) before and after approval.
5. To try MCP, connect to `http://127.0.0.1:18793/mcp`. Inspect `stock_lookup` and its `sku` argument. After verifying that the practice tool is read-only, enable read access, register it and bind it to the stock report template. Test with `SKU-7`.

### Multiple parameters and nested writes

Import [parameters.yaml](examples/parameters.yaml) and create a workflow from `修改订单`. Send this JSON. Verify the PATCH URL and the exact body in Human review. Check [order changes](http://127.0.0.1:18793/order-changes) after approval.

```json
{
  "path": {"account":"east","order":13},
  "query": {"notify":false},
  "body": {
    "recipient": {"name":"Sample customer","note":null},
    "items": [{"sku":"S1","qty":3},{"sku":"S2","qty":4,"status":"ready"}]
  }
}
```

Fields with unique names can also be supplied in a flat object. Supported shapes include typed path parameters, query arrays, nested JSON objects and arrays, local references, scalar defaults and enums. Recursive definitions, arbitrary dictionaries, remote references, multipart forms and uploads are outside the supported subset. See [mapping details](docs/parameters.md).

### Continue a task

Set an OpenAI-compatible endpoint and a model supporting tool calls in Model provider. Use **New chat** in the test panel or published app. A model can see up to eight successful turns within a 6,000-character budget. Each conversation allows 40 turns. Pending approvals block follow-up runs. Conversations are scoped to the user, workflow, version and publication. Deleting a conversation leaves run records intact.

For a published workflow, POST `{"version":1}` to `/api/published/{id}/conversations`. Send the returned ID as `conversation_id` alongside `question` to `/api/published/{id}/run`. Omit it for an independent question. GET or DELETE `/api/published/{id}/conversations/{conversation_id}` to inspect or clear the chat. For drafts replace `published` with `flows`.

### Automate a published version

In **Automations**, create a webhook, an interval of 1 to 10,080 minutes, or a daily trigger in UTC+8. For a webhook, save the generated secret once. POST `{"question":"invoice"}` to its `/hooks/{id}` URL with `Authorization: Bearer <hook-secret>`, `Content-Type: application/json` and a unique `Idempotency-Key`. Reuse the same key for the same event. Republishing invalidates the trigger. Missed schedules coalesce into one run on restart. Keep Studio running.

Set `FORGEMIND_FEISHU_WEBHOOK`, `FORGEMIND_DINGTALK_WEBHOOK` or `FORGEMIND_WECOM_WEBHOOK` to enable group notifications. Feishu and DingTalk support optional signing secrets ending in `_SECRET`. Select a channel when creating the trigger. The default sends status only. Only include results for authorized groups. See the [automation guide](docs/automation.md).

## Boundaries and checks

- Personal mode trusts local processes. Keep native apps on loopback. Models and business tools can receive data even during test runs. Only enable automated access for verified read-only tools.
- Published workflows use the current contents of their document scope. Inputs, snapshots and source passages may persist after deleting the original files. Back up the entire stopped workspace before upgrading. Tool credentials stay in memory and must be restored after a restart.
- Writes require an approval immediately before the tool. If an accepted write times out or a process stops, verify the external state before resubmitting.
- Run `sh scripts/test.sh` with Python 3 and Cargo. With Chrome and Playwright, run `node tests/workspace.cjs` and `node tests/automation.cjs` after building. The optional model suite also requires a local chat endpoint.

Source is public. No project license has been added. Third-party notices remain with their respective components.
