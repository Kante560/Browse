import type { TargetDescriptor } from './types'

/**
 * Describe a DOM element so the same element can be found on another account's page,
 * even when ids, classes or layout differ. DOM-only: runs in the tile preload and in tests.
 */

const CLICKABLE =
  'a[href],button,input,select,textarea,label,summary,option,[role=button],[role=link],[role=tab],[role=menuitem],' +
  '[role=menuitemcheckbox],[role=menuitemradio],[role=checkbox],[role=radio],[role=switch],[role=option],[role=combobox],' +
  '[role=textbox],[onclick],[contenteditable=""],[contenteditable=true],[tabindex]:not([tabindex="-1"])'

const TEST_ID_ATTRS = ['data-testid', 'data-test-id', 'data-test', 'data-qa', 'data-cy']

const clean = (s: string | null | undefined, max = 80): string => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

/** The element a click "means": the nearest clickable ancestor, or the element itself. */
export function actionableFrom(node: EventTarget | null): Element | null {
  const el = node instanceof Element ? node : node instanceof Node ? node.parentElement : null
  if (!el) return null
  return el.closest(CLICKABLE) ?? el
}

/** Ids that look generated (React useId, hashes, counters) change between accounts and loads. */
export function isStableId(id: string): boolean {
  return (
    id.length > 0 &&
    id.length <= 40 &&
    !/\d{3,}/.test(id) &&
    !/[a-f0-9]{8,}/i.test(id) &&
    !/^:|:$/.test(id) &&
    !/^(ember|react|radix|headlessui|mui|rc|el|v-|ng-)/i.test(id)
  )
}

export function implicitRole(el: Element): string {
  const explicit = el.getAttribute('role')
  if (explicit) return explicit.split(' ')[0]
  const tag = el.tagName.toLowerCase()
  if (tag === 'a') return el.hasAttribute('href') ? 'link' : 'generic'
  if (tag === 'button' || tag === 'summary') return 'button'
  if (tag === 'select') return 'combobox'
  if (tag === 'textarea') return 'textbox'
  if (tag === 'option') return 'option'
  if (tag === 'input') {
    const t = (el.getAttribute('type') ?? 'text').toLowerCase()
    if (t === 'checkbox' || t === 'radio') return t
    if (['button', 'submit', 'reset', 'image'].includes(t)) return 'button'
    if (t === 'range') return 'slider'
    return 'textbox'
  }
  if (el.getAttribute('contenteditable') === '' || el.getAttribute('contenteditable') === 'true') return 'textbox'
  return tag
}

export function accessibleName(el: Element): string {
  const aria = el.getAttribute('aria-label')
  if (aria) return clean(aria)
  const by = el.getAttribute('aria-labelledby')
  if (by) {
    const t = by
      .split(/\s+/)
      .map((id) => el.ownerDocument.getElementById(id)?.textContent ?? '')
      .join(' ')
    if (clean(t)) return clean(t)
  }
  const tag = el.tagName.toLowerCase()
  if (tag === 'input' || tag === 'select' || tag === 'textarea') {
    const labels = (el as HTMLInputElement).labels
    if (labels && labels.length) {
      // Label text minus the control's own text (for <label><input> Text</label>).
      const t = [...labels].map((l) => l.textContent ?? '').join(' ')
      if (clean(t)) return clean(t)
    }
    const t = (el.getAttribute('type') ?? '').toLowerCase()
    if (['button', 'submit', 'reset'].includes(t) && (el as HTMLInputElement).value) return clean((el as HTMLInputElement).value)
    const ph = el.getAttribute('placeholder')
    if (ph) return clean(ph)
  }
  if (tag === 'img') return clean(el.getAttribute('alt'))
  const text = clean(el.textContent)
  if (text) return text
  return clean(el.getAttribute('title') ?? el.querySelector('img[alt]')?.getAttribute('alt'))
}

export function isVisible(el: Element): boolean {
  if (!el.isConnected || el.getClientRects().length === 0) return false
  const style = el.ownerDocument.defaultView?.getComputedStyle(el)
  return !style || (style.visibility !== 'hidden' && style.display !== 'none')
}

function testIdOf(el: Element): string | undefined {
  for (const a of TEST_ID_ATTRS) {
    const v = el.getAttribute(a)
    if (v) return v
  }
  return undefined
}

export function cssPath(el: Element): string {
  const parts: string[] = []
  let cur: Element | null = el
  while (cur && cur.tagName.toLowerCase() !== 'html' && parts.length < 6) {
    const tag = cur.tagName.toLowerCase()
    if (cur.id && isStableId(cur.id) && cur !== el) {
      parts.unshift(`#${cssEscape(cur.id)}`)
      break
    }
    if (tag === 'body') {
      parts.unshift('body')
      break
    }
    const parent: Element | null = cur.parentElement
    const same = parent ? [...parent.children].filter((c) => c.tagName === cur!.tagName) : []
    parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(cur) + 1})` : tag)
    cur = parent
  }
  return parts.join(' > ')
}

function cssEscape(v: string): string {
  return typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(v) : v.replace(/["\\#.:[\]()>+~*^$|=\s]/g, '\\$&')
}

const attrSel = (name: string, v: string): string => `[${name}="${v.replace(/["\\]/g, '\\$&')}"]`

