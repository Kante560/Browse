// @vitest-environment jsdom
import { beforeEach, describe as group, expect, it } from 'vitest'
import { actionableFrom, describe, isStableId, resolve } from '../src/shared/target'
import { personalize } from '../src/shared/variables'

// jsdom has no layout; treat every connected element as visible.
beforeEach(() => {
  Element.prototype.getClientRects = function () {
    return [{}] as unknown as DOMRectList
  }
})

const page = (html: string): Document => new DOMParser().parseFromString(`<!doctype html><body>${html}`, 'text/html')

group('describe + resolve across differing pages', () => {
  it('finds a button by its label when ids and classes differ', () => {
    const a = page(`<form><button id="save" class="btn">Save</button></form>`)
    const b = page(`<div class="wrap"><span>hi</span><form><button id="btn-839201" class="x y">Save</button></form></div>`)
    const d = describe(a.querySelector('button')!)
    expect(d).toMatchObject({ tag: 'button', role: 'button', label: 'Save', id: 'save' })
    const r = resolve(b, d)
    expect(r.ok && r.el.id).toBe('btn-839201')
    expect(r.ok && r.how).toBe('role + label')
  })

  it('prefers test ids', () => {
    const a = page(`<button data-testid="go">Go now</button>`)
    const b = page(`<button>Go now</button><button data-testid="go">Start</button>`)
    const r = resolve(b, describe(a.querySelector('button')!))
    expect(r.ok && r.el.textContent).toBe('Start')
  })

  it('finds inputs by name, then by label text', () => {
    const a = page(`<label for="e">Email</label><input id="e" name="email">`)
    const b = page(`<label for=":r3:">Email</label><input id=":r3:" name="email">`)
    expect(resolve(b, describe(a.querySelector('input')!)).ok).toBe(true)
    const c = page(`<label>Email <input></label>`)
    const r = resolve(c, describe(a.querySelector('input')!))
    expect(r.ok && r.how).toBe('role + label')
  })

  it('uses position for repeated items only when the count matches', () => {
    const list = (n: number) => page(Array.from({ length: n }, (_, i) => `<div><b>Row ${i}</b><button>Edit</button></div>`).join(''))
    const a = list(3)
    const d = describe(a.querySelectorAll('button')[1])
    expect(d).toMatchObject({ nth: 1, of: 3 })
    const same = resolve(list(3), d)
    expect(same.ok && same.el.previousElementSibling?.textContent).toBe('Row 1')
    expect(resolve(list(4), d)).toMatchObject({ ok: false, status: 'ambiguous' })
  })

  it('reports not found', () => {
    const a = page(`<button>Publish</button>`)
    expect(resolve(page(`<button>Draft</button>`), describe(a.querySelector('button')!))).toMatchObject({
      ok: false,
      status: 'not_found'
    })
  })

  it('maps a click on inner markup to the clickable element', () => {
    const a = page(`<a href="/x"><span><i>icon</i> Open</span></a>`)
    expect(actionableFrom(a.querySelector('i'))?.tagName).toBe('A')
  })

  it.each([
    ['email', true],
    ['save-button', true],
    [':r1:', false],
    ['btn-839201', false],
    ['a1b2c3d4e5', false],
    ['ember123', false]
  ])('isStableId(%s) = %s', (id, ok) => expect(isStableId(id)).toBe(ok))
})

group('personalize', () => {
  const master = { email: 'boss@a.test', name: 'Ada' }
  const slave = { email: 'b@b.test', name: 'Bo' }
  it('swaps a value equal to a master variable', () => expect(personalize('boss@a.test', master, slave)).toBe('b@b.test'))
  it('fills {{placeholders}}', () => expect(personalize('Hi {{name}}!', master, slave)).toBe('Hi Bo!'))
  it('leaves other text alone', () => expect(personalize('hello', master, slave)).toBe('hello'))
  it('keeps unknown placeholders', () => expect(personalize('{{zip}}', master, slave)).toBe('{{zip}}'))
  it('falls back to the typed value when the slave has no such variable', () =>
    expect(personalize('boss@a.test', master, {})).toBe('boss@a.test'))
})
