import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, Menu, powerMonitor, shell, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { isValidLocale, isValidTimezone } from '@shared/geo'
import { DEFAULT_RISKY_WORDS } from '@shared/guard'
import { ISSUES_URL, TERMS_URL, TERMS_VERSION } from '@shared/terms'
import { validateProxy } from '@shared/proxy'
import { MAX_VARIABLES, VARIABLE_KEY } from '@shared/variables'
import type {
  AccessState,
  AppInfo,
  LayoutId,
  Profile,
  ProfilePatch,
  ProxyCheckResult,
  ProxyConfig,
  ProxyInput,
  ProxyScheme,
  Rect,
  SessionCommand
} from '@shared/types'
import { Access, newDeviceId } from './access'
import { ProxyAuth } from './auth'
import { cleanUserAgent, registerProbeScheme } from './identity'
import { ProfileStore } from './profiles'
import { checkProxy } from './proxyCheck'
import { keychainCipher } from './secrets'
import { partitionFor, SessionHost, type ProfileNet } from './sessions'
import { isTileAction, SyncEngine } from './sync'
import { installCrashLogging, log, logFile } from './log'
import { startUpdater } from './updater'

// Tests (and power users) can point Zync at a separate data folder.
if (process.env['ZYNC_USER_DATA']) app.setPath('userData', process.env['ZYNC_USER_DATA'])

// One Zync at a time per data folder: two would fight over the same profiles and database.
if (!app.requestSingleInstanceLock()) {
  app.quit()
  process.exit(0)
}
app.on('second-instance', () => {
  if (!mainWindow) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.focus()
})

installCrashLogging()

// Linux: Chromium probes VA-API for hardware video decode and logs
// "vaInitialize failed" on GPUs/drivers without it. Software decode is fine for v1.
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('disable-accelerated-video-decode')
  app.commandLine.appendSwitch('disable-accelerated-video-encode')
}

// Look like Chrome, not like "Electron/x" (many sites block or degrade unknown browsers).
app.userAgentFallback = cleanUserAgent(app.userAgentFallback)
registerProbeScheme()

const auth = new ProxyAuth()
app.on('login', auth.handle)

const DEFAULT_PROFILES = 4
const LAYOUTS: LayoutId[] = ['2x2', '3x2', '1+N']

let mainWindow: BrowserWindow | null = null
let sessions: SessionHost | null = null
let sync: SyncEngine | null = null
let updater: ReturnType<typeof startUpdater> | null = null
let store: ProfileStore
/** null = built without a server address: Zync works without an access key. */
let access: Access | null = null

/** Baked in at build time (electron.vite.config.ts). Only dev runs may override it. */
const SERVER_URL = (!app.isPackaged && process.env['ZYNC_SERVER_URL']) || __ZYNC_SERVER_URL__

function openStore(): ProfileStore {
  const s = new ProfileStore(join(app.getPath('userData'), 'zync.db'), keychainCipher)
  if (!s.getSetting('seeded')) {
    for (let i = 0; i < DEFAULT_PROFILES; i++) s.create()
    s.setSetting('seeded', '1')
  }
  return s
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    title: 'Zync',
    backgroundColor: '#0b0d12',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/app.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  })

  win.once('ready-to-show', () => win.show())

  // The app shell never navigates away; external links open in the system browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e) => e.preventDefault())

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (!app.isPackaged && devUrl) void win.loadURL(devUrl)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))

  mainWindow = win
  sessions = new SessionHost(win, auth, { onUrl: (id, url) => store.setLastUrl(id, url) })
  sync = new SyncEngine(
    sessions,
    () => store.list(),
    {
      state: (s) => {
        if (s.masterId) store.setSetting('masterId', s.masterId)
        if (!win.isDestroyed()) win.webContents.send('sync:state', s)
      },
      result: (r) => {
        if (!win.isDestroyed()) win.webContents.send('sync:result', r)
        if (r.kind === 'scroll') return
        if (r.status === 'ok') access?.countResult(true)
        else if (['not_found', 'ambiguous', 'blocked', 'error'].includes(r.status)) access?.countResult(false)
      },
      action: (a) => !win.isDestroyed() && win.webContents.send('sync:action', a)
    },
    {
      masterId: store.getSetting('masterId') ?? null,
      confirmRisky: store.getSetting('confirmRisky') !== '0',
      riskyWords: riskyWords()
    }
  )

  // Nothing is loaded until the current Terms of Service are accepted.
  if (termsAccepted()) begin()

  win.on('closed', () => {
    mainWindow = null
    sessions = null
    sync = null
    sessionsStarted = false
  })
  return win
}

