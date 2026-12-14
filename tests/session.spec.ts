import { test, expect } from '@playwright/test'
import { go, launchApp, profileIds, titleOf } from './fixtures/app'
import { startFixtureServer } from './fixtures/server'

const page = (title: string, link = '') => `<!doctype html><title>${title}</title><h1>${title}</h1>${link}`

test('a tile loads a page and navigates back', async () => {
  const site = await startFixtureServer({
    '/': page('Fixture Home', '<a href="/two">next</a>'),
    '/two': page('Fixture Two')
  })
  const { app, win } = await launchApp()
  const [p1, p2] = await profileIds(win)
  const tile = win.locator(`[data-session="${p1}"]`)
  const address = tile.getByLabel('Profile 1 address')

  await go(win, p1, site.url.replace('http://', ''))
  await expect.poll(() => titleOf(app, p1), { timeout: 15_000 }).toBe('Fixture Home') // first load creates the profile; slow on busy CI
  await expect(address).toHaveValue(`${site.url}/`)

  // Navigate inside the page, then use the tile's Back button.
  await app.evaluate(({ webContents }) => {
    const wc = webContents.getAllWebContents().find((w) => w.getTitle() === 'Fixture Home')!
    return wc.executeJavaScript('document.querySelector("a").click()', true) // true = user gesture
  })
  await expect(address).toHaveValue(`${site.url}/two`)
  await tile.getByRole('button', { name: 'Back' }).click()
  await expect(address).toHaveValue(`${site.url}/`)

  // Other tiles are untouched.
  await expect(win.locator(`[data-session="${p2}"] input[aria-label$="address"]`)).toHaveValue('')

  await app.close()
  await site.close()
})

test('unreachable address shows an error in the tile', async () => {
  const { app, win } = await launchApp()
  const [, p2] = await profileIds(win)
  await go(win, p2, 'http://127.0.0.1:1')
  await expect(win.locator(`[data-session="${p2}"]`)).toContainText(/ERR_[A-Z_]+/)
  await app.close()
})
