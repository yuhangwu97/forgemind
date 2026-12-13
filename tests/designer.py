"""Draft workflows in isolated Studio workspaces, with loopback-only fixtures."""
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import secrets
from tempfile import TemporaryDirectory
from threading import Thread
from urllib.parse import parse_qs, urlsplit

from connectors import practice, tickets
from conversation import bearer, team
from smoke import HOST, ROOT, studio
from tools import decision, submit


CONDITIONAL = "输入订单号，查订单，再按商品编号查库存。库存低于 5 时，经人工审批创建客服工单，否则返回库存。"
ALWAYS = "输入订单号，查订单，再按商品编号查库存，最后经人工审批创建客服工单。"
ENGLISH = "Look up the order, check stock using its SKU, then create a support ticket after approval."
TOOL_KEY = "fixture-private-business-key"
MODEL_KEY = "fixture-private-provider-key"


def import_tools(app, url, guarded=False):
    spec = (ROOT / "examples/business-openapi.yaml").read_text(encoding="utf-8")
    operations = app.request("openapi/preview", dict(spec=spec, base_url=url))["operations"]
    by_path = {op["path"]: op["registration"] for op in operations}
    batch = [by_path[name] for name in ("/orders", "/inventory/{sku}", "/tickets")]
    if guarded:
        batch[0]["requires_token"] = True
    tools = app.request("tools/import", {"tools": batch})
    if guarded:
        app.put(f"tools/{tools[0]['id']}/token", {"token": TOOL_KEY})
    return [t["id"] for t in tools]


def check_graph(preview, ids):
    assert isinstance(preview["warnings"], list)
    nodes = preview["flow"]["graph"]["nodes"]
    tools = [n for n in nodes if n["kind"] == "tool"]
    assert [n["tool_id"] for n in tools] == ids
    assert [n["method"] for n in tools] == ["GET", "GET", "POST"]
    assert [n["next"] for n in nodes if n["kind"] == "approval"] == [tools[-1]["id"]]
    assert any(field["pointer"] == "/data/sku"
               for n in nodes if n["kind"] == "map" for field in n["fields"])
    return [n["id"] for n in tools]


@contextmanager
def serve(handler):
    with HTTPServer((HOST, 0), handler) as server:
        thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        thread.start()
        try:
            yield server, f"http://{HOST}:{server.server_port}"
        finally:
            server.shutdown()
            thread.join()


class Fixture(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, data):
        raw = json.dumps(data).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


class Planner(Fixture):
    """The same loopback host records any unexpected business request."""

    def do_GET(self):
        self.server.unexpected.append((self.command, self.path))
        self.send_error(404)

    def do_POST(self):
        if self.path != "/v1/chat/completions":
            return self.do_GET()
        payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.calls.append((self.headers.get("Authorization"), payload))
        message = {"content": json.dumps({"steps": self.server.steps})}
        self.reply({"choices": [{"message": message}], "usage": {"total_tokens": 42}})


def ai_preview():
    with TemporaryDirectory(prefix="forgemind-design-ai-") as home, studio(home) as app, serve(Planner) as (model, base):
        model.steps, model.calls, model.unexpected = ["t1", "t2", "t3"], [], []
        provider = dict(base=base + "/v1", model="workflow-fixture")
        app.put("provider", dict(provider=provider, key=MODEL_KEY))
        ids = import_tools(app, base, guarded=True)
        before = app.request("state")["flows"]
        request = dict(requirement=ENGLISH, mode="ai", language="en", tool_ids=ids, expected_provider=provider)
        stale = dict(request, expected_provider=dict(provider, model="other"))
        app.request("designer/preview", stale, status=409)
        assert not model.calls
        preview = app.request("designer/preview", request)
        assert preview["source"] == "ai" and preview["tokens"] == 42
        check_graph(preview, ids)
        model.steps = ["t1", "t99"]
        app.request("designer/preview", request, status=400)
        assert len(model.calls) == 2 and not model.unexpected
        for auth, payload in model.calls:
            assert auth == "Bearer " + MODEL_KEY and "tools" not in payload
            text = json.dumps(payload, ensure_ascii=False)
            assert all(value in text for value in ("t1", "t2", "t3", ENGLISH, "/data/sku"))
            assert all(value not in text for value in (HOST, MODEL_KEY, TOOL_KEY, *ids))
        assert all(value not in json.dumps(preview) for value in (HOST, MODEL_KEY, TOOL_KEY))
        assert app.request("state")["flows"] == before and not app.request("runs")
        model.steps = ["t1", "t2", "t3"]
        read = app.request("designer/preview", dict(request, requirement="Check an order. Do not create a ticket."))
        assert [n["method"] for n in read["flow"]["graph"]["nodes"] if n["kind"] == "tool"] == ["GET"]
        assert read["warnings"]
        assert not model.unexpected
        print("PASS: AI preview, bounded aliases, stale provider, unknown or unwanted writes, no calls or saved drafts")