let sessionsStarted = false

/** After the terms: sign in first if this build has a server, otherwise open right away. */
function begin(): void {
  access?.start()
  if (mayUse()) startSessions()
}

const accessState = (): AccessState => access?.state() ?? { status: 'off' }

/** True while pages may be open. */
const mayUse = (): boolean => termsAccepted() && ['off', 'open'].includes(accessState().status)

function openAccess(): Access {
  let deviceId = store.getSetting('deviceId')
  if (!deviceId) store.setSetting('deviceId', (deviceId = newDeviceId()))
  return new Access({
    serverUrl: SERVER_URL,
    version: app.getVersion(),
    graceMs: app.isPackaged ? undefined : Number(process.env['ZYNC_GRACE_MS']) || undefined,
    deviceId,
    load: () => {
      const v = store.getSetting('access')
      return v && keychainCipher.decrypt(v)
    },
    save: (v) => store.setSetting('access', keychainCipher.encrypt(v)),
    usage: () => ({ tiles: store.list().length, sync: !!sync?.state().enabled }),
    onState: (s) => {
      if (mayUse()) startSessions()
      else stopSessions()
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('access:state', s)
    },
    onMessage: (text) => mainWindow?.webContents.send('access:message', text)
  })
}

/** Close every page. Profiles, logins and the last page of each tile are kept. */
function stopSessions(): void {
  if (!sessionsStarted) return
  sessionsStarted = false
  sync?.setEnabled(false)
  sessions?.closeAll()
}

async function signOut(): Promise<void> {
  if (!access || !mainWindow || accessState().status === 'key') return
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'question',
    buttons: ['Sign out', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    message: 'Sign out of Zync?',
    detail: 'You need your access key to sign in again. Your profiles and logins stay on this computer.'
  })
  if (response === 0) access.signOut()
}

/** Apply each profile's proxy/identity, then restore its last page (or start page). */
function startSessions(): void {
  if (sessionsStarted || !sessions || !mayUse()) return
  sessionsStarted = true
  for (const p of store.list()) {
    void sessions.configure(p.id, netFor(p.id))
    const url = p.lastUrl || p.startUrl
    if (url) sessions.navigate(p.id, url)
  }
}

const termsAccepted = (): boolean => store.getSetting('termsAccepted') === TERMS_VERSION

function riskyWords(): string[] {
  try {
    const v = JSON.parse(store.getSetting('riskyWords') ?? 'null')
    return Array.isArray(v) && v.every((w) => typeof w === 'string') ? v : DEFAULT_RISKY_WORDS
  } catch {
    return DEFAULT_RISKY_WORDS
  }
}

function netFor(id: string): ProfileNet {
  const p = store.get(id)
  return { proxy: store.proxyConfig(id), timezone: p?.timezone ?? '', locale: p?.locale ?? '' }
}

function profilesChanged(): void {
  mainWindow?.webContents.send('profiles:changed', store.list())
  sync?.refresh()
}

async function deleteProfile(id: string): Promise<boolean> {
  const p = store.get(id)
  if (!p || !mainWindow) return false
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    buttons: ['Delete', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    message: `Delete "${p.name}"?`,
    detail: 'Its cookies, logins and saved site data are erased. This cannot be undone.'
  })
  if (response !== 0) return false

  sessions?.destroy(id)
  await sessions?.clearData(id)
  store.remove(id)
  // Remove the partition folder now, and again on the next start before anything loads:
  // Chromium may write the session back to disk at shutdown, and Windows locks its files while Zync runs.
  await wipePartition(id)
  setPendingWipes([...pendingWipes(), id])
  profilesChanged()
  return true
}

