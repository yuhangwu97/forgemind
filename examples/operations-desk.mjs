// Independent dispatch, accounting and onboarding queues for local walkthroughs.
// An accepted assignment has a reference, but still needs a human to finish it.
import { randomBytes } from "node:crypto";
import { ledger, Failure, check, required, valid, validateText, parseBody } from "./local-ledger.mjs";

const {db, transaction, listen} = ledger(process.argv[2], Number(process.env.OPERATIONS_PORT || 18908), "assignments.db");
const queues = new Map([
  ["dispatch", ["O", "T", "服务调度"]],
  ["callback", ["O", "T", "客户回访"]],
  ["posting", ["I", "C", "财务入账"]],
  ["archive", ["I", "C", "电子归档"]],
  ["account", ["H", "N", "账号准备"]],
  ["equipment", ["H", "N", "设备交付"]],
  ["training", ["H", "N", "入职培训"]],
]);

db.exec("CREATE TABLE IF NOT EXISTS assignments (" +
  "id TEXT PRIMARY KEY, queue TEXT NOT NULL, record_id TEXT NOT NULL, source_id TEXT NOT NULL, " +
  "instruction TEXT NOT NULL, owner TEXT NOT NULL, request_key TEXT UNIQUE NOT NULL, " +
  "created INTEGER NOT NULL DEFAULT (unixepoch()), UNIQUE(queue,record_id)) STRICT");
const byKey = db.prepare("SELECT * FROM assignments WHERE request_key=?");
const byRecord = db.prepare("SELECT id FROM assignments WHERE queue=? AND record_id=?");
const insert = db.prepare("INSERT INTO assignments(id,queue,record_id,source_id,instruction,owner,request_key) VALUES (?,?,?,?,?,?,?)");

function accept(queue, key, input) {
  const [source, record, owner] = queues.get(queue);
  valid(input && typeof input === "object" && !Array.isArray(input) && Object.keys(input).length === 3,
    "仅接受业务单号、原单号和办理说明");
  const {record_id, source_id, instruction} = input;
  validateText(instruction, "办理说明", 300);
  validateText(record_id, "业务单号", 96);
  validateText(source_id, "原单号", 96);
  valid(/^[TCN]-[a-f0-9]{12}$/.test(record_id) && record_id[0] === record &&
    /^[OIH]-\d{3}$/.test(source_id) && source_id[0] === source, "请核对原单类型与业务单号");
  return transaction(() => {
    const prior = byKey.get(key);
    if (prior) {
      check(prior.queue === queue && prior.record_id === record_id && prior.source_id === source_id &&
        prior.instruction === instruction, "请求号已使用，请按原单核对");
      return {id:prior.id};
    }
    check(!byRecord.get(queue, record_id), "该业务单已有同类任务，请按原单查询");
    const id = queue.toUpperCase() + "-" + randomBytes(6).toString("hex");
    insert.run(id, queue, record_id, source_id, instruction, owner, key);
    return {id};
  });
}

listen("operations-desk", async (req, send) => {
  const [,queue,record] = /^\/assignments\/([a-z]+)(?:\/([TCN]-[a-f0-9]{12}))?$/.exec(req.url) || [];
  if (!queues.has(queue)) throw new Failure(404, "找不到此任务队列");
  if (req.method === "GET" && record) return send(200, required(byRecord.get(queue, record)));
  if (req.method !== "POST" || record) throw new Failure(405, "请求方式不匹配");
  const key = req.headers["idempotency-key"];
  if (!/^[!-~]{1,128}$/.test(key || "")) throw new Failure(400, "需要有效的 Idempotency-Key");
  send(201, accept(queue, key, await parseBody(req)));
});
