/**
 * Runs in every tile, in an isolated world (page scripts can't see or call it).
 * Master: records what the user really does. Others: find elements on request.
 */
import { ipcRenderer } from 'electron'
import { actionableFrom, describe, isTextField, resolve } from '@shared/target'
import type { SyncAction, SyncKey, TargetDescriptor } from '@shared/types'

// ---- Master: capture ---------------------------------------------------------

let capturing = false
ipcRenderer.on('sync:role', (_e, role: { capture: boolean }) => {
  capturing = role.capture
})
void ipcRenderer.invoke('sync:hello').then((role: { capture: boolean }) => {
  capturing = role.capture
})

const emit = (a: SyncAction): void => {
  if (capturing) ipcRenderer.send('sync:action', a)
}

/**
 * Live typing: the field's value is sent at most every TYPE_MS while typing (first keystroke
 * immediately), and right away on Enter/Tab/leaving the field. Other tiles append the new text.
 */
const TYPE_MS = 40
let pending: { el: Element; timer: ReturnType<typeof setTimeout> | null; dirty: boolean } | null = null

const fieldValue = (el: Element): string =>
  'value' in el ? String((el as HTMLInputElement).value) : ((el as HTMLElement).innerText ?? '')

function sendValue(el: Element): void {
  if (!el.isConnected) return
  emit({
    kind: 'input',
    target: describe(el),
    value: fieldValue(el),
    secret: (el as HTMLInputElement).type === 'password' || undefined
  })
}

/** Send any typing not yet sent and end the typing run. */
function flush(): void {
  if (!pending) return
  const { el, timer, dirty } = pending
  pending = null
  if (timer) clearTimeout(timer)
  if (dirty) sendValue(el)
}

function tick(): void {
  if (!pending) return
  if (pending.dirty) {
    pending.dirty = false
    sendValue(pending.el)
    pending.timer = setTimeout(tick, TYPE_MS)
  } else pending.timer = null
}

const ACT_KEYS: SyncKey[] = ['Enter', 'Tab', 'Escape']

/** Described at mouse-down; reused for the click so the master pays for it once. */
let pressed: { el: Element; target: TargetDescriptor } | null = null

window.addEventListener(
  'pointerdown',
  (e) => {
    if (!capturing || !e.isTrusted || e.button !== 0 || !e.isPrimary) return
    const el = actionableFrom(e.target)
    if (!el) return
    pressed = { el, target: describe(el) }
    emit({ kind: 'prepare', target: pressed.target })
  },
  true
)

window.addEventListener(
  'click',
  (e) => {
    // Only real pointer clicks: page scripts (isTrusted=false) and label→control follow-up clicks (detail 0) are ignored.
    if (!capturing || !e.isTrusted || e.button !== 0 || e.detail < 1) return
    const el = actionableFrom(e.target)
    if (!el) return
    flush()
    const target = pressed?.el === el ? pressed.target : describe(el)
    pressed = null
    emit({ kind: 'click', target })
  },
  true
)

window.addEventListener(
  'input',
  (e) => {
    if (!capturing || !e.isTrusted) return
    const el = e.composedPath()[0]
    if (!(el instanceof Element)) return
    const field = isTextField(el) ? el : el.closest('[contenteditable=""],[contenteditable=true]')
    if (!field) return // checkboxes/radios are clicks; selects are 'change'
    if (pending && pending.el !== field) flush()
    if (!pending) pending = { el: field, timer: null, dirty: false }
    pending.dirty = true
    if (!pending.timer) tick() // leading edge: first keystroke goes out immediately
  },
  true
)

window.addEventListener(
  'change',
  (e) => {
    if (!capturing || !e.isTrusted) return
    const el = e.target
    if (el instanceof HTMLSelectElement) emit({ kind: 'select', target: describe(el), value: el.value })
    else flush()
  },
  true
)

window.addEventListener(
  'keydown',
  (e) => {
    if (!capturing || !e.isTrusted || e.ctrlKey || e.metaKey || e.altKey) return
    if (!ACT_KEYS.includes(e.key as SyncKey)) return
    flush()
    emit({ kind: 'key', key: e.key as SyncKey })
  },
  true
)

window.addEventListener('focusout', flush, true)
window.addEventListener('pagehide', flush)

let scrollTimer: ReturnType<typeof setTimeout> | null = null
window.addEventListener(
  'scroll',
  (e) => {
    if (!capturing || !e.isTrusted || e.target !== document) return
    if (scrollTimer) clearTimeout(scrollTimer)
    scrollTimer = setTimeout(() => emit({ kind: 'scroll', x: Math.round(scrollX), y: Math.round(scrollY) }), 200)
  },
  { capture: true, passive: true }
)

// ---- Others: execute on request -----------------------------------------------

type Request =
  | { reqId: number; op: 'locate'; target: TargetDescriptor; timeoutMs: number; hint?: { x: number; y: number } }
  | { reqId: number; op: 'focus'; target: TargetDescriptor; timeoutMs: number; expect?: string }
  | { reqId: number; op: 'select'; target: TargetDescriptor; value: string; timeoutMs: number }
  | { reqId: number; op: 'highlight'; target: TargetDescriptor; timeoutMs: number }
  | { reqId: number; op: 'scroll'; x: number; y: number }

export type Reply =
  | { status: 'ok'; x?: number; y?: number; how?: string; findMs?: number; append?: boolean }
  | { status: 'not_found' | 'ambiguous' | 'blocked'; detail: string }
  | { status: 'navigating' }

