import { randomUUID } from 'node:crypto'
import type { AccessState } from '@shared/types'
import { CLOSE, type AppOs, type ClientMessage, type DenyReason, type ServerMessage } from '../../admin/shared/protocol'
import { log } from './log'

/**
 * Signs in to the Zync server with the user's access key and keeps one connection open.
 * Decides whether the app may be used. Sends only what admin/shared/protocol.ts lists:
 * never URLs, typed text, labels, profile names, cookies or proxy details.
 */

const GRACE_MS = 24 * 60 * 60 * 1000
const CLOCK_SLACK_MS = 5 * 60 * 1000
const ANSWER_TIMEOUT_MS = 10_000
const RETRY_MIN_MS = 2000
const RETRY_MAX_MS = 60_000
const SAVE_EVERY_MS = 60_000

/** Kept encrypted in the settings table. */
interface Saved {
  key: string
  name: string
  /** Last time the server confirmed this key. 0 = must reach the server before Zync opens. */
  lastContact: number
}

export interface AccessDeps {
  serverUrl: string
  version: string
  graceMs?: number
  load(): string | undefined
  save(value: string): void
  deviceId: string
  usage(): { tiles: number; sync: boolean }
  onState(s: AccessState): void
  onMessage(text: string): void
}

const os: AppOs =
  process.platform === 'win32' ? 'windows' : process.platform === 'linux' ? 'linux' : process.platform === 'darwin' ? 'mac' : 'other'

export const newDeviceId = (): string => randomUUID()

export class Access {
  private current: AccessState = { status: 'checking' }
  private saved: Saved = { key: '', name: '', lastContact: 0 }
  private savedAt = 0
  /** A key typed by the user that the server has not confirmed yet. */
  private trying: string | null = null
  private ws: WebSocket | null = null
  private started = false
  private sentAt = 0
  private failures = 0
  private ok = 0
  private failed = 0
  private answerTimer?: NodeJS.Timeout
  private reportTimer?: NodeJS.Timeout
  private retryTimer?: NodeJS.Timeout
  private graceTimer?: NodeJS.Timeout

  constructor(private readonly deps: AccessDeps) {}

  state(): AccessState {
    return this.current
  }

  /** Call once the terms are accepted; nothing is sent before that. */
  start(): void {
    if (this.started) return
    this.started = true
    try {
      const v = JSON.parse(this.deps.load() ?? 'null') as Partial<Saved> | null
      if (v && typeof v.key === 'string') this.saved = { key: v.key, name: String(v.name ?? ''), lastContact: Number(v.lastContact) || 0 }
    } catch (e) {
      log.warn('Saved access key is unreadable; asking for it again', e instanceof Error ? e.name : '')
    }
    this.graceTimer = setInterval(() => this.checkGrace(), Math.min(15_000, this.grace() / 4))
    if (!this.saved.key) return this.set({ status: 'key' })
    this.set({ status: 'checking' })
    this.connect()
  }

  signIn(key: string): void {
    if (this.current.status !== 'key' || this.current.busy || !key.trim()) return
    this.trying = key.trim()
    this.set({ status: 'key', busy: true })
    this.connect()
  }

  /** "Try again" on the blocked, disconnected and locked screens. */
  retry(): void {
    if (!['blocked', 'disconnected', 'locked'].includes(this.current.status)) return
    this.failures = 0
    this.set({ status: 'checking' })
    this.connect()
  }

  signOut(): void {
    this.drop(1000)
    this.trying = null
    this.saved = { key: '', name: '', lastContact: 0 }
    this.persist()
    this.set({ status: 'key' })
  }

  /** The computer woke up or the network may have changed: don't wait for the next timer. */
  wake(): void {
    if (this.ws) {
      if (this.current.status === 'open' && this.current.online) this.report()
    } else if (this.retryTimer) this.connect()
  }

  stop(): void {
    clearInterval(this.graceTimer)
    this.drop(1000)
    if (this.saved.key) this.persist()
  }

  countResult(ok: boolean): void {
    if (ok) this.ok++
    else this.failed++
  }

  /** Only a fixed reason word, never a message that could contain a page address. */
  crash(reason: string): void {
    if (this.current.status === 'open' && this.current.online) this.send({ type: 'crash', reason })
  }

  // --- Connection ---------------------------------------------------------------

