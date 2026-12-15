import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test, expect } from '@playwright/test'
import { evalIn, go, launchApp, profileIds, tilePage } from './fixtures/app'

/**
 * "Do the tiles keep up?" A small web app that behaves like real ones:
 *  - every page has a slow image (the page is usable long before it finishes loading)
 *  - some buttons navigate only after an API call (forms, logins)
 *  - an in-page route (pushState) renders its form a moment later
 * The server records every tile's actions; each tile's history must equal the master's.
 */

const SLOW_IMG_MS = 4000

type Event = { pid: string; what: string; t: number }

function startApp() {
  const events: Event[] = []
  const page = (title: string, body: string) => `<!doctype html><title>${title}</title>
    <style>body{font:14px sans-serif;margin:12px} a,button,input,select{margin:3px}</style>
    <nav><a href="/home">Home</a> <a href="/inbox">Inbox</a> <a href="/settings">Settings</a></nav>
    <img src="/slow.png?${Math.random()}" width="1" height="1" alt="">
    <main>${body}</main>
    <script>
      const api = (path, body) => fetch(path, { method: 'POST', body: JSON.stringify(body ?? {}) })
    </script>`

  const pages: Record<string, () => string> = {
    '/home': () =>
      page('Home', `<h1>Home</h1>
        <button id="compose" onclick="history.pushState({}, '', '/home#compose'); setTimeout(showCompose, 150)">Compose</button>
        <div id="slot"></div>
        <script>
          function showCompose() {
            slot.innerHTML = '<label>To <input name="to"></label><label>Subject <input name="subject"></label>' +
              '<label>Body <textarea name="body"></textarea></label><button id="next">Next</button>'
            next.onclick = () => api('/api/send', { to: slot.querySelector('[name=to]').value,
              subject: slot.querySelector('[name=subject]').value, body: slot.querySelector('[name=body]').value })
              .then(() => setTimeout(() => (location.href = '/sent'), 300))
          }
        </script>`),
    '/inbox': () =>
      page('Inbox', `<h1>Inbox</h1>` +
        Array.from({ length: 12 }, (_, i) => `<div>Message ${i + 1} <button onclick="api('/api/star', { n: ${i + 1} })">Star ${i + 1}</button></div>`).join('')),
    '/sent': () => page('Sent', `<h1>Sent</h1><a href="/inbox">Back to inbox</a>`),
    '/settings': () =>
      page('Settings', `<h1>Settings</h1>
        <label>Theme <select id="theme"><option>light</option><option>dark</option><option>auto</option></select></label>
        <label><input type="checkbox" id="news"> Newsletter</label>
        <button id="apply" onclick="api('/api/settings', { theme: theme.value, news: news.checked })
          .then(() => setTimeout(() => (location.href = '/home?saved=1'), 400))">Apply</button>`)
  }

  const server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x')
    const pid = /pid=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1] ?? '?'
    if (u.pathname === '/mark')
      return res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': `pid=${u.searchParams.get('pid')}; path=/` }).end('<title>marked</title>')
    if (u.pathname === '/slow.png') return void setTimeout(() => res.writeHead(200, { 'content-type': 'image/png' }).end(), SLOW_IMG_MS)
    if (u.pathname.startsWith('/api/')) {
      let body = ''
      req.on('data', (c) => (body += c))
      req.on('end', () => {
        events.push({ pid, what: `${u.pathname} ${body}`, t: Date.now() })
        setTimeout(() => res.writeHead(200).end('{}'), 200)
      })
      return
    }
    const render = pages[u.pathname]
    if (!render) return res.writeHead(404).end()
    events.push({ pid, what: `view ${u.pathname}${u.search}`, t: Date.now() })
    res.writeHead(200, { 'content-type': 'text/html' }).end(render())
  })
  return new Promise<{ url: string; events: Event[]; close: () => void }>((r) =>
    server.listen(0, '127.0.0.1', () => r({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, events, close: () => server.close() }))
  )
}

