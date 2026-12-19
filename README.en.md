# ForgeMind Studio 0.10.0-dev

[Website](https://yuhangwu97.github.io/forgemind/) · [中文文档](README.md) · [Examples](examples) · [Release history](https://github.com/yuhangwu97/forgemind/releases)

ForgeMind brings replenishment, purchasing and warehouse receiving into one workspace. Review the suggested quantity, confirm a delivery date with the supplier and record each delivery against the purchase order. Workflow design, tools and administration live in a separate studio.

## From a stock shortage to receiving

In the macOS package, open `启动库存补货.command`. Alternatively, run `./scripts/start-dsh.sh` with Node.js 24.9+ and npm after stopping any instance on the same port. In the [replenishment desk](http://127.0.0.1:18788/#dsh), ask “Which items are low on stock? Suggest replenishment”. A fresh simulation recommends transferring 8 USB-C cables and buying 9 HDMI-2M cables for ¥351. Review the HDMI proposal in [Reviews & receiving](http://127.0.0.1:18788/#approvals). Sales of 21 in seven days, three days of lead time and three safety units give a target of 12. Only three units are available, so the buyer should ask for an earlier first shipment.

After purchasing and finance approve, use `PO-002` to record the supplier’s delivery date. Accept four units and reject one with a reason. East now has seven units and five remain outstanding. Accept the final five under a new delivery number. East now has 12 units. Reopen the order to check both receipts, stock changes and follow-up notes. The simulation records these actions locally.

The optional [DSH App SDK](https://github.com/yuhangwu97/dsh-app-sdk) integration saves simulated orders and inventory across restarts. The [app market](http://127.0.0.1:18788/#market) offers five additional internal approval workflows. The standalone Rust server still runs without Node.js. See [ERP, CRM, read-only snapshots and Feishu](docs/connectors.md) for enterprise integration.

See [enterprise applications and knowledge access](docs/dsh.md) and [per-workflow models and usage estimates](docs/model-routes.md) for configuration.

## Run a sample order

Open [Quick start](http://127.0.0.1:18788/#start) and select **Run this order**. The default order `FM4096` returns 8 units. Try `FM2048` to see a pause for approval at 2 units. Only approval creates a simulated ticket. Try `FM404` to see the workflow stop before inventory lookup.

The demo runs locally without a model. It saves a draft and a run record, adding missing practice tools for administrators. Later runs reuse an identical unpublished draft when available. Expand the raw result or inspect the workflow on the canvas.

## Diagnose a failure and compare versions

1. Create a **Normalize customer data** draft from [Templates](http://127.0.0.1:18788/#templates). Send `{"name":"Cedar","account":{"seats":12,"tags":["trial","design"]},"channel":"web"}`. This input deliberately puts `name` at the top level.
2. Open the failure in [Dashboard](http://127.0.0.1:18788/#dashboard) and select **Debug assistant**. Check the input format. If this is the expected shape, review the proposed change from `/account/name` to `/name`, select the option to fill in the original input, save the fix and send it manually.
3. Open [Versions](http://127.0.0.1:18788/#versions) in the toolbar. Compare the mapping, copy any saved version to an independent draft or restore an earlier version as a new draft. Published apps stay on their existing releases. Upgrades retain the current draft and active publication. Deleting a workflow removes its version history.

Local diagnostics work offline. **Ask AI** sends categories and generic troubleshooting guidance to the configured provider. Raw inputs, error messages and node names stay local. Model responses are advisory. Only the server can propose a specific change, and saving it requires confirmation.

Dashboard groups runs by creation date in UTC+8 over 7 or 30 days. Success rate and mean runtime cover succeeded and failed runs. Token totals exclude missing usage. The approval backlog includes requests from all dates. Admins see the workspace, editors see their own runs.

## Add a stock check and an approval branch

Open [AI design](http://127.0.0.1:18788/#designer), choose **Try AI editing**, review the order lookup and click **Save draft & start editing**. The starter uses local rules and simulated tools. Pick each suggested edit in turn and choose **Preview edit**.

> Add tool "练习 · 库存查询" after n1
>
> After n6 add a condition: if stock is below 10 require approval, otherwise output.

![A stock lookup, mapped SKU and conditional human review in one draft](docs/topology-en.png)

ForgeMind maps `/data/sku` to the stock lookup and compares `/available` to 10. Try **Swap branches of n10** and undo the last turn. Compare **Preview** with **Original**, inspect the diff and choose **Confirm & save**. Try `FM4096` for review, `FM1024` for direct output and `FM404` for a missing order. On other workflows use the step IDs shown in your editor.

[Try the offline simulation](https://yuhangwu97.github.io/forgemind/#flow-demo) · [Graph editing API](docs/editing.md#api)

## Edit a workflow in two turns

> Change the stock threshold to 10.
>
> Notify Feishu after approval.

![Two turns with a combined diff and a preview of the branch taken at eight units](docs/editing-en.png)

Open a saved order workflow and choose **AI edit**. To create your first draft, [try the order example](#design-a-workflow-from-a-sentence). Enter each request and choose **Preview edit**. Try a stock level of `8`. The current draft returns the stock level. The proposed draft pauses for review. You can undo a turn, refine the request or close the dialog to discard changes.

**Confirm & save** creates a new draft version of the same workflow. Published apps stay on their current revision. Test with `FM4096`. Approving a practice request sends a real group notice if the selected bot is configured. You can preview and save without a bot. See the [editing API](docs/editing.md#api) or [try the interactive website demo](https://yuhangwu97.github.io/forgemind/#edit-demo).

## Generate a draft

> Look up the order, then check stock using its SKU. If stock is below 5, create a support ticket after human approval. Otherwise return the stock level.

![A workflow generated by the local Qwen model, with variable mappings and a review before ticket creation](docs/designer-en.png)

## Run locally

The [code map (Chinese)](docs/code-map.md) links Studio actions to the corresponding browser modules, HTTP routes and database writes.

Install a current stable Rust toolchain and a C compiler. No model or API key is required for your first workflow.

```sh
git clone https://github.com/yuhangwu97/forgemind.git
cd forgemind
cargo run --locked -- start
```

Open [Studio](http://127.0.0.1:18788), choose **English** in the sidebar, then open **Templates**. Choose **Normalize customer data** and create a draft. Send the sample JSON to extract an account name, tag array and seat count. Inspect the JSON output and trace. Switch language before editing because the page reloads. Saved content stays in its original language.

## Design a workflow from a sentence

In a new workspace, choose **Preview design** in the test panel. You can also open [AI design](http://127.0.0.1:18788/#designer) and choose **Try order flow** followed by **Generate preview**. This example defaults to **Local rules** and adds any missing simulated tools for administrators. Inspect the field mappings and approval path. **Save draft & edit** creates an unpublished workflow. Pick an order number to fill the input, then send it to run the workflow.

| Send | Expected result |
| --- | --- |
| `FM2048` | Stock is 2. Review the outgoing request. Approve to get a simulated ticket number or reject to stop. |
| `FM4096` | Stock is 8. With the default threshold of 5 it returns stock. After changing the threshold to 10 it pauses for approval. |
| `FM1024` | Stock is 12. Return the result without opening a ticket. |
| `FM404` | No order found. Stop before inventory lookup. |

For your own task, select only the real tools you permit. The planner sends the request and selected tool metadata to your configured model. Omit private data from names, descriptions and instructions. It never executes business calls during planning. Missing or ambiguous fields can be resolved by entering a JSON Pointer next to the source tool. Review every mapping before running. One workflow can include one approved write, and the designer supports one strict numeric threshold. See [designer API](docs/designer.md#api).

## Find a workflow or a past run

Search by name or ID in the workflow switcher. Press `⌘S` or `Ctrl+S` to save changes in the canvas, YAML editor or agent settings. Regenerating a preview retains a custom name and test input. Save before leaving the page as previews live only in the open dialog.

[Run history](http://127.0.0.1:18788/#history) searches all visible runs before pagination, showing 50 results per page. Filter by status and search by ID, workflow name, owner or full question. Use `#12` for an exact run ID. Opening all failures from the dashboard preserves the time window and workflow. Select a run to inspect its answer, sources and trace. Existing workspaces build two indexes on first launch, which can take longer for large histories.

For API clients, `GET /api/runs` still returns up to 200 summaries. Set `limit` to 1–200 and pass the last ID as `before_id` to load older runs. The approval queue and reviewer view always include all open requests and up to 200 closed requests. Use `GET /api/state?scope=index` for just the documents and embedding progress.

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
- Run `sh scripts/test.sh` with Python 3 and Cargo. With Chrome and Playwright, run `node tests/topology.cjs`, `node tests/editing.cjs`, `node tests/designer.cjs`, `node tests/workspace.cjs` and `node tests/automation.cjs` after building. The optional model suite also requires a local chat endpoint.

Source is public. No project license has been added. Third-party notices remain with their respective components.
