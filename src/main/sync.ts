import type { WebContents } from 'electron'
import { DEFAULT_RISKY_WORDS, riskyWord, targetLabel } from '@shared/guard'
import type {
  PendingConfirm,
  Profile,
  SyncAction,
  SyncActionInfo,
  SyncResult,
  SyncState,
  SyncStatus,
  TargetDescriptor
} from '@shared/types'
import { personalize } from '@shared/variables'
import * as cdp from './cdp'
import type { SessionHost } from './sessions'

/** How long a tile may take to show the element before it counts as "not found". */
const FIND_TIMEOUT_MS = Number(process.env['ZYNC_SYNC_TIMEOUT_MS']) || 5000
const LOAD_TIMEOUT_MS = 20_000

type Reply =
  | { status: 'ok'; x?: number; y?: number; how?: string; findMs?: number; append?: boolean }
  | { status: 'not_found' | 'ambiguous' | 'blocked'; detail: string }
  | { status: 'navigating' }

type Outcome = { status: SyncStatus; detail?: string; findMs?: number }

export interface SyncEvents {
  state(s: SyncState): void
  result(r: SyncResult): void
  action?(a: SyncActionInfo): void
}

const short = (s: string, n = 40): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

/** One line for the activity log. Never contains a typed password. */
export function summarize(a: SyncAction): string {
  switch (a.kind) {
    case 'click':
    case 'prepare':
      return `Click “${short(targetLabel(a.target))}”`
    case 'input':
      return `Type ${a.secret ? '••••••' : `“${short(a.value)}”`} in “${short(targetLabel(a.target), 30)}”`
    case 'select':
      return `Choose “${short(a.value)}” in “${short(targetLabel(a.target), 30)}”`
    case 'key':
      return `Press ${a.key}`
    case 'scroll':
      return `Scroll to ${a.y}px`
    case 'navigate':
      return `Open ${short(a.to, 60)}`
    case 'command':
      return a.command === 'back' ? 'Back' : a.command === 'forward' ? 'Forward' : 'Reload'
  }
}

export interface SyncOptions {
  masterId?: string | null
  confirmRisky?: boolean
  riskyWords?: string[]
}

/** Mirrors the master tile's actions into every other tile, one ordered queue per tile. */
export class SyncEngine {
  private enabled = false
  private masterId: string | null = null
  private paused = new Set<string>()
  private dryRun = false
  private confirmRisky: boolean
  private riskyWords: string[]
  private nextPendingId = 1
  private pending: (PendingConfirm & { decide: (repeat: boolean) => void })[] = []
  private nextActionId = 1
  private nextReqId = 1
  private replies = new Map<number, { wcId: number; done: (r: Reply) => void }>()
  private queues = new Map<string, Promise<void>>()
  /** Per tile: element located at the master's mouse-down, waiting for the click. */
  private prepared = new Map<string, { key: string; at: number; reply: Promise<Reply> }>()
  /** Per tile: what was last typed into which field, so live typing can just append. */
  private typed = new Map<string, { key: string; value: string }>()

  constructor(
    private readonly host: SessionHost,
    private readonly profiles: () => Profile[],
    private readonly events: SyncEvents,
    options: SyncOptions = {}
  ) {
    this.masterId = options.masterId ?? null
    this.confirmRisky = options.confirmRisky ?? true
    this.riskyWords = options.riskyWords ?? DEFAULT_RISKY_WORDS
    this.ensureMaster()
  }

  state(): SyncState {
    return {
      enabled: this.enabled,
      masterId: this.masterId,
      paused: [...this.paused],
      dryRun: this.dryRun,
      confirmRisky: this.confirmRisky,
      pending: this.pending.map(({ id, label, word, tiles }) => ({ id, label, word, tiles }))
    }
  }

  setEnabled(on: boolean): void {
    this.enabled = on
    if (!on) {
      // Turning sync off answers any open question with "Skip".
      for (const p of this.pending.splice(0)) p.decide(false)
      this.prepared.clear()
    }
    this.refresh()
  }

  setMaster(id: string): void {
    if (!this.profiles().some((p) => p.id === id) || id === this.masterId) return
    this.masterId = id
    this.paused.delete(id)
    this.prepared.clear()
    this.typed.clear()
    this.refresh()
  }