def practice_flow():
    token = secrets.token_hex(32)
    admin = bearer(token)
    with TemporaryDirectory(prefix="forgemind-design-team-") as home, team(home, token) as app:
        def member(role):
            data = app.request("members", dict(name="user-" + role, role=role), headers=admin)
            return bearer(data["token"])

        editor, reviewer, runner = map(member, ("editor", "reviewer", "runner"))
        for who in (editor, reviewer, runner):
            app.request("designer/practice", {}, headers=who, status=403)
        assert not app.request("tools", headers=admin)
        installed = app.request("designer/practice", {}, headers=admin)
        assert [tool["input_field"] for tool in installed] == ["order", "sku", "text"]
        assert app.request("designer/practice", {}, headers=admin) == installed
        assert len(app.request("tools", headers=admin)) == 3
        ids = [tool["id"] for tool in installed]
        request = dict(requirement=CONDITIONAL, mode="local", language="zh", tool_ids=ids)
        app.request("designer/preview", request, status=401)
        for who in (reviewer, runner):
            app.request("designer/preview", request, headers=who, status=403)
        before = app.request("state", headers=admin)["flows"]
        preview = app.request("designer/preview", request, headers=editor)
        assert preview["source"] == "local" and preview["sample"] == "FM2048"
        order, stock, write = check_graph(preview, ids)
        assert app.request("state", headers=admin)["flows"] == before and not app.request("runs", headers=admin)
        fid = app.request("flows", {"flow": preview["flow"]}, headers=editor)["id"]

        def run(question):
            result = app.request(f"flows/{fid}/run", dict(question=question, version=1), headers=editor)
            return result, [e["node_id"] for e in result["events"] if e["step"] == "tool"]

        unknown, visited = run("FM404")
        assert visited == [order] and unknown["status"] == "succeeded" and not unknown["approval"]
        ok, visited = run("FM1024")
        assert ok["status"] == "succeeded" and visited == [order, stock] and not ok["approval"]
        assert ok["structured_output"]["available"] == 12 and ok["structured_output"]["sku"] == "SKU-7"
        waiting, visited = run(preview["sample"])
        assert waiting["status"] == "waiting" and visited == [order, stock]
        rid = waiting["id"]
        app.request(decision(rid), dict(approve=True), headers=editor, status=403)
        approved = app.request(decision(rid), dict(approve=True), headers=reviewer)
        assert approved["status"] == "succeeded" and approved["structured_output"]["id"] == f"DEMO-{rid}"
        assert approved["structured_output"]["available"] == 2 and approved["structured_output"]["sku"] == "SKU-2"
        assert [e["node_id"] for e in approved["events"] if e["step"] == "tool"] == [order, stock, write]
        app.request(decision(rid), dict(approve=True), headers=reviewer, status=409)
        print("PASS: team permissions, idempotent practice tools, missing order, stock threshold and approval")


def business_flow():
    with TemporaryDirectory(prefix="forgemind-design-api-") as home, practice() as url, studio(home) as app:
        ids = import_tools(app, url)
        preview = app.request("designer/preview", dict(requirement=ALWAYS, mode="local", language="zh", tool_ids=ids))
        check_graph(preview, ids)
        fid = app.request("flows", {"flow": preview["flow"]})["id"]
        for approve in (False, True):
            pending = submit(app, fid, question="FM1024")
            assert pending["status"] == "waiting" and not tickets(url)
            assert pending["approval"]["tool"]["id"] == ids[-1]
            body = json.loads(pending["approval"]["preview"].split("\n\n", 1)[1])
            assert all(value in body["text"] for value in ("FM1024", "SKU-7", "12"))
            result = app.request(decision(pending["id"]), dict(approve=approve))
            assert result["status"] == ("succeeded" if approve else "rejected")
            if not approve:
                assert not tickets(url)
        assert tickets(url) == [dict(body, id="T-001")] and "T-001" in result["answer"]
        print("PASS: imported OpenAPI workflow, actual loopback writes match the approved payload exactly")


class Invoices(Fixture):
    def do_GET(self):
        request = urlsplit(self.path)
        query = parse_qs(request.query)
        self.server.reads.append((request.path, query))
        if request.path == "/customer":
            self.reply({"data": {"customerId": 42, "region": "East & 西", "billing": {"customerId": 73}},
                        "audit": {"customerId": 99}})
        elif request.path == "/invoices":
            self.reply({"selected": query})
        else:
            self.send_error(404)


