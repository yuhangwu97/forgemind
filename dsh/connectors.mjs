// Gateways are provisioned by the workspace operator. Neither a model nor a member
// can supply an endpoint, SQL, credential, tenant, actor or arbitrary request body.
import { isAbsolute } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { calendarDate, deliveryKey, normalizeOperation } from './fulfillment.mjs'

const object = v => !!v && typeof v === 'object' && !Array.isArray(v)
const label = (v, max = 128) => typeof v === 'string' && v.length <= max && !!v.trim() && !/[\x00-\x1f\x7f]/.test(v)
const id = v => typeof v === 'string' && /^[\w-][\w.-]{0,127}$/.test(v)
const memberName = v => typeof v === 'string' && /^[\w.-]{1,48}$/.test(v) && !['.','..'].includes(v)
const nat = v => Number.isSafeInteger(v) && v >= 0
const member = u => ['admin', 'editor'].includes(u.role)
const reviewer = u => ['admin', 'reviewer'].includes(u.role)

function fail(status, message) {
  throw Object.assign(new Error(message), { status, exposable:true })
}
function setting(valid) {
  if (!valid) throw new Error('请检查连接器类型、地址、访问范围或凭据环境变量。')
}
function check(valid) {
  if (!valid) fail(502, '连接器回执不完整或与原请求不符。请在上游核对原单，避免重复提交。')
}
function source(spec, tenant) {
  const { id, name, kind, description = '' } = spec
  setting(typeof id === 'string' && /^[\w-]{1,64}$/.test(id) && label(name,64) &&
    typeof description === 'string' && description.length <= 500 && ['sqlite','erp','crm'].includes(kind))
  const info = { id, name, kind, description }
  if (kind === 'sqlite') {
    setting(typeof spec.path === 'string' && isAbsolute(spec.path) &&
      Array.isArray(spec.readers) && spec.readers.length && spec.readers.every(memberName))
    const readers = new Set(spec.readers)
    return { info, path:spec.path, tenant, allows:u => member(u) && readers.has(u.name) }
  }
  const url = new URL(spec.baseURL)
  setting(!url.username && !url.password && !url.search && !url.hash && (url.protocol === 'https:' ||
    (url.protocol === 'http:' && ['127.0.0.1','[::1]','localhost'].includes(url.hostname))))
  setting(object(spec.keys) && Object.keys(spec.keys).length)
  const keys = new Map()
  for (const [name, env] of Object.entries(spec.keys)) {
    setting(memberName(name) && typeof env === 'string' && /^[A-Z][A-Z0-9_]+$/.test(env))
    const secret = process.env[env]?.trim()
    setting(!!secret && /^[!-~]{1,8192}$/.test(secret))
    keys.set(name, secret)
  }
  setting(new Set(keys.values()).size === keys.size)
  return { info, base:url.href.replace(/\/+$/, ''), keys, tenant,
    allows:u => (member(u) || (kind === 'erp' && reviewer(u))) && keys.has(u.name) }
}

function authorize(connector, user) {
  if (!connector?.allows(user)) fail(403, '当前账号没有该连接器的访问权限。')
}

async function request(connector, user, path, body, requestId) {
  authorize(connector, user)
  const secret = connector.keys.get(user.name)
  try {
    const headers = { Accept:'application/json', Authorization:'Bearer ' + secret,
      'X-ForgeMind-Tenant':connector.tenant, 'X-ForgeMind-Member':user.name }
    if (body) {
      headers['Content-Type'] = 'application/json'
      headers['Idempotency-Key'] = requestId
    }
    const response = await fetch(connector.base + path, {
      method:body ? 'POST' : 'GET', headers, body:JSON.stringify(body),
      signal:AbortSignal.timeout(10000), redirect:'error',
    })
    if (!response.ok) {
      await response.body?.cancel()
      if ([401,403].includes(response.status)) fail(403, '上游拒绝访问，请核对该成员的权限。')
      if (response.status === 404 && !body) fail(404, '没有找到匹配的记录。')
      if ([409,412].includes(response.status)) fail(409, '库存、单据或请求状态已变化，请先核对原单。')
      fail(502, '未获得上游确认。涉及写入时请先按原请求号核对。')
    }
    let size = 0
    const chunks = []
    for await (const chunk of response.body) {
      size += chunk.length
      check(size <= 512 * 1024)
      chunks.push(chunk)
    }
    const result = JSON.parse(Buffer.concat(chunks).toString())
    check(object(result) && !JSON.stringify(result).includes(secret))
    return result
  } catch (e) {
    if (e.exposable) throw e
    fail(502, '连接器未返回有效回执，请检查服务并按原请求号核对。')
  }
}