  setPaused(id: string, paused: boolean): void {
    if (paused && id !== this.masterId) this.paused.add(id)
    else this.paused.delete(id)
    if (paused) {
      this.prepared.delete(id)
      this.typed.delete(id)
    }
    this.refresh()
  }

  setDryRun(on: boolean): void {
    this.dryRun = on
    this.prepared.clear()
    this.refresh()
  }

  setConfirmRisky(on: boolean): void {
    this.confirmRisky = on
    if (!on) for (const p of this.pending.splice(0)) p.decide(true)
    this.refresh()
  }

  setRiskyWords(words: string[]): void {
    this.riskyWords = words
  }

  /** Answer a held risky click. */
  decide(pendingId: number, repeat: boolean): void {
    const i = this.pending.findIndex((p) => p.id === pendingId)
    if (i < 0) return
    const [p] = this.pending.splice(i, 1)
    p.decide(repeat)
    this.refresh()
  }

  /** Send tiles (all others, or the given ones) to the master's current page. */
  catchUp(ids?: string[]): void {
    const url = this.masterId ? this.host.webContents(this.masterId)?.getURL() : undefined
    if (!url) return
    const targets = (ids ?? this.profiles().map((p) => p.id)).filter((id) => id !== this.masterId)
    for (const id of targets) {
      this.paused.delete(id)
      this.enqueue(id, () => this.host.navigate(id, url).then(() => this.settle(id)).then((): Outcome => ({ status: 'ok' })), 0, 'navigate', performance.now())
    }
    this.refresh()
  }

  /** Call when profiles are added, removed or reordered. */
  refresh(): void {
    this.ensureMaster()
    const ids = new Set(this.profiles().map((p) => p.id))
    for (const id of this.paused) if (!ids.has(id)) this.paused.delete(id)
    for (const p of this.profiles()) {
      const wc = this.host.webContents(p.id)
      if (!wc || wc.isDestroyed()) continue
      track(wc) // follow page readiness from now on
      wc.send('sync:role', this.role(p.id))
    }
    this.events.state(this.state())
  }

  role(id: string): { capture: boolean } {
    return { capture: this.enabled && id === this.masterId }
  }

  /** True if actions in this tile should be copied to the others. */
  isMirroring(id: string): boolean {
    return this.enabled && id === this.masterId
  }

  /** An action recorded in a tile. Ignored unless that tile is the master and sync is on. */
  fromTile(id: string, action: SyncAction): void {
    if (this.isMirroring(id)) this.mirror(action)
  }

  mirror(action: SyncAction): void {
    if (!this.enabled) return
    if (action.kind === 'prepare') return this.prepare(action.target)
    const actionId = this.nextActionId++
    const t0 = performance.now()
    const master = this.profiles().find((p) => p.id === this.masterId)
    const others = this.profiles().filter((p) => p.id !== this.masterId)

    // Risky click: hold it (and everything after it, per tile) until the user decides.
    let decision: Promise<boolean> | null = null
    const word = action.kind === 'click' && this.confirmRisky ? riskyWord(action.target, this.riskyWords) : undefined
    if (word && action.kind === 'click') {
      const active = others.filter((p) => !this.paused.has(p.id)).length
      if (active > 0) {
        decision = new Promise<boolean>((decide) =>
          this.pending.push({ id: this.nextPendingId++, label: targetLabel(action.target), word, tiles: active, decide })
        )
        this.events.state(this.state())
      }
    }

    this.events.action?.({
      actionId,
      kind: action.kind,
      summary: summarize(action),
      targetKey: 'target' in action ? JSON.stringify(action.target) : undefined,
      at: Date.now(),
      held: !!decision
    })

    for (const p of others) {
      this.enqueue(
        p.id,
        async () => {
          if (decision && !(await decision)) return { status: 'skipped' }
          if (this.paused.has(p.id)) return null // paused tiles drop actions silently
          if (this.dryRun) return this.preview(p, action)
          return this.run(p, master, action)
        },
        actionId,
        action.kind,
        t0
      )
    }
  }

