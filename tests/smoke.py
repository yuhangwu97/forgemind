"""Run after cargo build. Only loopback, temporary storage and stdlib are used."""

import json
import os
import socket
import subprocess
import time
from contextlib import contextmanager
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread

ROOT = Path(__file__).resolve().parents[1]
BIN = Path(os.environ.get("FORGEMIND_BIN", ROOT / "target/debug/forgemind")).resolve()
HOST = "127.0.0.1"
QUESTION = {"question": "云杉工坊的开放时间？"}
OLD = "云杉工坊每周三开放，编号 FIR72。"
NEW = "云杉工坊每周五开放，编号 FIR89。"


class Studio:
    def __init__(self, home):
        with socket.socket() as sock:
            sock.bind((HOST, 0))
            self.port = sock.getsockname()[1]
        self.env = {k: v for k, v in os.environ.items() if not k.startswith("FORGEMIND_")}
        self.env.update(FORGEMIND_PORT=str(self.port), FORGEMIND_HOME=home)

    def request(self, path, data=None, *, method=None, status=200, auth=True, headers=None):
        h = {"X-ForgeMind": "1"} if auth else {}
        if data is not None and not isinstance(data, bytes):
            data = json.dumps(data).encode()
            h["Content-Type"] = "application/json"
        h.update(headers or {})
        method = method or ("GET" if data is None else "POST")
        conn = HTTPConnection(HOST, self.port, timeout=60)
        try:
            conn.request(method, "/api/" + path, data, h)
            response = conn.getresponse()
            body = response.read()
            assert response.status == status, (path, response.status, body[:300])
            return json.loads(body) if status == 200 else None
        finally:
            conn.close()

    def put(self, path, data, status=200):
        return self.request(path, data, method="PUT", status=status)

    def upload(self, text, status=200):
        data = (
            '--smoke-boundary\r\nContent-Disposition: form-data; name="file"; '
            'filename="工坊.md"\r\nContent-Type: text/markdown\r\n\r\n'
            f'{text}\r\n--smoke-boundary--\r\n'
        ).encode()
        return self.request("docs", data, status=status,
                            headers={"Content-Type": "multipart/form-data; boundary=smoke-boundary"})

    def mcp(self, flow_id, expected):
        tool = f"flow_{flow_id}"
        messages = [
            {"id": 1, "method": "initialize", "params": {
                "protocolVersion": "2025-06-18", "capabilities": {},
                "clientInfo": {"name": "smoke", "version": "1"}}},
            {"method": "notifications/initialized"},
            {"id": 2, "method": "tools/list", "params": {}},
            {"id": 3, "method": "tools/call", "params": {"name": tool, "arguments": QUESTION}},
        ]
        stream = "".join(json.dumps({"jsonrpc": "2.0", **m}) + "\n" for m in messages)
        raw = subprocess.run([BIN, "mcp"], env=self.env, input=stream.encode(),
                             stdout=subprocess.PIPE, check=True, timeout=10).stdout
        replies = [json.loads(line) for line in raw.splitlines()]
        assert [r["id"] for r in replies] == [1, 2, 3], replies
        handshake, listing, result = [r["result"] for r in replies]
        assert "tools" in handshake["capabilities"]
        assert [t["name"] for t in listing["tools"]] == ([tool] if expected else [])
        if expected:
            assert not result["isError"]
            assert result["content"] == [{"type": "text", "text": expected}]
        else:
            assert result["isError"]


@contextmanager
def studio(home, *, embedding=False, approver=None):
    app = Studio(home)
    if approver is not None:
        app.env["FORGEMIND_APPROVER_TOKEN"] = approver
    if embedding:
        app.env["FORGEMIND_EMBED_PORT"] = os.environ.get("FORGEMIND_EMBED_PORT","18790")
    proc = subprocess.Popen([BIN, "start"], env=app.env)
    try:
        deadline = time.monotonic() + 10
        while proc.poll() is None and time.monotonic() < deadline:
            try:
                app.request("state")
                break
            except ConnectionRefusedError:
                time.sleep(0.05)
        else:
            raise RuntimeError(f"Studio did not start (exit={proc.poll()})")
        yield app
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()