/**
 * Elements with the same role + accessible name, in document order (visible only).
 * Hot path (runs inside the master's click): only candidates of the same tag or explicit
 * role are scanned, and the cheap checks run before the layout-dependent visibility check.
 */
function sameRoleAndLabel(doc: Document, role: string, label: string, tag: string): Element[] {
  const out: Element[] = []
  for (const c of doc.querySelectorAll(`${tag},[role="${role}"]`)) {
    if (implicitRole(c) === role && accessibleName(c) === label && isVisible(c)) out.push(c)
  }
  return out
}

export function describe(el: Element): TargetDescriptor {
  const tag = el.tagName.toLowerCase()
  const role = implicitRole(el)
  const label = accessibleName(el) || undefined
  const d: TargetDescriptor = { tag, role, cssPath: cssPath(el) }
  const testId = testIdOf(el)
  if (testId) d.testId = testId
  if (el.id && isStableId(el.id)) d.id = el.id
  const name = el.getAttribute('name')
  if (name && ['input', 'select', 'textarea', 'button'].includes(tag)) d.nameAttr = name
  if (label) {
    d.label = label
    const same = sameRoleAndLabel(el.ownerDocument, role, label, tag)
    if (same.length > 1) {
      d.nth = same.indexOf(el)
      d.of = same.length
    }
  }
  const text = clean(el.textContent)
  if (text && text !== label) d.text = text
  return d
}

export type Resolution =
  | { ok: true; el: Element; how: string }
  | { ok: false; status: 'not_found' | 'ambiguous'; detail: string }

/** Find the element a descriptor points to. First strategy with exactly one visible match wins. */
export function resolve(doc: Document, d: TargetDescriptor): Resolution {
  const visible = (els: Iterable<Element>): Element[] => [...els].filter(isVisible)
  let ambiguous = ''

  const attempt = (how: string, found: Element[]): Resolution | null => {
    if (found.length === 1) return { ok: true, el: found[0], how }
    if (found.length > 1 && !ambiguous) ambiguous = `${found.length} matches by ${how}`
    return null
  }

  const strategies: [string, () => Element[]][] = [
    ['test id', () => (d.testId ? visible(doc.querySelectorAll(TEST_ID_ATTRS.map((a) => attrSel(a, d.testId!)).join(','))) : [])],
    [
      'id',
      () => {
        const el = d.id ? doc.getElementById(d.id) : null
        return el && el.tagName.toLowerCase() === d.tag && isVisible(el) ? [el] : []
      }
    ],
    ['name', () => (d.nameAttr ? visible(doc.querySelectorAll(`${d.tag}${attrSel('name', d.nameAttr)}`)) : [])],
    [
      'role + label',
      () => {
        if (!d.label) return []
        const found = sameRoleAndLabel(doc, d.role, d.label, d.tag)
        // Repeated items (e.g. several "Edit" buttons): same count on both pages → same position.
        if (found.length > 1 && d.nth !== undefined && found.length === d.of) return [found[d.nth]]
        return found
      }
    ],
    [
      'text',
      () => (d.text ? visible([...doc.querySelectorAll(d.tag)].filter((e) => clean(e.textContent) === d.text)) : [])
    ],
    [
      'css path',
      () => {
        // Last resort, mainly for unlabeled icon buttons. Never used to break a tie, and the
        // element must still be the same kind of thing with the same label: no silent misfires.
        if (ambiguous) return []
        try {
          const el = doc.querySelector(d.cssPath)
          const same =
            el &&
            el.tagName.toLowerCase() === d.tag &&
            implicitRole(el) === d.role &&
            (!d.label || accessibleName(el) === d.label) &&
            isVisible(el)
          return same ? [el] : []
        } catch {
          return []
        }
      }
    ]
  ]

  for (const [how, find] of strategies) {
    const r = attempt(how, find())
    if (r) return r
  }
  return ambiguous
    ? { ok: false, status: 'ambiguous', detail: ambiguous }
    : { ok: false, status: 'not_found', detail: `No ${d.role}${d.label ? ` "${d.label}"` : ''} on this page` }
}

export function isTextField(el: Element): el is HTMLInputElement | HTMLTextAreaElement | HTMLElement {
  const tag = el.tagName.toLowerCase()
  if (tag === 'textarea') return true
  if (tag === 'input') {
    const t = (el.getAttribute('type') ?? 'text').toLowerCase()
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'file', 'range', 'color', 'hidden'].includes(t)
  }
  return (el as HTMLElement).isContentEditable === true
}
