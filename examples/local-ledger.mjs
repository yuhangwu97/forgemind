// The two walkthrough services share local-only transport and file permissions.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

process.umask(0o077);
export function ledger(dir, port, filename) {
  if (!isAbsolute(dir || "") || !Number.isInteger(port) || port < 1 || port > 65535)
    throw Error("Supply an absolute path to a private directory and a valid port");

  function privatePath(file, directory = false) {
    const s = lstatSync(file, { throwIfNoEntry: false });
    if (!s) return false;
    if (!(directory ? s.isDirectory() : s.isFile() && s.nlink === 1) ||
        (process.getuid && (s.uid !== process.getuid() || (s.mode & 0o077))))
      throw Error("Use a private directory (0700) and files (0600) owned by this user");
    return true;
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  privatePath(dir, true);
  const path = join(dir, filename);
  const keyFile = join(dir, "key");
  const hasData = privatePath(path);
  if (!privatePath(keyFile)) {
    if (hasData) throw Error("Restore this ledger's key or use a fresh private directory");
    writeFileSync(keyFile, randomBytes(32).toString("hex") + "\n", { mode: 0o600, flag: "wx" });
  }
  const key = readFileSync(keyFile, "utf8").trim();
  if (!/^[a-f0-9]{64}$/.test(key)) throw Error("Unexpected service key format");
  const auth = Buffer.from("Bearer " + key);

  const db = new DatabaseSync(path, { allowExtension: false, timeout: 1000 });
  db.exec("PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON");

  // Check and reserve in the same write transaction, including across processes.
  // The callback must not await while the lock is held.
  function transaction(work) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function listen(service, handle) {
    const server = createServer({ requestTimeout: 10000 }, async (req, res) => {
      const send = (code, data) => res.writeHead(code, {
        "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
      }).end(JSON.stringify(data));
      try {
        if (req.headers.origin !== undefined || req.headers.host !== "127.0.0.1:" + port)
          throw new Failure(403, "仅限本机服务访问");
        if (req.method === "GET" && req.url === "/health")
          return send(200, { ok: true, service });
        const provided = Buffer.from(req.headers.authorization || "");
        if (auth.length !== provided.length || !timingSafeEqual(auth, provided))
          throw new Failure(401, "请重新授权");
        await handle(req, send);
      } catch (error) {
        if (error instanceof Failure) return send(error.status, { error: error.message });
        return send(503, { error: "台账暂时不可用，请先核对原单" });
      }
    });
    server.listen(port, "127.0.0.1");
  }
  return { db, transaction, listen };
}

class Failure extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function required(row) {
  if (!row) throw new Failure(404, "没有找到这条记录，请核对编号");
  return row;
}
function check(condition, reason) {
  if (!condition) throw new Failure(409, reason);
}
function valid(condition, reason) {
  if (!condition) throw new Failure(422, reason);
}
function validateText(text, name, max = 500) {
  valid(typeof text === "string" && text.trim() && [...text].length <= max && !text.includes("\0"),
    name + "须填写 1 至 " + max + " 字");
}
export { Failure, check, required, valid, validateText };

export async function parseBody(req) {
  if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json")
    throw new Failure(415, "仅接受 JSON");
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 16 * 1024) throw new Failure(413, "请求过大");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Failure(400, "JSON 格式错误");
  }
}
