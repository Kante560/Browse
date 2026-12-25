// Pretend Zync users for trying the dashboard. Run `npm run dev` first, then `npm run fake-users`.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

const BASE = 'http://localhost:8787' // local only, on purpose
const keysFile = new URL('../.fake-keys.json', import.meta.url)
const password = /ADMIN_PASSWORD=(.*)/.exec(readFileSync(new URL('../.dev.vars', import.meta.url), 'utf8'))[1]
const NAMES = ['Demo Ada', 'Demo Bola', 'Demo Chidi', 'Demo Dayo', 'Demo Efe', 'Demo Femi']

async function makeKeys() {
  const post = (path, body, cookie = '') =>
    fetch(BASE + path, { method: 'POST', headers: { origin: BASE, cookie }, body: JSON.stringify(body) })
  const login = await post('/api/login', { password })
  if (!login.ok) throw new Error(`Sign-in failed: ${await login.text()}`)
  const cookie = login.headers.get('set-cookie').split(';')[0]
  const keys = {}
  for (const name of NAMES) keys[name] = (await (await post('/api/people', { name }, cookie)).json()).key
  writeFileSync(keysFile, JSON.stringify(keys, null, 2), { mode: 0o600 })
  return keys
}

const pick = (list) => list[Math.floor(Math.random() * list.length)]

function run(name, key, i) {
  const base = 25 + i * 45
  const me = { os: i % 3 ? 'windows' : 'linux', version: i % 4 ? '0.2.0' : '0.2.1', tiles: 2 + (i % 5) }
  let sync = i % 2 === 0
  const connect = () => {
    const ws = new WebSocket(BASE.replace('http', 'ws') + '/v1/connect')
    let timer
    ws.onopen = () => ws.send(JSON.stringify({ type: 'hello', key, deviceId: `fake-${i}`, sync, ...me }))
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data)
      if (m.type === 'ack') return
      console.log(`${name}:`, m.type, m.reason ?? m.text ?? '')
      if (m.type !== 'welcome') return
      const report = () => {
        if (Math.random() < 0.08) sync = !sync
        const ok = sync ? Math.floor(Math.random() * 12) : 0
        const failed = sync && Math.random() < 0.15 ? 1 : 0
        const rtt = base + Math.random() * 30 + (Math.random() < 0.08 ? 250 : 0)
        ws.send(JSON.stringify({ type: 'report', rtt, tiles: me.tiles, sync, ok, failed }))
        if (Math.random() < 0.004) ws.send(JSON.stringify({ type: 'crash', reason: pick(['renderer gone: oom', 'GPU process: crashed']) }))
      }
      report()
      timer = setInterval(report, 3000) // the real app reports every 30 s
    }
    ws.onclose = (e) => {
      clearInterval(timer)
      if (e.code === 4003) return console.log(`${name}: stopped (${e.reason})`)
      const wait = e.code === 4001 ? 15_000 : 3000
      console.log(`${name}: closed (${e.code}), back in ${wait / 1000} s`)
      setTimeout(connect, wait)
    }
  }
  setTimeout(connect, i * 400)
}

const keys = existsSync(keysFile) ? JSON.parse(readFileSync(keysFile, 'utf8')) : await makeKeys()
Object.entries(keys).forEach(([name, key], i) => run(name, key, i))