  /** Append a task to a tile's queue and report its outcome (null = report nothing). */
  private enqueue(
    id: string,
    task: () => Promise<Outcome | null>,
    actionId: number,
    kind: SyncAction['kind'],
    t0: number
  ): void {
    const next = (this.queues.get(id) ?? Promise.resolve())
      .then(task)
      .catch((e: unknown): Outcome => ({ status: 'error', detail: e instanceof Error ? e.message : String(e) }))
      .then((o) => {
        if (o) this.events.result({ actionId, profileId: id, kind, ...o, ms: Math.round((performance.now() - t0) * 10) / 10 })
      })
    this.queues.set(id, next)
  }

  /** Dry run: show what would happen, change nothing (scrolling is still mirrored to keep pages aligned). */
  private async preview(slave: Profile, action: SyncAction): Promise<Outcome> {
    const wc = this.host.webContents(slave.id)
    if (action.kind === 'navigate') return { status: 'preview', detail: `Would open ${action.to}` }
    if (action.kind === 'command') return { status: 'preview', detail: `Would ${action.command}` }
    if (action.kind === 'key') return { status: 'preview', detail: `Would press ${action.key}` }
    if (!wc || wc.isDestroyed() || !wc.getURL()) return { status: 'not_found', detail: 'No page open in this tile' }
    if (action.kind === 'scroll') return this.outcome(await this.askOnPage(wc, { op: 'scroll', x: action.x, y: action.y }))
    if (action.kind === 'prepare') return { status: 'ok' }
    const r = await this.askOnPage(wc, { op: 'highlight', target: action.target, timeoutMs: FIND_TIMEOUT_MS })
    if (r.status !== 'ok') return this.outcome(r)
    const verb = action.kind === 'click' ? 'click' : action.kind === 'select' ? 'choose' : 'type into'
    return { status: 'preview', detail: `Would ${verb} this (found by ${r.how})`, findMs: r.findMs }
  }

  /** Start locating in every tile now; the click that follows only re-checks and clicks. */
  private prepare(target: TargetDescriptor): void {
    if (this.dryRun) return
    const key = JSON.stringify(target)
    for (const p of this.profiles()) {
      if (p.id === this.masterId || this.paused.has(p.id)) continue
      const wc = this.host.webContents(p.id)
      if (!wc || wc.isDestroyed() || !wc.getURL()) continue
      // After anything already queued for this tile, but not part of the queue itself.
      const reply = (this.queues.get(p.id) ?? Promise.resolve())
        .then(() => ready(wc))
        .then(() => this.askOnPage(wc, { op: 'locate', target, timeoutMs: FIND_TIMEOUT_MS }))
        .catch((): Reply => ({ status: 'not_found', detail: 'Prepare failed' }))
      this.prepared.set(p.id, { key, at: performance.now(), reply })
    }
  }

  onReply(sender: WebContents, reqId: number, reply: Reply): void {
    const pending = this.replies.get(reqId)
    if (!pending || pending.wcId !== sender.id) return
    this.replies.delete(reqId)
    pending.done(reply)
  }

  private ensureMaster(): void {
    const list = this.profiles()
    if (!this.masterId || !list.some((p) => p.id === this.masterId)) this.masterId = list[0]?.id ?? null
  }

