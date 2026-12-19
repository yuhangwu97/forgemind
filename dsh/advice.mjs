// Read-only interpretation. Language, including model output, cannot set stock,
// quantity, vendor, quote, approval stage or the identity making the request.
import { randomUUID } from 'node:crypto'
import { forecast } from './planning.mjs'

const normalize = s => s.normalize('NFKC').toUpperCase().replace(/[‐‑–—]/g, '-')
const now = () => Math.floor(Date.now()/1000)
function fail(status,message) { throw Object.assign(new Error(message),{status,exposable:true}) }

function selectRows(rows, text, intent) {
  const q = normalize(text)
  const low = /不足|低于|不够|缺货|缺口|短缺|告急|要补|需补|LOW|SHORTAGE/.test(q)
  const suggest = !/只查|只看|仅查|仅看|(?:不要|不想|不需|无需|别).{0,8}(?:补货|建议|采购)|ONLY CHECK|CHECK ONLY/.test(q) &&
    (/建议|怎么补|补货|补库|调拨|采购|补多少|该补|申请|审批|提审|进货|备货|下单|REPLENISH|RESTOCK|PURCHAS|TRANSFER|SUGGEST/.test(q) || intent === 'suggest')
  const codes = q.match(/[A-Z0-9]+(?:[-._/][A-Z0-9]+)+|[A-Z]+\d+[A-Z\d]*/g) ?? []
  const compact = s => normalize(s).replace(/[\s-]/g,'')
  const words = q.split(/[^A-Z0-9._/-]+/).filter(Boolean).map(compact)
  const names = rows.filter(r => {
    const sku = normalize(r.sku)
    const name = normalize(r.name)
    if (codes.includes(sku) || (/[\u4e00-\u9fff]/.test(name) && q.includes(name))) return true
    if (words.includes(compact(sku))) return true
    if (/[^A-Z0-9._/-]/.test(sku) && q.includes(sku)) return true
    if (r.sku === 'USB-C' && /数据线|TYPE[ -]?C|USB C\b/.test(q)) return true
    if (r.sku === 'HDMI-2M' && /高清线|HDMI(?![-\w])/.test(q)) return true
    if (r.sku === 'CAT6' && /网线/.test(q)) return true
    return false
  })
  const unknown = codes.filter(c => !rows.some(r => compact(r.sku) === compact(c)) && !(c === 'TYPE-C' && names.some(r => r.sku === 'USB-C')))
  if (unknown.length) return {message:'找不到获准的商品编号 ' + unknown.join('、') + '，请核对 SKU。',items:[]}
  // Only a whole-catalog question may omit a known item. A stray category
  // or an unrecognised product name must not turn into an all-SKU proposal.
  const general = !q.replace(/[\s，。？、！,.?!:：]/g,'')
    .replace(/什么时候|待入库|待收货|未收齐|在途|预计|到货|交期|逾期|超期|补送|拒收|采购单|还有|还没|没到|PENDING|INBOUND|OVERDUE|DELIVERIES/g,'')
    .replace(/可不可以|能不能|帮我|请问|麻烦|现在|目前|当前|今天|我们|一下子|一下|请|我想|知道|了解|看看|看下|查看|查询|检查|列出|有哪些|哪些|什么|所有|可以|能够|全部|整体|全仓|总览|清单|情况|明细|东仓|仓库|商品|产品|物料|货品|需要|应该|建议|生成|提供|给我|安全线|安全|警戒线|库存|低于|不足|不够|短缺|缺货|缺口|告急|补货|采购|调拨|补库|多少|有没有|怎么|如何|提交|审批|申请|智能|方案|优先|汇总|的|了|和|或|有|能|把|查|看|吗|并|再|要|需|下|呢|只|仅/g,'')
    .replace(/WHICH|WHAT|ITEMS?|PRODUCTS?|ARE|IS|ON|LOW|STOCK|INVENTORY|SHOW|LIST|ALL|CHECK|SUGGEST|REPLENISHMENT|RESTOCKING|RESTOCK|NEED|AND|PLEASE/g,'')
    && /待入库|待收货|未收齐|在途|到货|交期|逾期|超期|补送|拒收|INBOUND|OVERDUE|DELIVERIES|库存|缺货|补货|补库|采购|调拨|STOCK|INVENTORY|REPLENISHMENT/.test(q)
  if (!names.length && !general)
    return { message:'没能确定商品，请写明商品编号或名称，或问“哪些商品库存不足”。', items:[] }
  const westTarget = /(?:给|往|向|调至|调入|调到|补到|补给|转到)\s*西仓|西仓.{0,5}(?:补货|补库|采购|进货)|(?:TO|FOR)\s+(?:THE\s+)?WEST/.test(q)
  if (suggest && (westTarget || (/(?:西仓|\bWEST\b)/.test(q) && !/(?:东仓|\bEAST\b)/.test(q))))
    return { message:'当前只支持向东仓补货。可以查询两仓库存，或明确询问“东仓需要补多少”。', items:[] }
  if (suggest && /[\u4e00-\u9fa5]仓/.test(q.replace(/东仓|西仓|仓库/g,'')))
    return { message:'当前只支持东仓补货，西仓作为调拨来源。请核对仓库。', items:[] }
  if (/待入库|待收货|未收齐|在途|到货|交期|逾期|超期|补送|拒收|INBOUND|OVERDUE|DELIVERIES/.test(q)) {
    const overdue = /逾期|超期|OVERDUE/.test(q)
    const rejected = /拒收|补送/.test(q)
    const today = new Date(Date.now()+8*3600000).toISOString().slice(0,10)
    const matches = (names.length ? names : rows).filter(r => r.ordered &&
      (!overdue || (r.expectedDate && r.expectedDate < today)) && (!rejected || r.fulfillment?.rejected > 0))
    return {matches,suggest:false,inbound:overdue?'逾期未收齐':rejected?'有拒收记录且未收齐':'待入库'}
  }
  const matches = names.length ? names : rows.filter(r => !low || r.east < r.minimum)
  // A question about a named SKU always returns its actual plan, even
  // when the user asks if a purchase would be necessary.
  const purchase = q.includes('采购'), transfer = q.includes('调拨')
  const method = !names.length && suggest && purchase !== transfer && /哪些|什么|列出|清单/.test(q)
    ? (purchase ? 'purchase' : 'transfer') : undefined
  return { matches, suggest, method, named:names.length > 0 }
}

