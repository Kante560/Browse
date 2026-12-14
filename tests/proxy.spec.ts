import { test, expect } from '@playwright/test'
import { go, launchApp, profileIds, titleOf, updateProfile } from './fixtures/app'
import { GEO_URL, startFakeProxy, type FakeProxy } from './fixtures/proxy'

const SITE = 'http://site.zync.test/' // does not exist: only a proxy can answer it
/** What a direct (un-proxied) load of SITE fails with: unknown host, or no network at all. */
const DIRECT_FAIL = /ERR_(NAME_NOT_RESOLVED|INTERNET_DISCONNECTED)/

test.describe('proxy per profile', () => {
  let a: FakeProxy
  let b: FakeProxy
  test.beforeAll(async () => {
    a = await startFakeProxy('A')
    b = await startFakeProxy('B', { user: 'alice', pass: 's3cret', geo: { ip: '203.0.113.7', country: 'DE', timezone: 'Europe/Berlin' } })
  })
  test.afterAll(async () => {
    await a.close()
    await b.close()
  })

  test('each profile exits through its own proxy; no proxy = direct', async () => {
    const { app, win } = await launchApp()
    const [p1, p2, p3] = await profileIds(win)
    await updateProfile(win, p1, { proxy: { scheme: 'http', host: '127.0.0.1', port: a.port } })
    await updateProfile(win, p2, { proxy: { scheme: 'http', host: '127.0.0.1', port: b.port, username: 'alice', password: 's3cret' } })

    for (const p of [p1, p2, p3]) await go(win, p, SITE)
    await expect.poll(() => titleOf(app, p1)).toBe('via A')
    await expect.poll(() => titleOf(app, p2)).toBe('via B') // login answered automatically
    await expect(win.locator(`[data-session="${p3}"]`)).toContainText(DIRECT_FAIL, { timeout: 15_000 })

    // WebRTC: proxied profiles may not send UDP around the proxy.
    const policies = await app.evaluate(({ webContents }, ids) =>
      ids.map((id) => webContents.getAllWebContents().find((w) => w.session.storagePath?.includes(`profile-${id}`))?.getWebRTCIPHandlingPolicy()),
      [p1, p3]
    )
    expect(policies).toEqual(['disable_non_proxied_udp', 'default_public_interface_only'])

    // Removing the proxy goes direct again.
    await updateProfile(win, p1, { proxy: null })
    await expect(win.locator(`[data-session="${p1}"]`)).toContainText(DIRECT_FAIL, { timeout: 15_000 })
    await app.close()
  })

  test('a wrong proxy password fails cleanly instead of retrying forever', async () => {
    const { app, win } = await launchApp()
    const [p1] = await profileIds(win)
    const before = b.rejected
    await updateProfile(win, p1, { proxy: { scheme: 'http', host: '127.0.0.1', port: b.port, username: 'alice', password: 'wrong' } })
    await go(win, p1, SITE)
    await expect(win.locator(`[data-session="${p1}"]`)).toContainText('Proxy login failed')
    expect(b.rejected - before).toBeLessThanOrEqual(2)
    await app.close()
  })

  test('settings panel: paste, test proxy, match location, save', async () => {
    const { app, win } = await launchApp(undefined, { ZYNC_GEO_URL: GEO_URL })
    const [p1] = await profileIds(win)

    await win.getByRole('button', { name: 'Profile 1 settings' }).click()
    const panel = win.getByRole('complementary', { name: 'Profile settings' })
    await panel.getByLabel('Proxy type').selectOption('http')
    await panel.getByLabel('Paste proxy').fill(`127.0.0.1:${b.port}:alice:s3cret`)
    await expect(panel.getByLabel('Proxy host')).toHaveValue('127.0.0.1')
    await expect(panel.getByLabel('Proxy port')).toHaveValue(String(b.port))

    await panel.getByRole('button', { name: 'Test proxy' }).click()
    await expect(panel.getByRole('status')).toContainText('Exit IP 203.0.113.7 · DE · Europe/Berlin')
    await panel.getByRole('button', { name: /Match timezone/ }).click()
    await expect(panel.getByLabel('Timezone')).toHaveValue('Europe/Berlin')
    await expect(panel.getByLabel('Language')).toHaveValue('de-DE')

    await panel.getByRole('button', { name: 'Save' }).click()
    await expect(panel).toBeHidden()
    await go(win, p1, SITE)
    await expect.poll(() => titleOf(app, p1)).toBe('via B')

    // Password stays in the main process.
    const profiles = await win.evaluate(() => window.zync.profiles.list())
    expect(JSON.stringify(profiles)).not.toContain('s3cret')
    expect(profiles[0].proxy).toMatchObject({ host: '127.0.0.1', username: 'alice', hasPassword: true })
    await app.close()
  })

  test('invalid settings are rejected with a message', async () => {
    const { app, win } = await launchApp()
    const [p1] = await profileIds(win)
    await win.getByRole('button', { name: 'Profile 1 settings' }).click()
    const panel = win.getByRole('complementary', { name: 'Profile settings' })
    await panel.getByLabel('Timezone').fill('Mars/Olympus')
    await panel.getByRole('button', { name: 'Save' }).click()
    await expect(panel.getByRole('alert')).toContainText('Unknown timezone')
    await expect(
      win.evaluate((id) => window.zync.profiles.update(id, { proxy: { scheme: 'socks5', host: 'h', port: 1, username: 'u' } }), p1)
    ).resolves.toMatchObject({ ok: false, error: expect.stringMatching(/SOCKS5/) })
    await app.close()
  })
})