// Reopen the snapshot per request so an atomic file replacement becomes visible.
function snapshot(connector) {
  let db
  try {
    db = new DatabaseSync(connector.path, { readOnly:true, allowExtension:false, timeout:500 })
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF')
    return db.prepare(`SELECT sku,name,east,west,minimum,reserve,unit_cents AS unitCents,revision
      FROM forgemind_stock WHERE tenant=? LIMIT 501`).all(connector.tenant)
  } catch {
    fail(502, '无法读取库存快照，请核对只读文件、表结构和访问权限。')
  } finally {
    db?.close()
  }
}

function demandInputs(raw) {
  if (raw == null) return
  check(object(raw))
  const { sales,leadDays,safety,pack,supplier } = raw
  check(Array.isArray(sales) && sales.length > 0 && sales.length <= 90 && sales.every(nat) &&
    nat(leadDays) && leadDays > 0 && nat(safety) && nat(pack) && pack > 0 && label(supplier))
  const demand = sales.reduce((sum,n) => sum+n,0) * leadDays
  check(nat(demand) && nat(Math.ceil(demand/sales.length) + safety))
  return { sales,leadDays,safety,pack,supplier }
}

function inventory(items, requiresOccupancy) {
  check(Array.isArray(items) && items.length <= 500)
  const seen = new Set()
  return items.map(row => {
    check(object(row))
    const { sku,name,east,west,minimum,reserve,unitCents = null,revision,pending,ordered,inbound,expectedDate } = row
    check(label(sku,80) && sku === sku.trim() && !seen.has(sku.toUpperCase()) && label(name) &&
      [east,west,minimum,reserve].every(nat) && (unitCents === null || nat(unitCents)) && label(revision))
    if (requiresOccupancy && (typeof pending !== 'boolean' || typeof ordered !== 'boolean'))
      fail(502, 'ERP 必须返回全局审批与在途采购占用状态，请核对 pending 和 ordered 字段。')
    check((inbound == null || (nat(inbound) && (inbound === 0 || ordered))) &&
      (expectedDate == null || calendarDate(expectedDate)))
    seen.add(sku.toUpperCase())
    const scenario = ordered || Math.max(0, minimum-east) > Math.max(0, west-reserve) ? 'purchase' : 'transfer'
    // Occupancy may be tenant-wide. Only the ACL-scoped order lookup may expose identifiers.
    return { sku,name,east,west,minimum,reserve,unitCents,revision,scenario,pending,ordered,
      inbound, expectedDate, demand:demandInputs(row.demand) }
  })
}

const statuses = ['pending_approval','completed','running','withdrawn','rejected','failed']
const decisionStatus = { reject:'rejected', withdraw:'withdrawn' }

// Replay decisions in order, independently of the gateway's action flags.
// An already rejected/withdrawn stage cannot become actionable again.
function validateProgress(order, events) {
  const { owner, scenario, status, stage } = order
  const stages = scenario === 'transfer' ? ['keeper'] : ['buyer','finance']
  const approved = new Set()
  let stopped
  for (const event of events) {
    if (event.action === 'assign' || event.action === 'reconcile') continue
    check(!stopped && approved.size < stages.length && event.role === stages[approved.size])
    if (event.action === 'withdraw') check(event.user === owner)
    else check(event.user !== owner && !approved.has(event.user))
    if (event.action === 'approve') approved.add(event.user)
    else stopped = decisionStatus[event.action]
  }
  if (status === 'pending_approval')
    check(!stopped && approved.size < stages.length && stage === stages[approved.size])
  else {
    check(stage == null)
    if (stopped) check(status === stopped)
    else check(status === 'failed' || (approved.size === stages.length && ['running','completed'].includes(status)))
  }
  return approved
}