function planned(row) {
  const demand = forecast(row)
  // Keep the physical warehouse slot for active or completed purchases.
  // Otherwise derive the route from usable inventory, never the wording.
  const scenario = row.ordered || row.scenario === 'lost-reply' || row.pending
    ? row.scenario : demand.shortage > demand.availableToTransfer ? 'purchase' : 'transfer'
  return {...row,...demand,scenario}
}

function plan(row, writable, suggest) {
  const {sku,name,east,west,minimum,reserve,scenario,runId,quantity,availableToTransfer,gap,shortage,
    planning,inbound,expectedDate,fulfillment,lastRunId} = row
  const base = {sku,name,east,west,minimum,reserve,scenario,quantity,availableToTransfer,gap,shortage,
    planning,inbound,expectedDate,fulfillment,lastRunId,stages:[]}
  if (row.uncertain) return {...base,method:'blocked',reason:'此前申请回执待确认。请由申请人按原请求号核对，暂不重复提交。'}
  if (row.pending || row.ordered) return { ...base,runId,method:row.pending?'pending':'ordered',
    reason:row.pending?'已有申请正在办理，先查看审批进度。':'采购单已生成，等待入库，暂不重复申请。' }
  if (!quantity) return {...base, method:'sufficient',reason:'东仓库存已达到目标，无需补货。'}
  if (!suggest) return {...base,method:'stock',reason:'东仓距目标库存还差 ' + gap + ' 件。'}
  const transfer = availableToTransfer >= shortage
  const totalCents = transfer || row.unitCents == null ? null : quantity * row.unitCents
  if (!transfer && (!Number.isSafeInteger(totalCents) || totalCents < 1))
    return {...base, method:'blocked', reason:'西仓可调数量不足，缺少有效报价，请先核价。'}
  const reason = transfer
    ? '西仓保留 ' + reserve + ' 件后可调 ' + availableToTransfer + ' 件。调拨后东仓 ' + minimum + ' 件，西仓 ' + (west-quantity) + ' 件。'
    : '西仓需保留 ' + reserve + ' 件，只能调出 ' + availableToTransfer + ' 件，无法补齐缺口。建议按每件 ¥' + (row.unitCents/100).toFixed(2) + ' 采购 ' + quantity + ' 件。'
  return {...base, method:transfer?'transfer':'purchase', reason:reason + (writable?'':' 当前数据源只读，无法提交审批。'),
    totalCents, stages:writable ? (transfer?['keeper']:['buyer','finance']) : []}
}

