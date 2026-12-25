import { test, expect, _electron as electron, type Page } from '@playwright/test'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { WebSocketServer, type WebSocket } from 'ws'
import type { ClientMessage, DenyReason, ServerMessage } from '../admin/shared/protocol'
import { acceptTerms, go, newDataDir, profileIds, titleOf } from './fixtures/app'
import { startFixtureServer } from './fixtures/server'

// A shipped build ignores ZYNC_SERVER_URL on purpose, so this can only run on the dev build.
test.skip(!!process.env['ZYNC_E2E_EXECUTABLE'], 'dev build only')

const KEY = 'zync_test'

/** Stand-in for the admin server that can go away and come back on the same port. */
async function fakeServer() {
  const seen: ClientMessage[] = []
  let deny: DenyReason | null = null
  let client: WebSocket | null = null
  let wss: WebSocketServer
  let port = 0
  const send = (m: ServerMessage): void => client?.send(JSON.stringify(m))
  const up = async (): Promise<void> => {
    wss = new WebSocketServer({ port, host: '127.0.0.1' })
    await new Promise((r) => wss.once('listening', r))
    port = (wss.address() as AddressInfo).port
    wss.on('connection', (ws) => {
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw)) as ClientMessage
        seen.push(m)
        client = ws
        if (m.type === 'report') return send({ type: 'ack' })
        if (m.type !== 'hello') return
        const reason = deny ?? (m.key === KEY ? null : 'unknown_key')
        if (!reason) return send({ type: 'welcome', sessionId: 's', name: 'Ada', reportEverySec: 1 })
        send({ type: 'denied', reason })
        ws.close(4003)
      })
    })
  }
  const down = async (): Promise<void> => {
    wss.clients.forEach((c) => c.terminate())
    await new Promise((r) => wss.close(r))
  }
  await up()
  return {
    url: `http://localhost:${port}`,
    seen,
    up,
    down,
    send,
    close: (code: number) => client?.close(code),
    deny: (r: DenyReason | null) => (deny = r)
  }
}

async function launch(url: string, dataDir: string, env: Record<string, string> = {}) {
  const app = await electron.launch({
    args: [resolve(__dirname, '..')],
    env: { ...process.env, ZYNC_USER_DATA: dataDir, ZYNC_SERVER_URL: url, ...env }
  })
  const win = await app.firstWindow()
  return { app, win }
}

const heading = (win: Page, name: string | RegExp) => win.getByRole('heading', { name })
const tiles = (win: Page) => win.locator('[data-session]')
const pages = (app: Awaited<ReturnType<typeof launch>>['app']) =>
  app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((w) => w.session.storagePath?.includes('profile-')).length)

async function signIn(win: Page, key = KEY): Promise<void> {
  await win.getByLabel('Access key').fill(key)
  await win.getByRole('button', { name: 'Continue' }).click()
}

test('key, message, disconnect, block and revoke', async () => {
  const server = await fakeServer()
  const site = await startFixtureServer({ '/secret-page': '<title>hello</title>hi' })
  const { app, win } = await launch(server.url, newDataDir())

  // Nothing is sent before the terms are accepted.
  await win.locator('[data-terms]').waitFor()
  await win.waitForTimeout(500)
  expect(server.seen).toEqual([])
  await acceptTerms(win)

  await signIn(win, 'zync_wrong')
  await expect(win.getByRole('alert')).toContainText('isn’t valid')
  await expect(tiles(win)).toHaveCount(0)
  await signIn(win)
  await expect(tiles(win)).toHaveCount(4)
  await expect(win.locator('footer')).toContainText('Signed in as Ada')

  const [p1] = await profileIds(win)
  await go(win, p1, `${site.url}/secret-page`)
  await expect.poll(() => titleOf(app, p1)).toBe('hello')

  // Reports carry the agreed fields and nothing about the page.
  await expect.poll(() => server.seen.filter((m) => m.type === 'report').length).toBeGreaterThan(2)
  const report = server.seen.findLast((m) => m.type === 'report')!
  expect(Object.keys(report).sort()).toEqual(['failed', 'ok', 'rtt', 'sync', 'tiles', 'type'])
  expect(JSON.stringify(server.seen)).not.toContain('secret-page')

  server.send({ type: 'message', text: 'Update tonight' })
  await expect(win.getByRole('alert')).toContainText('Update tonight')
  await win.getByRole('button', { name: 'Dismiss' }).click()
  await expect(win.getByRole('alert')).toHaveCount(0)

  // Disconnect closes the pages and does not reconnect by itself.
  const hellos = (): number => server.seen.filter((m) => m.type === 'hello').length
  server.send({ type: 'disconnected' })
  server.close(4001)
  await expect(heading(win, /been disconnected/)).toBeVisible()
  await expect.poll(() => pages(app)).toBe(0)
  const before = hellos()
  await win.waitForTimeout(3000)
  expect(hellos()).toBe(before)
  await win.getByRole('button', { name: 'Reconnect' }).click()
  await expect.poll(() => titleOf(app, p1)).toBe('hello') // the last page comes back

  server.deny('blocked')
  server.send({ type: 'denied', reason: 'blocked' })
  await expect(heading(win, /blocked/)).toBeVisible()
  await expect.poll(() => pages(app)).toBe(0)
  await win.getByRole('button', { name: 'Try again' }).click()
  await expect(heading(win, /blocked/)).toBeVisible()
  server.deny(null)
  await win.getByRole('button', { name: 'Try again' }).click()
  await expect(tiles(win)).toHaveCount(4)

  server.send({ type: 'denied', reason: 'revoked' })
  await expect(heading(win, 'Enter your access key')).toBeVisible()
  await expect(win.getByRole('alert')).toContainText('no longer works')

  await app.close()
  await server.down()
  await site.close()
})

test('an outage: keeps working, survives a restart, locks after the grace period, recovers by itself', async () => {
  const server = await fakeServer()
  const dataDir = newDataDir()
  const first = await launch(server.url, dataDir)
  await acceptTerms(first.win)
  await signIn(first.win)
  await expect(tiles(first.win)).toHaveCount(4)

  await server.down()
  await expect(first.win.locator('footer')).toContainText('works until')
  await expect(tiles(first.win)).toHaveCount(4)
  await first.app.close()

  // Restarted during the outage: still inside the 24 h.
  const second = await launch(server.url, dataDir)
  await expect(tiles(second.win)).toHaveCount(4)
  await second.app.close()

  // Same, with the grace period long gone.
  const third = await launch(server.url, dataDir, { ZYNC_GRACE_MS: '1' })
  await expect(heading(third.win, /reach the Zync server/)).toBeVisible()
  expect(await pages(third.app)).toBe(0)
  await server.up()
  await expect(tiles(third.win)).toHaveCount(4, { timeout: 15_000 })
  await third.app.close()
  await server.down()
})

test('going offline after a disconnect or block gives no grace period', async () => {
  const server = await fakeServer()
  const dataDir = newDataDir()
  const first = await launch(server.url, dataDir)
  await acceptTerms(first.win)
  await signIn(first.win)
  await expect(tiles(first.win)).toHaveCount(4)
  server.send({ type: 'denied', reason: 'blocked' })
  await expect(heading(first.win, /blocked/)).toBeVisible()
  await first.app.close()

  await server.down()
  const second = await launch(server.url, dataDir)
  await expect(heading(second.win, /reach the Zync server/)).toBeVisible()
  await expect(tiles(second.win)).toHaveCount(0)
  await second.app.close()
})