const partitionDir = (id: string): string =>
  join(app.getPath('userData'), 'Partitions', partitionFor(id).replace('persist:', ''))

async function wipePartition(id: string): Promise<boolean> {
  await rm(partitionDir(id), { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
  return !existsSync(partitionDir(id))
}

function pendingWipes(): string[] {
  try {
    const v = JSON.parse(store.getSetting('pendingWipes') ?? '[]')
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && isId(x)) : []
  } catch {
    return []
  }
}

const setPendingWipes = (ids: string[]): void => store.setSetting('pendingWipes', JSON.stringify(ids))

/** Finish deleting profiles whose folders were locked last time. */
async function finishPendingWipes(): Promise<void> {
  const left: string[] = []
  for (const id of pendingWipes()) if (!store.get(id) && !(await wipePartition(id))) left.push(id)
  setPendingWipes(left)
  if (left.length) log.warn('Could not remove deleted profile folders', left)
}

async function clearProfileData(id: string): Promise<boolean> {
  const p = store.get(id)
  if (!p || !mainWindow) return false
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    buttons: ['Clear data', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    message: `Clear all data for "${p.name}"?`,
    detail: 'Signs this profile out of every site and erases its cookies, storage and cache.'
  })
  if (response !== 0) return false
  await sessions?.clearData(id)
  return true
}

// --- IPC: only the app shell may call these ---------------------------------

const ID = /^[a-z0-9-]{1,40}$/
const COMMANDS: SessionCommand[] = ['back', 'forward', 'reload', 'stop']

function fromShell(e: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return !!mainWindow && e.sender === mainWindow.webContents
}

const isId = (v: unknown): v is string => typeof v === 'string' && ID.test(v)

function isRect(r: unknown): r is Rect {
  if (!r || typeof r !== 'object') return false
  const o = r as Record<string, unknown>
  return ['x', 'y', 'width', 'height'].every((k) => typeof o[k] === 'number' && Number.isFinite(o[k]))
}

const SCHEMES: ProxyScheme[] = ['http', 'https', 'socks5']

/** Proxy from the UI, type-checked. Returns an error message for bad input. */
function cleanProxy(v: unknown): ProxyInput | string {
  if (!v || typeof v !== 'object') return 'Invalid proxy'
  const o = v as Record<string, unknown>
  const p: ProxyInput = {
    scheme: o['scheme'] as ProxyScheme,
    host: String(o['host'] ?? '').trim(),
    port: Number(o['port']),
    username: typeof o['username'] === 'string' && o['username'] ? o['username'].slice(0, 256) : undefined,
    password: typeof o['password'] === 'string' ? o['password'].slice(0, 1024) : undefined
  }
  if (!SCHEMES.includes(p.scheme)) return 'Unknown proxy type'
  return validateProxy(p) ?? p
}