// Rebuild the balance from the authorized ERP ledger. A rejected delivery
// never increases available stock or closes the purchase order.
function readFulfillment(row, approvedAt) {
  const f = row.fulfillment
  if (f == null) return
  check(row.scenario === 'purchase' && row.status === 'completed' && object(f))
  const { supplier,expectedDate,version,received,remaining,rejected,status } = f
  check(label(supplier) && calendarDate(expectedDate) &&
    Array.isArray(f.receipts) && Array.isArray(f.updates) &&
    version === 1 + f.receipts.length + f.updates.length &&
    [received,remaining,rejected].every(nat) && remaining === row.quantity - received &&
    status === (!remaining ? 'received' : received ? 'partial' : 'ordered'))

  const requests = new Set([row.requestId])
  const deliveries = new Set()
  const references = new Set()
  function event(e,previous) {
    check(object(e) && typeof e.requestId === 'string' && /^[\w-]{1,64}$/.test(e.requestId) &&
      !requests.has(e.requestId) && memberName(e.user) &&
      nat(e.at) && e.at >= (previous?.at ?? approvedAt) &&
      (e.note == null || (typeof e.note === 'string' && e.note.length <= 500 && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(e.note))))
    requests.add(e.requestId)
    return { requestId:e.requestId, user:e.user, at:e.at, note:e.note ?? '' }
  }
  let acceptedTotal = 0, rejectedTotal = 0
  const receipts = f.receipts.map((e,i) => {
    const common = event(e,f.receipts[i-1])
    const { reference,deliveryNo,accepted,rejected,before,after } = e
    check(label(reference) && !references.has(reference) && label(deliveryNo,80) &&
      !deliveries.has(deliveryKey(deliveryNo)) && [accepted,rejected,before,after].every(nat) &&
      accepted + rejected > 0 && accepted + rejected <= row.quantity - acceptedTotal &&
      (!rejected || common.note.trim()) && after - before === accepted)
    references.add(reference)
    deliveries.add(deliveryKey(deliveryNo))
    acceptedTotal += accepted
    rejectedTotal += rejected
    return { ...common, reference,deliveryNo,accepted,rejected,before,after }
  })
  check(acceptedTotal === received && rejectedTotal === rejected)
  const updates = f.updates.map((e,i) => {
    const common = event(e,f.updates[i-1])
    check(calendarDate(e.expectedDate) && (remaining || common.at <= receipts.at(-1).at))
    return { ...common, expectedDate:e.expectedDate }
  })
  if (updates.length) check(updates.at(-1).expectedDate === expectedDate)
  return { supplier,expectedDate,version,received,remaining,rejected,status,receipts,updates,
    canReceive:remaining > 0 && f.canReceive === true,
    canTrack:remaining > 0 && f.canTrack === true }
}

function readOrder(row, user, connector, submitted) {
  check(object(row))
  const {runId,requestId,owner,sku,quantity,totalCents,created,scenario,status,stage,reference,history} = row
  check(id(runId) && id(requestId) && memberName(owner) && label(sku,80) && nat(quantity) && quantity > 0 &&
    nat(created) && ['transfer','purchase'].includes(scenario) && statuses.includes(status) &&
    (scenario === 'purchase' ? nat(totalCents) : totalCents == null) &&
    (status === 'completed' ? label(reference) : reference == null) &&
    Array.isArray(history) && history.length <= 64)
  // Editors may handle another applicant's PO only by explicit per-order
  // authorization. Retaining read access after receipt requires canView.
  const f = row.fulfillment
  const assigned = user.role === 'editor' && scenario === 'purchase' && status === 'completed' &&
    object(f) && (f.canView === true || f.canTrack === true || f.canReceive === true)
  if (owner !== user.name && !reviewer(user) && !assigned) {
    if (!submitted) fail(404,'未找到该申请。')
    // Closing can clear the last receiver's flags. Only their just-authorized
    // POST may return its own final receipt. Future GETs still need a grant.
    const last = Array.isArray(f?.receipts) && f.receipts.at(-1)
    check(user.role === 'editor' && submitted.runId === runId && submitted.accepted > 0 &&
      f?.status === 'received' && f.canView == null && last?.user === user.name &&
      last.requestId === submitted.requestId)
  }
  const events = history.map((e,i) => {
    check(object(e) && memberName(e.user) && nat(e.at) && e.at >= (i ? history[i-1].at : created*1000) &&
      ['approve','reject','withdraw','reconcile','assign'].includes(e.action) &&
      (e.role == null || label(e.role,32)) &&
      (e.comment == null || (typeof e.comment === 'string' && e.comment.length <= 2000)))
    return { action:e.action, at:e.at, user:e.user, role:e.role, comment:e.comment }
  })
  const pending = status === 'pending_approval'
  const approved = validateProgress(row, events)
  const fulfillment = readFulfillment(row, events.findLast(e => e.action === 'approve')?.at)
  return { runId,requestId,owner,sku,quantity,scenario,created,status,reference,history:events,
    fulfillment,
    source:'enterprise',connector:connector.info.name,stage:pending ? stage : undefined,
    totalCents:scenario === 'purchase' ? totalCents : undefined,
    message:label(row.message,1000) ? row.message : 'ERP · ' + sku,
    canReview:pending && row.canReview === true && reviewer(user) && owner !== user.name && !approved.has(user.name),
    canWithdraw:pending && row.canWithdraw === true && owner === user.name,
  }
}

