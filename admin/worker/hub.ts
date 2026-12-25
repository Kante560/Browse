import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { DurableObject } from 'cloudflare:workers'
import type { Activity, ActivityKind, LiveMessage, Person, PersonStatus, Session } from '../shared/admin'
import { CLOSE, REPORT_EVERY_SEC, type AppOs, type DenyReason, type ServerMessage } from '../shared/protocol'

export interface Env {
  HUB: DurableObjectNamespace
  LOGIN_LIMIT: RateLimit
  CONNECT_LIMIT: RateLimit
  ADMIN_PASSWORD?: string
  /** Seconds of silence before a session counts as lost. Tests shorten it. */
  STALE_AFTER_SEC?: string
}

/** State kept on each socket. It survives hibernation without costing database writes. */
type Attachment =
  | { role: 'admin'; tokenHash: string }
  | { role: 'client'; phase: 'new'; openedAt: number }
  | { role: 'client'; phase: 'live'; session: Session; windowStart: number; windowCount: number }
  | { role: 'client'; phase: 'ended' }

const COOKIE = 'zync_admin'
const LOGIN_DAYS = 7
const MIN_PASSWORD = 12
const KEEP_ACTIVITY = 5000
const PAGE = 100
const MAX_MESSAGE_BYTES = 4096
const MAX_MESSAGES_PER_MIN = 120
const OSES: AppOs[] = ['windows', 'linux', 'mac', 'other']

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex')
const fail = (status: number, error: string): Response => Response.json({ error }, { status })
const attachment = (ws: WebSocket): Attachment | null => ws.deserializeAttachment() as Attachment | null

/** Non-negative integer from untrusted input. */
const count = (v: unknown, max: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(0, Math.round(v))) : 0

/** One line of printable text from untrusted input. */
const line = (v: unknown, max: number): string =>
  typeof v === 'string' ? v.replace(/\p{C}+/gu, ' ').trim().slice(0, max) : ''

