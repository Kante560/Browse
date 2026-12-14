import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test, expect, type Page } from '@playwright/test'
import { evalIn, go, launchApp, profileIds, tilePage } from './fixtures/app'

/**
 * How fast does a master click reach every other tile?
 * Each page logs click times (epoch ms, sub-ms precision); latency = tile time − master time.
 */

const recorder = `<script>
  window.__clicks = []
  addEventListener('click', (e) => {
    const b = e.target.closest('button')
    if (b) __clicks.push({ label: b.textContent, t: performance.timeOrigin + performance.now(), trusted: e.isTrusted })
  }, true)
</script>`

function lightPage(): string {
  const buttons = Array.from({ length: 30 }, (_, i) => `<button style="margin:4px">Action ${i}</button>`).join('')
  return `<!doctype html><title>light</title>${recorder}<main>${buttons}</main>`
}

/** A "real app" sized page: 1500 rows, each with text, a link and a uniquely labeled button. */
function heavyPage(): string {
  const rows = Array.from(
    { length: 1500 },
    (_, i) =>
      `<div class="row r${i}"><span>Customer ${i}</span> <a href="#c${i}">open</a> <i>status</i> <button>Action ${i}</button></div>`
  ).join('')
  return `<!doctype html><title>heavy</title>${recorder}<main>${rows}</main>`
}

/** Logs every value change of the fields with its time. */
function typePage(): string {
  return `<!doctype html><title>type</title>
  <label>Name <input id="name"></label>
  <label>Notes <textarea id="notes"></textarea></label>
  <script>
    window.__typed = []
    addEventListener('input', (e) => __typed.push({ id: e.target.id, len: e.target.value.length, t: performance.timeOrigin + performance.now() }), true)
  </script>`
}

function startSite(): Promise<{ url: string; close: () => void }> {
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x')
    if (u.pathname === '/mark')
      return res
        .writeHead(200, { 'content-type': 'text/html', 'set-cookie': `pid=${u.searchParams.get('pid')}; path=/` })
        .end('<title>marked</title>')
    const html =
      u.pathname === '/heavy' ? heavyPage() : u.pathname === '/light' ? lightPage() : u.pathname === '/type' ? typePage() : null
    if (!html) return res.writeHead(404).end()
    res.writeHead(200, { 'content-type': 'text/html' }).end(html)
  })
  return new Promise((r) =>
    server.listen(0, '127.0.0.1', () =>
      r({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() })
    )
  )
}

type Click = { label: string; t: number; trusted: boolean }

const pct = (xs: number[], p: number): number => {
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]
}

async function measure(
  name: string,
  master: Page,
  clicksOf: (id: string) => Promise<Click[]>,
  masterId: string,
  slaves: string[],
  labels: string[],
  gapMs: number,
  pressMs = 0
): Promise<{ p50: number; p95: number; max: number; lastArrival: number }> {
  for (const id of [masterId, ...slaves]) await clicksOf(id) // warm
  for (const label of labels) {
    const btn = master.getByRole('button', { name: label, exact: true })
    if (pressMs) {
      // Like a person: move there, press, hold briefly, release.
      await btn.scrollIntoViewIfNeeded()
      const box = (await btn.boundingBox())!
      await master.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await master.mouse.down()
      await master.waitForTimeout(pressMs)
      await master.mouse.up()
    } else await btn.click()
    if (gapMs) await master.waitForTimeout(gapMs)
  }
  const m = await clicksOf(masterId)
  expect(m.map((c) => c.label)).toEqual(labels)

  const lat: number[] = []
  let lastArrival = 0
  for (const id of slaves) {
    await expect.poll(async () => (await clicksOf(id)).length, { timeout: 15_000 }).toBe(labels.length)
    const s = await clicksOf(id)
    expect(s.map((c) => c.label)).toEqual(labels) // same buttons, same order
    expect(s.every((c) => c.trusted)).toBe(true) // real input, not script clicks
    s.forEach((c, i) => lat.push(c.t - m[i].t))
    lastArrival = Math.max(lastArrival, s[s.length - 1].t - m[m.length - 1].t)
  }
  const r = { p50: pct(lat, 50), p95: pct(lat, 95), max: Math.max(...lat), lastArrival }
  console.log(
    `[latency] ${name.padEnd(28)} clicks=${labels.length} tiles=${slaves.length}  p50=${r.p50.toFixed(1)}ms  p95=${r.p95.toFixed(1)}ms  max=${r.max.toFixed(1)}ms  last-arrival=${r.lastArrival.toFixed(1)}ms`
  )
  return r
}

