import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { app, type BrowserWindow } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { UpdateState } from '@shared/types'
import { log } from './log'

const CHECK_EVERY_MS = 4 * 60 * 60 * 1000
const FIRST_CHECK_MS = 15_000

/**
 * Background updates: download quietly, then offer "Restart to update" (also installs on quit).
 * Only in packaged builds that were built with an update feed (app-update.yml).
 */
export function startUpdater(getWindow: () => BrowserWindow | null): { install: () => void; state: () => UpdateState } {
  let state: UpdateState = { status: 'idle' }
  const set = (s: UpdateState): void => {
    state = s
    const win = getWindow()
    if (win && !win.isDestroyed()) win.webContents.send('update:state', s)
  }

  const feed = join(process.resourcesPath, 'app-update.yml')
  if (!app.isPackaged || process.env['ZYNC_DISABLE_UPDATES'] || !existsSync(feed)) {
    log.info('updates off', { packaged: app.isPackaged, feed: existsSync(feed) })
    return { install: () => {}, state: () => state }
  }

  autoUpdater.logger = { info: log.info, warn: log.warn, error: log.error, debug: log.debug }
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true

  autoUpdater.on('update-available', (i) => set({ status: 'downloading', version: i.version, percent: 0 }))
  autoUpdater.on('download-progress', (p) =>
    set({ status: 'downloading', version: 'version' in state ? state.version : undefined, percent: Math.round(p.percent) })
  )
  autoUpdater.on('update-downloaded', (i) => set({ status: 'ready', version: i.version }))
  autoUpdater.on('error', (e) => {
    log.warn('update check failed', e)
    // A failed check is not the user's problem; keep the UI quiet unless a download was underway.
    if (state.status === 'downloading') set({ status: 'idle' })
  })

  const check = (): void => void autoUpdater.checkForUpdates().catch((e) => log.warn('update check error', e))
  setTimeout(check, FIRST_CHECK_MS)
  setInterval(check, CHECK_EVERY_MS)

  return {
    install: () => {
      if (state.status === 'ready') autoUpdater.quitAndInstall()
    },
    state: () => state
  }
}
