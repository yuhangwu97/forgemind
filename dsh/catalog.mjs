import { createAdvice } from './advice.mjs'
import { createConnectors } from './connectors.mjs'
// The browser can only select server-owned configurations by ID.
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { difyKnowledge, ragflowKnowledge, textKnowledge } from '@yuhangwu97/dsh-app-sdk/knowledge'

export function fail(status, message) {
  throw Object.assign(new Error(message), { status, exposable:true })
}
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const validId = id => typeof id === 'string' && /^[\w-]{1,64}$/.test(id)
const object = v => !!v && typeof v === 'object' && !Array.isArray(v)
function requireSetting(ok) {
  if (!ok) throw new Error('请核对 DSH 配置中的租户、应用、地址、凭据环境变量与文档授权。')
}
function base(url) {
  const u = new URL(url)
  requireSetting(!u.username && !u.password && !u.search && !u.hash &&
    (u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(u.hostname))))
  return u.href.replace(/\/+$/, '')
}
function credential(name) {
  requireSetting(typeof name === 'string' && /^[A-Z][A-Z0-9_]+$/.test(name) && !!process.env[name]?.trim())
  return process.env[name].trim()
}
function add(map, entry) {
  requireSetting(validId(entry.id) && !map.has(entry.id) && typeof entry.name === 'string' && entry.name.trim())
  map.set(entry.id, entry)
}

function sourcesFor(config, tenant, demo) {
  const sources = new Map()
  if (demo) {
    const docs = [
      ['stock', '库存补货', 'USB-C 东仓库存不足时先调拨，补足到 10 件。西仓调拨后仍需保留安全库存。'],
      ['purchase', '采购审批', '补货调拨不足时转采购。超过 100 元的演示采购需采购和财务依次审批，生成采购单后仍需等待到货。'],
      ['refund', '退货退款', '退货退款须核对订单和金额，财务通过后仅受理申请，实际退款以支付渠道回执为准。'],
    ]
    const kb = textKnowledge(docs.map(([id, title, text]) => ({ id, text: title + ' · ' + text, revision: '1', tenant })))
    add(sources, { id:'handbook', name:'仓库操作手册 · 演示', kind:'local', kb, allow: () => true,
      title: id => docs.find(row => row[0] === id)?.[1] })
  }
  for (const source of config.sources ?? []) {
    const { kind, id, name, datasetId, keyEnv, readers } = source
    requireSetting(['dify', 'ragflow'].includes(kind) && object(readers) &&
      Object.values(readers).every(ids => Array.isArray(ids) && ids.length && ids.every(id => typeof id === 'string' && id.trim())))
    const allow = user => Object.hasOwn(readers, user)
    const kb = (kind === 'dify' ? difyKnowledge : ragflowKnowledge)({
      baseURL:base(source.baseURL), datasetId, apiKey:credential(keyEnv), tenant,
      authorize: who => who.tenant === tenant && allow(who.user),
      allowDocument: (who, doc) => allow(who.user) && readers[who.user].includes(doc),
      timeoutMs:15000, maxResponseBytes:2 * 1024 * 1024,
    })
    add(sources, { id, name, kind, kb, allow })
  }
  return sources
}

async function invokeRemote(app, tenant, user, input, requestId) {
  const key = app.keys[user]
  const response = await fetch(app.baseURL + '/api/apps/' + app.id + '/run', {
    method:'POST', redirect:'error', signal:AbortSignal.timeout(30000),
    headers:{ 'Content-Type':'application/json', 'Authorization':'Bearer ' + key, 'X-Console-Tenant':tenant },
    body:JSON.stringify({ requestId, input }),
  })
  if (!response.ok) {
    await response.body?.cancel()
    if ([401,403].includes(response.status)) fail(403, 'DSH 拒绝了调用，请核对该成员的应用凭据与授权。')
    fail(502, 'DSH 未返回成功回执，请按原请求号查单。')
  }
  let size = 0
  const chunks = []
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > 256 * 1024) fail(502, 'DSH 回执过长，请在原系统核对。')
    chunks.push(chunk)
  }
  const raw = Buffer.concat(chunks).toString()
  const result = JSON.parse(raw)
  if (raw.includes(key) || result.requestId !== requestId || result.output === undefined)
    fail(502, 'DSH 回执异常，请在原系统按请求号核对。')
  const { output, approvalId, businessReceipt, revision } = result
  return { output, approvalId, businessReceipt, upstreamRevision:revision }
}