  private async run(slave: Profile, master: Profile | undefined, action: SyncAction): Promise<Outcome> {
    if (action.kind === 'navigate') {
      await this.host.navigate(slave.id, action.to)
      await this.settle(slave.id)
      return { status: 'ok' }
    }

    const wc = this.host.webContents(slave.id)
    if (!wc || wc.isDestroyed() || !wc.getURL()) return { status: 'not_found', detail: 'No page open in this tile' }
    await ready(wc)

    // Anything other than typing ends a typing run in this tile.
    if (action.kind !== 'input') this.typed.delete(slave.id)

    switch (action.kind) {
      case 'prepare':
        return { status: 'ok' } // handled in prepare(), never queued

      case 'command':
        this.host.command(slave.id, action.command)
        await this.settle(slave.id)
        return { status: 'ok' }

      case 'scroll':
        return this.outcome(await this.askOnPage(wc, { op: 'scroll', x: action.x, y: action.y }))

      case 'click': {
        // No pause after clicking: if the click starts a page load, the next request
        // gets "navigating" from the page and waits for the new page then.
        const pre = this.prepared.get(slave.id)
        this.prepared.delete(slave.id)
        let hint: { x: number; y: number } | undefined
        if (pre && pre.key === JSON.stringify(action.target) && performance.now() - pre.at < 5000) {
          const p = await pre.reply
          if (p.status === 'ok' && p.x !== undefined && p.y !== undefined) hint = { x: p.x, y: p.y }
        }
        // With a hint the page only confirms the element is still there (~1 ms); otherwise a full search.
        const r = await this.askOnPage(wc, { op: 'locate', target: action.target, timeoutMs: FIND_TIMEOUT_MS, hint })
        if (r.status !== 'ok' || r.x === undefined || r.y === undefined) return this.outcome(r)
        await cdp.click(wc, r.x, r.y)
        return { status: 'ok', detail: r.how, findMs: r.findMs }
      }

      case 'input': {
        const key = JSON.stringify(action.target)
        const value = personalize(action.value, master?.variables ?? {}, slave.variables)
        const last = this.typed.get(slave.id)
        const canAppend = !!last && last.key === key && value.startsWith(last.value)
        // expect: if the field still holds exactly what we typed last, the page keeps focus and we append.
        const r = await this.askOnPage(wc, {
          op: 'focus',
          target: action.target,
          timeoutMs: FIND_TIMEOUT_MS,
          expect: canAppend ? last!.value : undefined
        })
        if (r.status !== 'ok') {
          this.typed.delete(slave.id)
          return this.outcome(r)
        }
        const text = r.append && last ? value.slice(last.value.length) : value
        if (text || !r.append) await cdp.insertText(wc, text)
        this.typed.set(slave.id, { key, value })
        return { status: 'ok', detail: r.how, findMs: r.findMs }
      }

      case 'select':
        return this.outcome(
          await this.askOnPage(wc, { op: 'select', target: action.target, value: action.value, timeoutMs: FIND_TIMEOUT_MS })
        )

      case 'key':
        await cdp.press(wc, action.key)
        return { status: 'ok' }
    }
  }

  private outcome(r: Reply): Outcome {
    if (r.status === 'ok') return { status: 'ok', detail: r.how, findMs: r.findMs }
    if (r.status === 'navigating') return { status: 'not_found', detail: 'The page kept loading' }
    return { status: r.status, detail: r.detail }
  }

  /** Ask the tile's page; if it's on its way to a new page, wait for that page and ask again. */
  private async askOnPage(wc: WebContents, req: Parameters<SyncEngine['ask']>[1]): Promise<Reply> {
    for (let i = 0; i < 3; i++) {
      const r = await this.ask(wc, req)
      if (r.status !== 'navigating') return r
      await nextPage(wc)
    }
    return { status: 'navigating' }
  }

  /** After an action that may navigate: give it a moment to start, then wait until the new page is usable. */
  private async settle(id: string): Promise<void> {
    await sleep(150)
    const wc = this.host.webContents(id)
    if (wc && !wc.isDestroyed()) await ready(wc)
  }

