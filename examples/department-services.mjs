// Local, stateful HTTP connectors for the three department walkthroughs.
// This server does not contact customers, transfer money or provision accounts.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

process.umask(0o077);
const dir = process.argv[2];
const port = Number(process.env.DEPARTMENT_PORT || 18904);
if (!isAbsolute(dir || "") || !Number.isInteger(port) || port < 1 || port > 65535)
  throw Error("Usage: node examples/department-services.mjs /absolute/private/directory");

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
const path = join(dir, "departments.db");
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

transaction(() => {
  const { user_version: version } = db.prepare("PRAGMA user_version").get();
  if (version === 1) return;
  if (version || db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get())
    throw Error("Refusing to initialize an unrelated or unsupported database");
  db.exec(`
    CREATE TABLE orders(order_id TEXT PRIMARY KEY, customer_id TEXT NOT NULL,
      item TEXT NOT NULL, status TEXT NOT NULL) STRICT;
    CREATE TABLE plans(plan_id TEXT PRIMARY KEY, customer_id TEXT NOT NULL,
      remaining INTEGER NOT NULL CHECK(remaining >= 0)) STRICT;
    CREATE TABLE invoices(invoice_id TEXT PRIMARY KEY, department TEXT NOT NULL,
      amount INTEGER NOT NULL CHECK(amount > 0), status TEXT NOT NULL) STRICT;
    CREATE TABLE budgets(cost_center TEXT PRIMARY KEY, department TEXT NOT NULL,
      available INTEGER NOT NULL CHECK(available >= 0)) STRICT;
    CREATE TABLE offers(offer_id TEXT PRIMARY KEY, department TEXT NOT NULL,
      employee TEXT NOT NULL, status TEXT NOT NULL) STRICT;
    CREATE TABLE positions(position_id TEXT PRIMARY KEY, department TEXT NOT NULL,
      vacancies INTEGER NOT NULL CHECK(vacancies >= 0)) STRICT;

    CREATE TABLE records(id TEXT PRIMARY KEY, kind TEXT NOT NULL, source_id TEXT NOT NULL,
      summary TEXT NOT NULL, payload TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      UNIQUE(kind,source_id)) STRICT;
    CREATE TABLE tasks(record_id TEXT NOT NULL REFERENCES records(id), sequence INTEGER NOT NULL,
      key TEXT NOT NULL, label TEXT NOT NULL, note TEXT, completed_at TEXT,
      PRIMARY KEY(record_id,key), UNIQUE(record_id,sequence)) STRICT;
    CREATE TABLE receipts(request_key TEXT PRIMARY KEY, route TEXT NOT NULL, payload TEXT NOT NULL,
      response TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT (unixepoch())) STRICT;

    INSERT INTO plans VALUES ('P-101','C-01',40), ('P-102','C-01',0), ('P-103','C-02',6);
    INSERT INTO budgets VALUES ('B-101','销售部',50000), ('B-102','销售部',100), ('B-103','财务部',50000);
    INSERT INTO positions VALUES ('J-101','客户服务部',30), ('J-102','客户服务部',0), ('J-103','财务部',30);
    PRAGMA user_version=1;
  `);
  const order = db.prepare("INSERT INTO orders VALUES (?, 'C-01', ?, ?)");
  const invoice = db.prepare("INSERT INTO invoices VALUES (?, '销售部', ?, ?)");
  const offer = db.prepare("INSERT INTO offers VALUES (?, '客户服务部', ?, ?)");
  for (let n = 101; n <= 120; n++) {
    order.run("O-" + n, ["上门安装", "设备检修", "售后维护"][(n - 101) % 3], n === 102 ? "closed" : "eligible");
    invoice.run("I-" + n, n === 101 ? 680 : n === 103 ? 3200 : 880, n === 102 ? "used" : "valid");
    offer.run("H-" + n, "新同事" + n, n === 102 ? "pending" : "accepted");
  }
});

const reads = {
  orders: db.prepare("SELECT order_id,customer_id,item,status FROM orders WHERE order_id=?"),
  plans: db.prepare("SELECT plan_id,customer_id,remaining FROM plans WHERE plan_id=?"),
  invoices: db.prepare("SELECT invoice_id,department,amount,status FROM invoices WHERE invoice_id=?"),
  budgets: db.prepare("SELECT cost_center,department,available FROM budgets WHERE cost_center=?"),
  offers: db.prepare("SELECT offer_id,department,employee,status FROM offers WHERE offer_id=?"),
  positions: db.prepare("SELECT position_id,department,vacancies FROM positions WHERE position_id=?"),
};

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
function validateDate(day) {
  valid(typeof day === "string" && /^[1-9]\d{3}-\d{2}-\d{2}$/.test(day), "入职日期格式应为 YYYY-MM-DD");
  const date = new Date(day + "T00:00:00Z");
  valid(Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === day, "请填写有效入职日期");
}