class LocalModel(BaseHTTPRequestHandler):
    """Drive real plan → retrieval → generation without contacting an LLM."""
    def log_message(self, *args):
        pass

    def do_POST(self):
        if self.path != "/v1/chat/completions":
            return self.send_error(404)
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if "tools" in data:
            message = {"tool_calls": [{"type": "function", "function": {
                "name": "knowledge_search", "arguments": '{"query":"FIR89"}'}}]}
        elif NEW in data["messages"][-1]["content"]:
            message = {"content": "周五 [1]"}
        else:
            return self.send_error(400, "missing document context")
        raw = json.dumps({"choices": [{"message": message}], "usage": {"total_tokens": 7}}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


def test_agent(app, template):
    with HTTPServer((HOST, 0), LocalModel) as model:
        thread = Thread(target=model.serve_forever, kwargs={"poll_interval": 0.05})
        thread.start()
        try:
            provider = {"base": f"http://{HOST}:{model.server_port}/v1", "model": "fixture"}
            app.put("provider", {"provider": provider, "key": "temporary-test-key"})
            flow = dict(template, name="助手", steps=["plan", "retrieve", "generate"])
            fid = app.request("flows", {"flow": flow})["id"]
            path = f"flows/{fid}"
            result = app.request(path + "/run", {"question": "什么时候去？", "version": 1})
            app.request(path + "/run", dict(QUESTION, expected_provider=dict(provider,model="stale")), status=409)
            assert result["answer"] == "周五 [1]" and result["tokens"] == 14, result
            assert result["hits"][0]["text"] == NEW
            assert [e["step"] for e in result["events"]] == [
                "input", "plan", "retrieve", "generate", "output"]
            app.put(path + "/publish", {"version": 1, "enabled": True})
            app.request(path, {"version": 1}, method="DELETE", status=409)
            app.put("provider", {"provider": dict(provider, model="changed")})
            app.request(f"published/{fid}/run", QUESTION, status=409)
            app.put(path + "/publish", {"version": 1, "enabled": False})
            app.request(path, {"version": 1}, method="DELETE")
            app.request(path + "/run", QUESTION, status=404)
        finally:
            model.shutdown()
            thread.join()


def test_scope_and_publication(app, template, doc_id):
    legacy = {k: v for k, v in template.items() if k not in ("document_ids", "retrieval")}
    fid = app.request("flows", {"flow": legacy})["id"]
    path = f"flows/{fid}"
    publish = path + "/publish"
    app.put(publish, dict(version=1, enabled=True, expected_published=0))
    scoped = dict(legacy, document_ids=[doc_id], retrieval="hybrid")
    app.put(path, dict(version=1, flow=scoped))
    app.put(path, dict(version=2, flow=legacy), status=400)
    app.put(path, dict(version=2, flow=dict(legacy, document_ids=[doc_id])), status=400)
    app.put(path, dict(version=2, yaml=json.dumps(legacy)), status=400)
    app.put(publish, dict(version=2, enabled=True, expected_published=1))
    # A second window still shows published v1 and the same draft v2.
    app.put(publish, dict(version=2, enabled=False, expected_published=1), status=409)
    saved = next(f for f in app.request("state")["flows"] if f["id"] == fid)
    assert saved["flow"] == scoped and saved["published"] == 2
    app.put(publish, dict(version=2, enabled=False, expected_published=2))
    app.put(path, dict(version=2, flow=dict(scoped, document_ids=[])))
    app.request(path, {"version": 3}, method="DELETE")


def smoke(home):
    with studio(home) as app:
        app.request("state", auth=False, status=403)
        app.request("state", headers={"Origin": "https://other.invalid"}, status=403)
        state = app.request("state", headers={"Origin": f"http://{HOST}:{app.port}"})
        assert state["docs"] == [] and not state["has_key"]
        raw = next(f for f in state["flows"] if f["flow"]["steps"] == ["retrieve"])
        fid, version = raw["id"], raw["version"]
        path = f"flows/{fid}"
        live = f"published/{fid}/run"
        app.request(live, QUESTION, status=404)

        first = app.upload(OLD)
        doc = f"docs/{first['id']}"
        assert app.request(doc)["body"] == OLD
        request = dict(QUESTION, version=version)
        original = app.request(path + "/run", request)
        assert original["tokens"] == 0 and OLD in original["answer"]
        assert original["hits"][0]["name"] == "工坊.md"
        app.upload("", status=400)
        assert app.request(doc)["body"] == OLD
        assert app.upload(NEW)["id"] == first["id"]
        assert len(app.request("state")["docs"]) == 1
        assert app.request("search", {"query": "FIR72", "k": 3}) == []
        assert app.request("search", {"query": "FIR89", "k": 3})[0]["text"] == NEW

        test_scope_and_publication(app, raw["flow"], first["id"])
        app.put(path + "/publish", {"version": version, "enabled": True})
        draft = dict(raw["flow"], name="未发布的更改", top_k=1)
        change = {"flow": draft, "version": version}
        app.put(path, change)
        app.put(path, change, status=409)
        app.request(path + "/run", request, status=409)
        app.put(path + "/publish", {"version": version, "enabled": True}, status=409)
        assert app.request(path + "/run", dict(QUESTION, version=version + 1))["flow"] == draft
        published = app.request(live, QUESTION)
        assert published["flow"] == raw["flow"] and published["version"] == version
        assert NEW in published["answer"] and OLD not in published["answer"]
        app.mcp(fid, published["answer"])
        test_agent(app, raw["flow"])

    with studio(home) as app:
        state = app.request("state")
        assert not state["has_key"] and state["provider"]["model"] == "changed"
        assert next(f["flow"] for f in state["flows"] if f["id"] == fid) == draft
        assert app.request(doc)["body"] == NEW
        app.mcp(fid, published["answer"])
        app.put(path + "/publish", {"version": version + 1, "enabled": False})
        app.mcp(fid, None)
        app.request(live, QUESTION, status=404)
        app.request(doc, method="DELETE")
        app.request(doc, status=404)
        assert app.request("state")["docs"] == []
        assert app.request("search", {"query": "FIR89", "k": 3}) == []
        history = app.request("runs")
        assert {r["source"] for r in history} >= {"studio", "api"}
        for run in (original, published):
            path = f"runs/{run['id']}"
            saved = app.request(path)
            assert saved["flow"] == run["flow"] and saved["answer"] == run["answer"]
            assert saved["hits"][0]["text"] == run["hits"][0]["text"]
            app.request(path, method="DELETE")
            app.request(path, status=404)


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Assertions required. Run Python without -O.")
    with TemporaryDirectory(prefix="forgemind-smoke-") as directory:
        smoke(directory)
    print("PASS: loopback policy, documents, retrieval, agent, versions, publishing, MCP, restart, history")
