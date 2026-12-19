// A stock floor is the fallback when the source has no demand history.
// Round once, on total demand over the lead time, then apply purchase packs.
function valid(n) {
  if (!Number.isSafeInteger(n) || n < 0)
    throw Object.assign(new Error('库存或预测数量超出有效范围，请核对商品数据。'),{status:502,exposable:true})
  return n
}

export function forecast(row) {
  const {east,west,reserve,demand} = row
  const floor = row.floor ?? row.minimum
  const inbound = row.inbound ?? 0
  let minimum = floor
  let planning
  if (demand) {
    const {sales,leadDays,safety,pack,supplier} = demand
    const sold = sales.reduce((sum,q) => valid(sum+q),0)
    const projected = valid(Math.ceil(valid(sold * leadDays) / sales.length))
    minimum = Math.max(floor,valid(projected+safety))
    planning = {days:sales.length,sold,leadDays,projected,safety,floor,pack,supplier}
  }
  const gap = Math.max(0,minimum-east)
  const shortage = Math.max(0,gap-inbound)
  const availableToTransfer = Math.max(0,west-reserve)
  const purchase = shortage > availableToTransfer
  const batch = purchase ? planning?.pack ?? 1 : 1
  const quantity = valid(Math.ceil(shortage / batch) * batch)
  valid(east+quantity)
  return {minimum,gap,shortage,quantity,availableToTransfer,planning}
}