const departments = {
  tickets: {
    prefix: "T-",
    fields: ["order_id", "plan_id", "customer_id", "issue", "resolution"],
    tasks: [["handle", "完成服务处理"], ["followup", "确认回访"]],
    reserve({ order_id, plan_id, customer_id, issue, resolution }) {
      validateText(issue, "客户问题");
      validateText(resolution, "处理方案");
      const order = required(reads.orders.get(order_id));
      const plan = required(reads.plans.get(plan_id));
      validateText(customer_id, "客户编号", 64);
      check(order.customer_id === customer_id, "订单客户已变化，请重新核对");
      check(order.status === "eligible", "订单已关闭，不能发起服务");
      check(order.customer_id === plan.customer_id, "订单和服务计划属于不同客户");
      check(plan.remaining > 0, "服务次数已用尽");
      db.prepare("UPDATE plans SET remaining=remaining-1 WHERE plan_id=?").run(plan_id);
      db.prepare("UPDATE orders SET status='submitted' WHERE order_id=?").run(order_id);
      return [order_id, order.item, plan_id, "已扣 1 次服务"].join(" · ");
    },
  },
  claims: {
    prefix: "C-",
    fields: ["invoice_id", "cost_center", "amount", "department", "purpose"],
    tasks: [["verify", "财务复核"], ["reconcile", "核对入账记录"]],
    reserve({ invoice_id, cost_center, amount, department, purpose }) {
      validateText(purpose, "报销事由");
      const invoice = required(reads.invoices.get(invoice_id));
      const budget = required(reads.budgets.get(cost_center));
      validateText(department, "报销部门", 64);
      valid(Number.isSafeInteger(amount) && amount > 0, "报销金额须为正整数元");
      check(invoice.amount === amount && invoice.department === department, "发票金额或部门已变化，请重新核对");
      check(invoice.status === "valid", "发票已报销或无效");
      check(invoice.department === budget.department, "发票部门与成本中心不一致");
      check(invoice.amount > 0 && invoice.amount <= budget.available, "金额无效或可用预算不足");
      db.prepare("UPDATE budgets SET available=available-? WHERE cost_center=?").run(invoice.amount, cost_center);
      db.prepare("UPDATE invoices SET status='used' WHERE invoice_id=?").run(invoice_id);
      return [invoice_id, invoice.department, cost_center, "已占用 " + invoice.amount + " 元，未付款"].join(" · ");
    },
  },
  onboardings: {
    prefix: "N-",
    fields: ["offer_id", "position_id", "employee", "department", "mentor", "start_date"],
    tasks: [["account", "确认账号准备"], ["equipment", "确认设备交付"], ["training", "确认培训完成"]],
    reserve({ offer_id, position_id, employee, department, mentor, start_date }) {
      validateText(mentor, "导师", 64);
      validateDate(start_date);
      const offer = required(reads.offers.get(offer_id));
      const position = required(reads.positions.get(position_id));
      validateText(employee, "入职人", 64);
      validateText(department, "入职部门", 64);
      check(offer.employee === employee && offer.department === department, "录用人或部门已变化，请重新核对");
      check(offer.status === "accepted", "候选人尚未确认录用");
      check(offer.department === position.department, "录用部门与岗位不一致");
      check(position.vacancies > 0, "岗位名额已用完");
      db.prepare("UPDATE positions SET vacancies=vacancies-1 WHERE position_id=?").run(position_id);
      db.prepare("UPDATE offers SET status='submitted' WHERE offer_id=?").run(offer_id);
      return [offer_id, offer.employee, position_id, start_date + " 入职", "导师 " + mentor].join(" · ");
    },
  },
};

const findId = db.prepare("SELECT id FROM records WHERE kind=? AND source_id=?");
const findRecord = db.prepare("SELECT id,summary FROM records WHERE id=?");
const findTasks = db.prepare("SELECT key,label,note,completed_at FROM tasks WHERE record_id=? ORDER BY sequence");
const queue = db.prepare(`
  SELECT r.id,r.kind,r.source_id AS source,r.summary,
         strftime('%Y-%m-%dT%H:%M:%SZ', r.created_at, 'unixepoch') AS created_at
  FROM records r
  ORDER BY EXISTS(SELECT 1 FROM tasks t WHERE t.record_id=r.id AND t.completed_at IS NULL) DESC,
           r.created_at DESC, r.rowid DESC LIMIT ?`);
const saveRecord = db.prepare("INSERT INTO records(id,kind,source_id,summary,payload) VALUES (?,?,?,?,?)");
const saveTask = db.prepare("INSERT INTO tasks(record_id,sequence,key,label) VALUES (?,?,?,?)");

function record(id) {
  return withTasks(required(findRecord.get(id)));
}

function withTasks(row) {
  let revision = 1;
  const tasks = findTasks.all(row.id).map(({ key, label, note, completed_at }) => {
    if (!completed_at) return { key, label, done: false };
    revision++;
    return { key, label, done: true, note, completed_at };
  });
  return { ...row, status: tasks.every(t => t.done) ? "done" : "open", tasks, revision };
}