test('click sync latency: 6 tiles, light + heavy pages, paced + burst', async () => {
  test.setTimeout(180_000)
  const site = await startSite()
  const { app, win } = await launchApp()
  await win.getByRole('button', { name: '+ Profile' }).click()
  await win.getByRole('button', { name: '+ Profile' }).click()
  const ids = await profileIds(win)
  expect(ids).toHaveLength(6)
  const [masterId, ...slaves] = ids
  for (const id of ids) await go(win, id, `${site.url}/mark?pid=${id}`)
  for (const id of ids) await expect.poll(() => evalIn(app, id, 'document.title')).toBe('marked')

  await win.getByRole('switch', { name: 'Sync' }).click()
  await win.evaluate(() => {
    const w = window as unknown as { __results: unknown[] }
    w.__results = []
    window.zync.sync.onResult((r) => w.__results.push(r))
  })
  const breakdown = async (name: string) => {
    const rs = (await win.evaluate(() => (window as unknown as { __results: { kind: string; ms: number; findMs?: number }[] }).__results.splice(0))).filter((r) => r.kind === 'click')
    const ms = rs.map((r) => r.ms)
    const find = rs.map((r) => r.findMs ?? 0)
    console.log(`[engine ] ${name.padEnd(28)} engine→clicked p50=${pct(ms, 50).toFixed(1)}ms p95=${pct(ms, 95).toFixed(1)}ms | find p50=${pct(find, 50).toFixed(1)}ms`)
  }
  const clicksOf = (id: string) => evalIn<Click[]>(app, id, 'window.__clicks ?? []')
  const reset = () => Promise.all(ids.map((id) => evalIn(app, id, 'window.__clicks = []')))
  const labels = (n: number, from = 0, step = 1) => Array.from({ length: n }, (_, i) => `Action ${from + i * step}`)

  const results: Record<string, Awaited<ReturnType<typeof measure>>> = {}
  for (const kind of ['light', 'heavy'] as const) {
    await go(win, masterId, `${site.url}/${kind}`)
    for (const id of ids) await expect.poll(() => evalIn(app, id, 'document.title')).toBe(kind)
    const master = await tilePage(app, masterId)

    await reset()
    await win.evaluate(() => (window as unknown as { __results: unknown[] }).__results.splice(0))
    results[`${kind} paced`] = await measure(`${kind}: paced (150ms apart)`, master, clicksOf, masterId, slaves, labels(20, 1, kind === 'heavy' ? 37 : 1), 150)
    await breakdown(`${kind}: paced`)
    await reset()
    results[`${kind} burst`] = await measure(`${kind}: burst (no pause)`, master, clicksOf, masterId, slaves, labels(10, 3, kind === 'heavy' ? 53 : 2), 0)
    await breakdown(`${kind}: burst`)
    await reset()
    results[`${kind} human`] = await measure(`${kind}: human (80ms press)`, master, clicksOf, masterId, slaves, labels(15, 2, kind === 'heavy' ? 41 : 1), 150, 80)
    await breakdown(`${kind}: human`)
  }

  // Targets. Chromium aligns some input to display frames, so allow a frame or two of jitter,
  // but the typical click must be well under one frame.
  // Real press (the normal case): element found during the press; only the click remains.
  for (const k of ['light human', 'heavy human']) {
    expect(results[k].p50, `${k} p50`).toBeLessThan(15)
    expect(results[k].p95, `${k} p95`).toBeLessThan(40)
    expect(results[k].max, `${k} max`).toBeLessThan(100)
  }
  // Zero-length press (scripted): the search can't start early.
  for (const k of ['light paced', 'heavy paced']) {
    expect(results[k].p95, `${k} p95`).toBeLessThan(60)
    expect(results[k].max, `${k} max`).toBeLessThan(120)
  }
  // Rapid clicking never piles up.
  for (const k of ['light burst', 'heavy burst']) expect(results[k].lastArrival, `${k} last arrival`).toBeLessThan(150)

  await app.close()
  site.close()
})

