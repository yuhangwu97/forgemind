"""Loopback-only integration tests for authenticated hooks, timers and robots."""
import base64
import hashlib
import hmac
import json
import sqlite3
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, contextmanager
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from urllib.parse import parse_qs, urlsplit

from smoke import BIN, HOST, Studio
from tools import create, publish

ADMIN = "local-exercise-operator-token-000012345"
SIGNING_SECRET = "test-signing-string-9001"
PRIVATE_KEY = "test-webhook-key-9002"
APPROVER = "testing-approval-only"
messages = []
writes = []


class Receiver(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        target = urlsplit(self.path)
        if target.path == "/store":
            writes.append(data)
            response = {"accepted": True}
        else:
            messages.append((target, data))
            # Include secrets in a failed API response to check redaction.
            if target.path.endswith("/send") and "fail-alert" in str(data):
                response = {"errcode": 310000, "errmsg": PRIVATE_KEY}
            elif target.path.startswith("/open-apis"):
                response = {"code": 0}
            else:
                response = {"errcode": 0}
        body = json.dumps(response).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


class Admin(Studio):
    def request(self, path, *args, token=ADMIN, **kwargs):
        headers = {"Authorization": "Bearer " + token}
        return super().request(path, *args, headers=headers, **kwargs)

    def hook(self, trigger, event, question="hello", status=200, origin=None):
        headers = {"Content-Type": "application/json",
                   "Authorization": "Bearer " + trigger["secret"]}
        if event:
            headers["Idempotency-Key"] = event
        if origin:
            headers["Origin"] = origin
        with closing(HTTPConnection(HOST, self.port, timeout=15)) as conn:
            conn.request("POST", "/hooks/" + str(trigger["id"]),
                         json.dumps({"question": question}), headers)
            reply = conn.getresponse()
            body = reply.read()
            assert reply.status == status, (reply.status, body[:120])
            if status == 200:
                return json.loads(body)

    def trigger(self, flow, kind="webhook", name="demo", **kwargs):
        row = next(f for f in self.request("state")["flows"] if f["id"] == flow)
        return self.request("automations", dict(workflow=flow, name=name,
                            release=row["published_revision"], kind=kind, **kwargs))

    def event(self, trigger, delivery=None):
        end = time.monotonic() + 10
        while time.monotonic() < end:
            events = self.request("automations")["events"]
            for item in events:
                if item["trigger_id"] == trigger["id"] and item["status"] != "processing":
                    if not delivery or item["delivery"] == delivery:
                        return item
            time.sleep(.08)
        raise AssertionError(("No matching event", trigger["id"], delivery, events))


@contextmanager
def server(home, endpoint):
    app = Admin(home)  # Studio strips all inherited FORGEMIND_* variables.
    app.env.update(
        FORGEMIND_ADMIN_TOKEN=ADMIN, FORGEMIND_APPROVER_TOKEN=APPROVER,
        FORGEMIND_ALLOW_LOCAL_BOTS="1",
        FORGEMIND_FEISHU_WEBHOOK=endpoint + "/open-apis/bot/v2/hook/" + PRIVATE_KEY,
        FORGEMIND_DINGTALK_WEBHOOK=endpoint + "/robot/send?access_token=" + PRIVATE_KEY,
        FORGEMIND_WECOM_WEBHOOK=endpoint + "/cgi-bin/webhook/send?key=" + PRIVATE_KEY,
        FORGEMIND_FEISHU_SECRET=SIGNING_SECRET, FORGEMIND_DINGTALK_SECRET=SIGNING_SECRET,
    )
    proc = subprocess.Popen([BIN, "start"], env=app.env)
    try:
        end = time.monotonic() + 10
        while proc.poll() is None and time.monotonic() < end:
            try:
                app.request("state")
                break
            except ConnectionRefusedError:
                time.sleep(.05)
        else:
            raise AssertionError("Studio did not start")
        yield app
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=4)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()


def signature(key, body):
    return base64.b64encode(hmac.new(key.encode(), body.encode(), hashlib.sha256).digest()).decode()


