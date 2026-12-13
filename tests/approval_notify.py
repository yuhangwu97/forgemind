"""Approval notifications. All external calls use disposable loopback receivers."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from http.client import RemoteDisconnected
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
from threading import Event, Thread
from urllib.parse import parse_qs, urlsplit

from automation import APPROVER, PRIVATE_KEY, SIGNING_SECRET, server, signature
from smoke import HOST, studio
from tools import create, decision, definition, publish, submit


class Receiver(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        target = urlsplit(self.path)
        if target.path == "/write":
            self.server.writes.append(body)
            data = {"saved": True}
        else:
            self.server.events.append((target, body))
            self.server.received.set()
            self.server.release.wait(timeout=5)
            if self.server.fail:
                data = {"code": 999, "errmsg": PRIVATE_KEY}
            elif target.path.startswith("/open-apis/"):
                data = {"code": 0}
            else:
                data = {"errcode": 0}
        raw = json.dumps(data).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        try:
            self.wfile.write(raw)
        except (BrokenPipeError, ConnectionResetError):
            pass  # The interruption test stops Studio before a response arrives.


@contextmanager
def receiver():
    with ThreadingHTTPServer((HOST, 0), Receiver) as bot:
        bot.events, bot.writes, bot.fail = [], [], False
        bot.received, bot.release = Event(), Event()
        bot.release.set()
        bot.url = f"http://{HOST}:{bot.server_port}"
        thread = Thread(target=bot.serve_forever, daemon=True)
        thread.start()
        try:
            yield bot
        finally:
            bot.release.set()
            bot.shutdown()
            thread.join(timeout=4)


def review(bot="feishu"):
    return dict(kind="approval", prompt="Internal review text", notify=bot)


def decide(app, pending, state, approve=True, **kwargs):
    rid = pending["id"]
    run = app.request(decision(rid), dict(approve=approve, credential=APPROVER, note="private note"), **kwargs)
    assert run["status"] == ("succeeded" if approve else "rejected"), run.get("error")
    assert run["approval"]["notification_status"] == state
    assert app.request(f"runs/{rid}")["approval"] == run["approval"]
    assert not any(secret in json.dumps(run) for secret in (PRIVATE_KEY, SIGNING_SECRET, "notify_binding"))
    return run


def exercise(home, bot):
    with server(home, bot.url) as app:
        credentials = {role: app.request("members", dict(role=role, name="notice_" + role))["token"]
                       for role in ("editor", "reviewer", "runner")}
        for invalid in (bot.url, "sms", "Feishu", "", "feishu,dingtalk"):
            app.request("flows", dict(flow=definition(review(invalid))), status=400)
        tool = app.request("tools", dict(name="Internal write", method="POST", input_field="text",
                                         url=bot.url + "/write"))
        branch = dict(kind="branch", op="less_than", value="10", otherwise="output")
        post = dict(kind="tool", method="POST", tool_id=tool["id"])
        stale_flow = create(app, review())
        stale = submit(app, stale_flow)
        app.put(f"flows/{stale_flow}", dict(version=1, flow=definition(review("wecom"))))
        app.request(decision(stale["id"]), dict(approve=True, credential=APPROVER), status=400)
        decide(app, stale, "skipped", False)

        flow = create(app, branch, review(), post)
        publish(app, flow)
        assert submit(app, flow, question="10")["status"] == "succeeded"
        reject = submit(app, flow, question="8")
        assert reject["approval"]["notification_status"] == "waiting"
        assert "notify_binding" not in json.dumps(app.request(f"runs/{reject['id']}"))
        for role in ("runner", "editor"):
            app.request(decision(reject["id"]), dict(approve=True, credential=APPROVER),
                        token=credentials[role], status=403)
        app.request(decision(reject["id"]), dict(approve=True), token=credentials["reviewer"], status=403)
        decide(app, reject, "skipped", False, token=credentials["reviewer"])
        pending = submit(app, flow, live=True, question="9")
        assert pending["status"] == "waiting" and "approval" not in pending
        assert not bot.writes and not bot.events
        rid = pending["id"]
        path = decision(rid)

        def attempt(_):
            try:
                app.request(path, dict(approve=True, credential=APPROVER), token=credentials["reviewer"])
                return 200
            except AssertionError as error:
                assert error.args[0][0:2] == (path, 409), error
                return 409

        with ThreadPoolExecutor(max_workers=2) as executor:
            assert sorted(executor.map(attempt, range(2))) == [200, 409]
        result = app.request(f"runs/{rid}", token=credentials["reviewer"])
        assert result["status"] == "succeeded" and result["approval"]["notification_status"] == "sent"
        assert result["reviewer"] == "notice_reviewer"
        assert bot.writes == [{"text": "9"}] and len(bot.events) == 1
        target, data = bot.events[0]
        assert target.path.startswith("/open-apis/bot/v2/hook/")
        assert data["content"] == {"text": f"ForgeMind · 运行 #{rid} · 审批已通过"}
        assert data["sign"] == signature(data["timestamp"] + "\n" + SIGNING_SECRET, "")
        app.request(path, dict(approve=True, credential=APPROVER), status=409)
        assert len(bot.events) == 1 and len(bot.writes) == 1

        bot.fail = True
        failed = decide(app, submit(app, flow, question="4"), "failed")
        assert json.loads(failed["answer"]) == {"saved": True}
        assert len(bot.events) == 2 and bot.writes[-1] == {"text": "4"}
        bot.fail = False
        for channel in ("dingtalk", "wecom"):
            request = submit(app, create(app, review(channel)))
            decide(app, request, "sent")
            target, data = bot.events[-1]
            assert data["text"]["content"] == f"ForgeMind · 运行 #{request['id']} · 审批已通过"
            if channel == "dingtalk":
                query = parse_qs(target.query)
                assert query["sign"] == [signature(SIGNING_SECRET, query["timestamp"][0] + "\n" + SIGNING_SECRET)]
            else:
                assert target.path == "/cgi-bin/webhook/send"
        assert len(bot.events) == 4 and len(bot.writes) == 2
        print("PASS: role checks, skipped branch, rejection, atomic claim, signed notices and isolated failures")
        same = submit(app, create(app, review()))
        changed = submit(app, create(app, review()))
    with server(home, bot.url) as app:
        decide(app, same, "sent")
        assert len(bot.events) == 5
    with receiver() as other, server(home, other.url) as app:
        before = app.request(f"runs/{changed['id']}")
        assert before["approval"]["notification_status"] == "changed" and "notify_binding" not in before
        decide(app, changed, "changed")
        assert not other.events and len(bot.events) == 5
    with sqlite3.connect(Path(home) / "studio.sqlite3") as db:
        assert not any(PRIVATE_KEY in raw or SIGNING_SECRET in raw for (raw,) in db.execute("SELECT data FROM runs"))
    print("PASS: restart, stable bindings and no reroute on bot configuration change")


def interrupt():
    with TemporaryDirectory(prefix="fm-notice-interrupt-") as home, receiver() as bot:
        with ThreadPoolExecutor(max_workers=1) as pool:
            with server(home, bot.url) as app:
                pending = submit(app, create(app, review()))
                rid = pending["id"]
                bot.release.clear()
                task = pool.submit(app.request, decision(rid), dict(approve=True, credential=APPROVER))
                assert bot.received.wait(timeout=3)
                inflight = app.request(f"runs/{rid}")
                assert inflight["approval"]["notification_status"] == "sending"
            bot.release.set()
            try:
                task.result(timeout=4)
            except (RemoteDisconnected, ConnectionResetError):
                pass
            else:
                raise AssertionError("Expected an interrupted HTTP request")
        with server(home, bot.url) as app:
            after = app.request(f"runs/{rid}")
            assert after["status"] == "failed" and after["approval"]["notification_status"] == "unknown"
            app.request(decision(rid), dict(approve=True, credential=APPROVER), status=409)
            assert len(bot.events) == 1
        print("PASS: interrupted notification remains unknown without automatic replay")


def unconfigured():
    with TemporaryDirectory(prefix="fm-notice-offline-") as home, studio(home) as app:
        fid = create(app, review(), dict(kind="template", text="ok"))
        pending = submit(app, fid)
        assert pending["approval"]["notification_status"] == "unconfigured"
        assert decide(app, pending, "unconfigured")["answer"] == "ok"
        old = submit(app, create(app, dict(kind="approval", prompt="No bot")))
        assert "notification_status" not in old["approval"] and "notify" not in old["approval"]
        assert app.request(decision(old["id"]), dict(approve=True))["status"] == "succeeded"
        print("PASS: missing channel does not block the workflow and legacy approvals still work")


if __name__ == "__main__":
    with TemporaryDirectory(prefix="fm-notice-") as directory, receiver() as local:
        exercise(directory, local)
    unconfigured()
    interrupt()
