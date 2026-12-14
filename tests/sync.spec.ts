import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test, expect } from '@playwright/test'
import { evalIn, go, launchApp, profileIds, tilePage, updateProfile } from './fixtures/app'

/**
 * A small web app that looks different per account (variant cookie):
 *  A: plain ids. B: generated ids, extra wrappers, form appears late. C: has no Save button.
 */
function startSite(): Promise<{ url: string; close: () => void }> {
  const form = (v: string) => {
    const id = (base: string) => (v === 'B' ? `${base}-${Math.floor(Math.random() * 9e5 + 1e5)}` : base)
    const e = id('email')
    const pl = id('plan')
    const body = `
      ${v === 'B' ? '<div class="banner"><button type="button">Cancel</button></div>' : ''}
      <form id="f" onsubmit="event.preventDefault(); save()">
        <div class="${v === 'B' ? 'row wrap' : 'row'}">
          <label for="${e}">Email</label><input id="${e}" name="email">
        </div>
        <label for="${pl}">Plan</label>
        <select id="${pl}" name="plan"><option value="free">Free</option><option value="pro">Pro</option></select>
        <label><input type="checkbox" name="agree"> I agree</label>
        <button type="button" id="count" onclick="this.dataset.n = (+this.dataset.n || 0) + 1">Count</button>
        ${v === 'C' ? '' : `<button type="submit" class="${v === 'B' ? 'btn primary' : 'btn'}">Save</button>`}
      </form>
      <pre id="out"></pre>`
    const render = v === 'B' ? `setTimeout(() => (document.querySelector('main').innerHTML = ${JSON.stringify(body)}), 400)` : ''
    return `<!doctype html><title>Form</title><main>${v === 'B' ? '' : body}</main>
      <script>
        ${render}
        function save() {
          const f = document.getElementById('f')
          document.getElementById('out').textContent = JSON.stringify({ email: f.email.value, plan: f.plan.value, agree: f.agree.checked })
        }
      </script>`
  }

  const server: Server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x')
    const v = /variant=(\w)/.exec(req.headers.cookie ?? '')?.[1] ?? 'A'
    const html = (body: string, headers: Record<string, string> = {}) =>
      res.writeHead(200, { 'content-type': 'text/html', ...headers }).end(body)
    if (u.pathname === '/mark') {
      return html('<title>marked</title>', {
        'set-cookie': [`pid=${u.searchParams.get('pid')}; path=/`, `variant=${u.searchParams.get('v')}; path=/`] as unknown as string
      })
    }
    if (u.pathname === '/app') return html(`<!doctype html><title>App</title><nav><a href="/app/form">Open form</a></nav>`)
    if (u.pathname === '/app/form') return html(form(v))
    res.writeHead(404).end()
  })
  return new Promise((r) =>
    server.listen(0, '127.0.0.1', () =>
      r({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() })
    )
  )
}

test('master actions are repeated in every tile, adapted to each account', async () => {
  const site = await startSite()
  const { app, win } = await launchApp(undefined, { ZYNC_SYNC_TIMEOUT_MS: '1500' })
  const [p1, p2, p3, p4] = await profileIds(win)
  const variants: Record<string, string> = { [p1]: 'A', [p2]: 'B', [p3]: 'A', [p4]: 'C' }
  for (const p of [p1, p2, p3, p4]) await go(win, p, `${site.url}/mark?pid=${p}&v=${variants[p]}`)
  // Each account's cookies must be set before sync navigation replaces these pages.
  for (const p of [p1, p2, p3, p4]) await expect.poll(() => evalIn(app, p, 'document.title'), { timeout: 15_000 }).toBe('marked')
  await updateProfile(win, p1, { variables: { email: 'master@a.test' } })
  await updateProfile(win, p2, { variables: { email: 'second@b.test' } })

  const urlOf = (p: string) => evalIn<string>(app, p, 'location.pathname')
  const out = (p: string) => evalIn<string>(app, p, 'document.getElementById("out")?.textContent ?? ""')

  // Sync on; the master's address bar drives every tile.
  await win.getByRole('switch', { name: 'Sync' }).click()
  await expect(win.getByRole('switch', { name: 'Sync' })).toHaveAttribute('aria-checked', 'true')
  await go(win, p1, `${site.url}/app`)
  for (const p of [p2, p3, p4]) await expect.poll(() => urlOf(p)).toBe('/app')

  const master = await tilePage(app, p1)

  // Link click → every tile follows.
  await master.getByRole('link', { name: 'Open form' }).click()
  for (const p of [p2, p3, p4]) await expect.poll(() => urlOf(p)).toBe('/app/form')

  // Page scripts can't trigger sync (untrusted events are ignored).
  await master.evaluate(() => (document.getElementById('count') as HTMLButtonElement).click())

  // Type, choose, tick, save, the way a person would.
  await master.getByLabel('Email').fill('master@a.test')
  await master.getByLabel('Plan').focus()
  await master.keyboard.press('ArrowDown') // Free → Pro, a real change event
  await master.getByLabel('I agree').check()
  await master.getByRole('button', { name: 'Save' }).click()

  const saved = (email: string) => JSON.stringify({ email, plan: 'pro', agree: true })
  await expect.poll(() => out(p1)).toBe(saved('master@a.test'))
  await expect.poll(() => out(p2)).toBe(saved('second@b.test')) // own variable, different ids, late form
  await expect.poll(() => out(p3)).toBe(saved('master@a.test')) // no variable → master's text
  // Account C has no Save button: reported, not guessed.
  try {
    await expect(win.locator(`[data-session="${p4}"]`).getByRole('status')).toContainText('Not found', { timeout: 10_000 })
  } catch (e) {
    // Diagnose from CI annotations: what every tile reported, and what C's page looks like.
    await win.getByRole('button', { name: /^Activity/ }).click()
    const log = await win.getByRole('region', { name: 'Activity' }).innerText().catch(() => '?')
    const page = await evalIn<string>(app, p4, 'location.pathname + " | " + document.body.innerText.slice(0, 200)').catch(() => '?')
    throw new Error(`${(e as Error).message}\n--- activity ---\n${log}\n--- tile C ---\n${page}`)
  }
  expect(await out(p4)).toBe('')

  for (const p of [p2, p3]) expect(await evalIn(app, p, 'document.getElementById("count").dataset.n ?? "none"')).toBe('none')

  // Sync off: nothing is repeated.
  await win.getByRole('switch', { name: 'Sync' }).click()
  await master.getByRole('button', { name: 'Count' }).click()
  await new Promise((r) => setTimeout(r, 800))
  for (const p of [p2, p3]) expect(await evalIn(app, p, 'document.getElementById("count").dataset.n ?? "none"')).toBe('none')
  // Master's own counter: 1 from the page-script click + 1 real click.
  expect(await evalIn(app, p1, 'document.getElementById("count").dataset.n')).toBe('2')

  await app.close()
  site.close()
})
