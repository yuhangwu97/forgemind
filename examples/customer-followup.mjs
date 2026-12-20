// Standalone loopback ledger. This example never contacts a customer.
import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { timingSafeEqual } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { readFileSync } from 'node:fs'

const [file, keyFile] = process.argv.slice(2)
if (!file || !isAbsolute(file) || !keyFile || !isAbsolute(keyFile))
  throw Error('Usage: node customer-followup.mjs /absolute/followups.db /absolute/key')
process.umask(0o077)
const key = readFileSync(keyFile, 'utf8').trim()
if (!/^[!-~]{32,256}$/.test(key)) throw Error('Expected a private 32–256 character key')
const auth = Buffer.from('Bearer ' + key)
const db = new DatabaseSync(file, { allowExtension: false, timeout: 1000 })
db.exec(`PRAGMA trusted_schema=OFF;
  CREATE TABLE IF NOT EXISTS followups (
    id TEXT PRIMARY KEY NOT NULL DEFAULT ('F-' || lower(hex(randomblob(6)))),
    delivery_id TEXT UNIQUE NOT NULL, description TEXT NOT NULL,
    request_key TEXT UNIQUE NOT NULL, created INTEGER NOT NULL DEFAULT (unixepoch()))`)
const save = db.prepare('INSERT INTO followups(delivery_id,description,request_key) VALUES (?,?,?) ON CONFLICT DO NOTHING')
const find = db.prepare('SELECT id,delivery_id,description FROM followups WHERE request_key=?')
const server = createServer({ requestTimeout: 10000 }, async (req, res) => {
  const send = (code, data) => res.writeHead(code, {
    'Content-Type': 'application/json', 'Cache-Control': 'no-store',
  }).end(JSON.stringify(data))
  const provided = Buffer.from(req.headers.authorization || '')
  if (req.headers.origin || provided.length !== auth.length || !timingSafeEqual(provided, auth))
    return send(403, {error:'Access denied'})
  if (req.url !== '/followups' || req.method !== 'POST') return send(404, {error:'Unknown action'})
  const request = req.headers['idempotency-key']
  if (!request || !/^[!-~]{1,128}$/.test(request)) return send(400, {error:'Idempotency-Key required'})
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') return send(415, {error:'JSON required'})
  let data
  try {
    const chunks = []
    let length = 0
    for await (const chunk of req) {
      length += chunk.length
      if (length > 8192) return send(413, {error:'Body too large'})
      chunks.push(chunk)
    }
    data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch { return send(400, {error:'Invalid JSON'}) }
  const {delivery_id,description} = data || {}
  if (typeof delivery_id !== 'string' || !/^[A-Za-z0-9_.-]{1,64}$/.test(delivery_id)
      || typeof description !== 'string' || !description.trim() || [...description].length>500)
    return send(422, {error:'Check delivery ID and description'})
  try {
    save.run(delivery_id,description,request)
    const row = find.get(request)
    if (!row || row.delivery_id !== delivery_id || row.description !== description)
      return send(409, {error:'Check existing follow-up before submitting'})
    return send(201, {id:row.id, delivery_id})
  } catch { return send(503, {error:'Ledger unavailable'}) }
})
server.listen(18886, '127.0.0.1')