  private connect(): void {
    this.drop()
    let ws: WebSocket
    try {
      ws = new WebSocket(`${this.deps.serverUrl.replace(/^http/, 'ws').replace(/\/+$/, '')}/v1/connect`)
    } catch (e) {
      log.error('Bad server address', e)
      return this.lost()
    }
    this.ws = ws
    this.awaitAnswer()
    // Events from a connection we already gave up on are ignored.
    ws.onopen = () => {
      if (ws !== this.ws) return
      this.sentAt = performance.now()
      this.send({ type: 'hello', key: this.trying ?? this.saved.key, deviceId: this.deps.deviceId, os, version: this.deps.version, ...this.deps.usage() })
    }
    ws.onmessage = (e) => {
      if (ws !== this.ws) return
      try {
        this.receive(JSON.parse(String(e.data)) as ServerMessage)
      } catch (err) {
        log.warn('Unreadable server message', err)
      }
    }
    ws.onclose = (e) => {
      if (ws !== this.ws) return
      // Another copy of this data folder signed in: reconnecting would make the two fight.
      if (e.code === CLOSE.replaced) return this.ended({ status: 'disconnected' })
      this.lost()
    }
    ws.onerror = () => {
      if (ws === this.ws) this.lost()
    }
  }

  private receive(m: ServerMessage): void {
    switch (m.type) {
      case 'welcome': {
        clearTimeout(this.answerTimer)
        if (this.trying) this.saved.key = this.trying
        this.trying = null
        this.failures = 0
        this.saved.name = m.name
        this.saved.lastContact = Date.now()
        this.persist()
        log.info('Signed in to the Zync server')
        this.set({ status: 'open', name: m.name, online: true })
        this.report(this.elapsed())
        this.reportTimer = setInterval(() => this.report(), Math.min(300, Math.max(1, m.reportEverySec)) * 1000)
        return
      }
      case 'ack':
        clearTimeout(this.answerTimer)
        this.lastRtt = this.elapsed()
        this.saved.lastContact = Date.now()
        if (Date.now() - this.savedAt > SAVE_EVERY_MS) this.persist()
        return
      case 'message':
        return this.deps.onMessage(String(m.text).slice(0, 500))
      case 'disconnected':
        log.info('Disconnected by the administrator')
        return this.ended({ status: 'disconnected' })
      case 'denied':
        return this.denied(m.reason)
    }
  }

  private lastRtt: number | null = null

  private denied(reason: DenyReason): void {
    log.info('Sign-in refused', reason)
    if (this.trying) {
      this.trying = null
      return this.ended({ status: 'key', error: reason })
    }
    if (reason === 'blocked') return this.ended({ status: 'blocked' })
    if (reason === 'revoked' || reason === 'unknown_key') this.saved.key = ''
    this.ended({ status: 'key', error: reason })
  }

  /** The server ended access: going offline must not bring it back, so the grace period is used up. */
  private ended(s: AccessState): void {
    this.drop()
    this.saved.lastContact = 0
    this.persist()
    this.set(s)
  }

  /** No answer from the server: network trouble or an outage, not a decision about this user. */
  private lost(): void {
    this.drop()
    if (this.trying) {
      this.trying = null
      return this.set({ status: 'key', error: 'offline' })
    }
    const wait = Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** this.failures++) * (0.75 + Math.random() / 2)
    this.retryTimer = setTimeout(() => this.connect(), wait)
    const s = this.current
    if (s.status === 'checking' || (s.status === 'open' && s.online)) this.offline()
  }

  private offline(): void {
    if (this.inGrace()) this.set({ status: 'open', name: this.saved.name, online: false, until: this.saved.lastContact + this.grace() })
    else this.set({ status: 'locked' })
  }

  private checkGrace(): void {
    if (this.current.status === 'open' && !this.current.online && !this.inGrace()) {
      log.warn('No contact with the Zync server for too long; locked')
      this.set({ status: 'locked' })
    }
  }

  private grace(): number {
    return this.deps.graceMs ?? GRACE_MS
  }

  private inGrace(): boolean {
    const since = Date.now() - this.saved.lastContact
    // A clock turned back must not extend the grace period.
    return this.saved.lastContact > 0 && since > -CLOCK_SLACK_MS && since < this.grace()
  }

  private report(rtt = this.lastRtt): void {
    this.sentAt = performance.now()
    this.send({ type: 'report', rtt, ...this.deps.usage(), ok: this.ok, failed: this.failed })
    this.ok = this.failed = 0
    this.awaitAnswer()
  }

  private elapsed(): number {
    return Math.round(performance.now() - this.sentAt)
  }

  /** A dead network often doesn't close the socket: no answer in time counts as lost. */
  private awaitAnswer(): void {
    clearTimeout(this.answerTimer)
    this.answerTimer = setTimeout(() => this.lost(), ANSWER_TIMEOUT_MS)
  }

  private send(m: ClientMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m))
  }

  private drop(code?: number): void {
    clearTimeout(this.answerTimer)
    clearInterval(this.reportTimer)
    clearTimeout(this.retryTimer)
    this.retryTimer = undefined
    const ws = this.ws
    this.ws = null
    this.lastRtt = null
    if (ws) ws.close(code)
  }

  private persist(): void {
    this.savedAt = Date.now()
    this.deps.save(JSON.stringify(this.saved))
  }

  private set(s: AccessState): void {
    this.current = s
    this.deps.onState(s)
  }
}
