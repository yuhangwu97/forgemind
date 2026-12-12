"""Regression checks for the graph editor, template import and published apps.

Run after cargo build. Use private, temporary Studio data and a loopback-only
model fixture so no external model provider or installed service is needed.
"""

from copy import deepcopy
from http.server import HTTPServer
from tempfile import TemporaryDirectory
from threading import Thread

from smoke import HOST, NEW, OLD, QUESTION, ROOT, LocalModel, studio


def templates(app):
    original = app.request("state")["flows"]
    app.request("templates", auth=False, status=403)
    app.request("templates/preview", {}, auth=False, status=403)
    entries = app.request("templates")
    builtins = {}
    for slug in ("ticket-router", "knowledge-router", "source-lookup", "order-approval"):
        source = (ROOT / "examples" / (slug + ".yaml")).read_text(encoding="utf-8")
        flow = app.request("templates/preview", {"yaml": source})
        assert flow["graph"]["nodes"] and flow["steps"] == []
        assert any(t["flow"] == flow and t["description"] for t in entries)
        builtins[slug] = flow

    # Preview imported scopes before remapping their IDs to local documents.
    unknown = dict(builtins["source-lookup"], document_ids=[9876])
    assert app.request("templates/preview", {"flow": unknown}) == unknown
    app.request("flows", {"flow": unknown}, status=400)
    assert app.request("state")["flows"] == original and not app.request("runs")
    return builtins


def invalid_changes(app, flow, path):
    before = app.request("state")["flows"]
    bad_graphs = []
    for key, value in (
        ("next", "check"),          # Self-cycle
        ("otherwise", "dangling"),  # Only the negative edge is invalid
        ("op", "unknown"),
        ("value", ""),
        ("extra", True),
    ):
        bad = deepcopy(flow)
        bad["graph"]["nodes"][0][key] = value
        bad_graphs.append(bad)
    bad = deepcopy(flow)
    bad["graph"]["nodes"][-1]["text"] = "{{missing}}"
    bad_graphs.append(bad)
    bad_graphs.append(dict(flow, steps=["retrieve"]))
    for bad in bad_graphs:
        app.request("templates/preview", {"flow": bad}, status=400)
        app.request("flows", {"flow": bad}, status=400)
        app.put(path, {"flow": bad, "version": 1}, status=400)

    # A v0.2 client unaware of graphs must not overwrite an existing graph.
    legacy = dict(flow, steps=["generate"])
    del legacy["graph"]
    app.put(path, {"flow": legacy, "version": 1}, status=400)
    assert app.request("state")["flows"] == before and not app.request("runs")


def visited(result):
    assert not result["error"], result["error"]
    return [event["node_id"] for event in result["events"]]


def check_unpublished(app, public):
    app.request(public, status=404)
    app.request(public + "/run", QUESTION, status=404)
    assert app.request("published") == []


def check_routing(app, ticket):
    fid = app.request("flows", {"flow": ticket})["id"]
    path = f"flows/{fid}"
    public = f"published/{fid}"
    invalid_changes(app, ticket, path)
    check_unpublished(app, public)
    app.put(path + "/publish", dict(version=1, enabled=True, expected_published=0))
    app.request(public, auth=False, status=403)
    app.request(public + "/run", QUESTION, auth=False, status=403)
    metadata = {"id": fid, "version": 1, "name": ticket["name"]}
    assert app.request(public) == metadata

    question = "开具发票，备注 {{count}}"
    result = app.request(public + "/run", dict(question=question, version=1))
    assert visited(result) == ["input", "check", "finance", "summary", "output"]
    assert "finance" in result["events"][1]["detail"]
    assert "财务组" in result["answer"] and question in result["answer"]
    assert result["tokens"] == 0 and result["provider"] is None
    other = app.request(public + "/run", QUESTION)
    assert visited(other) == ["input", "check", "service", "summary", "output"]
    assert "客服组" in other["answer"]

    draft = deepcopy(ticket)
    draft["name"] = "未发布的工单图"
    draft["graph"]["nodes"][-1]["text"] = "改写 · {{question}}"
    app.put(path, {"flow": draft, "version": 1})
    assert app.request(path + "/run", QUESTION)["answer"] == "改写 · " + QUESTION["question"]
    app.request(public + "/run", dict(QUESTION, version=2), status=409)
    assert app.request(public) == metadata
    assert app.request(public + "/run", QUESTION)["flow"] == ticket
    app.mcp(fid, other["answer"])
    app.put(path + "/publish", dict(version=2, enabled=False, expected_published=1))
    check_unpublished(app, public)
    app.mcp(fid, None)
    return result