function sameOrder(order, result) {
  check(['runId','requestId','owner','sku','quantity','scenario','totalCents','created']
    .every(k => result[k] === order[k]))
}

function checkHistory(previous, current, added = 0) {
  check(current.length === previous.length + added &&
    previous.every((event,i) => Object.keys(event).every(k => event[k] === current[i][k])))
}

async function approval(connector, user, data) {
  const {runId, decision, stage, comment = ''} = data
  if (!id(runId) || !['approve','reject','withdraw'].includes(decision) ||
      typeof comment !== 'string' || comment.length > 2000)
    fail(400, '请核对单号、处理方式和审批意见。')
  const path = '/orders/' + runId
  const order = readOrder(await request(connector,user,path), user, connector)
  check(order.runId === runId)
  if (order.status !== 'pending_approval' || order.stage !== stage) fail(409, '审批进度已变更，请刷新原单。')
  if (decision === 'withdraw' ? !order.canWithdraw : !order.canReview)
    fail(403, '当前成员不可办理此单，申请、采购与财务需要不同人员。')
  // One decision per stage. The gateway must atomically match the pending stage,
  // authorize the bound member, deduplicate and record its receipt.
  const response = await request(connector, user, path + '/decision',
    { stage, decision, comment:comment.trim(), requestId:order.requestId }, runId + '.' + stage)
  check(response.owner === order.owner)
  const result = readOrder(response, user, connector)
  // A 2xx echo or another reviewer's concurrent decision is not this request's receipt.
  sameOrder(order,result)
  checkHistory(order.history,result.history,1)
  if (result.fulfillment) check(result.fulfillment.version === 1)
  const event = result.history.at(-1)
  check(event.user === user.name && event.action === decision && event.role === stage)
  if (decision !== 'approve') check(result.status === decisionStatus[decision])
  else if (stage === 'buyer') check(result.status === 'pending_approval' && result.stage === 'finance')
  else check(['running','completed'].includes(result.status))
  return result
}

// The original request and approval history stay immutable after the PO is
// issued. A follow-up or a delivery must append exactly its own signed-in actor's event.
async function fulfill(connector, user, action, data) {
  authorize(connector,user)
  const payload = normalizeOperation(action,data)
  const {runId,version,requestId,expectedDate,deliveryNo,accepted,rejected,note} = payload
  if (!id(runId)) fail(400,'请核对原单编号。')
  const path = '/orders/' + runId
  const order = readOrder(await request(connector,user,path),user,connector)
  check(order.runId === runId)
  const po = order.fulfillment
  if (!po) fail(409,'当前单据没有可办理的采购进度，请在 ERP 核对原单。')

  const receiving = action === 'receive'
  const ledger = receiving ? po.receipts : po.updates
  const other = receiving ? po.updates : po.receipts
  const matches = e => e.requestId === requestId && e.user === user.name && e.note === note &&
    (receiving ? e.deliveryNo === deliveryNo && e.accepted === accepted && e.rejected === rejected
      : e.expectedDate === expectedDate)
  const index = ledger.findIndex(e => e.requestId === requestId)
  if (index !== -1) {
    // A lost reply can be recovered from the original order, even after later
    // splits or closure. Events in different ledgers can share a millisecond.
    const event = ledger[index]
    const first = 1 + index + other.filter(e => e.at < event.at).length
    const last = 1 + index + other.filter(e => e.at <= event.at).length
    if (!matches(event) || version < first || version > last)
      fail(409,'请求号与原操作不符，请核对原单记录。')
    return order
  }
  if (requestId === order.requestId || other.some(e => e.requestId === requestId))
    fail(409,'请求号已用于其他操作，请核对原单记录。')
  if (!po.remaining || version !== po.version)
    fail(409,'采购进度已更新，请刷新并核对剩余数量和交期。')
  if (receiving ? !po.canReceive : !po.canTrack)
    fail(403,receiving ? '当前成员没有该单的收货权限。' : '当前成员没有该单的跟进权限。')
  if (receiving) {
    if (accepted + rejected > po.remaining)
      fail(409,'合格和拒收合计不能超过待收数量 ' + po.remaining + ' 件。')
    if (po.receipts.some(e => deliveryKey(e.deliveryNo) === deliveryKey(deliveryNo)))
      fail(409,'这张送货单已登记，请核对原收货记录。')
  } else if (expectedDate === po.expectedDate && !note)
    fail(400,'预计到货日期未变化，请填写跟进情况。')

  const response = await request(connector,user,path + '/' + action,payload,requestId)
  check(response.owner === order.owner)
  const result = readOrder(response,user,connector,payload)
  sameOrder(order,result)
  check(result.status === order.status && result.reference === order.reference)
  checkHistory(order.history,result.history)
  const next = result.fulfillment
  check(next && next.version === po.version + 1 && next.supplier === po.supplier &&
    next.expectedDate === (receiving ? po.expectedDate : expectedDate))
  checkHistory(po.receipts,next.receipts,receiving ? 1 : 0)
  checkHistory(po.updates,next.updates,receiving ? 0 : 1)
  const event = (receiving ? next.receipts : next.updates).at(-1)
  check(matches(event) && event.at >= (other.at(-1)?.at ?? 0))
  return result
}