export function createAdvice(db,office,connectors,binding) {
  db.exec(`CREATE TABLE IF NOT EXISTS proposals (
    id TEXT PRIMARY KEY, scope TEXT NOT NULL, owner TEXT NOT NULL, expires INTEGER NOT NULL,
    snapshot TEXT NOT NULL, request TEXT, UNIQUE(scope,request));
    CREATE TABLE IF NOT EXISTS pending_submissions(
      scope TEXT, sku TEXT, proposal TEXT UNIQUE NOT NULL, PRIMARY KEY(scope,sku));
    CREATE INDEX IF NOT EXISTS by_expiry ON proposals(expires);`)
  const lookup = db.prepare('SELECT * FROM proposals WHERE id=? AND scope=? AND owner=?')
  const insert = db.prepare('INSERT INTO proposals VALUES(?,?,?,?,?,NULL)')
  const snapshot = r => JSON.stringify([r.sku,r.scenario,r.revision,r.east,r.west,r.minimum,r.reserve,
    r.unitCents,r.quantity,r.planning,r.inbound ?? 0])
  function source(user) {
    const link = connectors.catalog(user).find(c => c.kind !== 'crm')
    if (!office && !link) fail(403,'请联系管理员开通库存数据源。')
    const writable = !!office || link.kind === 'erp'
    const scope = JSON.stringify([binding,user.team,office?'demo':link.id])
    return {scope,writable}
  }
  const release = db.prepare('DELETE FROM pending_submissions WHERE proposal=?')
  const held = db.prepare('SELECT sku FROM pending_submissions WHERE scope=?')
  function verify(proposal, order) {
    const [sku,scenario,,east,,minimum,,unitCents,ordered] = JSON.parse(proposal.snapshot)
    const quantity = ordered ?? minimum - east
    if (order.requestId !== proposal.request || order.owner !== proposal.owner || order.sku !== sku ||
      order.scenario !== scenario || order.quantity !== quantity ||
      (order.totalCents ?? null) !== (scenario === 'purchase' ? quantity * unitCents : null))
      fail(409,'原单与建议不匹配，请联系管理员核对该请求号。')
    release.run(proposal.id)
    return order
  }
  async function recover(data,user) {
    const order = await (office ?? connectors).handle('order',data,user)
    const proposal = db.prepare('SELECT * FROM proposals WHERE scope=? AND request=?')
      .get(source(user).scope,data.requestId)
    return proposal ? verify(proposal,order) : order
  }
  async function read(user) {
    if (office) return (await office.handle('inventory',{},user)).map(planned)
    const rows = await connectors.stock(user)
    const {writable,scope} = source(user)
    if (!writable) return rows.map(planned)
    const {items} = await connectors.handle('orders',{},user)
    const holds = new Set(held.all(scope).map(r => r.sku))
    // Only link a request if the current user can see the order itself.
    const openBySku = new Map(), purchases = new Map()
    for (const order of items) {
      if (['pending_approval','running'].includes(order.status))
        openBySku.set(order.sku,order)
      if (order.fulfillment && (!purchases.has(order.sku) || order.created > purchases.get(order.sku).created))
        purchases.set(order.sku,order)
    }
    return rows.map(r => {
      const open = openBySku.get(r.sku)
      if (open) return planned({...r,pending:true,runId:open.runId,scenario:open.scenario})
      const po = purchases.get(r.sku)
      if (po?.fulfillment.remaining > 0) {
        const {supplier,status,remaining,received,rejected,canTrack,canReceive,expectedDate} = po.fulfillment
        return planned({...r,ordered:true,scenario:'purchase',runId:po.runId,inbound:remaining,expectedDate,
          fulfillment:{supplier,status,remaining,received,rejected,canTrack,canReceive,expectedDate}})
      }
      return planned(holds.has(r.sku) ? {...r,pending:true,uncertain:true} :
        {...r,lastRunId:r.ordered ? undefined : po?.runId})
    })
  }
  // Opening or refreshing the worklist never issues or expires a proposal.
  async function overview(user) {
    const {writable} = source(user)
    const rows = await read(user)
    return { items:rows.map(row => plan(row,writable,true)), writable, source:office?'demo':'enterprise' }
  }
  async function advise(data,user) {
    const {question,intent,modelUsed,exactSku} = data
    const exact = Object.hasOwn(data,'exactSku')
    if (exact) {
      if (Object.keys(data).length !== 1 || typeof exactSku !== 'string' || !exactSku.trim() || exactSku.length > 80)
        fail(400,'请只提供清单中的商品编号。')
    } else if (typeof question !== 'string' || !question.trim() || [...question].length > 500)
      fail(400,'请输入 1 至 500 字的库存问题。')
    const {scope,writable} = source(user)
    const rows = await read(user)
    const answer = {source:office?'demo':'enterprise'}
    const selected = exact
      ? { matches:rows.filter(row => row.sku === exactSku), suggest:true, named:true }
      : selectRows(rows,question.trim(),intent)
    if (exact && selected.matches.length !== 1) fail(404,'未找到该商品，请刷新库存清单。')
    if (selected.message) return {...answer,...selected}
    db.prepare('DELETE FROM proposals WHERE request IS NULL AND expires<=?').run(now())
    const matches = selected.method
      ? selected.matches.filter(row => plan(row,writable,true).method === selected.method)
      : selected.matches
    const items = matches.slice(0,50).map(row => {
      const p = plan(row,writable,selected.suggest)
      if (writable && ['transfer','purchase'].includes(p.method)) {
        p.proposalId = randomUUID()
        p.expiresAt = now()+600
        insert.run(p.proposalId,scope,user.name,p.expiresAt,snapshot(row))
      }
      return p
    })
    const prefix = modelUsed ? '模型参与理解问题，数量和金额由库存规则计算。' :
      (intent === 'fallback' ? '模型未返回有效分类，已改用本地规则。' : '')
    const actionable = items.some(i => i.proposalId)
    const label = selected.method === 'purchase' ? '采购' : '调拨'
    const summary = !rows.length ? '当前授权范围内暂无库存记录。'
      : selected.inbound ? '有 ' + matches.length + ' 种商品' + selected.inbound + '。'
      : selected.method ? '已检查 ' + rows.length + ' 种商品，' + matches.length + ' 种建议' + label + '。'
      : selected.named ? '已核对 ' + items.length + ' 种商品。'
      : '已检查 ' + rows.length + ' 种商品，' + matches.filter(r => r.east<r.minimum).length + ' 种低于目标库存。'
    const note = matches.length>50 ? '仅展示前 50 种，请按 SKU 查询。' :
      (actionable ? '尚未提交申请。' : '')
    return { ...answer, items, message:prefix + summary + note }
  }
  async function submit(data,user) {
    const {proposalId,requestId} = data
    if (Object.keys(data).some(k => !['proposalId','requestId'].includes(k)) ||
        typeof proposalId !== 'string' || typeof requestId !== 'string' || !/^[\w-]{1,64}$/.test(requestId))
      fail(400,'仅接受建议编号和请求号，商品、金额和数量由系统复核。')
    const {scope,writable} = source(user)
    if (!writable) fail(403,'该库存源只读。')
    const proposal = lookup.get(proposalId,scope,user.name)
    if (!proposal) fail(409,'未找到有效建议，请重新查询。')
    const original = async () => {
      const saved = lookup.get(proposalId,scope,user.name)
      if (saved?.request !== requestId) fail(409,'该建议已处理或已过期，请重新查询。')
      const order = await (office ?? connectors).handle('order',{requestId},user)
        .catch(() => fail(502,'原申请尚未取得回执，请凭原请求号核对。'))
      return verify(saved,order)
    }
    if (proposal.request) return original()
    if (proposal.expires <= now()) fail(409,'建议已过期，请重新查询库存。')
    const [sku,scenario] = JSON.parse(proposal.snapshot)
    const row = (await read(user)).find(r => r.sku === sku)
    if (!row || snapshot(row) !== proposal.snapshot || row.pending || row.ordered)
      fail(409,'库存、报价或原单进度已变化，请重新获取补货建议。')
    const p = plan(row,true,true)
    if (!p.stages.length) fail(409,'该建议已失效，请重新查询。')
    // Reserve the SKU and request in one synchronous transaction before the
    // network call. After a timeout only a matching receipt releases the hold.
    db.exec('BEGIN IMMEDIATE')
    let reserved
    try {
      reserved = db.prepare('UPDATE OR IGNORE proposals SET request=? WHERE id=? AND request IS NULL AND expires>?')
        .run(requestId,proposalId,now()).changes
      if (reserved && !office && !db.prepare('INSERT OR IGNORE INTO pending_submissions VALUES(?,?,?)')
        .run(scope,sku,proposalId).changes) fail(409,'已有同商品申请待核对，请先查看原单。')
      db.exec('COMMIT')
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
    if (!reserved) return original()
    const saved = {...proposal,request:requestId}
    try {
      const order = office
        ? await office.handle('replenish',{sku,scenario,requestId,revision:row.revision},user)
        : await connectors.submit({sku,revision:row.revision,requestId,method:p.method,quantity:p.quantity,totalCents:p.totalCents},user)
      return verify(saved,order)
    } catch (e) {
      if ([400,403,409].includes(e.status)) {
        release.run(proposalId)
        // Do not let a rejected request number shadow a pre-existing order.
        db.prepare('DELETE FROM proposals WHERE id=?').run(proposalId)
      }
      throw e
    }
  }
  return {overview,advise,submit,recover}
}