def mapping_flow():
    with TemporaryDirectory(prefix="forgemind-design-map-") as home, studio(home) as app, serve(Invoices) as (api, base):
        api.reads = []
        customer = dict(name="客户查询", method="GET", url=base + "/customer", input_field="q", result_pointer="/data",
                        output_fields=["/audit/customerId", "/data/customerId", "/data/region"])
        first = app.request("tools", customer)["id"]
        fields = {"customerId": {"type": "integer"}, "region": {"type": "string"}}
        schema = {"query": dict(type="object", required=list(fields), properties=fields)}
        invoices = dict(name="发票查询", method="GET", url=base + "/invoices")
        second = app.request("tools", dict(invoices, request_schema=schema))["id"]
        request = dict(mode="local", language="zh", requirement="先查客户，再查发票", tool_ids=[first, second])
        draft = app.request("designer/preview", request)["flow"]
        nodes = draft["graph"]["nodes"]
        paths = {f["pointer"] for n in nodes if n["kind"] == "map" for f in n["fields"]}
        assert paths == {"/customerId", "/region"}
        assert {f["name"] for n in nodes if n["kind"] == "json" for f in n["fields"]} == set(fields)
        fid = app.request("flows", {"flow": draft})["id"]
        assert not api.reads
        result = submit(app, fid, question="alice")
        assert result["status"] == "succeeded", result["error"]
        assert api.reads == [("/customer", {"q": ["alice"]}),
                             ("/invoices", {"customerId": ["42"], "region": ["East & 西"]})]

        # Two possible customer IDs inside /data must not be resolved by guessing.
        customer["output_fields"].append("/data/billing/customerId")
        ambiguous = app.request("tools", customer)["id"]
        single = app.request("tools", dict(invoices, input_field="customerId"))["id"]
        request["tool_ids"] = [ambiguous, single]
        app.request("designer/preview", request, status=400)
        app.request("designer/preview", dict(request, pointers={ambiguous: "bad"}), status=400)
        request["pointers"] = {ambiguous: "/billing/customerId"}
        draft = app.request("designer/preview", request)["flow"]
        assert len(api.reads) == 2
        fid = app.request("flows", {"flow": draft})["id"]
        assert submit(app, fid, question="bob")["status"] == "succeeded"
        assert api.reads[2:] == [("/customer", {"q": ["bob"]}), ("/invoices", {"customerId": ["73"]})]
        print("PASS: rebased pointers, typed JSON arguments, ambiguous mapping and explicit selection")


def guardrails():
    with TemporaryDirectory(prefix="forgemind-design-guards-") as home, studio(home) as app:
        ids = [t["id"] for t in app.request("designer/practice", {})]
        request = dict(mode="local", tool_ids=ids, requirement=CONDITIONAL)
        for change in [
            dict(requirement=" "),
            dict(requirement="x" * 1001),
            dict(tool_ids=ids[1:]),
            dict(tool_ids=ids[:1]),
            dict(tool_ids=ids+ids),
            dict(requirement="查库存，如果异常就创建工单"),
            dict(requirement="库存高于 5 时返回库存，否则创建工单"),
            dict(requirement="查库存，低于5且大于1时创建工单"),
            dict(requirement="查库存，低于5万时创建工单"),
            dict(requirement="查库存，低于5时提交退款"),
        ]:
            app.request("designer/preview", dict(request, **change), status=400)
        kb = app.request("designer/preview", dict(request, requirement="检索知识库，总结并人工审核", tool_ids=[]))
        assert [n["kind"] for n in kb["flow"]["graph"]["nodes"]] == ["retrieve", "generate", "approval"]
        assert kb["warnings"]
        big = app.request("designer/preview", dict(request, requirement="查库存，高于 5 时创建工单"))
        fid = app.request("flows", {"flow": big["flow"]})["id"]
        assert submit(app, fid, question="SKU-2")["status"] == "succeeded"
        assert submit(app, fid, question="SKU-7")["status"] == "waiting"
        broken = app.request("designer/preview", dict(request, pointers={ids[1]: "/sku"}))
        fid = app.request("flows", {"flow": broken["flow"]})["id"]
        bad = submit(app, fid, question="FM2048")
        assert bad["status"] == "failed" and bad["approval"] is None
        assert all(e["step"] != "approval" for e in bad["events"])
        print("PASS: restricted catalogs, unsupported conditions, greater-than, nonnumeric values and retrieval")


if __name__ == "__main__":
    ai_preview()
    practice_flow()
    business_flow()
    mapping_flow()
    guardrails()
