#!/usr/bin/env python3
"""Local practice API. Use only fictitious data. Restarting clears all tickets."""

import argparse
import json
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
        elif path == "/tickets":
            self.reply(200, {"data": self.server.tickets})
        else:
            self.reply(404, {"error": "接口不存在"})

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
    parser = argparse.ArgumentParser(description="本机模拟订单和工单服务，仅使用虚构数据。按 Ctrl+C 退出并清空工单。")
    parser.add_argument("--port", type=int, default=18793, help="监听端口，0 表示自动选择")
    args = parser.parse_args()
    if not 0 <= args.port <= 65535:
        parser.error("端口应在 0 到 65535 之间")
    # Sequential requests keep duplicate detection and insertion atomic.
    with HTTPServer(("127.0.0.1", args.port), PracticeAPI) as server:
        server.tickets = []
        server.keys = {}
        print(f"http://127.0.0.1:{server.server_port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
