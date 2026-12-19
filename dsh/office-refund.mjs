// A single synthetic sales order. DSH requestReturn records an approved request.
// There is no payment connector, refund transaction or automatic approval.
import { businessTools, createApp, enterpriseIdentity } from '@yuhangwu97/dsh-app-sdk/app'

export const saleId = 'SO-8'
const line = { orderId: saleId, sku: 'BAT-6', quantity: 1 }
const totalCents = 45000
const tenant = 'shop'
const employee = 'employee'
const authenticate = user => [employee, 'finance'].includes(user) ? { tenant, user } : null
const identity = enterpriseIdentity({
  directory(who) {
    if (who.tenant !== tenant || !authenticate(who.user)) return null
    return {
      ...who, employeeId: 'E-' + who.user, roles: [who.user], active: true,
      warehouses: [], costCenters: [],
    }
  },
  grants: { getSalesOrder: [employee], requestReturn: [employee] },
  reviewers: { requestReturn: ['finance'] },
})

export async function openRefund({ name, storage, state }) {
  if (!state.row) Object.assign(state, { row:{ orderId:saleId, status:'已签收', totalCents, revision:1 }, writeCalls:0, receiptQueries:0 })
  const { row } = state
  const proposal = { ...line, revision:1 }
  const eligible = (who, input) => who.tenant === tenant && who.user === employee &&
    Object.entries(proposal).every(([key, value]) => input[key] === value)
  const getSalesOrder = {
    authorize: (who, input) => who.tenant === tenant && who.user === employee && input.orderId === saleId,
    read: () => ({ ...row }),
  }
  const requestReturn = {
    authorize: eligible,
    reviewer: (who, input, review) => who.tenant === tenant && who.user === 'finance' && eligible(review.owner, input),
    async execute(input, { principal, checkAccess, idempotencyKey }) {
      await checkAccess()
      state.writeCalls++
      if (state.receipt?.key === idempotencyKey) return state.receipt.output
      if (state.receipt || !eligible(principal, input) || row.revision !== input.revision ||
          row.status !== '已签收' || row.totalCents !== totalCents) throw new Error('Order changed')
      row.status = '退货退款申请已受理'
      row.revision++
      state.receipt = { key: idempotencyKey, output: { reference: 'RETURN-8' } }
      return state.receipt.output
    },
    async readReceipt({ checkAccess, idempotencyKey }) {
      await checkAccess()
      state.receiptQueries++
      return state.receipt?.key === idempotencyKey ? { status: 'completed', output: state.receipt.output } : null
    },
  }
  const [lookup] = businessTools({ tenant, operations: { getSalesOrder } }, identity)
  const app = await createApp({
    preset: 'office', name, tenant, authenticate, identity,
    storage, business: { getSalesOrder, requestReturn },
    inbox: { routes: { requestReturn: ['finance'] } },
    // The server supplies all line items and the original revision.
    model: { script: () => ({ tool: 'requestReturn', args: proposal }) },
  })
  const sale = async () => {
    const raw = await lookup.invoke({ orderId: saleId }, {
      principal: authenticate(employee), signal: new AbortController().signal,
    })
    return { ...line, ...JSON.parse(raw) }
  }
  return {
    app, sale, close: () => app.close(), report: () => ({ writeCalls:state.writeCalls, receiptQueries:state.receiptQueries }),
    async submit() {
      const current = await sale()
      if (current.revision !== proposal.revision || current.status !== '已签收' || current.totalCents !== totalCents)
        throw new Error('Order changed')
      const pending = await app.run(employee, '申请整单退货退款')
      if (pending.status !== 'pending_approval') throw new Error('Approval not created')
      const item = await app.inbox.get(employee, pending.runId)
      return { item, ...line, totalCents }
    },
  }
}
