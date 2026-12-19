// Gateways are provisioned by the workspace operator. Neither a model nor a member
// can supply an endpoint, SQL, credential, tenant, actor or arbitrary request body.
import { isAbsolute } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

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

function inventory(items, requiresOccupancy) {
  check(Array.isArray(items) && items.length <= 500)
  const seen = new Set()
  return items.map(row => {
    check(object(row))
    const { sku,name,east,west,minimum,reserve,unitCents = null,revision,pending,ordered } = row
    check(label(sku,80) && sku === sku.trim() && !seen.has(sku.toUpperCase()) && label(name) &&
      [east,west,minimum,reserve].every(nat) && (unitCents === null || nat(unitCents)) && label(revision))
    if (requiresOccupancy && (typeof pending !== 'boolean' || typeof ordered !== 'boolean'))
      fail(502, 'ERP 必须返回全局审批与在途采购占用状态，请核对 pending 和 ordered 字段。')
    seen.add(sku.toUpperCase())
    const scenario = Math.max(0, minimum-east) > Math.max(0, west-reserve) ? 'purchase' : 'transfer'
    // Occupancy may be tenant-wide. Only the ACL-scoped order lookup may expose identifiers.
    return { sku,name,east,west,minimum,reserve,unitCents,revision,scenario,pending,ordered }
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

function readOrder(row, user, connector) {
  check(object(row))
  const {runId,requestId,owner,sku,quantity,totalCents,created,scenario,status,stage,reference,history} = row
  check(id(runId) && id(requestId) && memberName(owner) && label(sku,80) && nat(quantity) && quantity > 0 &&
    nat(created) && ['transfer','purchase'].includes(scenario) && statuses.includes(status) &&
    (scenario === 'purchase' ? nat(totalCents) : totalCents == null) &&
    (status === 'completed' ? label(reference) : reference == null) &&
    Array.isArray(history) && history.length <= 64)
  if (owner !== user.name && !reviewer(user)) fail(404, '未找到该申请。')
  const events = history.map((e,i) => {
    check(object(e) && memberName(e.user) && nat(e.at) && e.at >= (i ? history[i-1].at : created*1000) &&
      ['approve','reject','withdraw','reconcile','assign'].includes(e.action) &&
      (e.role == null || label(e.role,32)) &&
      (e.comment == null || (typeof e.comment === 'string' && e.comment.length <= 2000)))
    return { action:e.action, at:e.at, user:e.user, role:e.role, comment:e.comment }
  })
  const pending = status === 'pending_approval'
  const approved = validateProgress(row, events)
  return { runId,requestId,owner,sku,quantity,scenario,created,status,reference,history:events,
    source:'enterprise',connector:connector.info.name,stage:pending ? stage : undefined,
    totalCents:scenario === 'purchase' ? totalCents : undefined,
    message:label(row.message,1000) ? row.message : 'ERP · ' + sku,
    canReview:pending && row.canReview === true && reviewer(user) && owner !== user.name && !approved.has(user.name),
    canWithdraw:pending && row.canWithdraw === true && owner === user.name,
  }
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
  check(['runId','requestId','sku','quantity','scenario','totalCents','created'].every(k => result[k] === order[k]))
  check(result.history.length === order.history.length + 1 &&
    order.history.every((e,i) => Object.keys(e).every(k => e[k] === result.history[i][k])))
  const event = result.history.at(-1)
  check(event.user === user.name && event.action === decision && event.role === stage)
  if (decision !== 'approve') check(result.status === decisionStatus[decision])
  else if (stage === 'buyer') check(result.status === 'pending_approval' && result.stage === 'finance')
  else check(['running','completed'].includes(result.status))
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
    fail(404, '不支持该连接器操作。')
  }
  return {
    catalog:user => sources.filter(s => s.allows(user)).map(s => ({...s.info})),
    stock, submit, handle,
    close() { for (const source of sources) source.keys?.clear() },
  }
}
