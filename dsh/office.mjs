import { DatabaseSync } from 'node:sqlite'
import { openRefund, saleId } from './office-refund.mjs'
import { openStock, product, products } from './office-stock.mjs'

const employee = 'employee'
class OfficeError extends Error {}

function fail(status, message) {
  throw Object.assign(new OfficeError(message), { status, exposable: true })
}

function reviewer(user) {
  return user.role === 'reviewer' || user.role === 'admin'
}

function visible(record, user) {
  return record.owner === user.name || reviewer(user)
}

function order(record, user) {
  const { item, owner, requestId, scenario, sku, quantity, totalCents, actors, orderId } = record
  const { runId, status, stage, message, reference, createdAt } = item
  const history = item.history.map(event => ({
    ...event, user: user.team ? (event.user === employee ? owner : actors.get(event.user)) : event.user,
  }))
  const last = history.findLast(event => event.action === 'approve')
  const pending = status === 'pending_approval'
  const eligible = !user.team || (owner !== user.name && !history.some(event => event.user === user.name))
  return {
    scenario, sku, requestId, runId, status, stage, message, reference, owner, history, quantity, totalCents, orderId,
    created: Math.floor(createdAt / 1000),
    canReview: pending && reviewer(user) && eligible,
    canWithdraw: pending && owner === user.name,
    canReconcile: status === 'running' && !item.canResume && reviewer(user) &&
      !!last && (!user.team || last.user === user.name),
    basis:record.basis, writeCalls: record.writeCalls, receiptQueries: record.receiptQueries,
  }
}

async function readOrder(record, user) {
  record.item = await record.office.app.inbox.get(employee, record.item.runId)
  return order(record, user)
}

async function decide(record, data, user) {
  const current = await readOrder(record, user)
  const { runId, stage, decision } = data
  const comment = data.comment?.trim()
  if (!['approve', 'reject', 'withdraw', 'reconcile'].includes(decision) || comment?.length > 2048)
    fail(400, '审批操作无效或意见超过 2048 字符。')
  if ((stage ?? undefined) !== current.stage || current.status !== (decision === 'reconcile' ? 'running' : 'pending_approval'))
    fail(409, '该单据的审批进度已变化，请刷新后查看原单。')

  const { app, report } = record.office
  if (decision === 'withdraw') {
    if (!current.canWithdraw) fail(403, '只有申请人可以撤回待审批单。')
    record.item = await app.inbox.withdraw(employee, runId)
  } else {
    const reconcile = decision === 'reconcile'
    if (!(reconcile ? current.canReconcile : current.canReview))
      fail(403, '请由有权限的其他成员处理。申请人不能自批，采购和财务须分别审批。')
    // A browser cannot choose the SDK identity. For reconciliation only the
    // original final reviewer may read the receipt. Never re-submit the write.
    const actor = reconcile
      ? record.item.history.findLast(event => event.action === 'approve').user
      : current.stage
    record.actors.set(actor, user.name)
    try {
      record.item = await app.inbox.review(actor, runId, { decision, ...(comment && { comment }) })
    } finally {
      const { writeCalls, receiptQueries } = report()
      record.writeCalls = writeCalls - record.before.writeCalls
      record.receiptQueries = receiptQueries - record.before.receiptQueries
    }
  }
  return order(record, user)
}

// The SDK keeps opaque approval checkpoints. A single local transaction commits
// both approval history and simulated ERP changes. No external calls run in it.
function checkpoints(db) {
  const lookup = db.prepare('SELECT value FROM checkpoints WHERE key=?')
  const insert = db.prepare('INSERT OR IGNORE INTO checkpoints VALUES(?,?)')
  const update = db.prepare('UPDATE checkpoints SET value=? WHERE key=? AND value=?')
  return {
    async read(key) { return lookup.get(key)?.value ?? null },
    async compareAndSwap(key, expected, next) {
      return (expected === null ? insert.run(key,next) : update.run(next,key,expected)).changes === 1
    },
    async scanApprovals(prefix,after,limit) {
      return db.prepare('SELECT key FROM checkpoints WHERE substr(key,1,length(?))=? AND key>? ORDER BY key LIMIT ?')
        .all(prefix,prefix,after,limit).map(row => row.key)
    },
  }
}