function create(kind, data) {
  const spec = departments[kind];
  const [primary, reference] = spec.fields;
  for (const key of [primary, reference])
    valid(typeof data[key] === "string" && /^[A-Z]-[0-9]{3}$/.test(data[key]), "请核对业务编号");
  check(!findId.get(kind, data[primary]), "原单已登记，请按原单号查回执");
  const summary = spec.reserve(data);
  const id = spec.prefix + randomBytes(6).toString("hex");
  saveRecord.run(id, kind, data[primary], summary, JSON.stringify(data));
  spec.tasks.forEach(([key, label], i) => saveTask.run(id, i, key, label));
  return { id, status: "open" };
}

function complete(id, { key, revision, note }) {
  validateText(note, "处理备注");
  valid(typeof key === "string" && Number.isSafeInteger(revision) && revision > 0, "请指定待办和有效版本");
  const current = record(id);
  check(current.revision === revision, "记录已更新，请刷新后重试");
  const next = current.tasks.find(t => !t.done);
  check(next, "所有待办均已完成");
  check(next.key === key, "请先办理「" + next.label + "」");
  db.prepare("UPDATE tasks SET note=?,completed_at=? WHERE record_id=? AND key=? AND completed_at IS NULL")
    .run(note, new Date().toISOString(), id, key);
  return record(id);
}

const replay = db.prepare("SELECT route,payload,response FROM receipts WHERE request_key=?");
const remember = db.prepare("INSERT INTO receipts(request_key,route,payload,response) VALUES (?,?,?,?)");

function write(route, token, data, recordId) {
  const kind = route.slice(1);
  const fields = recordId ? ["key", "revision", "note"] : departments[kind].fields;
  valid(data && typeof data === "object" && !Array.isArray(data) &&
    Object.keys(data).length === fields.length && fields.every(k => Object.hasOwn(data, k)),
    "请检查必填字段，勿提交额外内容");
  // The requests only contain scalar fields. Sort by the connector's contract
  // so a client reordering JSON keys does not cause a false conflict.
  const payload = JSON.stringify(fields.map(k => data[k]));
  return transaction(() => {
    const prior = token && replay.get(token);
    if (prior) {
      check(prior.route === route && prior.payload === payload, "请求号已用于其他操作，请核对原单");
      return JSON.parse(prior.response);
    }
    const response = recordId ? complete(recordId, data) : create(kind, data);
    if (token) remember.run(token, route, payload, JSON.stringify(response));
    return response;
  });
}

function read(route) {
  const listing = /^\/records(?:\?limit=([1-9]\d{0,5}))?$/.exec(route);
  if (listing) {
    const limit = Math.min(100, Number(listing[1] || 100));
    return { records: queue.all(limit).map(withTasks) };
  }
  const lookup = /^\/(orders|plans|invoices|budgets|offers|positions)\/([A-Z]-\d{3})$/.exec(route);
  if (lookup) return required(reads[lookup[1]].get(lookup[2]));
  const id = /^\/records\/([TCN]-[a-f0-9]{12})$/.exec(route)?.[1];
  if (id) return record(id);
  const source = /^\/records\/by-source\/(tickets|claims|onboardings)\/([A-Z]-\d{3})$/.exec(route);
  if (source) return record(required(findId.get(source[1], source[2])).id);
  throw new Failure(404, "请核对查询路径和编号");
}

async function parseBody(req) {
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

const server = createServer({ requestTimeout: 10000 }, async (req, res) => {
  const send = (code, data) => res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
  }).end(JSON.stringify(data));
  try {
    if (req.headers.origin !== undefined || req.headers.host !== "127.0.0.1:" + port)
      throw new Failure(403, "仅限本机服务访问");
    if (req.method === "GET" && req.url === "/health")
      return send(200, { ok: true, service: "department-services" });
    const provided = Buffer.from(req.headers.authorization || "");
    if (auth.length !== provided.length || !timingSafeEqual(auth, provided))
      throw new Failure(401, "请重新授权");
    if (req.method === "GET") return send(200, read(req.url));
    const recordId = /^\/records\/([TCN]-[a-f0-9]{12})\/complete$/.exec(req.url)?.[1];
    if (req.method !== "POST" || (!recordId && !/^\/(tickets|claims|onboardings)$/.test(req.url)))
      throw new Failure(404, "找不到这个操作");
    const token = req.headers["idempotency-key"];
    if ((!recordId || token !== undefined) && !/^[!-~]{1,128}$/.test(token || ""))
      throw new Failure(400, "请提供有效的 Idempotency-Key");
    const data = await parseBody(req);
    return send(recordId ? 200 : 201, write(req.url, token, data, recordId));
  } catch (error) {
    if (error instanceof Failure) return send(error.status, { error: error.message });
    return send(503, { error: "台账暂时不可用，请先核对原单" });
  }
});
server.listen(port, "127.0.0.1");
