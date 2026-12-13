"""Conversation regressions with private SQLite workspaces and loopback fixtures."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import secrets
import subprocess
from tempfile import TemporaryDirectory
from threading import Event, Thread
import time

from smoke import BIN, HOST, Studio, studio


class Fixture(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, payload):
        body = json.dumps(payload).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        assert self.path == "/v1/chat/completions"
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        msgs = request["messages"]
        self.server.requests.append(request)
        previous = msgs[1:-1]
        text = msgs[-1]["content"]
        assert msgs[0]["role"] == "system" and msgs[-1]["role"] == "user"
        if text == "block":
            self.server.started.set()
            self.server.release.wait(timeout=5)
        if text == "fail":
            self.reply({"error": "test error"})
            return
        if "tools" in request:
            names = [t["function"]["name"] for t in request["tools"]]
            if "skip_retrieval" in names:
                name, args = "skip_retrieval", {}
            elif previous:
                name, args = names[0], {"query": previous[-2]["content"]}
            else:
                name, args = names[-1], {}
            message = {"tool_calls": [dict(type="function", function=dict(
                name=name, arguments=json.dumps(args)))]}
        else:
            content = "x" * 7500 if text == "long" else "answer " + text
            message = {"role": "assistant", "content": content}
        self.reply({"choices": [{"message": message}], "usage": {"total_tokens": 7}})

    def do_GET(self):
        self.server.reads.append(self.path)
        self.reply({"answer": "delivered"})


def config(nodes=None, steps=None):
    flow = dict(name="conversation", steps=steps or [], top_k=1, temperature=0, prompt="test")
    if nodes:
        flow["graph"] = {"start": nodes[0]["id"], "nodes": nodes}
    return flow


def start(app, path, **kwargs):
    return app.request(path + "/conversations", {"version": 1}, **kwargs)["id"]


def ask(app, path, cid, question, **kwargs):
    return app.request(path + "/run", dict(question=question, conversation_id=cid), **kwargs)


def create(app, flow, **kwargs):
    return "flows/" + str(app.request("flows", {"flow": flow}, **kwargs)["id"])


def history(server, n=-1):
    return [(m["role"], m["content"]) for m in server.requests[n]["messages"][1:-1]]


def local(home, server, base):
    with studio(home) as app:
        provider = {"base": base + "/v1", "model": "local"}
        app.put("provider", {"provider": provider})
        generation = config(steps=["generate"])
        path = create(app, generation)
        cid = start(app, path)
        url = path + "/conversations/" + cid
        first = ask(app, path, cid, "first")
        assert not history(server)
        assert "history" not in first
        assert ask(app, path, cid, "fail")["status"] == "failed"
        ask(app, path, cid, "second")
        assert history(server) == [("user", "first"), ("assistant", "answer first")]
        assert app.request(url)["count"] == 3
        # Stateless callers are unaffected, even for the same user and flow.
        app.request(path + "/run", {"question": "outside"})
        assert not history(server)
        other = create(app, generation)
        ask(app, other, cid, "wrong flow", status=404)
        ask(app, path, start(app, path), "separate")
        assert not history(server)
        app.put(path + "/publish", {"version": 1, "enabled": True})
        public = path.replace("flows/", "published/")
        ask(app, public, cid, "wrong source", status=404)
        live = start(app, public)
        ask(app, public, live, "live")
        app.put(path + "/publish", {"version": 1, "enabled": True})
        ask(app, public, live, "wrong release", status=404)
        assert not app.request(public + "/conversations")
        app.put("provider", {"provider": dict(provider, model="changed")})
        ask(app, path, cid, "wrong model", status=409)
        app.put("provider", {"provider": provider})
    with studio(home) as app:
        ask(app, path, cid, "third")
        assert [msg for _, msg in history(server)] == ["first", "answer first", "second", "answer second"]
        app.request("runs/" + str(first["id"]), method="DELETE")
        assert app.request(url)["title"] == "fail"
        ask(app, path, cid, "fourth")
        assert all("first" not in msg for _, msg in history(server))
        with ThreadPoolExecutor(max_workers=1) as pool:
            pending = pool.submit(ask, app, path, cid, "block")
            try:
                assert server.started.wait(timeout=4)
                assert app.request(url)["status"] == "running"
                ask(app, path, cid, "concurrent", status=409)
                app.request(url, method="DELETE", status=409)
            finally:
                server.release.set()
            assert pending.result()["status"] == "succeeded"
        for i in range(10):
            ask(app, path, cid, str(i))
        assert len(history(server)) == 16 and history(server)[0] == ("user", "1")
        ask(app, path, cid, "long")
        last = ask(app, path, cid, "after")
        assert len(history(server)) == 2 and sum(len(s) for _, s in history(server)) <= 6000
        app.request(url, method="DELETE")
        app.request(url, status=404)
        ask(app, path, cid, "cleared", status=404)
        assert app.request(f"runs/{last['id']}")["answer"] == "answer after"
        second = start(app, path)
        app.put(path, {"version": 1, "flow": generation})
        ask(app, path, second, "stale", status=404)
        app.request(path + "/conversations", dict(version=1), status=409)
        print("PASS: stateless compatibility, scope, restart, serialization, history bounds and clearing")

        tool = app.request("tools", dict(name="Order", description="lookup order",
            url=base + "/orders", method="GET", input_field="q", result_pointer="/answer"))
        for kind in ("agent_tool", "agent"):
            binding = dict(tool_ids=[tool["id"]], max_calls=1) if kind == "agent" else dict(
                tool_id=tool["id"], method="GET")
            path = create(app, config([dict(id="lookup", kind=kind, next="output", **binding)]))
            cid = start(app, path)
            assert ask(app, path, cid, "FM1024")["answer"] == "FM1024"
            assert ask(app, path, cid, "delivery?")["answer"] == "delivered"
            assert history(server)[0] == ("user", "FM1024")
        assert server.reads == ["/orders?q=FM1024"] * 2
        rag = create(app, config(steps=["plan", "retrieve", "generate"]))
        cid = start(app, rag)
        ask(app, rag, cid, "earlier")
        ask(app, rag, cid, "follow up")
        assert history(server) == history(server, -2) == [("user", "earlier"), ("assistant", "answer earlier")]
        print("PASS: both Agent node types and retrieval planning use successful conversational turns")

        bounded = create(app, config([dict(id="format", kind="template", text="{{text}}", next="output")]))
        cid = start(app, bounded)
        for _ in range(40):
            ask(app, bounded, cid, "ok")
        ask(app, bounded, cid, "one too many", status=409)
        for _ in range(49):
            start(app, bounded)
        app.request(bounded + "/conversations", dict(version=1), status=400)
        print("PASS: 40-turn and 50-conversation limits")


def bearer(token):
    return {"Authorization": "Bearer " + token}


@contextmanager
def team(home, admin):
    app = Studio(home)
    app.env["FORGEMIND_ADMIN_TOKEN"] = admin
    proc = subprocess.Popen([BIN, "start"], env=app.env)
    try:
        deadline = time.monotonic() + 10
        while proc.poll() is None and time.monotonic() < deadline:
            try:
                app.request("state", headers=bearer(admin))
                break
            except ConnectionRefusedError:
                time.sleep(0.05)
        else:
            raise RuntimeError("team workspace did not start")
        yield app
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()


def members(home, server, base):
    token = secrets.token_hex(32)
    root = bearer(token)
    with team(home, token) as app:
        app.request("provider", {"provider": {"base": base + "/v1", "model": "local"}}, method="PUT", headers=root)
        def member(user, role):
            return bearer(app.request("members", dict(name=user, role=role), headers=root)["token"])
        alice = member("alice", "runner")
        bob = member("bob", "runner")
        reviewer = member("review", "reviewer")
        editor = member("writer", "editor")
        path = create(app, config([
            dict(kind="approval", id="check", prompt="Review", next="write"),
            dict(kind="generate", id="write", next="output"),
        ]), headers=root)
        draft = start(app, path, headers=editor)
        app.request(path + "/conversations/" + draft, headers=root, status=404)
        app.request(path + "/publish", {"version": 1, "enabled": True}, method="PUT", headers=root)
        path = path.replace("flows/", "published/")
        cid = start(app, path, headers=alice)
        chat = path + "/conversations/" + cid
        assert not app.request(path + "/conversations", headers=bob)
        app.request(chat, headers=bob, status=404)
        app.request(chat, headers=bob, method="DELETE", status=404)
        ask(app, path, cid, "other", headers=bob, status=404)

        def pending(question):
            result = ask(app, path, cid, question, headers=alice)
            assert result["status"] == "waiting"
            return result["id"]
        rejected = pending("declined content")
        app.request(f"runs/{rejected}/decision", dict(approve=False), headers=reviewer)
        first = pending("remember")
        verdict = app.request(f"runs/{first}/decision", dict(approve=True, note="private note"), headers=reviewer)
        assert verdict["reviewer"] == "review" and verdict["owner"] == "alice"
        assert history(server) == []
        rid = pending("follow-up")
        app.request(f"{path}/runs/{rid}", headers=bob, status=404)
        assert app.request(f"{path}/runs/{rid}", headers=alice)["status"] == "waiting"
        ask(app, path, cid, "duplicate", headers=alice, status=409)
        app.request(chat, headers=alice, method="DELETE", status=409)
    with team(home, token) as app:
        before = len(server.requests)
        result = app.request(f"runs/{rid}/decision", dict(approve=True), headers=reviewer)
        assert result["status"] == "succeeded"
        assert history(server) == [("user", "remember"), ("assistant", "answer remember")]
        app.request(f"runs/{rid}/decision", dict(approve=True), headers=reviewer, status=409)
        assert len(server.requests) == before + 1
        view = app.request(chat, headers=alice)
        assert view["status"] == "succeeded" and view["count"] == 3
        assert "private note" not in str(view)
        assert all("approval" not in m and "events" not in m for m in view["messages"])
        app.request(chat, method="DELETE", headers=alice)
        print("PASS: team isolation, reviewer attribution, approval resume, rejection and no replay")


if __name__ == "__main__":
    with ThreadingHTTPServer((HOST, 0), Fixture) as server:
        server.requests, server.reads = [], []
        server.started, server.release = Event(), Event()
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            base = f"http://{HOST}:{server.server_port}"
            with TemporaryDirectory(prefix="forgemind-chat-") as home:
                local(home, server, base)
            with TemporaryDirectory(prefix="forgemind-team-chat-") as home:
                members(home, server, base)
        finally:
            server.shutdown()
            thread.join()
