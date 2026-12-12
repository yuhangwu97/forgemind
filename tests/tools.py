"""Local HTTP integration. No credentials, model downloads or user data required."""
from concurrent.futures import ThreadPoolExecutor
from http.client import RemoteDisconnected
import subprocess
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, Thread
from urllib.parse import parse_qs, urlsplit

from smoke import BIN, HOST, studio

TOKEN = "fixture-tool-key-481"
PASS = "fixture-review-key-819"
QUESTION = "请处理订单 FM1024"
APPROVE = dict(approve=True, credential=PASS, note="确认订单号")
DENY = dict(approve=False, credential=PASS, note="信息不足")
reads, writes, plans = [], [], []
started, release = Event(), Event()


class Business(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, body, status=200):
        raw = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        request = urlsplit(self.path)
        reads.append((request.path, parse_qs(request.query)))
        self.reply({"data": {"status": "已发货"}})

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path == "/v1/chat/completions":
            plans.append(body)
            question = body["messages"][-1]["content"]
            name, args = ("skip_tool", {}) if "忽略" in question else ("lookup", {"query": "FM1024"})
            call = {"type": "function", "function": {"name": name, "arguments": json.dumps(args)}}
            self.reply({"choices": [{"message": {"tool_calls": [call]}}], "usage": {"total_tokens": 17}})
            return
        writes.append((self.path, body, self.headers.get("Authorization"), self.headers.get("Idempotency-Key")))
        if self.path == "/failure":
            return self.reply({"sensitive": TOKEN}, 503)
        started.set()
        release.wait(timeout=5)
        try:
            self.reply({"data": {"id": "T-001"}})
        except (BrokenPipeError, ConnectionResetError):
            pass  # The interruption test terminates Studio before this response.


def definition(*nodes):
    nodes = [dict(n, id=f"n{i}", next=f"n{i+1}") for i, n in enumerate(nodes)]
    nodes[-1]["next"] = "output"
    return dict(name="订单处理", graph=dict(start="n0", nodes=nodes), steps=[], top_k=3,
                temperature=0.1, prompt="根据订单状态作答。")


def create(app, *nodes):
    return app.request("flows", {"flow": definition(*nodes)})["id"]


def decision(i):
    return f"runs/{i}/decision"


def publish(app, fid, enabled=True):
    app.put(f"flows/{fid}/publish", dict(version=1, enabled=enabled))


def submit(app, fid, live=False, question=QUESTION):
    path = "published" if live else "flows"
    return app.request(f"{path}/{fid}/run", dict(question=question))