/** Keep only fields the UI may change, with sane types. Returns an error message for bad input. */
function cleanPatch(v: unknown): ProfilePatch | string {
  if (!v || typeof v !== 'object') return 'Invalid settings'
  const o = v as Record<string, unknown>
  const patch: ProfilePatch = {}
  if (typeof o['name'] === 'string') patch.name = o['name'].slice(0, 60)
  if (typeof o['color'] === 'string' && /^#[0-9a-f]{6}$/i.test(o['color'])) patch.color = o['color']
  if (typeof o['startUrl'] === 'string') patch.startUrl = o['startUrl'].trim().slice(0, 4096)
  if (typeof o['timezone'] === 'string') {
    const tz = o['timezone'].trim()
    if (tz && !isValidTimezone(tz)) return `Unknown timezone "${tz}"`
    patch.timezone = tz
  }
  if (typeof o['locale'] === 'string') {
    const loc = o['locale'].trim()
    if (loc && !isValidLocale(loc)) return `Unknown language "${loc}"`
    patch.locale = loc && Intl.getCanonicalLocales(loc)[0]
  }
  if (o['variables'] !== undefined) {
    const vars = o['variables']
    if (!vars || typeof vars !== 'object' || Array.isArray(vars)) return 'Invalid variables'
    const entries = Object.entries(vars as Record<string, unknown>)
    if (entries.length > MAX_VARIABLES) return `Up to ${MAX_VARIABLES} variables`
    const clean: Record<string, string> = {}
    for (const [k, v] of entries) {
      if (!VARIABLE_KEY.test(k)) return `Variable names use letters, digits, "_", "-" or "." ("${k.slice(0, 32)}")`
      if (typeof v !== 'string' || v.length > 1000) return `Invalid value for "${k}"`
      clean[k] = v
    }
    patch.variables = clean
  }
  if (o['proxy'] === null) patch.proxy = null
  else if (o['proxy'] !== undefined) {
    const p = cleanProxy(o['proxy'])
    if (typeof p === 'string') return p
    patch.proxy = p
  }
  return patch
}

function handle(channel: string, fn: (...args: unknown[]) => unknown): void {
  ipcMain.handle(channel, (e, ...args) => {
    if (!fromShell(e)) throw new Error('forbidden')
    return fn(...args)
  })
}

handle('terms:get', () => ({ version: TERMS_VERSION, accepted: termsAccepted() }))

handle('terms:accept', (version): boolean => {
  if (version !== TERMS_VERSION) return false
  store.setSetting('termsAccepted', TERMS_VERSION)
  store.setSetting('termsAcceptedAt', new Date().toISOString())
  log.info(`Terms v${TERMS_VERSION} accepted`)
  begin()
  return true
})

handle('terms:decline', () => {
  log.info('Terms declined; quitting')
  app.quit()
})

handle('access:get', () => accessState())
ipcMain.on('access:signIn', (e, key: unknown) => {
  if (fromShell(e) && termsAccepted() && typeof key === 'string' && key.length <= 200) access?.signIn(key)
})
ipcMain.on('access:retry', (e) => {
  if (fromShell(e) && termsAccepted()) access?.retry()
})

handle('app:info', (): AppInfo => ({
  name: app.getName(),
  version: app.getVersion(),
  platform: process.platform,
  electron: process.versions.electron,
  chrome: process.versions.chrome
}))

handle('profiles:list', (): Profile[] => store.list())

handle('profiles:create', (): Profile => {
  const p = store.create()
  void sessions?.configure(p.id, netFor(p.id))
  profilesChanged()
  return p
})

handle('profiles:update', async (id, patch) => {
  if (!isId(id) || !store.get(id)) return { ok: false, error: 'Unknown profile' }
  const clean = cleanPatch(patch)
  if (typeof clean === 'string') return { ok: false, error: clean }
  const profile = store.update(id, clean)
  profilesChanged()
  if (clean.proxy !== undefined || clean.timezone !== undefined || clean.locale !== undefined) {
    await sessions?.configure(id, netFor(id))
    sessions?.reload(id)
  }
  return { ok: true, profile }
})

handle('profiles:checkProxy', async (id, input): Promise<ProxyCheckResult> => {
  if (!isId(id)) return { ok: false, error: 'Unknown profile' }
  let cfg: ProxyConfig | undefined
  if (input !== null && input !== undefined) {
    const p = cleanProxy(input)
    if (typeof p === 'string') return { ok: false, error: p }
    // Password left blank in the form = use the saved one.
    cfg = { ...p, password: p.password ?? store.proxyConfig(id)?.password }
  }
  return checkProxy(cfg, auth)
})

handle('profiles:delete', (id) => (isId(id) ? deleteProfile(id) : false))
handle('profiles:clearData', (id) => (isId(id) ? clearProfileData(id) : false))

// Native menu: an HTML dropdown would render underneath the browser views.
handle('profiles:menu', (id) => {
  if (!isId(id) || !mainWindow || !store.get(id)) return
  const win = mainWindow
  const st = sync?.state()
  const isMaster = st?.masterId === id
  const isPaused = !!st?.paused.includes(id)
  Menu.buildFromTemplate([
    { label: 'Make master', enabled: !isMaster, click: () => sync?.setMaster(id) },
    {
      label: isPaused ? 'Resume sync in this tile' : 'Pause sync in this tile',
      enabled: !isMaster,
      click: () => sync?.setPaused(id, !isPaused)
    },
    { label: 'Catch up to master', enabled: !isMaster, click: () => sync?.catchUp([id]) },
    { type: 'separator' },
    { label: 'Settings…', click: () => win.webContents.send('profiles:edit', id) },
    { label: 'Rename', click: () => win.webContents.send('profiles:rename', id) },
    { label: 'Clear site data…', click: () => void clearProfileData(id) },
    { type: 'separator' },
    { label: 'Delete profile…', click: () => void deleteProfile(id) }
  ]).popup({ window: win })
})

handle('settings:layout', (): LayoutId => {
  const v = store.getSetting('layout') as LayoutId | undefined
  return v && LAYOUTS.includes(v) ? v : '2x2'
})

ipcMain.on('settings:setLayout', (e, v: unknown) => {
  if (fromShell(e) && LAYOUTS.includes(v as LayoutId)) store.setSetting('layout', v as string)
})

ipcMain.on('session:navigate', (e, id: unknown, input: unknown) => {
  if (fromShell(e) && mayUse() && isId(id) && store.get(id) && typeof input === 'string') {
    const to = input.slice(0, 4096)
    void sessions?.navigate(id, to)
    if (sync?.isMirroring(id)) sync.mirror({ kind: 'navigate', to })
  }
})

ipcMain.on('session:command', (e, id: unknown, cmd: unknown) => {
  if (fromShell(e) && isId(id) && COMMANDS.includes(cmd as SessionCommand)) {
    const command = cmd as SessionCommand
    sessions?.command(id, command)
    if (command !== 'stop' && sync?.isMirroring(id)) sync.mirror({ kind: 'command', command })
  }
})

// --- Sync ---------------------------------------------------------------------

handle('sync:get', () => sync?.state())
ipcMain.on('sync:set', (e, on: unknown) => {
  if (fromShell(e) && typeof on === 'boolean') sync?.setEnabled(on)
})
ipcMain.on('sync:setMaster', (e, id: unknown) => {
  if (fromShell(e) && isId(id)) sync?.setMaster(id)
})
ipcMain.on('sync:pause', (e, id: unknown, paused: unknown) => {
  if (fromShell(e) && isId(id) && typeof paused === 'boolean') sync?.setPaused(id, paused)
})
ipcMain.on('sync:dryRun', (e, on: unknown) => {
  if (fromShell(e) && typeof on === 'boolean') sync?.setDryRun(on)
})
ipcMain.on('sync:confirmRisky', (e, on: unknown) => {
  if (fromShell(e) && typeof on === 'boolean') {
    store.setSetting('confirmRisky', on ? '1' : '0')
    sync?.setConfirmRisky(on)
  }
})
ipcMain.on('sync:decide', (e, pendingId: unknown, repeat: unknown) => {
  if (fromShell(e) && typeof pendingId === 'number' && typeof repeat === 'boolean') sync?.decide(pendingId, repeat)
})
ipcMain.on('sync:catchUp', (e, id: unknown) => {
  if (fromShell(e) && (id === null || isId(id))) sync?.catchUp(id ? [id] : undefined)
})
handle('sync:riskyWords', () => riskyWords())
handle('sync:setRiskyWords', (words) => {
  if (!Array.isArray(words) || words.length > 100) return riskyWords()
  const clean = [...new Set(words.filter((w): w is string => typeof w === 'string').map((w) => w.trim().toLowerCase().slice(0, 40)).filter(Boolean))]
  store.setSetting('riskyWords', JSON.stringify(clean))
  sync?.setRiskyWords(clean)
  return clean
})

// From tile pages (their isolated-world preload). The sender decides which profile it is.
ipcMain.handle('sync:hello', (e) => {
  const id = sessions?.idOf(e.sender)
  return id && sync ? sync.role(id) : { capture: false }
})
ipcMain.on('sync:action', (e, action: unknown) => {
  const id = sessions?.idOf(e.sender)
  if (id && e.senderFrame === e.sender.mainFrame && isTileAction(action)) sync?.fromTile(id, action)
})
ipcMain.on('sync:reply', (e, reqId: unknown, reply: unknown) => {
  if (sessions?.idOf(e.sender) && typeof reqId === 'number' && reply && typeof reply === 'object') {
    sync?.onReply(e.sender, reqId, reply as Parameters<SyncEngine['onReply']>[2])
  }
})

ipcMain.on('session:bounds', (e, id: unknown, rect: unknown) => {
  if (fromShell(e) && isId(id) && (rect === null || isRect(rect))) sessions?.setBounds(id, rect)
})

/** Keyboard shortcuts. The menu bar stays hidden (Alt shows it); accelerators work from any tile. */
function buildAppMenu(): void {
  const ui = (c: unknown): void => mainWindow?.webContents.send('ui:command', c)
  const firstPending = (): number | undefined => sync?.state().pending[0]?.id
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'Sync',
        submenu: [
          { label: 'Sync on/off', accelerator: 'CmdOrCtrl+Shift+S', click: () => sync && sync.setEnabled(!sync.state().enabled && store.list().length > 1) },
          { label: 'Dry run on/off', accelerator: 'CmdOrCtrl+Shift+D', click: () => sync?.setDryRun(!sync.state().dryRun) },
          { label: 'Catch up all tiles', accelerator: 'CmdOrCtrl+Shift+U', click: () => sync?.catchUp() },
          { type: 'separator' },
          { label: 'Repeat held click', accelerator: 'CmdOrCtrl+Shift+Enter', click: () => { const id = firstPending(); if (id) sync?.decide(id, true) } },
          { label: 'Skip held click', accelerator: 'CmdOrCtrl+Shift+Backspace', click: () => { const id = firstPending(); if (id) sync?.decide(id, false) } }
        ]
      },
      {
        label: 'View',
        submenu: [
          { label: 'Layout 2×2', accelerator: 'CmdOrCtrl+1', click: () => ui({ type: 'layout', layout: '2x2' }) },
          { label: 'Layout 3×2', accelerator: 'CmdOrCtrl+2', click: () => ui({ type: 'layout', layout: '3x2' }) },
          { label: 'Layout 1+N', accelerator: 'CmdOrCtrl+3', click: () => ui({ type: 'layout', layout: '1+N' }) },
          { label: 'Activity', accelerator: 'CmdOrCtrl+Shift+A', click: () => ui({ type: 'activity' }) },
          ...(app.isPackaged ? [] : [{ type: 'separator' as const }, { role: 'toggleDevTools' as const }])
        ]
      },
      { role: 'editMenu' },
      {
        label: 'Help',
        submenu: [
          { label: 'Terms of Service', click: () => void shell.openExternal(TERMS_URL) },
          { label: 'Report a problem', click: () => void shell.openExternal(ISSUES_URL) },
          { label: 'Open logs folder', click: () => void shell.openPath(dirname(logFile())) },
          ...(access ? [{ type: 'separator' as const }, { label: 'Sign out…', click: () => void signOut() }] : [])
        ]
      }
    ])
  )
}

handle('update:state', () => updater?.state() ?? { status: 'idle' })
ipcMain.on('update:install', (e) => {
  if (fromShell(e)) updater?.install()
})

app.whenReady().then(async () => {
  log.info(`Zync ${app.getVersion()} starting`, { platform: process.platform, electron: process.versions.electron })
  store = openStore()
  await finishPendingWipes()
  if (SERVER_URL) {
    access = openAccess()
    powerMonitor.on('resume', () => access?.wake())
    // Reason words only: messages and addresses stay in the local log.
    app.on('render-process-gone', (_e, _wc, d) => d.reason !== 'clean-exit' && access?.crash(`page or window: ${d.reason}`))
    app.on('child-process-gone', (_e, d) => d.reason !== 'clean-exit' && access?.crash(`${d.type}: ${d.reason}`))
  }
  buildAppMenu()
  createWindow()
  updater = startUpdater(() => mainWindow)
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('will-quit', () => {
  access?.stop()
  store?.close()
})
