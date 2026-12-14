import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test'

/** A fresh, throwaway data folder so tests never touch real profiles. */
export const newDataDir = (): string => mkdtempSync(join(tmpdir(), 'zync-test-'))

export async function launchApp(
  dataDir = newDataDir(),
  env: Record<string, string> = {}
): Promise<{ app: ElectronApplication; win: Page; dataDir: string }> {
  // ZYNC_E2E_EXECUTABLE: test the packaged app instead of the dev build (scripts/test-packaged.mjs).
  const packaged = process.env['ZYNC_E2E_EXECUTABLE']
  // Packaged builds encrypt cookies with the OS keyring. Tests use Chromium's built-in store so parallel
  // launches don't queue on the keyring (and don't fill yours); ZYNC_E2E_KEYRING=1 tests the real one.
  const store = packaged && !process.env['ZYNC_E2E_KEYRING'] ? ['--password-store=basic'] : []
  const app = await electron.launch({
    ...(packaged ? { executablePath: packaged, args: store } : { args: [resolve(__dirname, '../..')] }),
    env: { ...process.env, ZYNC_USER_DATA: dataDir, ...env }
  })
  const win = await shellWindow(app)
  await win.locator('[data-session], [data-terms]').first().waitFor()
  if (await win.locator('[data-terms]').isVisible()) await acceptTerms(win)
  await win.locator('[data-session]').first().waitFor()
  return { app, win, dataDir }
}

/** First launch: tick the box and accept the Terms of Service. */
export async function acceptTerms(win: Page): Promise<void> {
  await win.getByRole('checkbox', { name: /agree to the Terms/ }).check()
  await win.getByRole('button', { name: 'Accept and continue' }).click()
}

/** The app's own UI page. Restored tile views are pages too, so pick by URL. */
async function shellWindow(app: ElectronApplication): Promise<Page> {
  const isShell = (p: Page): boolean => p.url().endsWith('/renderer/index.html')
  for (;;) {
    const found = app.windows().find(isShell)
    if (found) return found
    await app.waitForEvent('window', { timeout: 10_000 })
  }
}

/** Profile ids in grid order, read from the tiles. */
export const profileIds = (win: Page): Promise<string[]> =>
  win.locator('[data-session]').evaluateAll((els) => els.map((e) => e.getAttribute('data-session')!))

/** Title of the page currently shown by a profile's browser view. */
export const titleOf = (app: ElectronApplication, profileId: string): Promise<string | undefined> =>
  app.evaluate(
    ({ webContents }, id) =>
      webContents
        .getAllWebContents()
        .find((w) => w.session.storagePath?.includes(`profile-${id}`))
        ?.getTitle(),
    profileId
  )

/** Make the next confirm dialog answer with the given button index. */
export const answerNextDialog = (app: ElectronApplication, button: number): Promise<void> =>
  app.evaluate(({ dialog }, b) => {
    const original = dialog.showMessageBox
    dialog.showMessageBox = async () => {
      dialog.showMessageBox = original
      return { response: b, checkboxChecked: false }
    }
  }, button)

export async function go(win: Page, profileId: string, url: string): Promise<void> {
  const address = win.locator(`[data-session="${profileId}"] input[aria-label$="address"]`)
  await address.fill(url)
  await address.press('Enter')
}

/** Save profile settings through the same IPC the settings panel uses. */
export async function updateProfile(win: Page, id: string, patch: Record<string, unknown>): Promise<void> {
  const res = await win.evaluate(([i, p]) => window.zync.profiles.update(i as string, p as never), [id, patch] as const)
  if (!res.ok) throw new Error(res.error)
}

/** Run JS in a profile's tile page. */
export const evalIn = <T>(app: ElectronApplication, profileId: string, js: string): Promise<T> =>
  app.evaluate(
    ({ webContents }, [id, code]) =>
      webContents
        .getAllWebContents()
        .find((w) => w.session.storagePath?.includes(`profile-${id}`))!
        .executeJavaScript(code),
    [profileId, js] as const
  ) as Promise<T>

/** Playwright page for a profile's tile: tag the tile's document from the main process, then find that page. */
export async function tilePage(app: ElectronApplication, profileId: string): Promise<Page> {
  const tag = (): Promise<unknown> =>
    evalIn(app, profileId, `document.documentElement.dataset.zyncTile = ${JSON.stringify(profileId)}`).catch(() => null)
  const tagOf = (p: Page): Promise<string> =>
    Promise.race([
      p.evaluate(() => document.documentElement.dataset['zyncTile'] ?? '').catch(() => ''),
      new Promise<string>((r) => setTimeout(() => r(''), 1000))
    ])
  for (let i = 0; i < 150; i++) { // up to 15 s: a profile's first page load is slow on busy CI machines
    await tag()
    for (const p of app.windows()) if (p.url().startsWith('http') && (await tagOf(p)) === profileId) return p
    await new Promise((r) => setTimeout(r, 100))
  }
  const seen = await Promise.all(app.windows().map(async (p) => `${p.url()} [${await tagOf(p)}]`))
  throw new Error(`No tile page for ${profileId}. Pages: ${seen.join(', ')}`)
}
