"""Exercise the bundled onboarding path entirely over loopback."""
import json
import subprocess
import sys
from contextlib import contextmanager
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from tempfile import TemporaryDirectory
from threading import Thread

from smoke import HOST, ROOT, studio


@contextmanager
def practice():
    server = subprocess.Popen(
        [sys.executable, "-B", ROOT / "examples/business-api.py", "--port", "0"],
        stdout=subprocess.PIPE, text=True,
    )
    try:
        url = server.stdout.readline().strip()
        assert url.startswith("http://127.0.0.1:")
        yield url
    finally:
        server.terminate()
        server.wait(timeout=5)
        server.stdout.close()


def build(app, name, *targets):
    selected = next(t for t in app.request("templates") if t["flow"]["name"] == name)
    flow = selected["flow"]
    todo = iter(targets)
    for n in flow["graph"]["nodes"]:
        if n.get("tool_id"):
            n["tool_id"] = next(todo)["id"]
        elif n.get("tool_ids"):
            n["tool_ids"] = [next(todo)["id"] for _ in n["tool_ids"]]
    assert not list(todo)
    return app.request("flows", {"flow": flow})["id"], selected["sample"]


def execute(app, pair, live=False):
    fid, q = pair
    return app.request(f"{'published' if live else 'flows'}/{fid}/run", dict(question=q))


class Planner(BaseHTTPRequestHandler):
    """Decide the second action only when the previous response contains a SKU."""
    def log_message(self, *args):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        names = [tool["function"]["name"] for tool in body["tools"]]
        assert len(names) == 3 and self.path == "/v1/chat/completions"
        assert "127.0.0.1" not in json.dumps(body)
        last = next((m for m in reversed(body["messages"]) if m["role"] == "tool"), None)
        if last is None:
            index, args = 0, {"query": "FM1024"}
        elif "SKU-7" in last["content"] and "available" not in last["content"]:
            index, args = 1, {"query": "SKU-7"}
        else:
            assert "available" in last["content"]
            index, args = 2, {}
        self.server.actions.append(index)
        call = dict(type="function", id=f"step_{index}",
                    function=dict(name=names[index], arguments=json.dumps(args)))
        raw = json.dumps(dict(choices=[dict(message=dict(tool_calls=[call]))],
                              usage=dict(total_tokens=70))).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


def tickets(url):
    conn = HTTPConnection(HOST, int(url.rsplit(":", 1)[1]), timeout=3)
    try:
        conn.request("GET", "/tickets")
        return json.loads(conn.getresponse().read())["data"]
    finally:
        conn.close()


def test(home, url):
    with studio(home) as app:
        assert len(app.request("templates")) == 9
        normalized = execute(app, build(app, "客户数据标准化"))
        assert normalized["structured_output"]["segment"] == ["试用", "设计"]
        assert normalized["structured_output"]["seats"] == 12
        spec = app.request("examples/openapi")["spec"]
        assert spec == (ROOT / "examples/business-openapi.yaml").read_text()
        ops = app.request("openapi/preview", dict(spec=spec, base_url=url))["operations"]
        assert len(ops) == 3 and all(not o["reason"] for o in ops)
        assert app.request("tools") == []
        batch = [o["registration"] for o in ops]
        app.request("tools/import", {"tools": batch + [dict(batch[0], url="file:///tmp/a")]}, status=400)
        assert not app.request("tools")
        copied = app.request("tools/import", {"tools": batch})
        order, stock, post = [next(t for t in copied if path in t["url"])
                              for path in ["/orders", "/inventory", "/tickets"]]
        assert stock["path_param"]
        detail = build(app, "订单库存回执", order, stock)
        receipt = execute(app, detail)["structured_output"]
        assert receipt["found"] is True and receipt["sku"] == "SKU-7" and receipt["available"] == 12
        absent = execute(app, (detail[0], "FM404"))
        assert absent["structured_output"]["found"] is False
        assert all(e.get("node_id") != "stock" for e in absent["events"])
        print("PASS: OpenAPI batch, rollback, typed variables, conditional order and stock receipts")

        swagger = {"swagger":"2.0", "paths":{"/orders":{"get":{
            "operationId":"order_status", "parameters":[{"in":"query", "name":"q", "type":"string"}]}}}}
        preview = app.request("openapi/preview", {"spec": json.dumps(swagger), "base_url": url})
        draft = preview["operations"][0]["registration"]
        draft["result_pointer"] = "/data/status"
        assert app.request("tools/import", dict(tools=[draft]))[0]["input_field"] == "q"

        connector = url + "/mcp"
        mcp = app.request("mcp/discover", dict(url=connector))
        assert mcp["tools"][0]["name"] == "stock_lookup"
        attrs = dict(name="库存工具", mcp_tool="stock_lookup", url=connector, input_field="sku")
        read = app.request("tools", dict(attrs, method="GET"))
        guarded = app.request("tools", dict(attrs, method="POST"))
        assert execute(app, build(app, "库存报告", read))["structured_output"]["quantity"] == 12
        agent = build(app, "多工具查询助手", order, read)
        raw = next(e["flow"] for e in app.request("state")["flows"] if e["id"] == agent[0])
        raw["graph"]["nodes"][0]["tool_ids"][1] = guarded["id"]
        app.request("flows", {"flow": raw}, status=400)
        with ThreadingHTTPServer((HOST, 0), Planner) as planner:
            planner.actions = []
            thread = Thread(target=planner.serve_forever, daemon=True)
            thread.start()
            try:
                provider = dict(base=f"http://{HOST}:{planner.server_port}/v1", model="fixture")
                app.put("provider", dict(provider=provider))
                run = execute(app, agent)
                assert run["status"] == "succeeded", run.get("error")
                assert json.loads(run["answer"])["available"] == 12 and run["tokens"] == 210
                assert planner.actions == [0, 1, 2]
            finally:
                planner.shutdown()
                thread.join()
        print("PASS: Swagger 2, MCP discovery, read restrictions, dependent HTTP → MCP → finish")

        lead = build(app, "销售线索登记", post)
        app.put(f"flows/{lead[0]}/publish", dict(enabled=True, version=1))
        pending = execute(app, lead, live=True)
        assert pending["status"] == "waiting" and not tickets(url)
        assert "structured_output" not in pending and "approval" not in pending
    with studio(home) as app:
        rid = pending["id"]
        decision = app.request(f"runs/{rid}/decision", dict(approve=True))
        expected = {"ticket_id":"T-001", "company":"云杉工作室", "seats":12}
        assert decision["structured_output"] == expected
        public = app.request(f"published/{lead[0]}/runs/{rid}")
        assert public["structured_output"] == expected and json.loads(public["answer"]) == expected
        assert "approval" not in public and "variables" not in public
        app.request(f"runs/{rid}/decision", dict(approve=True), status=409)
        assert len(tickets(url)) == 1
        print("PASS: approved lead survives restart with typed data, one ticket and public receipt")


if __name__ == "__main__":
    with TemporaryDirectory(prefix="forgemind-connectors-") as home, practice() as url:
        test(home, url)