def exercise(home, endpoint):
    with server(home, endpoint) as app:
        reader = app.request("members", dict(name="robot_reader", role="runner"))["token"]
        app.request("automations", status=403, token=reader)
        app.request("automations", status=403, auth=False)
        flow = create(app, dict(kind="template", text="Receipt {{question}}"))
        app.request("automations", dict(kind="webhook", workflow=flow, name="x", release=""), status=400)
        publish(app, flow)
        source = app.trigger(flow, bot="feishu", include_result=True)
        app.hook(source, None, status=400)
        app.hook(source, "event-1", status=403, origin="https://example.invalid")
        app.hook(dict(source, secret="x"*44), "event-1", status=401)
        with ThreadPoolExecutor(max_workers=6) as executor:
            replies = list(executor.map(lambda _: app.hook(source, "event-1"), range(6)))
        assert len({r["event_id"] for r in replies}) == 1
        assert sum(not r["duplicate"] for r in replies) == 1
        receipt = app.hook(source, "event-1")
        assert receipt["duplicate"] and receipt["answer"] == "Receipt hello"
        assert "flow" not in receipt and "events" not in receipt
        assert app.request("runs/" + str(receipt["id"]))["owner"] == "automation"
        app.hook(source, "event-1", "different", 409)
        app.event(source, "sent")
        assert len(messages) == 1
        target, data = messages[0]
        assert PRIVATE_KEY in target.path and data["msg_type"] == "text"
        assert "Receipt hello" in data["content"]["text"]
        assert data["sign"] == signature(data["timestamp"] + "\n" + SIGNING_SECRET, "")
        path = "automations/" + str(source["id"])
        app.put(path, {"enabled": False})
        app.hook(source, "event-2", status=409)
        app.put(path, {"enabled": True})
        rotated = app.request(path + "/rotate", {})
        app.hook(source, "event-1", status=401)
        assert app.hook(rotated, "event-1")["id"] == receipt["id"]
        publish(app, flow)
        app.hook(rotated, "event-2", status=409)
        app.request(path, method="DELETE")
        app.hook(rotated, "event-2", status=401)
        print("PASS: admin, hook credentials, exact duplicate claims, publication isolation, signed Feishu")

        tool = app.request("tools", dict(name="store", url=endpoint + "/store", method="POST", input_field="text"))
        gated = create(app, dict(kind="approval", prompt="Approve?"),
                       dict(kind="tool", method="POST", tool_id=tool["id"]))
        publish(app, gated)
        controlled = app.trigger(gated, bot="dingtalk")
        wait = app.hook(controlled, "e-2", "pending-text")
        assert wait["status"] == "waiting" and not writes
        app.request(f"runs/{wait['id']}/decision", {"approve": True}, status=403)
        assert len(messages) == 1 and not writes
        timer = app.trigger(flow, kind="interval", question="scheduled", minutes=10)
        daily = app.trigger(flow, kind="daily", question="daily", minutes=720)
        daily_path = "automations/" + str(daily["id"])
        app.put(daily_path, {"enabled": False})

    # Reproduce a long outage using only this test workspace. A schedule
    # missed by multiple periods must create one, not several, fresh runs.
    with closing(sqlite3.connect(Path(home) / "studio.sqlite3")) as db:
        db.execute("UPDATE automations SET next_at=unixepoch()-6011 WHERE next_at IS NOT NULL")
        db.commit()

    with server(home, endpoint) as app:
        assert app.hook(controlled, "e-2", "pending-text")["id"] == wait["id"]
        assert not writes and len(messages) == 1
        decision = dict(approve=True, credential=APPROVER)
        app.request(f"runs/{wait['id']}/decision", decision)
        app.request(f"runs/{wait['id']}/decision", decision, status=409)
        assert app.hook(controlled, "e-2", "pending-text")["status"] == "succeeded"
        assert writes == [{"text": "pending-text"}]
        app.event(controlled, "sent")
        target, data = messages[-1]
        args = parse_qs(target.query)
        assert data["msgtype"] == "text" and "pending-text" not in data["text"]["content"]
        assert args["access_token"] == [PRIVATE_KEY]
        assert args["sign"] == [signature(SIGNING_SECRET, args["timestamp"][0] + "\n" + SIGNING_SECRET)]
        timer_event = app.event(timer)
        assert app.request("runs/" + str(timer_event["run_id"]))["answer"] == "Receipt scheduled"
        error = app.trigger(gated, name="fail-alert", bot="wecom", failures_only=True)
        reject = app.hook(error, "e-3")
        app.request(f"runs/{reject['id']}/decision", dict(approve=False, credential=APPROVER))
        assert not app.hook(error, "e-3").get("answer")
        assert "310000" in app.event(error, "failed")["delivery_error"]
        target, data = messages[-1]
        assert parse_qs(target.query)["key"] == [PRIVATE_KEY]
        assert data["msgtype"] == "text" and "ForgeMind" in data["text"]["content"]
        assert len(writes) == 1
        print("PASS: restart while waiting, approval and rejection, signed DingTalk and WeCom failures")
    with server(home, endpoint) as app:
        state = app.request("automations")
        assert sum(e["trigger_id"] == timer["id"] for e in state["events"]) == 1
        assert not any(e["trigger_id"] == daily["id"] for e in state["events"])
        assert next(a["next_at"] for a in state["automations"] if a["id"] == timer["id"]) > time.time()
        assert len(messages) == 3
        for secret in (source["secret"], rotated["secret"], controlled["secret"], PRIVATE_KEY, SIGNING_SECRET):
            assert secret not in str(state)
            for file in Path(home).glob("studio.sqlite3*"):
                assert secret.encode() not in file.read_bytes()
        print("PASS: schedules coalesce missed intervals, pause survives restart, credentials stay private")


if __name__ == "__main__":
    with TemporaryDirectory() as home, ThreadingHTTPServer((HOST, 0), Receiver) as api:
        thread = Thread(target=api.serve_forever, daemon=True)
        thread.start()
        try:
            exercise(home, f"http://{HOST}:{api.server_port}")
        finally:
            api.shutdown()
            thread.join()