export function createOfficeService(file, tenant) {
  const db = new DatabaseSync(file)
  db.exec(`PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS checkpoints(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS warehouses(scope TEXT,slot TEXT,state TEXT NOT NULL,PRIMARY KEY(scope,slot));
    CREATE TABLE IF NOT EXISTS applications(scope TEXT,request TEXT,run TEXT,slot TEXT,owner TEXT,payload TEXT NOT NULL,
      PRIMARY KEY(scope,request),UNIQUE(scope,run));
    CREATE INDEX IF NOT EXISTS by_slot ON applications(scope,slot);`)
  const storage = checkpoints(db)
  const apps = new Map()
  let idle = Promise.resolve()
  const unpack = row => {
    if (!row) return
    const record = JSON.parse(row.payload)
    record.actors = new Map(record.actors)
    return record
  }
  function save(scope,slot,record) {
    const {office,actors,...rest} = record
    const payload = JSON.stringify({...rest, actors:[...actors]})
    db.prepare(`INSERT INTO applications VALUES(?,?,?,?,?,?)
      ON CONFLICT(scope,request) DO UPDATE SET payload=excluded.payload`)
      .run(scope, record.requestId, record.item.runId, slot, record.owner, payload)
  }
  function latest(scope,slot) {
    return unpack(db.prepare('SELECT payload FROM applications WHERE scope=? AND slot=? ORDER BY rowid DESC LIMIT 1').get(scope,slot))
  }

  async function dispatch(action,data,user) {
    const scope = tenant + (user.team ? '-team' : '-local')
    if (action === 'orders') {
      const rows = db.prepare('SELECT payload FROM applications WHERE scope=? AND (? OR owner=?) ORDER BY rowid DESC')
        .all(scope,+reviewer(user),user.name)
      return {items:rows.map(row => order(unpack(row),user))}
    }
    let current
    if (action === 'order' || action === 'decision') {
      const byRequest = action === 'order' && !data.runId && typeof data.requestId === 'string'
      const row = byRequest
        ? db.prepare('SELECT payload FROM applications WHERE scope=? AND request=?').get(scope,data.requestId)
        : db.prepare('SELECT payload FROM applications WHERE scope=? AND run=?').get(scope,String(data.runId))
      current = unpack(row)
      if (!current || !visible(current,user)) fail(404,'未找到该申请，请刷新列表。')
      if (action === 'order') return order(current,user)
    }
    if (action === 'inventory') {
      const items = []
      for (const p of products) {
        const key = p.scenario + '.' + p.sku
        const { office, state } = await open(scope,key,p)
        const prior = latest(scope,key)
        const status = prior?.item.status
        const pending = ['pending_approval','running'].includes(status)
        const ordered = status === 'completed' && p.scenario === 'purchase'
        items.push({ ...p, ...await office.stock(), revision:String(state.revision), pending, ordered,
          runId:prior && (pending || ordered) && visible(prior,user) ? prior.item.runId : undefined })
      }
      return items
    }
    const sales = current?.scenario === 'refund' || action === 'sale' || action === 'refund'
    const scenario = current?.scenario ?? (sales ? 'refund' : data.scenario)
    const sku = current?.sku ?? (sales ? 'BAT-6' : data.sku)
    const item = product(sku,scenario)
    if (sales ? (!current && data.orderId !== saleId) : !item) fail(400,'未知的演示商品或订单。')
    const slot = scenario + '.' + sku
    const { office,state } = await open(scope,slot,item)
    if (action === 'stock') return office.stock()
    if (action === 'sale') return office.sale()
    let record
    if (current) {
      record = current
      record.office = office
      await decide(record,data,user)
    } else {
      if (!['refund','replenish'].includes(action) || !['admin','editor'].includes(user.role))
        fail(403,'没有权限发起申请。')
      const {requestId} = data
      if (typeof requestId !== 'string' || !/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/.test(requestId))
        fail(400,'请提供有效的请求号。')
      const previous = unpack(db.prepare('SELECT payload FROM applications WHERE scope=? AND request=?').get(scope,requestId))
      if (previous) {
        if (previous.owner !== user.name || previous.scenario !== scenario || previous.sku !== sku)
          fail(409,'该请求号已用于其他申请。')
        return order(previous,user)
      }
      const status = latest(scope,slot)?.item.status
      if (status === 'pending_approval' || status === 'running') fail(409,'已有申请正在处理，请先查看原单。')
      if (status === 'completed' && sales) fail(409,'退货退款已受理。')
      if (status === 'completed' && scenario === 'purchase') fail(409,'采购单已提交，等待入库。')
      if (data.revision && data.revision !== String(state.revision)) fail(409,'库存已变化，请重新查询。')
      const before = office.report()
      const result = await office.submit(requestId)
      if (!result.item.runId) {
        if (data.revision) fail(409,'库存或预算已变化，请重新查询。')
        return {sku,scenario,requestId,owner:user.name,created:Math.floor(Date.now()/1000),
          status:result.item.status,runId:'',canReview:false,canWithdraw:false,
          message:result.item.status === 'sufficient' ? '库存充足，无需补货。' : '预算不足，未提交采购申请。'}
      }
      record = { ...result, requestId, owner:user.name, scenario, before, writeCalls:0, receiptQueries:0,actors:new Map() }
    }
    save(scope,slot,record)
    db.prepare('INSERT OR REPLACE INTO warehouses VALUES(?,?,?)').run(scope,slot,JSON.stringify(state))
    return order(record,user)
  }
  async function open(scope,slot,item) {
    const name = 'fm-' + scope + '-' + slot.replace('.', '-')
    // Reload on each use, including after a rollback or another process's commit.
    const row = db.prepare('SELECT state FROM warehouses WHERE scope=? AND slot=?').get(scope,slot)
    const cached = apps.get(name)
    if (cached && cached.saved === row?.state) return cached
    await cached?.office.close()
    const state = JSON.parse(row?.state ?? '{}')
    const options = {storage,name,state,item}
    const office = item ? await openStock(options) : await openRefund(options)
    const entry = { office,state,saved:row?.state }
    apps.set(name,entry)
    return entry
  }
  async function handle(action,data,user) {
    if (!['admin','editor','reviewer','runner'].includes(user?.role) ||
        (!user.team && user.name !== 'local') || (user.role === 'runner' && action !== 'stock')) fail(403,'账号无权操作库存。')
    if (!data || typeof data !== 'object' || (data.comment != null && typeof data.comment !== 'string'))
      fail(400,'请求格式无效。')
    db.exec('BEGIN IMMEDIATE')
    try {
      const value = await dispatch(action,data,user)
      db.exec('COMMIT')
      return value
    } catch (e) {
      db.exec('ROLLBACK')
      for (const {office} of apps.values()) await office.close()
      apps.clear()
      if (e instanceof OfficeError) throw e
      if (e.code === 'REVISION_CONFLICT') fail(409,'审批进度已变化，请刷新。')
      if (e.code === 'DENIED') fail(403,'当前账号无权操作此单。')
      fail(502,'模拟业务服务暂时不可用，请刷新原单再试。')
    }
  }
  return {
    handle(action,data,user) {
      const next = idle.then(() => handle(action,data,user))
      idle = next.catch(() => {})
      return next
    },
    async close() {
      await idle
      for (const {office} of apps.values()) await office.close()
      db.close()
    },
  }
}
