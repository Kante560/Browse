import { test, expect } from '@playwright/test'
import { launchApp } from './fixtures/app'

test('app opens with 4 default profiles and can add up to 6', async () => {
  const { app, win } = await launchApp()

  await expect(win).toHaveTitle('Zync')
  await expect(win.locator('[data-session]')).toHaveCount(4)
  await expect(win.getByText('Profile 1', { exact: true })).toBeVisible()
  await expect(win.getByText(/Chromium \d+/)).toBeVisible()

  const add = win.getByRole('button', { name: '+ Profile' })
  await add.click()
  await expect(win.locator('[data-session]')).toHaveCount(5)
  await add.click()
  await expect(win.locator('[data-session]')).toHaveCount(6)
  await expect(add).toBeDisabled()
  await expect(win.getByText('6/6')).toBeVisible()

  await app.close()
})

test('layout choice is remembered', async () => {
  const { app, win, dataDir } = await launchApp()
  await win.getByRole('radio', { name: '1+N' }).click()
  await app.close()

  const second = await launchApp(dataDir)
  await expect(second.win.getByRole('radio', { name: '1+N' })).toHaveAttribute('aria-checked', 'true')
  await second.app.close()
})