export function createConnectors(config) {
  const specs = config.connectors ?? []
  setting(Array.isArray(specs) && specs.length <= 2 &&
    (!specs.length || (typeof config.tenant === 'string' && /^[\w-]{1,64}$/.test(config.tenant))))
  const sources = specs.map(spec => source(spec,config.tenant))
  const inventorySource = sources.find(s => s.info.kind !== 'crm')
  const crm = sources.find(s => s.info.kind === 'crm')
  const erp = inventorySource?.info.kind === 'erp' ? inventorySource : undefined
  setting(sources.length === Number(!!inventorySource) + Number(!!crm) &&
    new Set(sources.map(s => s.info.id)).size === sources.length)

  async function stock(user) {
    authorize(inventorySource,user)
    if (!member(user)) fail(403, '当前角色不可查询库存。')
    if (!erp) return inventory(snapshot(inventorySource),false)
    return inventory((await request(erp,user,'/stock')).items,true)
  }
  async function submit(data,user) {
    if (!erp) fail(403, '只读库存源无法提交审批。')
    authorize(erp,user)
    if (!member(user)) fail(403, '仅申请人可提交补货。')
    const {sku, revision, method, quantity, totalCents, requestId} = data
    if (!label(sku,80) || !label(revision) || !id(requestId) || !nat(quantity) || !quantity ||
        !['transfer','purchase'].includes(method) || (method === 'purchase' && !nat(totalCents)))
      fail(400, '补货建议缺少有效版本、数量、金额或请求号。')
    const payload = { sku, revision, method, quantity, requestId }
    if (method === 'purchase') payload.totalCents = totalCents
    const response = await request(erp,user,'/orders',payload,requestId)
    check(response.owner === user.name)
    const order = readOrder(response,user,erp)
    check(order.requestId === requestId && order.sku === sku &&
      order.scenario === method && order.quantity === quantity && order.totalCents === payload.totalCents &&
      order.status === 'pending_approval' && !order.history.length &&
      order.stage === (method === 'purchase' ? 'buyer' : 'keeper'))
    return order
  }
  async function handle(action,data,user) {
    if (action === 'connector-check') {
      const link = sources.find(s => s.info.id === data.id)
      authorize(link,user)
      if (link.path) await stock(user)
      else check((await request(link,user,'/health')).ok === true)
      return { ok:true, id:link.info.id, kind:link.info.kind }
    }
    if (action === 'customer') {
      if (!id(data.customerId)) fail(400, '请输入有效的客户编号。')
      const row = await request(crm,user,'/customers/' + data.customerId)
      check(row.id === data.customerId && label(row.name) && label(row.status,64))
      return { id:row.id, name:row.name, status:row.status, owner:label(row.owner) ? row.owner : undefined }
    }
    if (action === 'orders') {
      if (!erp?.allows(user)) return { items:[] }
      const {items} = await request(erp,user,'/orders')
      check(Array.isArray(items) && items.length <= 500)
      return { items:items.map(row => readOrder(row,user,erp)) }
    }
    if (action === 'order') {
      const byRun = data.runId !== undefined
      if (!id(byRun ? data.runId : data.requestId)) fail(400, '缺少有效的单据编号或请求号。')
      const path = byRun ? '/orders/' + data.runId : '/orders/by-request/' + data.requestId
      const order = readOrder(await request(erp,user,path),user,erp)
      check(byRun ? order.runId === data.runId : order.requestId === data.requestId)
      return order
    }
    if (action === 'decision') return approval(erp,user,data)
    if (action === 'track' || action === 'receive') return fulfill(erp,user,action,data)
    fail(404, '不支持该连接器操作。')
  }
  return {
    catalog:user => sources.filter(s => s.allows(user)).map(s => ({...s.info})),
    stock, submit, handle,
    close() { for (const source of sources) source.keys?.clear() },
  }
}
