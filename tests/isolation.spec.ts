import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect } from '@playwright/test'
import { answerNextDialog, go, launchApp, profileIds, titleOf } from './fixtures/app'
import { startFixtureServer } from './fixtures/server'

// Each /set-X page stores X in a cookie and in localStorage; /read shows both.
const setPage = (v: string) =>
  `<!doctype html><script>document.cookie="who=${v}; max-age=86400; path=/";localStorage.setItem("who","${v}");document.title="set ${v}"</script>`
const readPage = `<!doctype html><script>document.title="cookie="+document.cookie+"|ls="+localStorage.getItem("who")</script>`

test.describe('profile isolation', () => {
  let site: Awaited<ReturnType<typeof startFixtureServer>>
  test.beforeAll(async () => {
    site = await startFixtureServer({ '/set-A': setPage('A'), '/set-B': setPage('B'), '/read': readPage })
  })
  test.afterAll(() => site.close())

  test('cookies and localStorage never leak between profiles', async () => {
    const { app, win } = await launchApp()
    const [p1, p2, p3] = await profileIds(win)

    await go(win, p1, `${site.url}/set-A`)
    await go(win, p2, `${site.url}/set-B`)
    await expect.poll(() => titleOf(app, p1)).toBe('set A')
    await expect.poll(() => titleOf(app, p2)).toBe('set B')

    for (const p of [p1, p2, p3]) await go(win, p, `${site.url}/read`)
    await expect.poll(() => titleOf(app, p1)).toBe('cookie=who=A|ls=A')
    await expect.poll(() => titleOf(app, p2)).toBe('cookie=who=B|ls=B')
    await expect.poll(() => titleOf(app, p3)).toBe('cookie=|ls=null')

    await app.close()
  })

  test('profiles keep their data, name and page across restarts', async () => {
    const first = await launchApp()
    const [p1] = await profileIds(first.win)
    await go(first.win, p1, `${site.url}/set-A`)
    await expect.poll(() => titleOf(first.app, p1)).toBe('set A')
    await go(first.win, p1, `${site.url}/read`)
    await expect.poll(() => titleOf(first.app, p1)).toBe('cookie=who=A|ls=A')

    await first.win.getByText('Profile 1', { exact: true }).dblclick()
    await first.win.getByLabel('Profile name').fill('Client A')
    await first.win.getByLabel('Profile name').press('Enter')
    await expect(first.win.getByText('Client A', { exact: true })).toBeVisible()
    await first.app.close()

    const second = await launchApp(first.dataDir)
    expect(await profileIds(second.win)).toContain(p1)
    await expect(second.win.getByText('Client A', { exact: true })).toBeVisible()
    // Last page is restored and the cookie survived.
    await expect.poll(() => titleOf(second.app, p1)).toBe('cookie=who=A|ls=A')
    await second.app.close()
  })

  test('deleting a profile wipes its data; cancelling keeps it', async () => {
    const { app, win, dataDir } = await launchApp()
    const [p1] = await profileIds(win)
    await go(win, p1, `${site.url}/set-A`)
    await expect.poll(() => titleOf(app, p1)).toBe('set A')

    await answerNextDialog(app, 1) // Cancel
    expect(await win.evaluate((id) => window.zync.profiles.remove(id), p1)).toBe(false)
    await expect(win.locator('[data-session]')).toHaveCount(4)

    await answerNextDialog(app, 0) // Delete
    expect(await win.evaluate((id) => window.zync.profiles.remove(id), p1)).toBe(true)
    await expect(win.locator('[data-session]')).toHaveCount(3)
    expect(await profileIds(win)).not.toContain(p1)
    const folder = join(dataDir, 'Partitions', `profile-${p1}`)
    await app.close()

    // Windows may keep the folder locked while Zync runs; it must be gone after the next start.
    if (existsSync(folder)) {
      const again = await launchApp(dataDir)
      await expect.poll(() => existsSync(folder)).toBe(false)
      await again.app.close()
    }
    expect(existsSync(folder)).toBe(false)
  })
})
