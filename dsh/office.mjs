// Local simulation only. The pinned SDK ships this loopback ERP with a defineConnector
// adapter (including the receipt endpoints). Its sample identities never leave this module.
import { randomUUID } from 'node:crypto'
import { businessTools, createApp, memoryCheckpointStore } from '@yuhangwu97/dsh-app-sdk/app'
import { openRefund, saleId } from './office-refund.mjs'

const { startDemo } = await import(new URL(
  '../../examples/templates/replenishment-demo.mjs', import.meta.resolve('@yuhangwu97/dsh-app-sdk/app'),
))
const scenarios = ['transfer', 'purchase', 'lost-reply']
const employee = 'employee'

class OfficeError extends Error {}

function fail(status, message) {
  throw Object.assign(new OfficeError(message), { status, exposable: true })
}

async function openScenario(scenario) {
  const demo = await startDemo(scenario)
  const { tenant, authenticate, identity, connector, policy } = demo
  try {
    const [stock] = businessTools({ tenant, operations: { getStock: connector.getStock } }, identity)
    const available = async warehouseId => {
      const raw = await stock.invoke({ ...demo.stock, warehouseId }, {
        principal: authenticate(employee), signal: new AbortController().signal,
      })
      return JSON.parse(raw).available
    }
    // The SDK derives runId from app name, employee and requestId. Randomize the
    // namespace so stale approvals cannot address a new in-memory ERP after restart.
    let quoted
    const app = await createApp({
      preset: 'office', name: 'forgemind-' + randomUUID(), tenant, authenticate, identity,
      storage: memoryCheckpointStore(), business: connector,
      replenishment: {
        ...policy,
        async quote(request, context) {
          quoted = await policy.quote(request, context)
          return quoted
        },
      },
      inbox: {
        receiptAttempts: 1,
        routes: {
          transferStock: ['keeper'],
          requestPurchase: [
            { upToCents: 10000, reviewers: ['buyer'] },
            { reviewers: ['buyer', 'finance'] },
          ],
        },
      },
      // Only the deterministic business APIs below are exposed, never model-generated writes.
      model: { script: () => '请从库存页发起补货申请。' },
    })
    const { minimum, warehouseId } = policy
    return {
      app, report: demo.report, close: () => Promise.all([app.close(), demo.close()]),
      async stock() {
        const [east, west] = await Promise.all([available('EAST'), available('WEST')])
        return { scenario, ...demo.stock, east, west, minimum }
      },
      async submit(requestId) {
        const quantity = minimum - await available(warehouseId)
        const item = await app.replenish(employee, { requestId, ...demo.stock })
        return { item, ...demo.stock, quantity, totalCents: item.tool === 'requestPurchase' ? quoted.totalCents : undefined }
      },
    }
  } catch (error) {
    await demo.close()
    throw error
  }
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
    writeCalls: record.writeCalls, receiptQueries: record.receiptQueries,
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

// One set of simulated warehouses per scope. Calls in a scope are serialized so
// checking the live stage, binding a reviewer and submitting ONE SDK action are atomic.
function createScope() {
  const offices = new Map()
  const orders = new Map()
  const requests = new Map()
  let idle = Promise.resolve()

  async function dispatch(action, data, user) {
    if (action === 'orders') {
      const items = Array.from(orders.values()).filter(record => visible(record, user)).reverse()
      return { items: await Promise.all(items.map(record => readOrder(record, user))) }
    }
    if (action === 'order' || action === 'decision') {
      const record = orders.get(data.runId)
      if (!record || !visible(record, user)) fail(404, '未找到该申请，请刷新列表。')
      return action === 'order' ? readOrder(record, user) : decide(record, data, user)
    }
    const sales = action === 'sale' || action === 'refund'
    if (!sales && action !== 'stock' && action !== 'replenish') fail(400, '未知业务操作。')
    const { requestId } = data
    const scenario = sales ? 'refund' : data.scenario
    if (sales) {
      if (data.orderId !== saleId) fail(400, '仅支持演示订单 ' + saleId + '。')
    } else {
      if (!scenarios.includes(scenario)) fail(400, '请选择调拨、采购或回执丢失场景。')
      if (data.sku !== 'USB-C') fail(400, '模拟仓库仅支持 SKU USB-C。')
    }
    if (action === 'replenish' || action === 'refund') {
      if (!['admin', 'editor'].includes(user.role)) fail(403, '只有管理员或编辑可以发起申请。')
      if (typeof requestId !== 'string' || !/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/.test(requestId))
        fail(400, '请提供有效的申请请求号。')
      const previous = requests.get(requestId)
      if (previous) {
        if (previous.owner !== user.name || previous.scenario !== scenario)
          fail(409, '该请求号已用于其他申请。')
        return previous.item ? readOrder(previous, user) : previous
      }
    }
    if (!offices.has(scenario)) offices.set(scenario, sales ? await openRefund() : await openScenario(scenario))
    const office = offices.get(scenario)
    if (action === 'stock') return office.stock()
    if (action === 'sale') return office.sale()

    if (office.latest) {
      const { status } = await readOrder(office.latest, user)
      if (status === 'pending_approval' || status === 'running')
        fail(409, '该场景已有申请，请先处理原单。')
      if (status === 'completed' && sales)
        fail(409, '该订单的退货退款申请已受理，请勿重复提交。')
      if (status === 'completed' && scenario === 'purchase')
        fail(409, '采购单已提交，等待到货入库，请勿重复采购。')
    }
    const before = office.report()
    const { item, ...details } = await office.submit(requestId)
    if (!item.runId) {
      const notice = {
        scenario, sku: details.sku, requestId, runId: '', owner: user.name, created: Math.floor(Date.now() / 1000),
        status: item.status, canReview: false, canWithdraw: false, canReconcile: false,
        message: item.status === 'sufficient' ? '库存充足，无需补货。' : '预算不足，未提交采购申请。',
      }
      requests.set(requestId, notice)
      return notice
    }
    const record = {
      office, item, scenario, ...details, requestId, owner: user.name, actors: new Map(),
      before, writeCalls: 0, receiptQueries: 0,
    }
    orders.set(item.runId, record)
    requests.set(requestId, record)
    office.latest = record
    return order(record, user)
  }

  return {
    handle(action, data, user) {
      const result = idle.then(() => dispatch(action, data, user))
      idle = result.catch(() => {})
      return result
    },
    async close() {
      await idle
      await Promise.all(Array.from(offices.values(), office => office.close()))
    },
  }
}

export function createOfficeService() {
  const local = createScope()
  const team = createScope()
  return {
    async handle(action, data, user) {
      if (typeof user?.team !== 'boolean' || typeof user.name !== 'string' || !user.name.trim() ||
          !['admin', 'editor', 'reviewer', 'runner'].includes(user.role) ||
          (!user.team && (user.name !== 'local' || user.role !== 'admin')) ||
          (user.role === 'runner' && action !== 'stock')) fail(403, '当前账号无权执行此操作。')
      if (!data || typeof data !== 'object' || Array.isArray(data) ||
          (data.comment != null && typeof data.comment !== 'string')) fail(400, '请求格式无效。')
      try {
        return await (user.team ? team : local).handle(action, data, user)
      } catch (error) {
        if (error instanceof OfficeError) throw error
        if (error.code === 'REVISION_CONFLICT') fail(409, '业务数据或审批进度已变化，请刷新原单。')
        if (error.code === 'DENIED') fail(403, '当前账号无权操作此单。')
        fail(502, '模拟业务服务暂时不可用，请刷新原单再试。')
      }
    },
    close: () => Promise.all([local.close(), team.close()]),
  }
}