  private ask(
    wc: WebContents,
    req:
      | { op: 'locate'; target: TargetDescriptor; timeoutMs: number; hint?: { x: number; y: number } }
      | { op: 'focus'; target: TargetDescriptor; timeoutMs: number; expect?: string }
      | { op: 'highlight'; target: TargetDescriptor; timeoutMs: number }
      | { op: 'select'; target: TargetDescriptor; value: string; timeoutMs: number }
      | { op: 'scroll'; x: number; y: number }
  ): Promise<Reply> {
    const reqId = this.nextReqId++
    const limit = ('timeoutMs' in req ? req.timeoutMs : 0) + 3000
    track(wc)
    return new Promise<Reply>((done) => {
      // The page that got the request is being replaced: it will never answer. Wait for the new one instead.
      const away = (details: { isMainFrame?: boolean; isSameDocument?: boolean }): void => {
        if (details?.isMainFrame && !details.isSameDocument) finish({ status: 'navigating' })
      }
      const gone = (): void => finish({ status: 'navigating' })
      const finish = (r: Reply): void => {
        clearTimeout(timer)
        this.replies.delete(reqId)
        if (!wc.isDestroyed()) {
          wc.removeListener('did-start-navigation', away)
          wc.removeListener('did-navigate', gone)
        }
        done(r)
      }
      const timer = setTimeout(() => finish({ status: 'not_found', detail: 'The page did not answer' }), limit)
      this.replies.set(reqId, { wcId: wc.id, done: finish })
      wc.on('did-start-navigation', away)
      wc.on('did-navigate', gone) // the request may have reached the old page in its last moments
      wc.send('sync:do', { reqId, ...req })
    })
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/**
 * Page readiness per tile. A tile may act once its new page's DOM is ready, like a person would;
 * waiting for every image, ad and tracker to finish ("load") is what made tiles fall behind.
 */
const pages = new WeakMap<WebContents, { ready: boolean; waiters: (() => void)[] }>()

function track(wc: WebContents): { ready: boolean; waiters: (() => void)[] } {
  let st = pages.get(wc)
  if (st) return st
  const state = { ready: !wc.isLoading(), waiters: [] as (() => void)[] }
  st = state
  pages.set(wc, state)
  const setReady = (): void => {
    state.ready = true
    for (const w of state.waiters.splice(0)) w()
  }
  wc.on('did-start-navigation', (details: { isMainFrame?: boolean; isSameDocument?: boolean }) => {
    if (details?.isMainFrame && !details.isSameDocument) state.ready = false
  })
  wc.on('dom-ready', setReady)
  wc.on('did-stop-loading', setReady) // also covers downloads, 204s and stopped loads
  wc.on('did-fail-load', (_e, code, _desc, _url, isMainFrame) => {
    // -3 (ERR_ABORTED) is the old page's unfinished load being cancelled by the new navigation: not ready yet.
    if (isMainFrame && code !== -3) setReady()
  })
  return state
}

/** Resolve once the tile's current page can be used (DOM ready), or after the load timeout. */
function ready(wc: WebContents, ms = LOAD_TIMEOUT_MS): Promise<void> {
  const st = track(wc)
  if (st.ready || wc.isDestroyed()) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms)
    function done(): void {
      clearTimeout(timer)
      resolve()
    }
    st.waiters.push(done)
  })
}

/** The page said it is leaving: wait for the navigation to start (if it hasn't), then for the new page. */
async function nextPage(wc: WebContents): Promise<void> {
  const st = track(wc)
  if (st.ready) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(done, 2000) // a cancelled navigation never starts
      function done(): void {
        clearTimeout(timer)
        wc.removeListener('did-start-navigation', started)
        resolve()
      }
      function started(details: { isMainFrame?: boolean; isSameDocument?: boolean }): void {
        if (details?.isMainFrame && !details.isSameDocument) done()
      }
      wc.on('did-start-navigation', started)
    })
  }
  await ready(wc)
}

// ---- Validation of actions coming from a tile ---------------------------------

const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max
const optStr = (v: unknown, max: number): boolean => v === undefined || str(v, max)

function isTarget(t: unknown): t is TargetDescriptor {
  if (!t || typeof t !== 'object') return false
  const o = t as Record<string, unknown>
  return (
    str(o['tag'], 40) &&
    str(o['role'], 40) &&
    str(o['cssPath'], 1000) &&
    optStr(o['testId'], 200) &&
    optStr(o['id'], 200) &&
    optStr(o['nameAttr'], 200) &&
    optStr(o['label'], 200) &&
    optStr(o['text'], 200) &&
    (o['nth'] === undefined || Number.isInteger(o['nth'])) &&
    (o['of'] === undefined || Number.isInteger(o['of']))
  )
}

/** Tiles may only report page actions; navigation comes from the app's own toolbar. */
export function isTileAction(a: unknown): a is SyncAction {
  if (!a || typeof a !== 'object') return false
  const o = a as Record<string, unknown>
  switch (o['kind']) {
    case 'prepare':
    case 'click':
      return isTarget(o['target'])
    case 'input':
      return isTarget(o['target']) && str(o['value'], 10_000)
    case 'select':
      return isTarget(o['target']) && str(o['value'], 1000)
    case 'key':
      return o['key'] === 'Enter' || o['key'] === 'Tab' || o['key'] === 'Escape'
    case 'scroll':
      return Number.isFinite(o['x']) && Number.isFinite(o['y'])
    default:
      return false
  }
}