test('every tile keeps up with a fast master on a slow, realistic app', async () => {
  test.setTimeout(150_000)
  const site = await startApp()
  const { app, win } = await launchApp()
  // The v1 maximum: 6 tiles, the master and 5 followers.
  const add = win.getByRole('button', { name: '+ Profile' })
  await add.click()
  await expect(win.locator('[data-session]')).toHaveCount(5)
  await add.click()
  await expect(win.locator('[data-session]')).toHaveCount(6)
  const ids = await profileIds(win)
  for (const id of ids) await go(win, id, `${site.url}/mark?pid=${id}`)
  for (const id of ids) await expect.poll(() => evalIn(app, id, 'document.title'), { timeout: 15_000 }).toBe('marked')
  await win.evaluate(() => window.zync.sync.confirmRisky(false))
  await win.getByRole('switch', { name: 'Sync' }).click()
  await expect(win.getByRole('switch', { name: 'Sync' })).toHaveAttribute('aria-checked', 'true')
  await go(win, ids[0], `${site.url}/home`)
  for (const id of ids) await expect.poll(() => evalIn(app, id, 'location.pathname'), { timeout: 15_000 }).toBe('/home')
  const m = await tilePage(app, ids[0])
  site.events.length = 0

  // A person working quickly: acts as soon as things appear, never waits for pages to finish loading.
  const human = () => m.waitForTimeout(60 + Math.random() * 60)
  for (let round = 1; round <= 2; round++) {
    await m.getByRole('link', { name: 'Inbox' }).click()
    await m.getByRole('button', { name: 'Star 3' }).click()
    await human()
    await m.getByRole('button', { name: 'Star 7' }).click()
    await m.getByRole('button', { name: `Star ${round}`, exact: true }).click()
    await human()
    await m.getByRole('link', { name: 'Home' }).click()
    await m.getByRole('button', { name: 'Compose' }).click()
    await m.getByLabel('To').pressSequentially(`team${round}@example.com`, { delay: 15 })
    await m.getByLabel('Subject').click()
    await m.getByLabel('Subject').pressSequentially(`Weekly report ${round}`, { delay: 15 })
    await m.getByLabel('Body').click()
    await m.getByLabel('Body').pressSequentially('All good, numbers attached.', { delay: 10 })
    await m.getByRole('button', { name: 'Next' }).click()
    await m.getByRole('link', { name: 'Back to inbox' }).click() // appears only after the delayed navigation
    await m.getByRole('button', { name: 'Star 12' }).click()
    await m.getByRole('link', { name: 'Settings' }).click()
    await m.getByLabel('Theme').focus() // real key presses: script-made changes are (rightly) not mirrored
    for (let i = 0; i < round; i++) await m.keyboard.press('ArrowDown') // light → dark (round 1) / auto (round 2)
    await m.getByLabel('Newsletter').click()
    await m.getByRole('button', { name: 'Apply' }).click()
    await m.waitForURL('**/home?saved=1')
    await human()
  }

  // Every tile must end with exactly the master's history (pages seen, stars, sends, settings).
  const history = (pid: string) => site.events.filter((e) => e.pid === pid).map((e) => e.what)
  const want = history(ids[0])
  expect(want.length).toBeGreaterThan(20)
  for (const id of ids.slice(1)) {
    await expect.poll(() => history(id), { timeout: 30_000, message: `tile ${id} history` }).toEqual(want)
  }

  // How far behind did each tile get? Compare each event's time with the master's same event.
  const lag: number[] = []
  const masterEvents = site.events.filter((e) => e.pid === ids[0])
  for (const id of ids.slice(1)) {
    const mine = site.events.filter((e) => e.pid === id)
    mine.forEach((e, i) => {
      const ms = e.t - masterEvents[i].t
      lag.push(ms)
      if (ms > 1000) console.log(`slow: ${ms} ms  ${e.what}  (tile ${ids.indexOf(id) + 1})`)
    })
  }
  lag.sort((a, b) => a - b)
  const p = (q: number) => lag[Math.min(lag.length - 1, Math.floor(q * lag.length))]
  console.log(`tile lag behind master (ms): p50 ${p(0.5)}  p95 ${p(0.95)}  max ${lag[lag.length - 1]}  (${lag.length} events)`)
  const problems = await win.locator('[data-session] [role="status"]').allInnerTexts()
  expect(problems, 'no tile reported a problem').toEqual([])
  expect(p(0.95)).toBeLessThan(1000)

  await app.close()
  site.close()
})