test('timezone and language apply to headers and JS, across sites', async () => {
  const probe = `<!doctype html><script>
    document.title = JSON.stringify({
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      intl: Intl.DateTimeFormat().resolvedOptions().locale,
      lang: navigator.language,
      langs: navigator.languages,
      brands: navigator.userAgentData ? navigator.userAgentData.brands.length : -1,
      electron: /Electron|zync/i.test(navigator.userAgent),
      header: document.querySelector('meta').content
    })</script>`
  // Echo the Accept-Language request header into the page.
  const { createServer } = await import('node:http')
  const echo = createServer((req, res) =>
    res
      .writeHead(200, { 'content-type': 'text/html' })
      .end(probe.replace('<script>', `<meta content="${req.headers['accept-language'] ?? ''}"><script>`))
  )
  await new Promise<void>((r) => echo.listen(0, '127.0.0.1', r))
  const port = (echo.address() as { port: number }).port

  const { app, win } = await launchApp()
  const [p1, p2] = await profileIds(win)
  await updateProfile(win, p1, { timezone: 'Asia/Tokyo', locale: 'ja-JP' })

  const read = async (id: string) => {
    try {
      return JSON.parse((await titleOf(app, id)) ?? '{}')
    } catch {
      return {} // page still loading
    }
  }
  for (const host of ['127.0.0.1', 'localhost']) {
    await go(win, p1, `http://${host}:${port}/`)
    await go(win, p2, `http://${host}:${port}/`)
    // Saving the profile reloads its tile, so wait for a complete reading of the final page.
    await expect
      .poll(() => read(p1))
      .toMatchObject({ tz: 'Asia/Tokyo', intl: 'ja-JP', lang: 'ja-JP', langs: ['ja-JP', 'ja'], electron: false })
    const one = await read(p1)
    expect(one.header).toMatch(/^ja-JP,ja/)
    expect(one.brands).toBeGreaterThan(0) // client hints kept, not blanked

    await expect.poll(async () => (await read(p2)).electron).toBe(false)
    const two = await read(p2)
    expect(two.tz).not.toBe('Asia/Tokyo')
    expect(two.lang).not.toBe('ja-JP')
  }

  // Clearing the overrides returns to system values.
  await updateProfile(win, p1, { timezone: '', locale: '' })
  await expect.poll(async () => (await read(p1)).lang).not.toBe('ja-JP')

  await app.close()
  echo.close()
})
