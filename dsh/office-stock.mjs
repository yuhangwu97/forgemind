// Local warehouse operations for the SDK office preset. All stock, quote,
// checkpoint and receipt updates use the local office transaction.
import { businessTools, createApp, enterpriseIdentity } from '@yuhangwu97/dsh-app-sdk/app'

import { forecast } from './planning.mjs'

export const products = [
  { sku:'USB-C', name:'USB-C 数据线', scenario:'transfer', east:2, west:20, minimum:10, reserve:10, unitCents:2500, number:'001',
    demand:{sales:[2,1,2,3,2,2,2],leadDays:3,safety:3,pack:1,supplier:'安联线材'} },
  { sku:'HDMI-2M', name:'HDMI 高清线 2 米', scenario:'purchase', east:3, west:9, minimum:8, reserve:8, unitCents:3900, number:'002',
    demand:{sales:[2,3,4,3,2,5,2],leadDays:3,safety:3,pack:3,supplier:'明远电子'} },
  { sku:'CAT6', name:'六类网线', scenario:'transfer', east:18, west:17, minimum:12, reserve:10, unitCents:1500, number:'003',
    demand:{sales:[1,1,0,2,2,1,0],leadDays:5,safety:2,pack:1,supplier:'安联线材'} },
]
export function product(sku, scenario) {
  const item = products.find(row => row.sku === sku)
  if (!item) return
  if (scenario === item.scenario) return item
  // The two alternative USB-C scenarios in the original practice UI are independent.
  if (sku === 'USB-C' && ['purchase','lost-reply'].includes(scenario))
    return { ...item, scenario, west:scenario === 'purchase' ? 11 : 20 }
}

const tenant = 'shop'
const employee = 'employee'
const people = new Set([employee, 'keeper', 'buyer', 'finance'])
const authenticate = user => people.has(user) ? { tenant, user } : null
const identity = enterpriseIdentity({
  directory(who) {
    if (who.tenant !== tenant || !people.has(who.user)) return null
    return { ...who, employeeId:'E-' + who.user, roles:[who.user], active:true,
      warehouses:['EAST','WEST'], costCenters:['SALES'] }
  },
  grants:{ getStock:[employee], getBudget:[employee], transferStock:[employee], requestPurchase:[employee] },
  reviewers:{ transferStock:['keeper'], requestPurchase:['buyer','finance'] },
})

export async function openStock({ storage, name, state, item, approvedTarget }) {
  const { sku, scenario, reserve, unitCents, number } = item
  if (state.revision == null) Object.assign(state, {
    east:item.east, west:item.west, revision:1, writeCalls:0, receiptQueries:0,
  })
  const { minimum, planning, quantity:requested } = forecast({...item,east:state.east,west:state.west})
  const target = approvedTarget ?? state.east + requested
  const authorize = who => who.tenant === tenant && who.user === employee
  const getStock = {
    authorize:(who, input) => authorize(who) && input.sku === sku && ['EAST','WEST'].includes(input.warehouseId),
    read:({ warehouseId }) => ({ warehouseId, sku, revision:state.revision,
      available:warehouseId === 'EAST' ? state.east : state.west }),
  }
  const getBudget = {
    authorize:(who,input) => authorize(who) && input.costCenter === 'SALES',
    read:() => ({ costCenter:'SALES', availableCents:100000, revision:1 }),
  }
  function write(purchase) {
    return {
      authorize:(who, input) => authorize(who) && input.sku === sku,
      reviewer:(who, input, review) => authorize(review.owner) && who.tenant === tenant &&
        (purchase ? ['buyer','finance'].includes(who.user) : who.user === 'keeper'),
      async execute(input, { principal, checkAccess, idempotencyKey }) {
        await checkAccess()
        if (state.receipt?.key === idempotencyKey) return state.receipt.output
        const prior = state.pastReceipts?.find(r => r.key === idempotencyKey)
        if (prior) return prior.output
        const quantity = target - state.east
        const transfer = state.west - quantity >= reserve
        if (!authorize(principal) || input.sku !== sku || quantity <= 0 || input.quantity !== quantity ||
          purchase === transfer || (state.receipt && !state.purchaseReceived)) throw Error('Demand changed')
        if (purchase) {
          if (input.quoteId !== 'Q' + number || input.costCenter !== 'SALES' ||
            input.maxTotalCents !== unitCents * quantity || input.maxTotalCents > 100000) throw Error('Quote changed')
        } else {
          if (input.warehouseId !== 'WEST' || input.targetWarehouseId !== 'EAST' ||
            input.revision !== state.revision) throw Error('Stock changed')
          state.east += quantity
          state.west -= quantity
        }
        state.writeCalls++
        state.revision++
        if (state.receipt) (state.pastReceipts ??= []).push(state.receipt)
        state.purchaseReceived = false
        const suffix = state.writeCalls > 1 ? '-' + state.writeCalls : ''
        const output = { reference:(purchase ? 'PO-' : 'TRANSFER-') + number + suffix }
        state.receipt = { key:idempotencyKey, output }
        if (scenario === 'lost-reply') throw Error('Receipt unavailable')
        return output
      },
      async readReceipt({checkAccess,idempotencyKey}) {
        await checkAccess()
        state.receiptQueries++
        const receipt = state.receipt?.key === idempotencyKey ? state.receipt
          : state.pastReceipts?.find(r => r.key === idempotencyKey)
        return receipt ? { status:'completed', output:receipt.output } : null
      },
    }
  }
  const [lookup] = businessTools({tenant,operations:{getStock}}, identity)
  const app = await createApp({
    preset:'office', name, tenant, authenticate, identity, storage,
    business:{ getStock, getBudget, transferStock:write(false), requestPurchase:write(true) },
    replenishment:{
      warehouseId:'EAST', sources:['WEST'], minimum:Math.max(1,target), reserves:{WEST:reserve}, costCenter:'SALES',
      quote:async demand => ({ ...demand, quoteId:'Q' + number, totalCents:demand.quantity * unitCents }),
    },
    inbox:{ receiptAttempts:1, routes:{transferStock:['keeper'],requestPurchase:['buyer','finance']} },
    model:{ script:() => '请先确认补货建议。' },
  })
  const available = async warehouseId => JSON.parse(await lookup.invoke({sku,warehouseId}, {
    principal:authenticate(employee), signal:new AbortController().signal,
  })).available
  return {
    app, close:() => app.close(), report:() => ({writeCalls:state.writeCalls,receiptQueries:state.receiptQueries}),
    async stock() {
      const [east,west] = await Promise.all([available('EAST'),available('WEST')])
      return { scenario, sku, east, west, minimum, floor:item.minimum }
    },
    async submit(requestId) {
      const [east,west] = await Promise.all([available('EAST'),available('WEST')])
      const quantity = Math.max(0,target - east)
      const pending = await app.replenish(employee,{requestId,sku})
      return { item:pending,sku,quantity,basis:{east,west,minimum,reserve,unitCents,planning,supplier:planning.supplier,leadDays:planning.leadDays},totalCents:pending.tool === 'requestPurchase' ? quantity * unitCents : undefined }
    },
  }
}
