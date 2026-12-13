"""Shared workspace RBAC checks with disposable accounts and no network tools."""
import secrets
import sqlite3
import subprocess
import time
from contextlib import contextmanager
from http.client import HTTPConnection
from pathlib import Path
from tempfile import TemporaryDirectory

from smoke import BIN, HOST, Studio, studio


@contextmanager
def team(home):
    app = Studio(home)
    app.env["FORGEMIND_TEAM"] = "1"
    proc = subprocess.Popen([BIN, "start"], env=app.env)
    try:
        for _ in range(150):
            assert proc.poll() is None
            try:
                app.request("state", status=401)
                break
            except ConnectionRefusedError:
                time.sleep(.05)
        else:
            raise TimeoutError("Team startup")
        yield app
    finally:
        proc.terminate()
        proc.wait(timeout=8)


def access(token):
    return {"Authorization": "Bearer " + token}


def cookie(app, token):
    conn = HTTPConnection(HOST, app.port, timeout=5)
    try:
        conn.request("POST", "/api/auth/login", headers={"X-ForgeMind": "1", **access(token)})
        response = conn.getresponse()
        assert response.status == 200
        value = response.getheader("Set-Cookie")
        assert "HttpOnly" in value and "SameSite=Strict" in value and token not in value
        return {"Cookie": value.split(";")[0]}
    finally:
        conn.close()


def check():
    with TemporaryDirectory(prefix="forge-team-") as home:
        with studio(home):
            guarded = Studio(home)
            guarded.env["FORGEMIND_TEAM"]="1"
            conflict = subprocess.run([BIN, "start"],env=guarded.env,capture_output=True,timeout=5)
            assert conflict.returncode and not (Path(home)/"admin.token").exists()
        with team(home) as app:
            token_path = Path(home) / "admin.token"
            admin = access(token_path.read_text().strip())
            assert not (token_path.stat().st_mode & 0o077)
            assert app.request("me", headers=admin)["role"] == "admin"
            app.request("me", headers=access(secrets.token_hex()), status=401)
            app.request("me", headers=admin, auth=False, status=403)
            app.request("members", {"name": "automation", "role": "editor"}, headers=admin, status=400)
            roles = {}
            for role in ("runner", "editor", "reviewer", "runner"):
                name = role + str(len(roles))
                roles[name] = app.request("members", {"name": name, "role": role}, headers=admin)["token"]
            run, edit, review, other = map(access, roles.values())
            for who in (run, edit, review):
                app.request("members", headers=who, status=403)
                app.request("automations", headers=who, status=403)
                app.request("provider", {}, method="PUT", headers=who, status=403)
                app.request("tools", {}, headers=who, status=403)
            app.request("state", headers=review, status=403)
            app.request("state", headers=run, status=403)
            app.request("runs", headers=run, status=403)
            app.request("flows/1/run", {"question": "demo"}, headers=run, status=403)
            assert "executable" not in app.request("state", headers=edit)
            base = app.request("templates", headers=edit)[0]["flow"]
            base["graph"] = dict(start="gate", nodes=[dict(id="gate",kind="approval",prompt="Check",next="output")])
            fid = app.request("flows", dict(flow=base), headers=edit)["id"]
            path = f"flows/{fid}/publish"
            for who in (run, edit, review):
                app.request(path, {}, method="PUT", headers=who, status=403)
            app.request(path, dict(version=1,enabled=True), method="PUT", headers=admin)
            pub = f"published/{fid}"
            cid = app.request(pub+"/conversations", dict(version=1), headers=run)["id"]
            assert not app.request(pub+"/conversations", headers=other)
            app.request(pub+"/conversations/"+cid, headers=other, status=404)
            result = app.request(pub+"/run", dict(question="request",conversation_id=cid), headers=run)
            rid = str(result["id"])
            assert result["status"] == "waiting"
            app.request(pub+"/runs/"+rid, headers=other, status=404)
            assert not app.request("runs", headers=edit)
            assert app.request("approvals/waiting", headers=edit)["count"] == 0
            assert not app.request("state", headers=edit)["waiting"]
            app.request("runs/"+rid, headers=edit, status=404)
            assert app.request("runs", headers=review)[0]["owner"] == "runner0"
            for who in (run, edit):
                app.request(f"runs/{rid}/decision", dict(approve=True), headers=who, status=403)
            done = app.request(f"runs/{rid}/decision", dict(approve=True), headers=review)
            assert done["reviewer"] == "reviewer2"
            assert app.request(pub+"/runs/"+rid, headers=run)["answer"] == "request"
            app.request(pub+"/runs/"+rid, headers=other, status=404)
            session = cookie(app, roles["runner0"])
            assert app.request("me", headers=session)["name"] == "runner0"
            app.request("auth/logout", method="POST", headers=session)
            app.request("me", headers=session, status=401)
            session = cookie(app, roles["runner0"])
            app.request("members/runner0", method="DELETE", headers=admin)
            for headers in [run, session]:
                app.request("me", headers=headers, status=401)
            app.request("members", dict(name="runner0", role="editor"), headers=admin, status=400)
            with sqlite3.connect(Path(home)/"studio.sqlite3") as db:
                dump = "\n".join(db.iterdump())
                assert all(key not in dump for key in [*roles.values(),token_path.read_text().strip()])
        with team(home) as app:
            assert app.request("me", headers=admin)["role"] == "admin"
            assert app.request("me", headers=edit)["name"] == "editor1"
            app.request("me", headers=run,status=401)
        del app.env["FORGEMIND_TEAM"]
        blocked = subprocess.run([BIN,"start"], env=app.env, capture_output=True, timeout=5)
        assert blocked.returncode and b"FORGEMIND_TEAM" in blocked.stderr
    print("PASS: admin/editor/reviewer/runner, per-user receipts and chats, logout, revocation, restart")


if __name__ == "__main__":
    check()
