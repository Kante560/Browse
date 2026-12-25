// Runs the real server locally (wrangler dev) with a throwaway database.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'

const PORT = 8799
const BASE = `http://localhost:${PORT}`
const PASSWORD = 'test-password-123'
const dir = mkdtempSync(join(tmpdir(), 'zync-admin-'))
let server
let output = ''
let cookie = ''

const api = (path, { method = 'POST', body, headers } = {}) =>
  fetch(BASE + path, { method, headers: { origin: BASE, cookie, ...headers }, body: body && JSON.stringify(body) })

/** A socket that records messages; next(type) waits for one. */
async function open(path, headers) {
  const ws = new WebSocket(BASE.replace('http', 'ws') + path, { headers })
  const seen = []
  const waiting = []
  ws.onmessage = (e) => {
    seen.push(JSON.parse(e.data))
    waiting.forEach((check) => check())
  }
  const closed = new Promise((r) => (ws.onclose = (e) => r(e.code)))
  await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = () => j(new Error('socket refused')))))
  const next = (type, match = () => true) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no "${type}"; got ${JSON.stringify(seen)}`)), 10_000)
      const check = () => {
        const i = seen.findIndex((m) => m.type === type && match(m))
        if (i < 0) return
        clearTimeout(timer)
        waiting.splice(waiting.indexOf(check), 1)
        resolve(seen.splice(i, 1)[0])
      }
      waiting.push(check)
      check()
    })
  return { ws, next, closed, send: (m) => ws.send(JSON.stringify(m)) }
}

const hello = (key, deviceId = 'dev-1') => ({ type: 'hello', key, deviceId, os: 'linux', version: '0.2.0', tiles: 4, sync: true })
const live = () => open('/v1/connect')
const dashboard = () => open('/api/live', { origin: BASE, cookie })
const newKey = async (name) => (await (await api('/api/people', { body: { name } })).json()).key

before(async () => {
  const env = join(dir, 'env')
  writeFileSync(env, `ADMIN_PASSWORD=${PASSWORD}\nSTALE_AFTER_SEC=4\n`)
  server = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev', '--port', String(PORT), '--persist-to', dir, '--env-file', env, '--show-interactive-dev-session=false'],
    { env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } })
  for (const s of [server.stdout, server.stderr]) s.on('data', (d) => (output += d))
  for (let i = 0; ; i++) {
    if (await fetch(BASE + '/api/me').then((r) => r.status === 401, () => false)) break
    if (i > 100) throw new Error(`server did not start:\n${output}`)
    await new Promise((r) => setTimeout(r, 300))
  }
  const res = await api('/api/login', { body: { password: PASSWORD } })
  assert.equal(res.status, 200, await res.clone().text())
  assert.match(res.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/)
  cookie = res.headers.get('set-cookie').split(';')[0]
})

after(async () => {
  const gone = new Promise((r) => server.once('exit', r))
  server.kill()
  await gone
  rmSync(dir, { recursive: true, force: true })
})

test('admin API needs a sign-in, the right password and the right origin', async () => {
  assert.equal((await api('/api/people', { body: { name: 'x' }, headers: { cookie: '' } })).status, 401)
  assert.equal((await api('/api/login', { body: { password: 'nope' } })).status, 401)
  assert.equal((await api('/api/people', { body: { name: 'x' }, headers: { origin: 'https://evil.test' } })).status, 403)
  await assert.rejects(open('/api/live', { origin: 'https://evil.test', cookie }))
  await assert.rejects(open('/api/live', { origin: BASE }))
})

test('sign-in, reports, message and disconnect reach the right side', async () => {
  const admin = await dashboard()
  await admin.next('state')
  const key = await newKey('Ada')
  const app = await live()
  app.send(hello(key))
  const { sessionId } = await app.next('welcome')
  await admin.next('session', (m) => m.session.id === sessionId)

  app.send({ type: 'report', rtt: 42, tiles: 5, sync: false, ok: 3, failed: 1 })
  await app.next('ack')
  const { session } = await admin.next('session', (m) => m.session.rtt === 42)
  assert.deepEqual([session.name, session.tiles, session.sync, session.ok, session.failed], ['Ada', 5, false, 3, 1])

  await api(`/api/sessions/${sessionId}/message`, { body: { text: 'hi' } })
  assert.equal((await app.next('message')).text, 'hi')

  await api(`/api/sessions/${sessionId}/disconnect`)
  await app.next('disconnected')
  assert.equal(await app.closed, 4001)
  await admin.next('gone', (m) => m.id === sessionId)

  // Disconnected is not blocked: the key still works.
  const again = await live()
  again.send(hello(key))
  await again.next('welcome')
  again.ws.close(1000)
  await admin.next('activity', (m) => m.entry.kind === 'sign_out' && m.entry.name === 'Ada')
  admin.ws.close()
})

test('block closes every device and refuses the key until unblocked; revoke is final', async () => {
  const key = await newKey('Bola')
  const admin = await dashboard()
  const { id } = (await admin.next('state')).people.find((p) => p.name === 'Bola')
  const apps = [await live(), await live()]
  apps.forEach((a, i) => a.send(hello(key, `dev-${i}`)))
  for (const a of apps) await a.next('welcome')

  await api(`/api/people/${id}/block`)
  for (const a of apps) {
    assert.equal((await a.next('denied')).reason, 'blocked')
    assert.equal(await a.closed, 4003)
  }
  const refused = await live()
  refused.send(hello(key))
  assert.equal((await refused.next('denied')).reason, 'blocked')

  await api(`/api/people/${id}/unblock`)
  const back = await live()
  back.send(hello(key))
  await back.next('welcome')
  await api(`/api/people/${id}/revoke`)
  assert.equal((await back.next('denied')).reason, 'revoked')
  assert.equal((await api(`/api/people/${id}/unblock`)).status, 409)
  admin.ws.close()
})

test('unknown keys and malformed input are refused', async () => {
  for (const [m, reason] of [[hello('zync_wrong'), 'unknown_key'], [{ type: 'report' }, 'bad_hello'], [null, 'bad_hello']]) {
    const app = await live()
    app.send(m)
    assert.equal((await app.next('denied')).reason, reason)
    assert.equal(await app.closed, 4003)
  }
})

test('same device replaces its old connection; a silent one is dropped as lost', async () => {
  const key = await newKey('Chidi')
  const first = await live()
  first.send(hello(key))
  await first.next('welcome')
  const second = await live()
  second.send(hello(key))
  const { sessionId } = await second.next('welcome')
  assert.equal(await first.closed, 4000)

  const admin = await dashboard()
  assert.equal((await admin.next('state')).sessions.filter((s) => s.name === 'Chidi').length, 1)
  await admin.next('gone', (m) => m.id === sessionId)
  await admin.next('activity', (m) => m.entry.kind === 'lost' && m.entry.name === 'Chidi')
  admin.ws.close()
})

test('signing out ends the dashboard connection; repeated guesses are limited', async () => {
  const admin = await dashboard()
  await admin.next('state')
  await api('/api/logout')
  assert.equal(await admin.closed, 1000)
  assert.equal((await api('/api/me', { method: 'GET' })).status, 401)
  const codes = []
  for (let i = 0; i < 12; i++) codes.push((await api('/api/login', { body: { password: 'guess' } })).status)
  assert.ok(codes.includes(429), codes.join())
})
