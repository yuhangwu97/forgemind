[![ForgeMind · AI Workflow Studio](docs/forgemind.svg)](https://yuhangwu97.github.io/forgemind/?lang=en)

<div align="center">

# Turn a team process into an app

**[Try the interactive demo](https://yuhangwu97.github.io/forgemind/?lang=en#demo)** · [Explore the editor](https://yuhangwu97.github.io/forgemind/workflows.html#edit-demo) · [Run locally](#run-locally) · [Read the guide](docs/studio.en.md) · [中文](README.md)

</div>

**Seven requests, four venues and one missing quote.** Open the event dashboard and select **Needs attention** to find the request. The applicant can submit a correction while the manager follows the next approval on the board.

**ForgeMind is a self-hosted workspace for business apps.** Describe a process and refine the suggested fields, review stages and pages. Preview what each role can see before publishing. An administrator can connect your systems and limit access to specific operations, including selected columns in a Feishu Base table.

![An event supplies app with seven requests and a breakdown by venue](docs/app-overview.png)

For [employee onboarding](docs/delivery.md), ship a laptop only to remote hires. Schedule training after the required handoffs are complete. Open the original request to check deadlines, skipped tasks and receipts.

[Try the contract check →](https://yuhangwu97.github.io/forgemind/?lang=en#demo) The demo runs entirely in your browser with sample data. No account, install or model key required.

## Build an app for your team

**Start with an [internal request](docs/applications.md).** In the business workspace, choose **New internal app** and try the supplies example. Use local suggestions to draft a form, add priced items and evidence references, and choose reviewers. Preview the totals before you publish. Approval produces an internal receipt. Purchasing remains a separate step.

**Choose who sees each field.** In [Records and detail](docs/team.md#台账权限与历史进度), select list columns and arrange the details. By default, applicants can browse their own records and administrators can browse all records. An administrator can approve sharing selected fields with colleagues in the same department. Item lists and evidence references are excluded from department sharing. After a new release, applicants who still have access can check the progress of earlier requests in read-only mode.

**Connect a business system.** In the [connector marketplace](docs/connectors.md#免写接口的六个预置连接器), an administrator can authorize Feishu, DingTalk or WeCom and verify a read operation. Start a workflow from the verified query. For example, look up a department in Feishu or check an approval in DingTalk.

## Take an expense claim from form to finance

On a Mac with Node.js 24.9 or newer, open `启动三场景演练.command` from the Apple Silicon preview or a source checkout with the Rust toolchain. The [local walkthrough](docs/department-services.md) covers expenses, customer service and onboarding. The sandbox writes to a local ledger and a separate task service. It never contacts customers, pays invoices or provisions accounts. The linked setup guides are in Chinese.

1. **[Design the form](docs/forms.md).** Group the invoice and cost center fields. Ask for a route only when someone drove. Preview the form on desktop and mobile. Review-only answers stay in the application record and are excluded from connector requests.
2. **[Set up actions after approval](docs/delivery.md).** Add a posting task, require confirmation of completion, then put archiving in the next group. Test the flow in the sandbox before publishing. Once reviewers approve and the expense system returns a claim ID, ForgeMind creates the posting task. Archiving waits for confirmation from finance, even after the deadline. You can schedule up to six tasks, with up to three in parallel per group.
3. **[Follow up across days](docs/delivery.md#如何跨天跟进).** Check which tasks need confirmation and which are overdue. An administrator can record evidence of completion, or a trusted system can [confirm a single task](docs/delivery.md#用外部系统确认一项办结).
4. **[Resolve an interruption](docs/delivery.md#回执不明确时怎样处理).** Open **Action history** and check the stopped step in the destination system. Record an existing receipt or, when eligible, retry just that step with the original request ID after confirming that nothing was written or is in flight.

**Connecting your own systems?** An administrator can [connect a compatible gateway](docs/connectors.md#按场景接入业务网关) and verify the two lookups for the selected app. Use the [business gateway contract](examples/department-gateway.yaml) for lookups and the main record, then authorize the [task endpoints](examples/operations-gateway.yaml) separately. The examples point to local services. Use approved HTTPS endpoints and validate writes in an isolated environment before release. Studio trial runs can write to the connected systems after approval.

## Explore other workflows

**Catch a mismatched contract before it reaches a reviewer.** Describe the process to the workflow advisor, choose the available operations and try two different project IDs with a positive service balance. The preview explains why the request stops, without calling either system. During a run, independent lookups can run in parallel. Editors can request release to a team and administrators can review the impact before publishing. [Walk through the contract example](docs/execution.md) (Chinese).

**Follow one request across three systems.** Start with an incomplete brief and answer guided questions about lookups, conditions, field sources and reviewers. Route a qualifying request to the applicant’s manager, then require everyone on a joint review to sign. After delivery is created, carry its ID into a separately approved follow-up. Both receipts stay linked. The [guided setup](docs/designer.md#需求只说了一半也能继续) works without a model. The [connector catalog](docs/connectors.md) includes presets for Feishu, DingTalk, WeCom and three business services. Administrators supply credentials and access scopes.

**[Connect a customer register to a delivery system](docs/designer.md#跨系统办理客户需求)** · Choose a lookup and a write in Connectors. Describe the task, then add “Approval order: Account manager → Delivery lead” in the next turn. Assign separate reviewers in a team workspace. Applicants can reopen their requests and check the resulting ticket ID. If the write fails, verify the destination before recording an existing ticket or restarting review on the same request.

## What could your team run?

| Team | Example |
| --- | --- |
| Sales | [Extract a lead](examples/sales-intake.yaml), review the company and seat count, then create a ticket and return its ID. |
| Support | [Look up an order](examples/order-approval.yaml) and review a proposed response to a damaged parcel before opening a case. |
| People operations | [Find a passage in a handbook](examples/source-lookup.yaml), or connect a model to [answer from the text](examples/knowledge-router.yaml). |
| Finance | Install an expense or discount approval form, review the amount and keep a record of the decision. |
| Operations | [Trigger a published version](docs/automation.md) with a webhook or schedule and send a result notification. |
| Purchasing | Use the optional [DSH integration](docs/dsh.md) to review a restock request, track delivery dates and receive goods in batches. |

![The ForgeMind workspace with a natural-language designer, templates, an inbox and business apps](docs/studio-home-en.png)

## From a request to a running application

1. **Design.** Choose tools and describe the task, or start from [an example](examples/). Generating a preview does not call business tools.
2. **Revise.** Ask the editor to change a threshold from 5 to 10. [Compare the branches](docs/studio.en.md#edit-a-workflow-in-two-turns) on the same input before you save.
3. **Connect.** Import OpenAPI or Swagger, register HTTP or MCP tools and [pass typed values](docs/parameters.md) from one step to the next. With the [LoopForge API example](examples/project-delivery.yaml), a lookup supplies the project and title. A form collects the missing goal and acceptance criteria before review.
4. **Publish.** Share a fixed version as a web app, API or MCP tool. Keep editing your draft while colleagues use the published version. Inspect a run to find the failing step or the approval record.

<details>
<summary>See the conversational editor and the proposed changes</summary>

![Review changes to a workflow before saving](docs/topology-en.png)

[Interactive editor](https://yuhangwu97.github.io/forgemind/workflows.html#flow-demo) · [Design a workflow](docs/studio.en.md#design-a-workflow-from-a-sentence)

</details>

## Run locally

Install Git, stable Rust with Cargo and a C compiler. The frontend is embedded in the Rust executable. Workspace data lives in SQLite.

```sh
git clone https://github.com/yuhangwu97/forgemind.git
cd forgemind
cargo run --locked -- start
```

Open the [workspace](http://127.0.0.1:18788/) and select **Try an order**. Run `FM4096` for an immediate result, then `FM2048` to see the approval step. The practice tools run locally without a model or business credentials.

Choose **Use a template** to adapt a workflow, or **Describe a task** to design a new one. For AI drafting, answers or embeddings, [configure a model service](docs/model-routes.md).

<details>
<summary>Run a team workspace with Docker Compose</summary>

From the repository root, stop any instance using the same port or choose another port, then run the following commands.

```sh
docker compose up -d --build
docker compose ps
```

Once healthy, follow the [team setup guide](docs/studio.en.md#deploy-for-a-team) to get the administrator token and invite members with separate roles.

</details>

## Resources

[Workflow guide](docs/studio.en.md) · [Connectors](docs/connectors.md) · [Code map](docs/code-map.md) · [Troubleshooting](docs/operations.md) · [Issues](https://github.com/yuhangwu97/forgemind/issues) · [Releases](https://github.com/yuhangwu97/forgemind/releases)

**Scope.** The website uses simulated data. Studio trial runs can contact configured tools, and external models receive the inputs for their steps. Start with a test system. Internal approval forms record decisions only. Payments and refunds require a separate integration. The main branch is `0.10.0-dev`. The repository is publicly readable and currently has no project-level license.
