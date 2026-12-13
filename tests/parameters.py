"""Real loopback HTTP, schema import, approval persistence and request identity."""
import json
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from tempfile import TemporaryDirectory
from threading import Thread
from urllib.parse import parse_qs, unquote, urlsplit

from smoke import HOST, ROOT, studio
from tools import create, decision, submit
from connectors import practice


class Receiver(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def respond(self, data):
        raw = json.dumps(data).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        self.server.reads.append(self.path)
        self.respond({"data": {"status": "ready"}})

    def do_PATCH(self):
        raw = self.rfile.read(int(self.headers.get("Content-Length", 0))).decode()
        self.server.writes.append((self.path, raw, self.headers.get("Idempotency-Key")))
        self.respond({"data": {"id": "T-041"}})

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.plans.append(request)
        args = {"query": json.dumps({"warehouse": "east", "id": 42, "labels": ["a", "b"]})}
        call = {"type": "function", "function": {"name": "lookup", "arguments": json.dumps(args)}}
        self.respond({"choices": [{"message": {"tool_calls": [call]}}]})


OPENAPI = (ROOT / "examples/parameters.yaml").read_text(encoding="utf-8")
SWAGGER = {
    "swagger": "2.0",
    "definitions": {
        "Reply": {"properties": {"data": {"type": "object", "properties": {
            "status": {"type": "string", "example": "sample-only", "default": "private-default"},
            "access_token": {"type": "string"},
        }}}},
    },
    "paths": {
        "/stock/{warehouse}": {"get": {"operationId": "stockLookup", "parameters": [
            {"in": "path", "name": "warehouse", "type": "string", "required": True},
            {"in": "query", "name": "id", "type": "integer", "required": True},
            {"in": "query", "name": "labels", "type": "array", "collectionFormat": "multi",
             "items": {"type": "string"}},
        ], "responses": {
            "200": {"description": "ok", "schema": {"$ref": "#/definitions/Reply"}},
            "404": {"description": "missing", "schema": {"properties": {"error": {"type": "string"}}}},
        }}},
    },
}


def exercise(home, server):
    endpoint = f"http://{HOST}:{server.server_port}"
    with studio(home) as app:
        def preview(spec):
            ops = app.request("openapi/preview", {"spec": spec, "base_url": endpoint})["operations"]
            assert all(not op["reason"] and op["input_example"] for op in ops)
            op = next(op for op in ops if op["method"] == ("PATCH" if spec == OPENAPI else "GET"))
            return op["registration"]

        patch, get = preview(OPENAPI), preview(json.dumps(SWAGGER))
        assert get["output_fields"] == ["/data/status"]
        assert all(private not in json.dumps(get) for private in ("sample-only", "private-default", "access_token"))
        assert not (server.reads or server.writes)
        patch["result_pointer"] = "/data/id"
        get["result_pointer"] = "/data/status"
        # Manual and imported tools use the same schema checks.
        app.request("tools", dict(patch, input_field="x"), status=400)
        for fields in (["status"], ["/bad~escape"], ["/data/token"], ["/a", "/a"], [f"/k{i}" for i in range(65)]):
            app.request("tools", dict(get, output_fields=fields), status=400)
        app.request("tools/import", {"tools": [get, dict(patch, url=endpoint + "/wrong")]}, status=400)
        assert not app.request("tools")
        write, read = app.request("tools/import", {"tools": [patch, get]})
        assert json.loads(write["input_example"])["body"]["items"][0]["qty"] == 1
        assert read["request_schema"] == get["request_schema"]
        assert read["output_fields"] == get["output_fields"]
        assert not (server.reads or server.writes)
        get_node = dict(kind="tool", method="GET", tool_id=read["id"])
        lookup = create(app, get_node)
        flat = dict(id=12, warehouse="东区?x#2", labels=["a&b", "c"])
        result = submit(app, lookup, question=json.dumps(flat))
        assert result["answer"] == "ready", result.get("error")
        target = urlsplit(server.reads[0])
        assert unquote(target.path) == "/stock/东区?x#2"
        assert parse_qs(target.query) == {"id": ["12"], "labels": ["a&b", "c"]}
        for bad in ("not json", '{"id":1}', json.dumps(dict(flat, warehouse="../x")),
                    json.dumps(dict(flat, id="12")), json.dumps(dict(flat, extra="oops"))):
            assert submit(app, lookup, question=bad)["status"] == "failed"
        assert len(server.reads) == 1
        app.put("provider", {"provider": {"base": endpoint + "/v1", "model": "local-fixture"}})
        agent = create(app, dict(get_node, kind="agent_tool"))
        planned = submit(app, agent, question="查看东仓 42 号库存")
        assert planned["answer"] == "ready", planned.get("error")
        plan = json.dumps(server.plans[0])
        assert "warehouse" in plan and "labels" in plan and endpoint not in plan
        assert len(server.reads) == 2
        print("PASS: Swagger path/query arrays, strict validation and Agent JSON arguments")

        node = dict(kind="tool", method="PATCH", tool_id=write["id"])
        review = dict(kind="approval", prompt="核对订单")
        change = create(app, review, node)
        payload = {"path": {"account": "East & 华东", "order": 13},
                   "body": {"recipient": {"name": '小林 "A" {{input}}', "note": None},
                            "items": [{"sku": "S1", "qty": 3}, {"sku": "S2", "qty": 4, "status": "ready"}]}}
        for bad in ({"sku": "S1", "qty": 0}, {"sku": "S1", "qty": True},
                    {"sku": "S1", "qty": 3, "id": 4}, {"sku": "S1", "qty": 3, "status": "invalid"}):
            invalid = dict(payload, body=dict(payload["body"], items=[bad]))
            assert submit(app, change, question=json.dumps(invalid))["status"] == "failed"
        waiting = submit(app, change, question=json.dumps(payload))
        assert waiting["status"] == "waiting", waiting.get("error")
        assert not server.writes
        rid = waiting["id"]
        preview_text = waiting["approval"]["preview"]
        line, body = preview_text.split("\n\n")
        assert "?notify=false" in line and "Content-Type: application/json" in line
        payload["body"]["items"][0]["status"] = "new"
        assert json.loads(body) == payload["body"]
    with studio(home) as app:
        persisted = next(t for t in app.request("tools") if t["id"] == read["id"])
        assert persisted["output_fields"] == [persisted["result_pointer"]] == ["/data/status"]
        print("PASS: static output pointers survive import, selection and restart")
        saved = app.request(f"runs/{rid}")["approval"]
        assert saved["preview"] == preview_text and saved["tool"]["request_schema"] == patch["request_schema"]
        result = app.request(decision(rid), {"approve": True})
        assert result["status"] == "succeeded" and result["answer"] == "T-041", result.get("error")
        app.request(decision(rid), {"approve": True}, status=409)
        assert len(server.writes) == 1
        url, sent, key = server.writes[0]
        assert preview_text == f"PATCH {endpoint}{url}\nContent-Type: application/json\n\n{sent}"
        assert key == f"forgemind-{rid}-{write['id']}"
        print("PASS: nested arrays, refs, null/default, restart and exact approved PATCH sent once")


def exercise_example():
    with TemporaryDirectory(prefix="forgemind-parameters-demo-") as home, practice() as url, studio(home) as app:
        business = (ROOT / "examples/business-openapi.yaml").read_text(encoding="utf-8")
        preview = app.request("openapi/preview", {"spec": business, "base_url": url})
        assert {op["path"]: op["registration"]["output_fields"] for op in preview["operations"]} == {
            "/orders": ["/data/found", "/data/sku", "/data/status"],
            "/inventory/{sku}": ["/available", "/sku"],
            "/tickets": ["/data/id"],
        }
        ops = app.request("openapi/preview", {"spec": OPENAPI, "base_url": url})["operations"]
        tools = app.request("tools/import", {"tools": [op["registration"] for op in ops]})
        nodes = {t["method"]: dict(kind="tool", method=t["method"], tool_id=t["id"]) for t in tools}
        request = dict(warehouse="east", id=42, labels=["sale", "retail"])
        lookup = submit(app, create(app, nodes["GET"]), question=json.dumps(request))
        assert json.loads(lookup["answer"])["data"] == dict(request, available=12)

        change = create(app, dict(kind="approval", prompt="核对订单"), nodes["PATCH"])
        data = {"path": {"account": "east", "order": 13},
                "body": {"recipient": {"name": "示例客户", "note": None},
                         "items": [{"sku": "S1", "qty": 3}, {"sku": "S2", "qty": 4, "status": "ready"}]}}
        for approve in (False, True):
            waiting = submit(app, change, question=json.dumps(data))
            result = app.request(decision(waiting["id"]), {"approve": approve})
            assert result["status"] == ("succeeded" if approve else "rejected")
        received = json.loads(result["answer"])["data"]
        data["body"]["items"][0]["status"] = "new"
        assert received == dict(data["path"], body=data["body"], notify=False, id="C-001")
        conn = HTTPConnection(HOST, urlsplit(url).port, timeout=3)
        try:
            conn.request("GET", "/order-changes")
            assert json.loads(conn.getresponse().read()) == {"data": [received]}
        finally:
            conn.close()
        print("PASS: bundled parameters.yaml and loopback demo, rejection and approval")


if __name__ == "__main__":
    with TemporaryDirectory(prefix="forgemind-parameters-") as home, ThreadingHTTPServer((HOST, 0), Receiver) as server:
        server.reads, server.writes, server.plans = [], [], []
        thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        thread.start()
        try:
            exercise(home, server)
        finally:
            server.shutdown()
            thread.join()
    exercise_example()