type Typed = { id: string; len: number; t: number }

test('typing sync latency: live, burst and edits', async () => {
  test.setTimeout(120_000)
  const site = await startSite()
  const { app, win } = await launchApp()
  await win.getByRole('button', { name: '+ Profile' }).click()
  await win.getByRole('button', { name: '+ Profile' }).click()
  const ids = await profileIds(win)
  const [masterId, ...slaves] = ids
  for (const id of ids) await go(win, id, `${site.url}/mark?pid=${id}`)
  for (const id of ids) await expect.poll(() => evalIn(app, id, 'document.title')).toBe('marked')
  await win.getByRole('switch', { name: 'Sync' }).click()
  await go(win, masterId, `${site.url}/type`)
  for (const id of ids) await expect.poll(() => evalIn(app, id, 'document.title')).toBe('type')
  const master = await tilePage(app, masterId)
  const log = (id: string) => evalIn<Typed[]>(app, id, 'window.__typed.splice(0)')
  const value = (id: string, field: string) => evalIn<string>(app, id, `document.getElementById('${field}').value`)

  async function run(name: string, field: string, act: () => Promise<void>) {
    for (const id of ids) await log(id)
    await act()
    const expected = await value(masterId, field)
    for (const id of slaves) await expect.poll(() => value(id, field), { timeout: 10_000 }).toBe(expected)
    const m = (await log(masterId)).filter((e) => e.id === field)
    const lat: number[] = []
    let last = 0
    for (const id of slaves) {
      const s = (await log(id)).filter((e) => e.id === field)
      // Each master keystroke → first moment this tile's field reached that length.
      for (const k of m) {
        const hit = s.find((e) => e.t >= k.t - 1 && e.len === k.len)
        if (hit) lat.push(hit.t - k.t)
      }
      last = Math.max(last, s[s.length - 1].t - m[m.length - 1].t)
    }
    console.log(
      `[typing ] ${name.padEnd(30)} keys=${m.length} p50=${pct(lat, 50).toFixed(1)}ms p95=${pct(lat, 95).toFixed(1)}ms max=${Math.max(...lat).toFixed(1)}ms  last-key→all-tiles=${last.toFixed(1)}ms`
    )
    return { p95: pct(lat, 95), last }
  }

  await master.getByLabel('Name').click()
  const human = await run('human (60ms/key)', 'name', () => master.keyboard.type('Ada Lovelace, account 7', { delay: 60 }))
  const burst = await run('burst (no delay)', 'name', () => master.keyboard.type(' plus a fast burst of text', { delay: 0 }))
  const edits = await run('edits (backspace + retype)', 'name', async () => {
    for (let i = 0; i < 6; i++) await master.keyboard.press('Backspace', { delay: 40 })
    await master.keyboard.type('TEXT!', { delay: 50 })
  })
  await master.getByLabel('Notes').click()
  const notes = await run('textarea (60ms/key)', 'notes', () => master.keyboard.type('Second field works too.', { delay: 60 }))

  expect(human.p95).toBeLessThan(80)
  expect(notes.p95).toBeLessThan(80)
  for (const r of [human, burst, edits, notes]) expect(r.last).toBeLessThan(150)

  await app.close()
  site.close()
})
