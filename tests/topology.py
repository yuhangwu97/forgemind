"""End-to-end graph edits in disposable workspaces and loopback business APIs."""
import json
import os
from tempfile import TemporaryDirectory

from designer import Fixture, import_tools, practice, serve, tickets
from editing import confirm, draft, preview
from smoke import studio
from tools import create, decision, publish, submit


def execute():
    mode = "ai" if os.getenv("FORGEMIND_TEST_AI") == "1" else "local"
    with TemporaryDirectory() as home, studio(home) as app, practice() as url:
        order, stock, write = import_tools(app, url)
        fid = create(app, dict(kind="tool", tool_id=order, method="GET"))
        publish(app, fid)
        before = draft(app, fid)
        p = None
        for index, instruction in enumerate([
            "在 n0 后添加工具“库存查询”",
            "在刚才的节点后添加条件，库存低于 15 时进入人工审批，否则直接输出",
            "在审批前添加模板“订单 {{question}}，商品 {{vars.sku}}，库存 {{vars.available}}”",
            "在审批后添加工具“创建客服工单”",
        ], 1):
            p = preview(app, fid, instruction, p, mode=mode)
            assert p['source'] == mode and p['turn'] == index
            if mode == "ai":
                assert p['tokens'] > 0
        nodes = p["flow"]["graph"]["nodes"]
        assert [n["tool_id"] for n in nodes if n["kind"] == "tool"] == [order, stock, write]
        fields = {f["pointer"] for n in nodes if n['kind'] == "map" for f in n["fields"]}
        assert {"/data/sku", "/available", "/data/found"} <= fields
        gate = next(n for n in nodes if n["kind"] == "approval")
        branch = next(n for n in nodes if n.get("op") == "less_than")
        for bad in [f"删除节点 {gate['id']}", f"将 {branch['id']} 的否分支连接到 {gate['next']}",
                    "将 n0 连接到 n0", "在 n0 后添加工具“未知工具”", "在 n0 后添加模板“{{vars.unknown}}”"]:
            preview(app, fid, bad, p, status=400)
        assert draft(app, fid) == before and not app.request('runs') and not tickets(url)
        confirm(app, fid, p, consent=False, status=400)
        forged = dict(p, proposal=p["proposal"]+"x")
        confirm(app, fid, forged, status=400)
        assert draft(app, fid) == before
        confirm(app, fid, p)
        assert draft(app, fid)["flow"] == p["flow"] and draft(app, fid)["published"] == 1
        confirm(app, fid, p, status=409)
        assert not app.request("runs") and not tickets(url)
        live = submit(app, fid, question="FM1024", live=True)
        assert live["status"] == "succeeded" and not live["approval"]
        for allow in (False, True):
            pending = submit(app, fid, question="FM1024")
            assert pending['status'] == "waiting" and not tickets(url)
            outgoing = json.loads(pending["approval"]["preview"].split("\n\n")[1])
            assert outgoing == {"text": "订单 FM1024，商品 SKU-7，库存 12"}
            answer = app.request(decision(pending['id']), dict(approve=allow))
            assert answer["status"] == ("succeeded" if allow else "rejected")
        assert tickets(url) == [dict(outgoing, id="T-001")]
        print("PASS:", mode, "four structural turns, OpenAPI, preserved publication, approval and exactly one matching write")


def paths():
    with TemporaryDirectory() as home, studio(home) as app:
        step = dict(kind="template", text="{{text}}")
        fid = create(app, step, dict(step, text="approved {{text}}"))
        one = preview(app, fid, "在 n0 和 n1 之间插入条件，包含“VIP”时继续，否则直接输出")
        assert {c["op"] for c in one["changes"]} == {"add_node", "rewire"}
        changed = preview(app, fid, "将 n2 的条件改成等于“VIP”", one)
        assert changed["last_changes"][0]["op"] == "condition"
        swap = preview(app, fid, "Swap branches of n2", changed)
        assert len(swap["last_changes"]) == 2
        restored = preview(app, fid, "将 n2 的是分支连接到 n1；将 n2 的否分支连接到 output", swap)
        assert restored["flow"] == changed["flow"]
        preview(app, fid, "删除节点 n2", restored, status=400)
        undone = preview(app, fid, "删除节点 n2，保留是分支", restored)
        assert not undone["changes"]
        confirm(app, fid, undone, status=400)
        added = preview(app, fid, 'Add template "other {{text}}" on n2 otherwise', restored)
        removed = preview(app, fid, "删除刚才新增的节点", added)
        assert removed["flow"] == restored["flow"]
        preview(app, fid, "Connect n2 otherwise to n1", added, status=400)
        linked = preview(app, fid, "Connect n1 to n3", added)
        confirm(app, fid, linked)
        assert submit(app, fid, question="VIP")["answer"] == "other approved VIP"
        assert submit(app, fid, question="VIP customer")["answer"] == "other VIP customer"
        print("PASS: add, condition change, swap, atomic connections, delete, orphan rejection and both runtime paths")


def variables():
    with TemporaryDirectory() as home, studio(home) as app:
        order, *_ = app.request("designer/practice", {})
        fid = create(app, dict(kind="tool", tool_id=order["id"], method="GET"))
        plan = preview(app, fid, "在 n0 后添加模板“商品 {{ vars.sku }}，物流 {{vars.status}}”")
        assert plan["flow"]["graph"]["nodes"][1]["kind"] == "map"
        confirm(app, fid, plan)
        assert submit(app, fid, question="FM4096")["answer"] == "商品 SKU-8，物流 confirmed"
        preview(app, fid, "删除节点 n1", version=2, status=400)
        a = preview(app, 1, "在 n2 前增加人工审批")
        reverted = preview(app, 1, "删除节点 n3", a)
        assert not reverted["changes"] and not reverted["flow"].get("graph")
        b = preview(app, 1, "审批通过后通知飞书", a)
        c = preview(app, 1, "在 n1 后添加模板“知识 {{context}}”", b)
        assert not draft(app, 1)["flow"].get("graph")
        confirm(app, 1, c)
        assert draft(app, 1)["flow"] == c["flow"]
        print("PASS: template auto-binding, broken mapping rejection and linear draft conversion with mixed edits")


class Planner(Fixture):
    def do_POST(self):
        self.server.prompts.append(self.rfile.read(int(self.headers["Content-Length"])))
        self.reply({"choices": [{"message": self.server.message}]})


def model_guard():
    with TemporaryDirectory() as home, studio(home) as app, serve(Planner) as (m, url):
        fid = create(app, dict(kind="template", text="private-workflow-template"))
        app.put("provider", dict(provider=dict(base=url + "/v1", model="test"), key="secret-model-token"))
        m.prompts = []
        for response in [dict(action="delete"), dict(action="approval", template="injected"), dict(action="tool")]:
            m.message = {"content": json.dumps(response)}
            preview(app, fid, "在 n0 后添加审批", mode="ai", status=400)
        m.message = {"content": json.dumps(dict(action="approval"))}
        proposal = preview(app, fid, "在 n0 后添加审批", mode="ai")
        assert all(b"private-workflow-template" not in prompt and b"secret-model-token" not in prompt
                   for prompt in m.prompts)
        total = len(m.prompts)
        confirm(app, fid, proposal)
        assert len(m.prompts) == total and not app.request("runs")
        print("PASS: restricted model output, no tool invocation or second inference on confirmation")


if __name__ == "__main__":
    execute()
    paths()
    variables()
    model_guard()
