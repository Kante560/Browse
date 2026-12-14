import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test, expect, type ElectronApplication } from '@playwright/test'
import { evalIn, go, launchApp, profileIds, tilePage } from './fixtures/app'

const page = (missing = false) => `<!doctype html><title>UI</title>
  <button onclick="this.dataset.n = (+this.dataset.n || 0) + 1">Like</button>
  <button onclick="this.dataset.n = (+this.dataset.n || 0) + 1">Launch</button>
  ${missing ? '' : '<button onclick="this.dataset.n = (+this.dataset.n || 0) + 1">Only here</button>'}
  <label>Note <input id="note"></label>`

function startSite(): Promise<{ url: string; close: () => void }> {
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x')
    const html = (b: string, h: Record<string, string> = {}) => res.writeHead(200, { 'content-type': 'text/html', ...h }).end(b)
    if (u.pathname === '/mark') return html('<title>marked</title>', { 'set-cookie': `pid=${u.searchParams.get('pid')}; path=/` })
    // The master's page has a button the others don't.
    if (u.pathname === '/ui') return html(page(!(req.headers.cookie ?? '').includes('master=1')))
    if (u.pathname === '/master') return html('<title>m</title>', { 'set-cookie': 'master=1; path=/' })
    res.writeHead(404).end()
  })
  return new Promise((r) =>
    server.listen(0, '127.0.0.1', () => r({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() }))
  )
}

const count = (app: ElectronApplication, id: string, label: string) =>
  evalIn<string>(app, id, `[...document.querySelectorAll('button')].find((b) => b.textContent === ${JSON.stringify(label)})?.dataset.n ?? '0'`)

async function setup() {
  const site = await startSite()
  const { app, win } = await launchApp(undefined, { ZYNC_SYNC_TIMEOUT_MS: '800' })
  const ids = await profileIds(win)
  for (const id of ids) await go(win, id, `${site.url}/mark?pid=${id}`)
  for (const id of ids) await expect.poll(() => evalIn(app, id, 'document.title'), { timeout: 15_000 }).toBe('marked')
  await go(win, ids[0], `${site.url}/master`)
  for (const id of ids) await expect.poll(() => evalIn(app, id, 'document.title')).not.toBe('')
  await win.getByRole('switch', { name: 'Sync' }).click()
  await go(win, ids[0], `${site.url}/ui`)
  for (const id of ids) await expect.poll(() => evalIn(app, id, 'document.title')).toBe('UI')
  return { site, app, win, ids, master: await tilePage(app, ids[0]) }
}

test('activity log shows each action and how every tile followed', async () => {
  const { site, app, win, master } = await setup()
  await win.getByRole('button', { name: 'Activity', exact: true }).click()
  const panel = win.getByRole('region', { name: 'Activity' })

  await master.getByRole('button', { name: 'Like' }).click()
  await master.getByLabel('Note').click()
  await master.keyboard.type('hello there', { delay: 30 })
  await master.getByRole('button', { name: 'Only here' }).click()

  await expect(panel.getByText('Click “Like”')).toBeVisible()
  // Live typing is one entry, showing the final text.
  await expect(panel.getByText('Type “hello there” in “Note”')).toBeVisible()
  await expect(panel.getByText(/^Type “/)).toHaveCount(1)
  // A tile couldn't follow: visible in the log and as a count in the footer.
  const row = panel.getByRole('listitem').filter({ hasText: 'Click “Only here”' })
  await expect(row.getByLabel(/not found/).first()).toBeAttached()
  await expect(win.getByLabel(/with problems/)).toHaveText('1')
  // Successful rows carry timings.
  await expect(panel.getByRole('listitem').filter({ hasText: 'Click “Like”' })).toContainText(/\d+ ms/)

  await panel.getByRole('button', { name: 'Clear' }).click()
  await expect(panel.getByText('Click “Like”')).toBeHidden()
  await app.close()
  site.close()
})

test('an expanded tile keeps the hidden tiles in sync', async () => {
  const { site, app, win, ids, master } = await setup()
  await win.getByRole('button', { name: 'Expand Profile 1' }).click()
  await expect(win.locator('[data-session]')).toHaveCount(1)

  const t0 = Date.now()
  await master.getByRole('button', { name: 'Like' }).click()
  for (const id of ids.slice(1)) await expect.poll(() => count(app, id, 'Like'), { intervals: [20] }).toBe('1')
  expect(Date.now() - t0).toBeLessThan(3000) // functional check; exact speed is measured in latency.spec

  await win.getByRole('button', { name: 'Show all tiles' }).click()
  await expect(win.locator('[data-session]')).toHaveCount(4)
  await app.close()
  site.close()
})

test('sync settings: own risky words and the confirm switch', async () => {
  const { site, app, win, ids, master } = await setup()
  const bar = win.getByRole('alertdialog', { name: 'Confirm risky action' })

  await win.getByRole('button', { name: 'Sync settings' }).click()
  const drawer = win.getByRole('complementary', { name: 'Sync settings' })
  await drawer.getByLabel('Risky words').fill('launch\ndelete')
  await drawer.getByRole('button', { name: 'Save words' }).click()
  await expect(drawer.getByText('Saved')).toBeVisible()

  await master.getByRole('button', { name: 'Launch' }).click()
  await expect(bar).toContainText('“Launch”')
  await bar.getByRole('button', { name: 'Skip' }).click()

  await drawer.getByLabel('Confirm risky clicks').uncheck()
  await master.getByRole('button', { name: 'Launch' }).click()
  for (const id of ids.slice(1)) await expect.poll(() => count(app, id, 'Launch')).toBe('1')
  await expect(bar).toBeHidden()
  await app.close()
  site.close()
})

test('keyboard shortcuts are wired to the menu', async () => {
  const { site, app, win } = await setup()
  const press = (label: string) =>
    app.evaluate(({ Menu }, l) => {
      const find = (items: Electron.MenuItem[]): Electron.MenuItem | undefined =>
        items.map((i) => (i.label === l ? i : i.submenu ? find(i.submenu.items) : undefined)).find(Boolean)
      const item = find(Menu.getApplicationMenu()!.items)!
      item.click()
      return item.accelerator
    }, label)

  expect(await press('Dry run on/off')).toBe('CmdOrCtrl+Shift+D')
  await expect(win.getByRole('switch', { name: 'Dry run' })).toHaveAttribute('aria-checked', 'true')
  await press('Layout 1+N')
  await expect(win.getByRole('radio', { name: '1+N' })).toHaveAttribute('aria-checked', 'true')
  await press('Activity')
  await expect(win.getByRole('region', { name: 'Activity' })).toBeVisible()
  expect(await press('Sync on/off')).toBe('CmdOrCtrl+Shift+S')
  await expect(win.getByRole('switch', { name: 'Sync' })).toHaveAttribute('aria-checked', 'false')
  await app.close()
  site.close()
})
