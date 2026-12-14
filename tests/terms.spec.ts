import { test, expect, _electron as electron } from '@playwright/test'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { acceptTerms, go, launchApp, newDataDir, profileIds, titleOf } from './fixtures/app'
import { startFixtureServer } from './fixtures/server'

/** Launch without the fixture's automatic acceptance. */
async function launchRaw(dataDir: string) {
  const packaged = process.env['ZYNC_E2E_EXECUTABLE']
  const app = await electron.launch({
    ...(packaged
      ? { executablePath: packaged, args: process.env['ZYNC_E2E_KEYRING'] ? [] : ['--password-store=basic'] }
      : { args: [resolve(__dirname, '..')] }),
    env: { ...process.env, ZYNC_USER_DATA: dataDir }
  })
  const win = await app.firstWindow()
  await win.locator('[data-terms]').waitFor()
  return { app, win }
}

const views = (app: Awaited<ReturnType<typeof launchRaw>>['app']) =>
  app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((w) => w.session.storagePath?.includes('profile-')).length)

test('terms must be accepted before anything loads; acceptance is remembered', async () => {
  const site = await startFixtureServer({ '/hello': '<title>hello</title>hi' })
  const dataDir = newDataDir()
  const first = await launchRaw(dataDir)
  const { win } = first

  await expect(win.getByRole('heading', { name: 'Welcome to Zync' })).toBeVisible()
  await expect(win.locator('[aria-label="Terms of Service"]')).toContainText('Your responsibility for accounts and websites')
  await expect(win.locator('[data-session]')).toHaveCount(0)
  await expect(win.getByRole('button', { name: 'Accept and continue' })).toBeDisabled()
  await acceptTerms(win)
  await expect(win.locator('[data-session]')).toHaveCount(4)
  const [p1] = await profileIds(win)
  await go(win, p1, `${site.url}/hello`)
  await expect.poll(() => titleOf(first.app, p1)).toBe('hello')
  await first.app.close()

  // Accepted: the next launch goes straight to the app.
  const again = await launchApp(dataDir)
  await expect(again.win.locator('[data-terms]')).toHaveCount(0)
  await again.app.close()

  // New terms version (simulated): asked again, and the saved page is NOT loaded until accepted.
  const db = new DatabaseSync(join(dataDir, 'zync.db'))
  db.prepare("UPDATE settings SET value = '0' WHERE key = 'termsAccepted'").run()
  db.close()
  const third = await launchRaw(dataDir)
  await third.win.waitForTimeout(1000)
  expect(await views(third.app)).toBe(0)
  await acceptTerms(third.win)
  await expect.poll(() => titleOf(third.app, p1)).toBe('hello')
  await third.app.close()
  await site.close()
})

test('declining quits the app', async () => {
  const { app, win } = await launchRaw(newDataDir())
  const closed = new Promise<void>((r) => app.process().once('exit', () => r()))
  await win.getByRole('button', { name: 'Decline and quit' }).click()
  await closed
})