export function createCatalog(config, demo, office, file) {
  const tenant = config.tenant ?? (demo && 'demo')
  requireSetting(validId(tenant))
  const sources = sourcesFor(config, tenant, demo)
  const apps = new Map()
  if (demo) add(apps, { id:'inventory', name:'库存查询', description:'输入 USB-C，查询模拟 ERP 调拨场景的东、西仓可用库存。' })
  for (const spec of config.apps ?? []) {
    const { id, name, description, keys } = spec
    requireSetting(object(keys) && Object.keys(keys).length)
    add(apps, { id, name, description, baseURL:base(spec.baseURL), bindings:keys,
      keys:Object.fromEntries(Object.entries(keys).map(([user, env]) => [user, credential(env)])) })
  }
  const connectors = createConnectors(config)
  const inventory = config.connectors?.find(s => s.kind !== 'crm')
  requireSetting(!demo || !inventory)
  const db = new DatabaseSync(file)
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS releases (
      id TEXT PRIMARY KEY, binding TEXT NOT NULL, revision INTEGER NOT NULL, enabled INTEGER NOT NULL, users TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS metrics (
      scope TEXT, member TEXT, action TEXT, total INTEGER, failed INTEGER, ms INTEGER, PRIMARY KEY(scope,member,action));
    CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY, created INTEGER DEFAULT(unixepoch()));
  `)
  const record = db.prepare(`INSERT INTO metrics VALUES(?,?,?,1,?,?)
    ON CONFLICT DO UPDATE SET total=total+1,failed=failed+excluded.failed,ms=ms+excluded.ms`)
  function view(app, user, people) {
    const { id, name, description } = app
    const binding = digest([tenant, user.team, id, app.baseURL, app.bindings])
    const row = db.prepare('SELECT * FROM releases WHERE id=?').get(id)
    const enabled = row?.binding === binding && !!row.enabled
    const eligible = people.filter(p => !app.keys || Object.hasOwn(app.keys, p))
    const users = enabled ? JSON.parse(row.users).filter(p => eligible.includes(p)) : []
    return { id, name, description, revision:row?.revision ?? 0, enabled, people:eligible, users, binding }
  }
  const advice = createAdvice(db, office, connectors, digest([tenant,inventory]))
  const scope = user => JSON.stringify([tenant,user.team])
  async function dispatch(action, data, user, people) {
    const admin = user.role === 'admin'
    const links = connectors.catalog(user)
    const stockLink = links.find(link => link.kind !== 'crm')
    if (action === 'overview' || action === 'advise') {
      if (!admin && user.role !== 'editor') fail(403,'当前账号无权查询库存。')
      if (action === 'advise') return advice.advise(data,user)
      if (Object.keys(data).length) fail(400,'库存清单不接受查询参数。')
      return advice.overview(user)
    }
    if (action === 'order' && !data.runId && typeof data.requestId === 'string' && (office || stockLink?.kind === 'erp'))
      return advice.recover(data,user)
    if (action === 'submit-proposal') return advice.submit(data,user)
    if (['customer','connector-check'].includes(action) || (!demo && stockLink && ['orders','order','decision','track','receive'].includes(action)))
      return connectors.handle(action,data,user)
    if (action === 'state') {
      const entries = []
      for (const app of apps.values()) {
        const { binding, people:eligible, users, ...item } = view(app,user,people)
        if (admin) entries.push({ ...item, users, people:eligible })
        else if (users.includes(user.name)) entries.push(item)
      }
      const stats = db.prepare(`SELECT action,sum(total) AS total,sum(failed) AS failed,round(sum(ms)*1.0/sum(total)) AS avgMs
        FROM metrics WHERE scope=? AND (? OR member=?) GROUP BY action ORDER BY total DESC`).all(scope(user), +admin, user.name)
      let business
      if (demo || stockLink?.kind === 'erp') {
        // A temporarily unavailable ERP must not hide the other workspace tools.
        const response = await (office ?? connectors).handle('orders', {}, user).catch(() => null)
        if (response) {
          const {items} = response
          const completed = items.filter(o => o.status === 'completed')
          const inbound = completed.filter(o => o.fulfillment?.remaining > 0)
          const today = new Date(Date.now()+8*3600_000).toISOString().slice(0,10)
          business = {
            actionable:items.filter(o => o.canReview || o.canReconcile ||
              (o.fulfillment?.remaining && (o.fulfillment.canReceive || o.fulfillment.canTrack))).length,
            revision:digest(items.map(o => [o.runId,o.status,o.stage,o.reference,o.canReview,
              o.fulfillment?.version,o.fulfillment?.canReceive,o.fulfillment?.canTrack])),
            pending:items.filter(o => ['pending_approval','running'].includes(o.status)).length + inbound.length,
            completed:completed.length - inbound.length,
            outstanding:inbound.length,
            overdue:inbound.filter(o => o.fulfillment.expectedDate && o.fulfillment.expectedDate < today).length,
            inboundUnits:inbound.reduce((sum,o) => sum + o.fulfillment.remaining,0),
            receivedUnits:completed.reduce((sum,o) => sum + (o.fulfillment?.received || 0),0),
            rejectedUnits:completed.reduce((sum,o) => sum + (o.fulfillment?.rejected || 0),0),
            purchasedCents:completed.filter(o => o.scenario === 'purchase').reduce((sum,o) => sum + (o.totalCents ?? 0),0),
          }
        }
      }
      return { connectors:links,stockSource:demo?'本地模拟 ERP':stockLink?.name, connected:true, configured:true, sdk:'0.8.0', demo, apps:entries, stats, business, people:admin ? people : [],
        sources:[...sources.values()].filter(s => s.allow(user.name)).map(({id,name,kind}) => ({id,name,kind})) }
    }
    if (action === 'knowledge') {
      const s = sources.get(data.source)
      if (!s?.allow(user.name)) fail(403, '当前账号没有该知识库的阅读权限。')
      if (typeof data.query !== 'string' || !data.query.trim() || data.query.length > 1000) fail(400, '请输入 1 到 1000 字的检索内容。')
      const hits = await s.kb.search(data.query.trim(), {tenant,user:user.name}, 5)
      return { items:hits.map(({id,revision,text}) => ({id, revision, title:s.title?.(id) ?? s.name, text:text.slice(0,8000)})) }
    }
    if (action === 'check') {
      const app = apps.get(data.appId)
      if (!admin || !app) fail(403, '无法检查该服务。')
      if (!app.keys) {
        await office.handle('stock', { scenario:'transfer', sku:'USB-C' }, user)
        return { local:true }
      }
      // The published app server exposes this public endpoint. No credential or user input is sent.
      try {
        const response = await fetch(app.baseURL + '/api/info', {
          redirect:'error', signal:AbortSignal.timeout(5000),
        })
        await response.body?.cancel()
        if (response.ok && response.headers.get('content-type')?.includes('application/json')) return {local:false}
      } catch { /* Do not leak host details. */ }
      fail(502, '无法访问 DSH 发布服务的 /api/info，请检查应用地址。')
    }
    if (action === 'publish' || action === 'run') {
      const app = apps.get(data.appId)
      if (!app) fail(404, '找不到应用。')
      const v = view(app,user,people)
      if (action === 'publish') {
        if (!admin) fail(403, '仅管理员可发布。')
        const {enabled, users} = data
        if (typeof enabled !== 'boolean' || (enabled && (!Array.isArray(users) || !users.length || users.some(p => !v.people.includes(p)))))
          fail(400, '请选择已配置凭据的有效成员。')
        if (data.revision !== v.revision) fail(409, '应用版本已更新，请刷新。')
        const updated = db.prepare(`INSERT INTO releases VALUES(?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET binding=excluded.binding,revision=excluded.revision,
          enabled=excluded.enabled,users=excluded.users WHERE releases.revision=?`)
          .run(app.id, v.binding, v.revision+1, +enabled, JSON.stringify(enabled ? [...new Set(users)] : []), v.revision)
        if (!updated.changes) fail(409, '应用版本已更新，请刷新。')
        return {revision:v.revision+1,enabled}
      }
      if (!v.users.includes(user.name)) fail(403, '应用未发布或当前账号无权运行。')
      if (data.revision !== v.revision) fail(409, '应用版本已变更，请刷新或重新创建流程节点。')
      const { input, requestId } = data
      if (typeof input !== 'string' || input.trim().length > 2000 || (app.keys && !input.trim()) || !validId(requestId))
        fail(400, '请输入 1 到 2000 字，请求号仅限 1 到 64 位字母、数字、下划线或短横线。')
      if (!app.keys) return { requestId, revision:v.revision,
        output:await office.handle('stock',{ scenario:'transfer',sku:input.trim() || 'USB-C' },user) }
      // Never resubmit an uncertain business operation, including after process restart.
      if (!db.prepare('INSERT OR IGNORE INTO requests(id) VALUES(?)').run(digest([tenant,app.id,requestId])).changes)
        fail(409, '该请求已送出，请按原请求号核对 DSH 回执。')
      const result = await invokeRemote(app,tenant,user.name,input.trim(),requestId)
      if (view(app,user,people).revision !== v.revision) fail(409, '应用授权已变更，请向管理员核对原单。')
      return { requestId, revision:v.revision, ...result }
    }
    if (!demo && action === 'orders') return {items:[]}
    if (!demo) fail(404, '当前没有开启模拟 ERP。')
    return office.handle(action, data, user)
  }
  return {
    async handle(action, { data, user, people }) {
      if (!object(data) || !object(user) || !Array.isArray(people)) fail(400, '缺少调用参数。')
      const start = performance.now()
      let failed = 1
      try {
        const result = await dispatch(action, data, user, people)
        failed = 0
        return result
      } finally {
        if (action !== 'state' && action !== 'overview')
          record.run(scope(user), user.name, action, failed, Math.round(performance.now()-start))
      }
    },
    close() { connectors.close(); db.close() },
  }
}
