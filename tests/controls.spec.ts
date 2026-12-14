import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { evalIn, go, launchApp, profileIds, tilePage } from './fixtures/app'

const counterPage = (title: string) => `<!doctype html><title>${title}</title>
  <button onclick="this.dataset.n = (+this.dataset.n || 0) + 1">Like</button>
  <button onclick="this.dataset.n = (+this.dataset.n || 0) + 1">Delete account</button>
  <button onclick="this.dataset.n = (+this.dataset.n || 0) + 1">Share</button>
  <a href="/page2">Next page</a>`

function startSite(): Promise<{ url: string; close: () => void }> {
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x')
    const html = (b: string, h: Record<string, string> = {}) => res.writeHead(200, { 'content-type': 'text/html', ...h }).end(b)
    if (u.pathname === '/mark') return html('<title>marked</title>', { 'set-cookie': `pid=${u.searchParams.get('pid')}; path=/` })
    if (u.pathname === '/page1') return html(counterPage('Page 1'))
    if (u.pathname === '/page2') return html(counterPage('Page 2'))
    res.writeHead(404).end()
  })
  return new Promise((r) =>
    server.listen(0, '127.0.0.1', () => r({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() }))
  )
}

const count = (app: ElectronApplication, id: string, label: string) =>
  evalIn<string>(app, id, `[...document.querySelectorAll('button')].find((b) => b.textContent === ${JSON.stringify(label)})?.dataset.n ?? '0'`)
const title = (app: ElectronApplication, id: string) => evalIn<string>(app, id, 'document.title')
const settle = () => new Promise((r) => setTimeout(r, 500))

async function setup() {
  const site = await startSite()
  const { app, win, dataDir } = await launchApp()
  const ids = await profileIds(win)
  for (const id of ids) await go(win, id, `${site.url}/mark?pid=${id}`)
  for (const id of ids) await expect.poll(() => title(app, id)).toBe('marked')
  await win.getByRole('switch', { name: 'Sync' }).click()
  await go(win, ids[0], `${site.url}/page1`)
  for (const id of ids) await expect.poll(() => title(app, id)).toBe('Page 1')
  const tile = (id: string) => win.locator(`[data-session="${id}"]`)
  return { site, app, win, ids, tile, dataDir, master: await tilePage(app, ids[0]) }
}

test('pause a tile, resume it, catch it up', async () => {
  const { site, app, win, ids, tile, master } = await setup()
  const [m, a, b] = ids

  await tile(a).getByRole('button', { name: /^Pause sync/ }).click()
  await expect(tile(a)).toContainText('PAUSED')
  await master.getByRole('button', { name: 'Like' }).click()
  await expect.poll(() => count(app, b, 'Like')).toBe('1')
  await settle()
  expect(await count(app, a, 'Like')).toBe('0') // paused: ignored

  // Master moves on while A is paused; A stays behind.
  await master.getByRole('link', { name: 'Next page' }).click()
  await expect.poll(() => title(app, b)).toBe('Page 2')
  expect(await title(app, a)).toBe('Page 1')

  // Resume + catch up: A joins the master's page and follows again.
  await tile(a).getByRole('button', { name: /^Resume sync/ }).click()
  await expect(tile(a)).not.toContainText('PAUSED')
  await win.getByRole('button', { name: 'Catch up' }).click()
  await expect.poll(() => title(app, a)).toBe('Page 2')
  await master.getByRole('button', { name: 'Share' }).click()
  await expect.poll(() => count(app, a, 'Share')).toBe('1')
  expect(await title(app, m)).toBe('Page 2')

  await app.close()
  site.close()
})

test('any tile can be the master', async () => {
  const { site, app, win, ids, tile, dataDir } = await setup()
  const [m, a, b] = ids
  await win.evaluate((id) => window.zync.sync.setMaster(id), a)
  await expect(tile(a)).toContainText('MASTER')
  await expect(tile(m)).not.toContainText('MASTER')

  const newMaster: Page = await tilePage(app, a)
  await newMaster.getByRole('button', { name: 'Like' }).click()
  for (const id of [m, b]) await expect.poll(() => count(app, id, 'Like')).toBe('1')

  // The old master no longer drives anything.
  const old = await tilePage(app, m)
  await old.getByRole('button', { name: 'Share' }).click()
  await settle()
  for (const id of [a, b]) expect(await count(app, id, 'Share')).toBe('0')

  // The choice is remembered across restarts.
  await app.close()
  const again = await launchApp(dataDir)
  await expect(again.win.locator(`[data-session="${a}"]`)).toContainText('MASTER')
  await again.app.close()
  site.close()
})

test('risky clicks wait for confirmation; later actions keep their order', async () => {
  const { site, app, win, ids, master } = await setup()
  const others = ids.slice(1)
  const bar = win.getByRole('alertdialog', { name: 'Confirm risky action' })

  // Skip: nothing repeated, and the click queued behind it still runs afterwards.
  await master.getByRole('button', { name: 'Delete account' }).click()
  await expect(bar).toContainText('“Delete account”')
  await expect(bar).toContainText(`Repeat it in ${others.length} tiles?`)
  await master.getByRole('button', { name: 'Like' }).click() // queued behind the question
  await settle()
  for (const id of others) expect(await count(app, id, 'Like')).toBe('0') // held, in order
  await bar.getByRole('button', { name: 'Skip' }).click()
  await expect(bar).toBeHidden()
  for (const id of others) await expect.poll(() => count(app, id, 'Like')).toBe('1')
  for (const id of others) expect(await count(app, id, 'Delete account')).toBe('0')
  expect(await count(app, ids[0], 'Delete account')).toBe('1') // the master's own click happened

  // Repeat: every tile does it.
  await master.getByRole('button', { name: 'Delete account' }).click()
  await bar.getByRole('button', { name: /^Repeat in/ }).click()
  for (const id of others) await expect.poll(() => count(app, id, 'Delete account')).toBe('1')

  // Confirmation can be turned off.
  await win.evaluate(() => window.zync.sync.confirmRisky(false))
  await master.getByRole('button', { name: 'Delete account' }).click()
  for (const id of others) await expect.poll(() => count(app, id, 'Delete account')).toBe('2')
  await expect(bar).toBeHidden()

  await app.close()
  site.close()
})

test('dry run highlights instead of acting', async () => {
  const { site, app, win, ids, tile, master } = await setup()
  const [, a, b] = ids
  await win.getByRole('switch', { name: 'Dry run' }).click()
  await master.getByRole('button', { name: 'Like' }).click()
  await expect(tile(a).getByRole('status')).toContainText('Dry run ✓')
  // The highlight is drawn in the tile; nothing was clicked.
  expect(await evalIn(app, a, '!!document.querySelector("zync-highlight")')).toBe(true)
  for (const id of [a, b]) expect(await count(app, id, 'Like')).toBe('0')

  // Navigation is previewed too, not performed.
  await master.getByRole('link', { name: 'Next page' }).click()
  await settle()
  expect(await title(app, a)).toBe('Page 1')

  // Off again: back to doing it for real.
  await win.getByRole('switch', { name: 'Dry run' }).click()
  await win.getByRole('button', { name: 'Catch up' }).click()
  await expect.poll(() => title(app, a)).toBe('Page 2')
  const m2 = await tilePage(app, ids[0])
  await m2.getByRole('button', { name: 'Like' }).click()
  await expect.poll(() => count(app, a, 'Like')).toBe('1')

  await app.close()
  site.close()
})
