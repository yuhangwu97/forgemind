#!/usr/bin/env python3
"""Local practice API. Use fictitious data. Restarting clears tickets and changes."""

import argparse
import json
import re
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs, unquote


def inventory(sku):
    return {"sku": sku, "available": 12 if sku == "SKU-7" else 0}


class PracticeAPI(BaseHTTPRequestHandler):
    def log_message(self, *args):
        # Do not log request paths, which can include questions.
        pass

    def setup(self):
        super().setup()
        self.connection.settimeout(5)

    def reply(self, status, value):
        body = json.dumps(value, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def local(self):
        host = self.headers.get("Host")
        allowed = {f"{name}:{self.server.server_port}" for name in ("localhost", "127.0.0.1")}
        if host in allowed and self.headers.get("Origin", f"http://{host}") == f"http://{host}":
            return True
        self.reply(403, {"error": "仅支持本机访问"})
        return False

    def do_GET(self):
        if not self.local():
            return
        path, _, query = self.path.partition("?")
        if path == "/orders":
            question = parse_qs(query).get("q", [""])[0].upper()
            status = "订单 FM1024 已发货，预计明天送达" if "FM1024" in question else "未找到该订单"
            found = "FM1024" in question
            self.reply(200, {"data": {"status": status, "found": found,
                                      "sku": "SKU-7" if found else None}})
        elif path.startswith("/inventory/"):
            self.reply(200, inventory(unquote(path[len("/inventory/"):])))
        elif re.fullmatch(r"/stock/[^/]+", path):
            params = parse_qs(query)
            warehouse = unquote(path.split("/")[-1])
            item = params.get("id", [""])[0]
            if not re.fullmatch(r"[1-9][0-9]{0,17}", item):
                return self.reply(400, {"error": "请指定正整数商品编号 id"})
            self.reply(200, {"data": {"warehouse": warehouse, "id": int(item),
                                      "labels": params.get("labels", []),
                                      "available": 12 if (warehouse, item) == ("east", "42") else 0}})
        elif path == "/tickets":
            self.reply(200, {"data": self.server.tickets})
        elif path == "/order-changes":
            self.reply(200, {"data": list(self.server.changes.values())})
        else:
            self.reply(404, {"error": "接口不存在"})

    def do_PATCH(self):
        if not self.local():
            return
        path, _, query = self.path.partition("?")
        match = re.fullmatch(r"/accounts/([^/]+)/orders/(-?[0-9]{1,18})", path)
        if not match:
            return self.reply(404, {"error": "接口不存在"})
        if self.headers.get_content_type() != "application/json":
            return self.reply(415, {"error": "请发送 JSON"})
        key = self.headers.get("Idempotency-Key", "")
        if not 1 <= len(key) <= 128:
            return self.reply(400, {"error": "请提供 Idempotency-Key"})
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 65536:
                return self.reply(413, {"error": "请求体应为 1 至 65536 字节"})
            payload = json.loads(self.rfile.read(length).decode())
            notify = parse_qs(query).get("notify", ["false"])[0]
            recipient, items = payload["recipient"], payload["items"]
            if not (notify in ("true", "false") and isinstance(recipient, dict)
                    and isinstance(recipient.get("name"), str) and isinstance(items, list)
                    and all(isinstance(item, dict) and isinstance(item.get("sku"), str)
                            and type(item.get("qty")) is int and item["qty"] > 0
                            and item.get("status", "new") in ("new", "ready") for item in items)):
                raise ValueError
        except (KeyError, TypeError, ValueError, RecursionError):
            return self.reply(400, {"error": "请按示例提供收件人和商品明细"})
        change = {"account": unquote(match[1]), "order": int(match[2]),
                  "notify": notify == "true", "body": payload}
        saved = self.server.changes.get(key)
        if saved is None:
            if len(self.server.changes) >= 100:
                return self.reply(429, {"error": "练习变更已达 100 条，请重启示例服务清空"})
            saved = dict(change, id=f"C-{len(self.server.changes) + 1:03d}")
            self.server.changes[key] = saved
        elif saved != dict(change, id=saved["id"]):
            return self.reply(409, {"error": "同一幂等键不能对应不同变更"})
        self.reply(200, {"data": saved})

    def mcp(self, payload):
        """Stateless Streamable HTTP fixture. No service outside loopback."""
        if not isinstance(payload, dict) or payload.get("jsonrpc") != "2.0":
            return self.reply(400, {"error": "需要 JSON-RPC 2.0 请求"})
        method = payload.get("method")
        envelope = {"jsonrpc": "2.0", "id": payload.get("id")}
        if method == "initialize":
            result = {"protocolVersion": "2025-11-25", "capabilities": {"tools": {}},
                      "serverInfo": {"name": "ForgeMind-Practice", "version": "1.0"}}
        elif method == "notifications/initialized":
            self.send_response(202)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        elif method == "tools/list":
            result = {"tools": [{"name": "stock_lookup",
                "description": "按商品编号查询库存，如 SKU-7。",
                "inputSchema": {"type": "object", "properties": {"sku": {"type": "string"}},
                                "required": ["sku"], "additionalProperties": False},
                "annotations": {"readOnlyHint": True}}]}
        elif method == "tools/call":
            params = payload.get("params")
            args = params.get("arguments") if isinstance(params, dict) else None
            if not (isinstance(args, dict) and params.get("name") == "stock_lookup"
                    and set(args) == {"sku"} and isinstance(args["sku"], str)):
                return self.reply(200, dict(envelope, error={"code": -32602, "message": "无效工具或参数"}))
            stock = inventory(args["sku"])
            result = {"content": [{"type": "text", "text": json.dumps(stock)}],
                      "structuredContent": stock}
        else:
            return self.reply(200, dict(envelope, error={"code": -32601, "message": "未知方法"}))
        self.reply(200, dict(envelope, result=result))

    def do_POST(self):
        if not self.local():
            return
        if self.path not in ("/tickets","/mcp"):
            return self.reply(404, {"error": "接口不存在"})
        if self.headers.get_content_type() != "application/json":
            return self.reply(415, {"error": "请发送 JSON"})
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 64 * 1024:
                return self.reply(413, {"error": "请发送 1 到 65536 字节的请求体"})
            payload = json.loads(self.rfile.read(length).decode())
            if self.path == "/mcp":
                return self.mcp(payload)
            if not isinstance(payload, dict) or set(payload) != {"text"}:
                raise ValueError
            text = payload["text"]
            if not isinstance(text, str) or not text.strip() or len(text.encode()) > 32768:
                raise ValueError
        except (ValueError, RecursionError):
            return self.reply(400, {"error": "需要唯一的 text 字段，内容须为非空文本且不超过 32 KiB"})

        key = self.headers.get("Idempotency-Key")
        ticket = self.server.keys.get(key)
        if ticket is not None:
            if text != ticket["text"]:
                return self.reply(409, {"error": "同一幂等键不能用于不同的工单内容"})
        else:
            if len(self.server.tickets) >= 100:
                return self.reply(429, {"error": "练习工单已达 100 条，请重启示例服务清空"})
            ticket = {"id": f"T-{len(self.server.tickets) + 1:03d}", "text": text}
            self.server.tickets.append(ticket)
            if key:
                self.server.keys[key] = ticket
        self.reply(200, {"data": {"id": ticket["id"]}})


def main():
    parser = argparse.ArgumentParser(description="本机模拟订单和工单服务，仅使用虚构数据。按 Ctrl+C 退出并清空工单和变更。")
    parser.add_argument("--port", type=int, default=18793, help="监听端口，0 表示自动选择")
    args = parser.parse_args()
    if not 0 <= args.port <= 65535:
        parser.error("端口应在 0 到 65535 之间")
    # Sequential requests keep duplicate detection and insertion atomic.
    with HTTPServer(("127.0.0.1", args.port), PracticeAPI) as server:
        server.tickets = []
        server.keys = {}
        server.changes = {}
        print(f"http://127.0.0.1:{server.server_port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
