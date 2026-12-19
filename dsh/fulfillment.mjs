// An SDK purchase approval creates a PO. Only posting an accepted delivery
// changes available stock. The bridge and the ERP adapter share input rules.
export class OfficeError extends Error {}

export function fail(status, message) {
  throw Object.assign(new OfficeError(message), { status, exposable:true })
}

export const deliveryKey = value => value.normalize('NFKC').trim().toUpperCase()

export function calendarDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0,10) === value
}

export function normalizeOperation(action, data) {
  const fields = ['runId','requestId','version','note']
  if (action === 'receive') fields.push('deliveryNo','accepted','rejected')
  else if (action === 'track') fields.push('expectedDate')
  else fail(400,'无效的采购单操作。')
  if (!data || typeof data !== 'object' || Object.keys(data).some(k => !fields.includes(k)))
    fail(400,'请只提交该操作所需的字段。')

  const { runId, requestId, version, note = '' } = data
  if (typeof runId !== 'string' || !runId.trim() || typeof requestId !== 'string' ||
      !/^[\w-]{1,64}$/.test(requestId) || !Number.isSafeInteger(version) || version < 1)
    fail(400,'请核对原单编号、请求号和采购单版本。')
  if (typeof note !== 'string' || note.trim().length > 500 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(note))
    fail(400,'请填写有效备注，最多 500 字。')
  const payload = {runId,requestId,version,note:note.trim()}
  if (action === 'track') {
    if (!calendarDate(data.expectedDate)) fail(400,'请填写有效预计到货日期。')
    return {...payload,expectedDate:data.expectedDate}
  }
  const {deliveryNo, accepted, rejected} = data
  if (typeof deliveryNo !== 'string' || !deliveryKey(deliveryNo) || deliveryNo.trim().length > 80 ||
      /[\x00-\x1f\x7f]/.test(deliveryNo))
    fail(400,'请填写有效送货单号，最多 80 字。')
  if (![accepted,rejected].every(n => Number.isSafeInteger(n) && n >= 0) ||
      !Number.isSafeInteger(accepted + rejected) || accepted + rejected === 0)
    fail(400,'合格数和拒收数须为非负整数，本次到货至少 1 件。')
  if (rejected && !payload.note) fail(400,'请填写拒收原因，方便采购员跟进补送。')
  return {...payload,deliveryNo:deliveryNo.trim(),accepted,rejected}
}

// Derive the first promised date from the approved quote and the final
// decision, never from the date the page was opened. Old POs may lack a quote.
export function ensureFulfillment(record) {
  const { item, scenario, quantity, basis } = record
  if (scenario !== 'purchase' || item.status !== 'completed' || !item.reference || record.fulfillment) return
  const approved = item.history.findLast(e => e.action === 'approve')?.at
  const lead = basis?.leadDays
  const due = new Date(approved + (lead * 24 + 8) * 3600000)
  const expectedDate = Number.isSafeInteger(lead) && lead >= 0 && Number.isFinite(due.getTime())
    ? due.toISOString().slice(0,10) : ''
  record.fulfillment = {
    supplier:basis?.supplier || '待核实', expectedDate, version:1, status:'ordered',
    received:0, remaining:quantity, rejected:0, receipts:[], updates:[],
  }
}

// This index belongs to the same SQLite transaction as applications and
// warehouses. A replay checks the entire normalized operation before returning
// the current PO, including its original, immutable receipt.
export function purchaseOperations(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS purchase_operations(
    scope TEXT NOT NULL, request TEXT NOT NULL, run TEXT NOT NULL,
    delivery TEXT, operation TEXT NOT NULL,
    PRIMARY KEY(scope,request), UNIQUE(scope,run,delivery));`)
  const lookup = db.prepare('SELECT operation FROM purchase_operations WHERE scope=? AND request=?')
  const application = db.prepare('SELECT 1 FROM applications WHERE scope=? AND request=?')
  const insert = db.prepare('INSERT OR IGNORE INTO purchase_operations VALUES (?,?,?,?,?)')
  return (scope, action, data, user, record, state) => {
    const po = record.fulfillment
    if (!po) fail(409,'仅已审批且已下单的采购单可以跟进或入库。')
    const receiving = action === 'receive'
    if (!user.assigned(receiving ? 'keeper' : 'buyer'))
      fail(403,receiving ? '请由已授权的仓管员验收入库。' : '请由已授权的采购员跟进交期。')

    const payload = normalizeOperation(action,data)
    const {runId, requestId, version, note, deliveryNo, accepted, rejected, expectedDate} = payload
    const operation = JSON.stringify([action,user.name,payload])
    const previous = lookup.get(scope,requestId)
    if (previous) {
      if (previous.operation !== operation) fail(409,'请求号已用于其他操作，请核对原单记录。')
      return false
    }
    if (application.get(scope,requestId)) fail(409,'该请求号已用于申请，请使用独立的操作请求号。')
    if (po.remaining === 0) fail(409,'采购单已全部入库，请勿重复办理。')
    if (po.version !== version) fail(409,'采购单已更新，请刷新后核对剩余数量和交期。')
    if (state.receipt?.output?.reference !== record.item.reference)
      fail(409,'当前仓库与采购单回执不一致，请先核对。')
    if (receiving && accepted + rejected > po.remaining)
      fail(409,'本次合格和拒收合计不能超过待收数量 ' + po.remaining + ' 件。')
    if (!receiving && po.expectedDate === expectedDate && !note)
      fail(400,'预计到货日期未变化，请填写跟进情况。')
    if (!insert.run(scope,requestId,runId,receiving ? deliveryKey(deliveryNo) : null,operation).changes)
      fail(409,'这张送货单已登记，请核对原收货记录。')

    const event = {requestId,note,user:user.name,at:Date.now()}
    po.version++
    if (!receiving) {
      po.updates.push({...event,expectedDate})
      po.expectedDate = expectedDate
      return true
    }

    const before = state.east
    if (!Number.isSafeInteger(before + accepted)) fail(409,'入库后库存超出范围，请核对数量。')
    state.east += accepted
    state.revision++
    po.received += accepted
    po.rejected += rejected
    // Rejected goods remain outstanding for a replacement delivery.
    po.remaining = record.quantity - po.received
    po.status = !po.remaining ? 'received' : po.received ? 'partial' : 'ordered'
    state.purchaseReceived = po.remaining === 0
    const reference = 'GR-' + record.item.reference + '-' + String(po.receipts.length + 1).padStart(3,'0')
    po.receipts.push({...event,reference,deliveryNo,accepted,rejected,before,after:state.east})
    return true
  }
}