def check_scopes(app, sources, assistant):
    first = app.upload(OLD)["id"]
    raw = (
        '--doc\r\nContent-Disposition: form-data; name="file"; '
        'filename="不在范围内.txt"\r\nContent-Type: text/plain\r\n\r\n'
        '云杉工坊开放时间，绝密编号 UNSHARED。\r\n--doc--\r\n'
    ).encode()
    app.request("docs", raw, headers={"Content-Type": "multipart/form-data; boundary=doc"})
    scoped = dict(sources, document_ids=[first])
    fid = app.request("flows", {"flow": scoped})["id"]
    path = f"flows/{fid}"
    public = f"published/{fid}"
    app.put(path + "/publish", dict(version=1, enabled=True))
    result = app.request(public + "/run", QUESTION)
    assert visited(result) == ["input", "search", "check", "sources", "output"]
    assert [h["id"] for h in result["hits"]] == [first]
    assert "1 个相关片段" in result["answer"] and "[1] 工坊.md" in result["answer"]
    assert OLD in result["answer"] and "UNSHARED" not in result["answer"]
    missing = app.request(public + "/run", {"question": "UNSHARED"})
    assert visited(missing) == ["input", "search", "check", "missing", "output"]
    assert missing["hits"] == []
    app.mcp(fid, result["answer"])

    # Document contents stay current across revisions. Historic answers do not.
    assert app.upload(NEW)["id"] == first
    assert NEW in app.request(public + "/run", QUESTION)["answer"]
    with HTTPServer((HOST, 0), LocalModel) as model:
        thread = Thread(target=model.serve_forever, kwargs={"poll_interval": 0.05})
        thread.start()
        try:
            provider = {"base": f"http://{HOST}:{model.server_port}/v1", "model": "fixture"}
            app.put("provider", {"provider": provider})
            model_flow = dict(assistant, document_ids=[first])
            mid = app.request("flows", {"flow": model_flow})["id"]
            publish = f"flows/{mid}/publish"
            generate = f"published/{mid}/run"
            app.put(publish, dict(version=1, enabled=True, expected_provider=provider))
            hit = app.request(generate, QUESTION)
            assert visited(hit) == ["input", "search", "check", "reply", "output"]
            assert hit["answer"] == "周五 [1]" and hit["tokens"] == 7
            miss = app.request(generate, {"question": "UNSHARED"})
            assert visited(miss) == ["input", "search", "check", "clarify", "output"]
            assert miss["tokens"] == 0 and "UNSHARED" in miss["answer"]
            app.put("provider", {"provider": dict(provider, model="new-model")})
            app.request(generate, QUESTION, status=409)
            app.put(publish, dict(version=1, enabled=True, expected_provider=provider), status=409)
            app.put(publish, dict(version=1, enabled=False))
        finally:
            model.shutdown()
            thread.join()
    # The model-free graph must still run even after changing providers.
    assert NEW in app.request(public + "/run", QUESTION)["answer"]
    return result, first, fid


def check(home):
    with studio(home) as app:
        builtins = templates(app)
        ticket = check_routing(app, builtins["ticket-router"])
        lookup, doc, fid = check_scopes(app, builtins["source-lookup"], builtins["knowledge-router"])
    with studio(home) as app:
        public = f"published/{fid}"
        assert app.request(public)["version"] == 1
        app.mcp(fid, app.request(public + "/run", QUESTION)["answer"])
        app.request(f"docs/{doc}", method="DELETE")
        app.request(public + "/run", QUESTION, status=502)
        app.put(f"flows/{fid}/publish", dict(version=1, enabled=True), status=400)
        failed = app.request(f"flows/{fid}/run", QUESTION)
        assert failed["error"] and not failed["hits"] and not failed["answer"]
        assert failed["events"][-1]["node_id"] == "search"
        assert app.request("runs")[0]["failed"]
        for run in (ticket, lookup, failed):
            assert app.request(f"runs/{run['id']}") == run
        app.put(f"flows/{fid}/publish", dict(version=1, enabled=False))
        check_unpublished(app, public)


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("Assertions required. Run Python without -O.")
    with TemporaryDirectory(prefix="forgemind-graph-") as home:
        check(home)
    print("PASS: graph validation, branches, templates, scope, publication, MCP, provider, restart")
