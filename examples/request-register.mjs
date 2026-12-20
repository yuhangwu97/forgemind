// Minimal read-only connector for a local customer request register.
// Run it outside Studio with a dedicated SQLite export and a separate key.
import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { timingSafeEqual } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { readFileSync } from 'node:fs'

const [file, keyFile] = process.argv.slice(2)
if (!file || !isAbsolute(file) || !keyFile || !isAbsolute(keyFile))
  throw Error('Usage: node request-register.mjs /absolute/register.sqlite3 /absolute/key')
const key = readFileSync(keyFile, 'utf8').trim()
if (!/^[!-~]{32,256}$/.test(key)) throw Error('Expected a private 32–256 character key')
const auth = Buffer.from('Bearer ' + key)
const server = createServer({ requestTimeout: 10000 }, (req, res) => {
  const send = (code, data) => res.writeHead(code, {
    'Content-Type': 'application/json', 'Cache-Control': 'no-store',
  }).end(JSON.stringify(data))
  const provided = Buffer.from(req.headers.authorization || '')
  if (req.headers.origin || provided.length !== auth.length || !timingSafeEqual(provided, auth))
    return send(403, { error: 'Access denied' })
  const id = /^\/requests\/([a-zA-Z0-9_-]{1,48})$/.exec(req.url)?.[1]
  if (req.method !== 'GET' || !id) return send(404, { error: 'Unknown request' })
  let db
  try {
    db = new DatabaseSync(file, { readOnly: true, allowExtension: false, timeout: 500 })
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF')
    const row = db.prepare('SELECT project_id,title FROM requests WHERE request_id=?').get(id)
    if (!row) return send(404, { error: 'Unknown request' })
    if (![row.project_id, row.title].every(v => typeof v === 'string' && v.trim() && v.length <= 100))
      return send(422, { error: 'Check project and title' })
    return send(200, row)
  } catch {
    return send(503, { error: 'Register unavailable' })
  } finally {
    db?.close()
  }
})
const port = Number(process.env.REGISTER_PORT || 18873)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid register port')
server.listen(port, '127.0.0.1')