def exercise(home, endpoint):
    review = dict(kind="approval", prompt="核对订单号和物流状态")
    with studio(home, approver=PASS) as app:
        assert app.request("state")["approver_protected"]
        read = app.request("tools", dict(name="查询订单", description="查询订单物流",
                    method="GET", url=endpoint+"/orders", input_field="q", result_pointer="/data/status"))
        reg = dict(name="创建工单", method="POST", input_field="text", url=endpoint+"/tickets",
                   result_pointer="/data/id", requires_token=True, token=TOKEN)
        write = app.request("tools", reg)
        assert write["has_token"] and TOKEN not in json.dumps(app.request("tools"))
        get = dict(kind="agent_tool", method="GET", tool_id=read["id"])
        post = dict(kind="tool", method="POST", tool_id=write["id"])
        for bad in (post, dict(post, method="GET"), dict(get, tool_id="0"*32)):
            app.request("flows", {"flow": definition(bad)}, status=400)
        # A branch into the write must not bypass the approval.
        bypass = definition(dict(kind="branch", op="not_empty", otherwise="n2"), review, post)
        app.request("flows", {"flow": bypass}, status=400)
        app.request("tools", dict(reg, url="http://example.com/tickets"), status=400)
        app.put("provider", dict(provider=dict(base=endpoint+"/v1", model="local-test")))
        skip = submit(app, create(app, get), question="忽略订单查询")
        assert skip["status"] == "succeeded" and skip["answer"] == "忽略订单查询" and not reads
        fid = create(app, get, dict(kind="template", text="{{question}} · {{text}}"), review,
                     post, dict(kind="template", text="已创建工单 {{text}}"))
        publish(app, fid)
        waiting = submit(app, fid, live=True)
        rid = waiting["id"]
        receipt = f"published/{fid}/runs/{rid}"
        assert app.request(receipt) == waiting
        assert not set(waiting) & {"approval", "release", "flow", "events"}
        assert waiting["status"] == "waiting" and not writes
        run = app.request(f"runs/{rid}")
        assert run["tokens"] == 17 and run["approval"]["text"] == QUESTION+" · 已发货"
        assert "/tickets" in run["approval"]["preview"] and TOKEN not in json.dumps(run)
        assert reads == [("/orders", {"q": ["FM1024"]})] and len(plans) == 2
        assert all(s not in json.dumps(plans) for s in (TOKEN, PASS, endpoint))
        app.request(f"runs/{rid}", method="DELETE", status=409)
        app.request(decision(rid), dict(approve=True), status=403)
        app.request(decision(rid), dict(approve=True, credential="wrong"), status=403)
        app.request(decision(rid), APPROVE, auth=False, status=403)
        assert len(app.request("runs?approvals=true")) == 1 and not writes
    with studio(home, approver=PASS) as app:
        assert app.request("state")["waiting"] == 1 and all(not t["has_token"] for t in app.request("tools"))
        app.request(decision(rid), APPROVE, status=400)
        assert app.request(receipt)["status"] == "waiting" and not writes
        app.put(f"tools/{write['id']}/token", {"token": TOKEN})
        with ThreadPoolExecutor() as pool:
            result = pool.submit(app.request, decision(rid), APPROVE)
            try:
                assert started.wait(timeout=4)
                assert app.request(receipt)["status"] == "processing"
                app.request(decision(rid), APPROVE, status=409)
                app.request(decision(rid), DENY, status=409)
                app.request(f"runs/{rid}", method="DELETE", status=409)
            finally:
                release.set()
            done = result.result()
        assert done == app.request(f"runs/{rid}")
        assert done["status"] == "succeeded" and done["approval"]["decision"] and done["tokens"] == 17
        assert done["approval"]["note"] == APPROVE["note"] and done["approval"]["decided_at"]
        assert app.request(receipt)["answer"] == "已创建工单 T-001"
        assert APPROVE["note"] not in str(app.request(receipt))
        app.request(decision(rid), APPROVE, status=409)
        assert len(plans) == 2 and len(reads) == 1
        assert writes == [("/tickets", {"text": QUESTION+" · 已发货"}, "Bearer "+TOKEN,
                           f"forgemind-{rid}-"+write["id"])]
        assert [e["step"] for e in done["events"]] == [
            "input", "agent_tool", "template", "approval", "tool", "template", "output"]
        assert app.request("state")["waiting"] == 0
        print("PASS: Agent skip/query, reviewed payload, restart, token restoration, concurrent claims, one write")
        plain = create(app, review, post)
        d = submit(app, plain)["id"]
        refused = app.request(decision(d), DENY)
        assert refused["status"] == "rejected" and not refused["approval"]["decision"]
        app.request(decision(d), APPROVE, status=409)
        app.request(f"published/{fid}/runs/{d}", status=404)
        stale = submit(app, plain)["id"]
        app.put(f"flows/{plain}", dict(version=1, flow=definition(review, post)))
        app.request(decision(stale), APPROVE, status=400)
        app.request(decision(stale), DENY)
        old = submit(app, fid, live=True)["id"]
        revision = next(w["published_revision"] for w in app.request("state")["flows"] if w["id"] == fid)
        publish(app, fid, False)
        app.request(decision(old), APPROVE, status=400)
        publish(app, fid)
        app.request(decision(old), APPROVE, status=400)
        app.put(f"flows/{fid}/publish", dict(version=1, enabled=False, expected_revision=revision), status=409)
        app.request(receipt, status=404)
        app.request(decision(old), DENY)
        assert len(writes) == 1
        fail_tool = app.request("tools", dict(reg, name="故障服务", url=endpoint+"/failure"))
        error = submit(app, create(app, review, dict(post, tool_id=fail_tool["id"])))
        failed = app.request(decision(error["id"]), APPROVE)
        assert failed["status"] == "failed" and "503" in failed["error"]
        app.request(decision(error["id"]), APPROVE, status=409)
        assert len(writes) == 2
        stale = submit(app, plain)["id"]
        app.request(f"tools/{write['id']}", method="DELETE")
        other = app.request("tools", reg)
        assert other["id"] != write["id"]
        app.request(decision(stale), APPROVE, status=400)
        app.request(decision(stale), DENY)
        assert len(writes) == 2 and app.request("state")["waiting"] == 0
        # Mandatory tools including those after a POST must be ready up front.
        locked = app.request("tools", dict(name="查回执", method="GET", url=endpoint+"/orders",
                             requires_token=True, input_field="q", result_pointer="/missing"))
        chain = create(app, review, dict(post, tool_id=other["id"]),
                       dict(kind="tool", method="GET", tool_id=locked["id"]))
        r = submit(app, chain)["id"]
        app.request(decision(r), APPROVE, status=400)
        assert len(writes) == 2
        app.put(f"tools/{locked['id']}/token", {"token": TOKEN})
        result = app.request(decision(r), APPROVE)
        assert result["status"] == "failed" and "写入接口已返回成功" in result["error"]
        assert len(writes) == 3
    for file in Path(home).glob("studio.sqlite3*"):
        assert all(s.encode() not in file.read_bytes() for s in (PASS, TOKEN))
    print("PASS: rejection, stale draft, publication withdrawal/replacement, HTTP failure, deleted tool, credential isolation")


