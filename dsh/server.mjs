import { createServer } from 'node:http'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { timingSafeEqual } from 'node:crypto'
import { createCatalog, fail } from './catalog.mjs'
import { createOfficeService } from './office.mjs'

const env = process.env
const port = Number(env.FORGEMIND_DSH_PORT)
const home = env.FORGEMIND_HOME
if (!home || !Number.isInteger(port) || port < 1 || port > 65535 || !/^[a-f0-9]{64}$/.test(env.FORGEMIND_DSH_TOKEN ?? ''))
  throw new Error('请使用 scripts/start-dsh.sh 启动 DSH。')
process.umask(0o077)
mkdirSync(home, { recursive:true, mode:0o700 })
const token = Buffer.from('Bearer ' + env.FORGEMIND_DSH_TOKEN)
const demo = env.FORGEMIND_DSH_DEMO === '1'
let office
let catalog
try {
  const config = env.FORGEMIND_DSH_CONFIG ? JSON.parse(readFileSync(env.FORGEMIND_DSH_CONFIG, 'utf8')) : {}
  office = demo ? createOfficeService(join(home,'office.sqlite3'),config.tenant ?? 'demo',config.duties) : null
  catalog = createCatalog(config, demo, office, join(home,'dsh.sqlite3'))
} catch {
  console.error('无法打开 DSH 目录。请检查工作目录、配置文件、租户、授权和密钥环境变量。')
  process.exit(1)
}

function send(res, status, body) {
  const raw = JSON.stringify(body)
  if (Buffer.byteLength(raw) > 1024 * 1024) return send(res, 502, {error:'DSH 返回结果过长。'})
  res.writeHead(status, { 'Content-Type':'application/json', 'Cache-Control':'no-store' }).end(raw)
}
const server = createServer({ requestTimeout:10000 }, async (req, res) => {
  const bearer = Buffer.from(req.headers.authorization ?? '')
  if (req.method !== 'POST' || req.headers.origin || token.length !== bearer.length || !timingSafeEqual(token, bearer))
    return send(res,403,{error:'未获授权。'})
  try {
    const action = /^\/v1\/([a-z-]+)$/.exec(req.url)?.[1]
    if (!action) fail(404, '找不到操作。')
    const chunks = []
    let length = 0
    for await (const chunk of req) {
      length += chunk.length
      if (length > 256 * 1024) fail(413,'请求过长。')
      chunks.push(chunk)
    }
    const body = JSON.parse(Buffer.concat(chunks).toString())
    send(res, 200, await catalog.handle(action, body))
  } catch (e) {
    if (e.exposable) return send(res,e.status,{error:e.message})
    send(res,502,{error:'未取得 DSH 有效回执，请检查连接或按原请求号核对。'})
  }
})
server.listen(port,'127.0.0.1',() => {
  if (env.FORGEMIND_DSH_READY) writeFileSync(env.FORGEMIND_DSH_READY, 'ready', { flag:'wx' })
  console.error('DSH SDK · ' + (demo ? '模拟 ERP 已连接' : '仅已配置的企业服务'))
})
function shutdown() {
  server.close(async () => {
    await office?.close()
    catalog.close()
  })
}
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
