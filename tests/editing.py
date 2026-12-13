"""Dialogue, replay protection, scoped edits and notification integration.

Fixtures run entirely on loopback with separate databases and synthetic data.
"""
from copy import deepcopy
import json
from tempfile import TemporaryDirectory

from approval_notify import receiver, decide
from automation import server, PRIVATE_KEY
from designer import CONDITIONAL, Fixture, serve
from smoke import studio
from tools import publish, submit


class Model(Fixture):
    def do_POST(self):
        assert self.path == "/v1/chat/completions"
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.prompts.append(json.dumps(data, ensure_ascii=False))
        text = json.dumps({"edits": self.server.actions})
        self.reply({"choices": [{"message": {"content": text}}], "usage": {"total_tokens": 31}})


def seed(app):
    ids = [tool["id"] for tool in app.request("designer/practice", {})]
    flow = app.request("designer/preview", dict(mode="local", requirement=CONDITIONAL, tool_ids=ids))["flow"]
    flow["name"] = "Support fixture (internal)"
    flow["prompt"] = "private instruction"
    gate = next(n for n in flow["graph"]["nodes"] if n["kind"] == "approval")
    gate["prompt"] = "private review text"
    fid = app.request("flows", {"flow": flow})["id"]
    return fid, flow, ids


def draft(app, fid):
    return next(row for row in app.request("state")["flows"] if row["id"] == fid)


def preview(app, fid, text, previous=None, version=1, mode="local", **kwargs):
    data = dict(mode=mode, instruction=text, version=version)
    if previous:
        data["proposal"] = previous["proposal"]
    return app.request(f"flows/{fid}/edits/preview", data, **kwargs)


def confirm(app, fid, plan, version=1, consent=True, **kwargs):
    data = dict(confirm=consent, version=version, proposal=plan["proposal"])
    return app.request(f"flows/{fid}/edits/confirm", data, **kwargs)


def model_contract():
    with TemporaryDirectory() as home, studio(home) as app, serve(Model) as (m, url):
        fid, flow, ids = seed(app)
        app.put("provider", dict(provider=dict(base=url+"/v1", model="edit"), key="private-model-token"))
        m.prompts = []
        m.actions = [dict(op="threshold", target="b1", value="10")]
        original = draft(app, fid)
        body = dict(mode="ai", version=1, instruction="把库存阈值改成 10",
                    expected_provider=dict(base=url+"/v1", model="stale"))
        app.request(f"flows/{fid}/edits/preview", body, status=409)
        assert not m.prompts
        first = preview(app, fid, "把库存阈值改成 10", mode="ai")
        assert first["source"] == "ai" and first["tokens"] == 31 and first["turn"] == 1
        assert first["changes"] == first["last_changes"] and first["changes"][0]["before"] == "5"
        m.actions = [dict(op="notify", target="a1", value="feishu")]
        second = preview(app, fid, "审批通过后通知飞书", first, mode="ai")
        assert [d["op"] for d in second["changes"]] == ["threshold", "notify"]
        assert [d["op"] for d in second["last_changes"]] == ["notify"]
        assert second["notification"] == dict(channel="feishu", ready=False)
        assert second["turn"] == 2 and "10" in m.prompts[1]
        for p in m.prompts:
            assert not any(x in p for x in [*ids, "private-model-token", flow["prompt"], flow["name"],
                                            "private review text", "practice.forgemind.invalid", "/data/sku"])
        # Valid JSON must still be rejected if it grants extra authority or changes the requested value.
        for actions in [
            [dict(op="notify", target="a1", value="wecom")],
            [dict(op="threshold", target="b1", value="11")],
            [dict(op="threshold", target="b1", value="10"), *m.actions],
            [dict(op="delete", target="a1", value="true")],
            [dict(op="threshold", target="b9", value="10")],
            [dict(op="threshold", target="b1", value="10", url=url)],
            [],
        ]:
            m.actions = actions
            preview(app, fid, "把库存阈值改成 10", mode="ai", status=400)
        assert not app.request("runs") and draft(app, fid) == original
        confirm(app, fid, second, consent=False, status=400)
        tampered = "A" + second["proposal"][1:]
        confirm(app, fid, {"proposal": tampered}, status=400)
        confirm(app, 1, second, status=400)
        preview(app, fid, "改成钉钉", {"proposal": tampered}, status=400)
        assert draft(app, fid) == original
        calls = len(m.prompts)
        assert confirm(app, fid, second) == {"id": fid, "version": 2}
        assert len(m.prompts) == calls
        actual = draft(app, fid)
        assert actual["flow"] == second["flow"] and actual["published"] is None
        assert len(app.request("state")["flows"]) == 3
        confirm(app, fid, first, status=409)
        preview(app, fid, "改成钉钉", second, status=409)
        before = preview(app, fid, "关闭通知", version=2)
    with TemporaryDirectory() as other, studio(other) as app:
        confirm(app, fid, before, version=2, status=400)
    print("PASS: model projection and constraints, bounded dialogue, signed confirmation, no side effects, stale edits")