/**
 * Set the moment this page starts unloading (a click/Enter began a page load). Lets the
 * engine wait for the new page exactly when needed instead of pausing after every click.
 */
let leaving = false
let leavingTimer: ReturnType<typeof setTimeout> | undefined
window.addEventListener('beforeunload', () => {
  leaving = true
  clearTimeout(leavingTimer)
  // If the load was cancelled (download, 204, prompt), we're still here: carry on.
  leavingTimer = setTimeout(() => (leaving = false), 2000)
})

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Keep trying while the page renders (SPAs, slow loads). */
async function find(target: TargetDescriptor, timeoutMs: number): Promise<{ el: Element; how: string } | Reply> {
  const until = Date.now() + timeoutMs
  for (;;) {
    if (leaving) return { status: 'navigating' }
    const r = resolve(document, target)
    if (r.ok) return { el: r.el, how: r.how }
    if (Date.now() >= until) return { status: r.status, detail: r.detail }
    await sleep(120)
  }
}

/** Dry run: outline the element for a moment. Closed shadow root, no pointer events. */
function highlight(el: Element): void {
  const r = el.getBoundingClientRect()
  const host = document.createElement('zync-highlight')
  const root = host.attachShadow({ mode: 'closed' })
  const box = document.createElement('div')
  box.style.cssText =
    `position:fixed;left:${r.left - 3}px;top:${r.top - 3}px;width:${r.width + 6}px;height:${r.height + 6}px;` +
    'border:2px dashed #6d8bff;border-radius:6px;background:rgba(109,139,255,.12);z-index:2147483647;' +
    'pointer-events:none;transition:opacity .4s;box-sizing:border-box'
  root.append(box)
  document.documentElement.append(host)
  setTimeout(() => (box.style.opacity = '0'), 1200)
  setTimeout(() => host.remove(), 1700)
}

/** Field we last typed into, for the live-typing fast path. */
let typing: Element | null = null

/** Last element located for a click, for the mouse-down → click fast path. */
let located: { el: Element; how: string } | null = null

/** Would a click at (x, y) land on el (or inside it)? */
function hits(el: Element, x: number, y: number): boolean {
  const hit = document.elementFromPoint(x, y)
  return !hit || hit === el || el.contains(hit) || hit.contains(el)
}

async function handle(req: Request): Promise<Reply> {
  if (leaving) return { status: 'navigating' }
  if (req.op === 'scroll') {
    window.scrollTo(req.x, req.y)
    return { status: 'ok' }
  }
  const t0 = performance.now()

  // Live typing fast path: still focused on the field we typed into, holding what we typed.
  if (req.op === 'focus' && req.expect !== undefined && typing?.isConnected) {
    const active = document.activeElement
    if ((active === typing || typing.contains(active)) && fieldValue(typing) === req.expect) {
      return { status: 'ok', append: true, how: 'still focused', findMs: 0 }
    }
  }

  // Fast path: the element found at mouse-down is still exactly where it was.
  if (req.op === 'locate' && req.hint && located?.el.isConnected) {
    const r = located.el.getBoundingClientRect()
    const x = r.left + r.width / 2
    const y = r.top + r.height / 2
    if (Math.abs(x - req.hint.x) < 1 && Math.abs(y - req.hint.y) < 1 && hits(located.el, x, y)) {
      return { status: 'ok', x, y, how: located.how, findMs: Math.round((performance.now() - t0) * 10) / 10 }
    }
  }

  const found = await find(req.target, req.timeoutMs)
  if ('status' in found) return found
  const { el, how } = found
  const findMs = Math.round((performance.now() - t0) * 10) / 10

  if (req.op === 'highlight') {
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })
    highlight(el)
    return { status: 'ok', how, findMs }
  }

  if (req.op === 'focus') {
    typing = el
    ;(el as HTMLElement).focus()
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) el.select()
    else {
      const range = document.createRange()
      range.selectNodeContents(el)
      const sel = getSelection()
      sel?.removeAllRanges()
      sel?.addRange(range)
    }
    return { status: 'ok', how, findMs }
  }

  if (req.op === 'select') {
    if (!(el instanceof HTMLSelectElement)) return { status: 'not_found', detail: 'Not a dropdown' }
    if (![...el.options].some((o) => o.value === req.value))
      return { status: 'not_found', detail: `No option "${req.value}"` }
    el.value = req.value
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
    return { status: 'ok', how, findMs }
  }

  // locate: bring into view only if needed, and report where to click (viewport CSS pixels).
  // getBoundingClientRect forces layout, so the position is current without waiting a frame.
  let r = el.getBoundingClientRect()
  if (r.top < 0 || r.left < 0 || r.bottom > innerHeight || r.right > innerWidth) {
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })
    r = el.getBoundingClientRect()
  }
  const x = r.left + r.width / 2
  const y = r.top + r.height / 2
  if (!hits(el, x, y)) {
    const hit = document.elementFromPoint(x, y)
    return { status: 'blocked', detail: `Covered by another element (${hit?.tagName.toLowerCase() ?? 'unknown'})` }
  }
  located = { el, how }
  return { status: 'ok', x, y, how, findMs: Math.round((performance.now() - t0) * 10) / 10 }
}

ipcRenderer.on('sync:do', (_e, req: Request) => {
  handle(req).then(
    (reply) => ipcRenderer.send('sync:reply', req.reqId, reply),
    (err: unknown) => ipcRenderer.send('sync:reply', req.reqId, { status: 'not_found', detail: String(err) })
  )
})