const duration = (ms: number): string => {
  const min = Math.floor(ms / 60_000)
  return min < 1 ? 'under a minute' : min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`
}

export class Hub extends DurableObject<Env> {
  private readonly sql: SqlStorage

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.sql = ctx.storage.sql
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS people (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        name       TEXT NOT NULL,
        key_hash   TEXT NOT NULL UNIQUE,
        key_hint   TEXT NOT NULL,
        status     TEXT NOT NULL DEFAULT 'active',
        created_at INTEGER NOT NULL,
        last_seen  INTEGER
      );
      CREATE TABLE IF NOT EXISTS activity (
        id     INTEGER PRIMARY KEY AUTOINCREMENT,
        at     INTEGER NOT NULL,
        kind   TEXT NOT NULL,
        name   TEXT,
        detail TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS admin_logins (token_hash TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);
    `)
  }

  // --- HTTP -----------------------------------------------------------------

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url)
    const route = `${req.method} ${url.pathname}`

    if (route === 'GET /v1/connect') return this.acceptClient(req)

    // Other websites must not be able to act with the admin's cookie.
    const isLive = route === 'GET /api/live'
    if ((req.method !== 'GET' || isLive) && req.headers.get('origin') !== url.origin) return fail(403, 'Wrong origin')

    if (route === 'POST /api/login') return this.login(req, url)

    const tokenHash = this.adminToken(req)
    if (!tokenHash) return fail(401, 'Sign in first')

    if (route === 'GET /api/me') return Response.json({ ok: true })
    if (isLive) return this.acceptAdmin(req, tokenHash)
    if (route === 'POST /api/logout') return this.logout(tokenHash)
    if (route === 'GET /api/activity') {
      return Response.json(this.activityBefore(Number(url.searchParams.get('before')) || Number.MAX_SAFE_INTEGER))
    }
    if (route === 'POST /api/people') return this.createPerson(await this.body(req))

    const person = /^POST \/api\/people\/(\d+)\/(block|unblock|revoke)$/.exec(route)
    if (person) return this.setStatus(Number(person[1]), person[2] as 'block' | 'unblock' | 'revoke')

    const session = /^POST \/api\/sessions\/([0-9a-f-]{36})\/(disconnect|message)$/.exec(route)
    if (session) return this.sessionAction(session[1], session[2], await this.body(req))

    return fail(404, 'Not found')
  }

  private async body(req: Request): Promise<Record<string, unknown>> {
    const v = await req.json().catch(() => null)
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
  }

  // --- Admin sign-in ----------------------------------------------------------

  private async login(req: Request, url: URL): Promise<Response> {
    const expected = this.env.ADMIN_PASSWORD ?? ''
    if (expected.length < MIN_PASSWORD) return fail(503, `Set ADMIN_PASSWORD (at least ${MIN_PASSWORD} characters) on the server first`)
    const { password } = await this.body(req)
    const given = typeof password === 'string' ? password : ''
    // Hash both so the comparison takes the same time whatever was typed.
    if (!timingSafeEqual(Buffer.from(sha256(given)), Buffer.from(sha256(expected)))) {
      this.record('admin_login_failed', null)
      return fail(401, 'Wrong password')
    }
    const token = randomBytes(32).toString('base64url')
    this.sql.exec('DELETE FROM admin_logins WHERE expires_at < ?', Date.now())
    this.sql.exec('INSERT INTO admin_logins VALUES (?, ?)', sha256(token), Date.now() + LOGIN_DAYS * 86_400_000)
    this.record('admin_login', null)
    const secure = url.protocol === 'https:' ? '; Secure' : ''
    return Response.json({ ok: true }, {
      headers: { 'set-cookie': `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${LOGIN_DAYS * 86_400}${secure}` }
    })
  }

  /** Hash of the caller's valid sign-in token, if any. */
  private adminToken(req: Request): string | null {
    const token = new RegExp(`(?:^|; )${COOKIE}=([\\w-]+)`).exec(req.headers.get('cookie') ?? '')?.[1]
    if (!token) return null
    const hash = sha256(token)
    const found = this.sql.exec('SELECT 1 FROM admin_logins WHERE token_hash = ? AND expires_at > ?', hash, Date.now()).toArray()
    return found.length ? hash : null
  }

  private logout(tokenHash: string): Response {
    this.sql.exec('DELETE FROM admin_logins WHERE token_hash = ?', tokenHash)
    for (const ws of this.ctx.getWebSockets('admin')) {
      const a = attachment(ws)
      if (a?.role === 'admin' && a.tokenHash === tokenHash) this.close(ws, 1000, 'signed out')
    }
    return Response.json({ ok: true }, { headers: { 'set-cookie': `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0` } })
  }

  // --- Admin actions ------------------------------------------------------------

  private createPerson(body: Record<string, unknown>): Response {
    const name = line(body['name'], 60)
    if (!name) return fail(400, 'Enter a name')
    const key = `zync_${randomBytes(20).toString('hex')}`
    this.sql.exec(
      'INSERT INTO people (name, key_hash, key_hint, created_at) VALUES (?, ?, ?, ?)',
      name, sha256(key), key.slice(-4), Date.now()
    )
    this.record('create_key', name)
    this.pushPeople()
    return Response.json({ key })
  }

  private setStatus(id: number, action: 'block' | 'unblock' | 'revoke'): Response {
    const p = this.people().find((x) => x.id === id)
    if (!p) return fail(404, 'No such person')
    if (p.status === 'revoked') return fail(409, 'This key was revoked for good. Create a new one instead.')
    const status: PersonStatus = action === 'block' ? 'blocked' : action === 'unblock' ? 'active' : 'revoked'
    this.sql.exec('UPDATE people SET status = ? WHERE id = ?', status, id)
    this.record(action, p.name)
    if (status !== 'active') {
      for (const [ws, s] of this.live()) {
        if (s.personId !== id) continue
        this.send(ws, { type: 'denied', reason: status })
        this.end(ws, s, CLOSE.denied, status)
      }
    }
    this.pushPeople()
    return Response.json({ ok: true })
  }

  private sessionAction(id: string, action: string, body: Record<string, unknown>): Response {
    const found = this.live().find(([, s]) => s.id === id)
    if (!found) return fail(404, 'That session has already ended')
    const [ws, s] = found
    if (action === 'message') {
      const text = line(body['text'], 500)
      if (!text) return fail(400, 'Write a message')
      this.send(ws, { type: 'message', text })
      this.record('message', s.name, text)
    } else {
      this.send(ws, { type: 'disconnected' })
      this.record('disconnect', s.name)
      this.end(ws, s, CLOSE.disconnected, 'disconnected')
    }
    return Response.json({ ok: true })
  }

  // --- Sockets --------------------------------------------------------------------

  private accept(req: Request, tag: Attachment['role'], state: Attachment): { res: Response; ws: WebSocket } | null {
    if (req.headers.get('upgrade')?.toLowerCase() !== 'websocket') return null
    const { 0: client, 1: ws } = new WebSocketPair()
    this.ctx.acceptWebSocket(ws, [tag])
    ws.serializeAttachment(state)
    return { res: new Response(null, { status: 101, webSocket: client }), ws }
  }

  private async acceptClient(req: Request): Promise<Response> {
    const a = this.accept(req, 'client', { role: 'client', phase: 'new', openedAt: Date.now() })
    if (!a) return fail(426, 'WebSocket only')
    if ((await this.ctx.storage.getAlarm()) === null) await this.scheduleSweep()
    return a.res
  }

  private acceptAdmin(req: Request, tokenHash: string): Response {
    const a = this.accept(req, 'admin', { role: 'admin', tokenHash })
    if (!a) return fail(426, 'WebSocket only')
    const state: LiveMessage = {
      type: 'state',
      now: Date.now(),
      sessions: this.live().map(([, s]) => s),
      people: this.people(),
      activity: this.activityBefore(Number.MAX_SAFE_INTEGER)
    }
    a.ws.send(JSON.stringify(state))
    return a.res
  }

  webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): void {
    const a = attachment(ws)
    if (a?.role !== 'client' || a.phase === 'ended') return
    let m: Record<string, unknown> | null = null
    if (typeof raw === 'string' && raw.length <= MAX_MESSAGE_BYTES) {
      try {
        m = JSON.parse(raw)
      } catch {
        /* handled below */
      }
    }
    if (a.phase === 'new') return this.hello(ws, m)

    const now = Date.now()
    if (now - a.windowStart > 60_000) Object.assign(a, { windowStart: now, windowCount: 0 })
    if (++a.windowCount > MAX_MESSAGES_PER_MIN) return this.end(ws, a.session, CLOSE.tooFast, 'too many messages', 'lost')

    const s = a.session
    s.lastSeen = now
    if (m?.['type'] === 'report') {
      s.rtt = typeof m['rtt'] === 'number' ? count(m['rtt'], 60_000) : null
      s.tiles = count(m['tiles'], 100)
      s.sync = m['sync'] === true
      s.ok += count(m['ok'], 100_000)
      s.failed += count(m['failed'], 100_000)
      this.send(ws, { type: 'ack' })
      this.push({ type: 'session', session: s })
    } else if (m?.['type'] === 'crash') {
      this.record('crash', s.name, `${line(m['reason'], 200) || 'unknown'} (Zync ${s.version}, ${s.os})`)
    }
    ws.serializeAttachment(a)
  }

  private hello(ws: WebSocket, m: Record<string, unknown> | null): void {
    const deny = (reason: DenyReason): void => {
      this.send(ws, { type: 'denied', reason })
      ws.serializeAttachment({ role: 'client', phase: 'ended' } satisfies Attachment)
      this.close(ws, CLOSE.denied, reason)
    }
    const deviceId = line(m?.['deviceId'], 64)
    if (m?.['type'] !== 'hello' || typeof m['key'] !== 'string' || !deviceId) return deny('bad_hello')

    const p = this.sql.exec<{ id: number; name: string; status: PersonStatus }>(
      'SELECT id, name, status FROM people WHERE key_hash = ?', sha256(m['key'].trim())
    ).toArray()[0]
    if (!p) return deny('unknown_key')
    if (p.status !== 'active') {
      this.record('refused', p.name, `Key is ${p.status}`)
      return deny(p.status)
    }

    // Same person on the same device: the new connection takes over the old one.
    for (const [old, s] of this.live()) {
      if (s.personId === p.id && s.deviceId === deviceId) this.end(old, s, CLOSE.replaced, 'replaced')
    }

    const now = Date.now()
    const session: Session = {
      id: randomUUID(),
      personId: p.id,
      name: p.name,
      deviceId,
      os: OSES.includes(m['os'] as AppOs) ? (m['os'] as AppOs) : 'other',
      version: line(m['version'], 20) || '?',
      connectedAt: now,
      lastSeen: now,
      rtt: null,
      tiles: count(m['tiles'], 100),
      sync: m['sync'] === true,
      ok: 0,
      failed: 0
    }
    ws.serializeAttachment({ role: 'client', phase: 'live', session, windowStart: now, windowCount: 0 } satisfies Attachment)
    this.sql.exec('UPDATE people SET last_seen = ? WHERE id = ?', now, p.id)
    this.send(ws, { type: 'welcome', sessionId: session.id, name: p.name, reportEverySec: REPORT_EVERY_SEC })
    this.push({ type: 'session', session })
    this.record('sign_in', p.name, `Zync ${session.version}, ${session.os}`)
    this.pushPeople()
  }

  webSocketClose(ws: WebSocket, code: number): void {
    const a = attachment(ws)
    // 1000/1001: the app closed the connection itself. Anything else: it dropped.
    if (a?.role === 'client' && a.phase === 'live') this.end(ws, a.session, 1000, '', code === 1000 || code === 1001 ? 'sign_out' : 'lost')
    else this.close(ws, 1000, '')
  }

  webSocketError(ws: WebSocket): void {
    const a = attachment(ws)
    if (a?.role === 'client' && a.phase === 'live') this.end(ws, a.session, 1011, '', 'lost')
  }

  /** Drop connections that went silent (laptop closed, network gone) or never signed in. */
  async alarm(): Promise<void> {
    const now = Date.now()
    let open = 0
    for (const ws of this.ctx.getWebSockets('client')) {
      const a = attachment(ws)
      if (a?.role !== 'client' || a.phase === 'ended') continue
      if (a.phase === 'new' && now - a.openedAt > 15_000) this.close(ws, CLOSE.denied, 'no hello')
      else if (a.phase === 'live' && now - a.session.lastSeen > this.staleMs()) this.end(ws, a.session, 1001, 'silent', 'lost')
      else open++
    }
    if (open) await this.scheduleSweep()
  }

  private staleMs(): number {
    return (Number(this.env.STALE_AFTER_SEC) || REPORT_EVERY_SEC * 3 + 10) * 1000
  }

  private scheduleSweep(): Promise<void> {
    return this.ctx.storage.setAlarm(Date.now() + Math.min(60_000, this.staleMs()))
  }

  /** End a session exactly once: later close events see phase "ended". */
  private end(ws: WebSocket, s: Session, code: number, reason: string, log?: 'sign_out' | 'lost'): void {
    ws.serializeAttachment({ role: 'client', phase: 'ended' } satisfies Attachment)
    this.close(ws, code, reason)
    this.sql.exec('UPDATE people SET last_seen = ? WHERE id = ?', s.lastSeen, s.personId)
    this.push({ type: 'gone', id: s.id })
    if (log) this.record(log, s.name, `Online ${duration(s.lastSeen - s.connectedAt)}, ${s.ok} synced, ${s.failed} failed`)
    this.pushPeople()
  }

  private live(): [WebSocket, Session][] {
    return this.ctx.getWebSockets('client').flatMap((ws): [WebSocket, Session][] => {
      const a = attachment(ws)
      return a?.role === 'client' && a.phase === 'live' ? [[ws, a.session]] : []
    })
  }

  private close(ws: WebSocket, code: number, reason: string): void {
    try {
      ws.close(code, reason)
    } catch {
      /* already closed */
    }
  }

  private send(ws: WebSocket, m: ServerMessage): void {
    try {
      ws.send(JSON.stringify(m))
    } catch {
      /* already closed */
    }
  }

  private push(m: LiveMessage): void {
    const text = JSON.stringify(m)
    for (const ws of this.ctx.getWebSockets('admin')) {
      try {
        ws.send(text)
      } catch {
        /* already closed */
      }
    }
  }

  // --- Data -------------------------------------------------------------------------

  private people(): Person[] {
    return this.sql.exec<{ id: number; name: string; key_hint: string; status: PersonStatus; created_at: number; last_seen: number | null }>(
      'SELECT id, name, key_hint, status, created_at, last_seen FROM people ORDER BY id DESC'
    ).toArray().map((r) => ({
      id: r.id, name: r.name, keyHint: r.key_hint, status: r.status, createdAt: r.created_at, lastSeen: r.last_seen
    }))
  }

  private pushPeople(): void {
    this.push({ type: 'people', people: this.people() })
  }

  private activityBefore(id: number): Activity[] {
    return this.sql.exec('SELECT id, at, kind, name, detail FROM activity WHERE id < ? ORDER BY id DESC LIMIT ?', id, PAGE)
      .toArray() as unknown as Activity[]
  }

  private record(kind: ActivityKind, name: string | null, detail = ''): void {
    const at = Date.now()
    const { id } = this.sql.exec<{ id: number }>(
      'INSERT INTO activity (at, kind, name, detail) VALUES (?, ?, ?, ?) RETURNING id', at, kind, name, detail
    ).one()
    if (id % 100 === 0) this.sql.exec('DELETE FROM activity WHERE id <= ?', id - KEEP_ACTIVITY)
    this.push({ type: 'activity', entry: { id, at, kind, name, detail } })
  }
}