def business_paths():
    with TemporaryDirectory() as home, receiver() as bot, server(home, bot.url) as app:
        roles = {role: app.request("members", dict(name="edit_"+role, role=role))["token"]
                 for role in ["editor", "reviewer", "runner"]}
        fid, flow, _ = seed(app)
        publish(app, fid)
        original = draft(app, fid)
        assert submit(app, fid, question="FM4096")["structured_output"]["available"] == 8
        editor = roles["editor"]
        first = preview(app, fid, "把库存阈值改成 10", token=editor)
        second = preview(app, fid, "审批通过后通知飞书", first, token=editor)
        assert second["notification"] == {"channel": "feishu", "ready": True}
        assert PRIVATE_KEY not in json.dumps(second)
        assert not bot.events and draft(app, fid) == original
        for role in ("runner", "reviewer"):
            preview(app, fid, "把库存阈值改成 10", token=roles[role], status=403)
            confirm(app, fid, second, token=roles[role], status=403)
        # Admin cannot continue or apply a proposal created by another user.
        confirm(app, fid, second, status=400)
        preview(app, fid, "关闭通知", second, status=400)
        confirm(app, fid, second, token=editor)
        actual = draft(app, fid)
        expected = deepcopy(flow)
        for n in expected["graph"]["nodes"]:
            if n["kind"] == "branch" and n["op"] == "less_than":
                n["value"] = "10"
            if n["kind"] == "approval":
                n["notify"] = "feishu"
        assert actual["flow"] == expected and actual["version"] == 2
        assert actual["published"] == 1 and actual["published_revision"] == original["published_revision"]
        assert submit(app, fid, live=True, question="FM4096")["status"] == "succeeded"
        assert submit(app, fid, question="FM1024")["structured_output"]["available"] == 12
        pending = submit(app, fid, question="FM4096")
        assert pending["status"] == "waiting" and "SKU-8" in pending["approval"]["preview"]
        unconfirmed = preview(app, fid, "把库存阈值改成 9", version=2)
        assert unconfirmed["pending_approvals"] == 1
        decide(app, pending, "skipped", approve=False, token=roles["reviewer"])
        assert not bot.events
        pending = submit(app, fid, question="FM4096")
        ok = decide(app, pending, "sent", token=roles["reviewer"])
        assert ok["structured_output"]["available"] == 8 and len(bot.events) == 1
        assert bot.events[0][1]["content"]["text"] == f"ForgeMind · 运行 #{pending['id']} · 审批已通过"
        assert len(app.request("runs")) == 5
        print("PASS: edit roles, draft-only changes, FM4096 before/after, one signed approval notification")


def dialogue():
    with TemporaryDirectory() as home, studio(home) as app:
        fid, flow, _ = seed(app)
        one = preview(app, fid, "审批通过后通知飞书")
        for instruction in ["审批通过后不通知飞书", "别通知飞书", "Disable notifications"]:
            assert not preview(app, fid, instruction, one)["changes"]
        two = preview(app, fid, "把库存阈值改成 10", one)
        three = preview(app, fid, "再改成 12", two)
        assert three["last_changes"][0]["before"] == "10"
        assert three["changes"][0]["after"] == "12" and three["changes"][0]["before"] == "5"
        assert len(three["changes"]) == 2
        reverted = preview(app, fid, "把库存阈值改成 5", three)
        off = preview(app, fid, "关闭通知", reverted)
        assert not off["changes"]
        confirm(app, fid, off, status=400)
        both = preview(app, fid, "把库存阈值改成 10，审批通过后通知飞书")
        switched = preview(app, fid, "改成钉钉", both)
        assert switched["notification"]["channel"] == "dingtalk"
        new = preview(app, fid, "把审批说明改成“请确认申请”", switched)
        assert new["last_changes"][0]["after"] == "请确认申请"
        change = preview(app, fid, "库存高于 20 时才审批")
        assert {v["op"] for v in change["changes"]} == {"threshold", "compare"}
        for msg in ["取消审批", "驳回后通知飞书", "未经审批发送给飞书", "删除审批节点", "审批前通知飞书", "把库存阈值改成 5",
                    "把库存阈值设为 10%", "库存不超过 10", "通知钉钉和飞书", "通知 https://example.org",
                    "发布工作流", "给我讲一个笑话", "温度改为 1.2", " "]:
            preview(app, fid, msg, status=400)
        assert draft(app, fid)["version"] == 1
        more = deepcopy(flow)
        nodes = more["graph"]["nodes"]
        nodes.append(dict(kind="branch", id="other", op="greater_than", value="9",
                          next=more["graph"]["start"], otherwise="output"))
        more["graph"]["start"] = "other"
        mid = app.request("flows", {"flow": more})["id"]
        preview(app, mid, "把阈值改成 10", status=400)
        targeted = preview(app, mid, "把 other 节点的阈值改成 10")
        assert targeted["changes"][0]["node_id"] == "other"
        for msg in ["审批通过后通知飞书", "把库存阈值改成10", "把检索数量改成9", "温度改成3"]:
            preview(app, 1, msg, status=400)
        base = preview(app, 1, "把检索数量改成 6")
        temp = preview(app, 1, "把温度改成 0.3", base)
        named = preview(app, 1, 'Rename the workflow to "Support"', temp)
        assert [d["op"] for d in named["changes"]] == ["rename", "top_k", "temperature"]
        app.put("flows/1", dict(version=1, flow=dict(draft(app, 1)["flow"], name="Other")))
        confirm(app, 1, named, status=409)
        assert draft(app, 1)["flow"]["name"] == "Other"
        assert not app.request("runs")
        print("PASS: follow-ups, no-ops, explicit condition targeting, protected settings and concurrent save")


if __name__ == "__main__":
    model_contract()
    business_paths()
    dialogue()