def interrupt(home, endpoint):
    started.clear()
    release.clear()
    count = len(writes)
    with ThreadPoolExecutor() as pool:
        with studio(home, approver=PASS) as app:
            tool = app.request("tools", dict(name="创建申请", url=endpoint+"/tickets",
                       method="POST", body_template='{"title":"工单 · {{input}}","priority":2}'))
            fid = create(app, dict(kind="approval", prompt="确认创建"),
                         dict(kind="tool", method="POST", tool_id=tool["id"]))
            publish(app, fid)
            call = dict(jsonrpc="2.0", id=1, method="tools/call",
                        params=dict(name=f"flow_{fid}", arguments=dict(question=QUESTION)))
            reply = subprocess.run([BIN, "mcp"], env=app.env, input=json.dumps(call)+"\n",
                                   text=True, capture_output=True, check=True, timeout=10)
            message = json.loads(reply.stdout)["result"]
            rid = app.request("runs")[0]["id"]
            assert not message["isError"] and f"#{rid}" in message["content"][0]["text"]
            assert "审批" in message["content"][0]["text"] and endpoint not in reply.stdout
            pending = pool.submit(app.request, decision(rid), APPROVE)
            assert started.wait(timeout=3)
            assert writes[-1][1] == {"title": "工单 · "+QUESTION, "priority": 2}
            with studio(home, approver=PASS) as other:
                assert other.request(f"runs/{rid}")["status"] == "processing"
                other.request(decision(rid), APPROVE, status=409)
        release.set()
        try:
            pending.result(timeout=4)
        except (RemoteDisconnected, ConnectionResetError):
            pass
        else:
            raise AssertionError("Expected an interrupted HTTP request")
    with studio(home, approver=PASS) as app:
        receipt = app.request(f"published/{fid}/runs/{rid}")
        assert receipt["status"] == "failed" and "结果未知" in receipt["error"]
        app.request(decision(rid), APPROVE, status=409)
        assert len(writes) == count+1
    print("PASS: MCP waiting receipt, JSON template, simultaneous instances, crash recovery without replay")


if __name__ == "__main__":
    with TemporaryDirectory(prefix="forgemind-tools-") as home, ThreadingHTTPServer((HOST, 0), Business) as api:
        thread = Thread(target=api.serve_forever, daemon=True)
        thread.start()
        try:
            exercise(home, f"http://{HOST}:{api.server_port}")
            interrupt(home, f"http://{HOST}:{api.server_port}")
        finally:
            release.set()
            api.shutdown()
            thread.join()
