import { join } from 'node:path'
import { BrowserWindow, WebContentsView, session, type WebContents } from 'electron'
import { proxyRule } from '@shared/proxy'
import type { ProxyConfig, Rect, SessionCommand, SessionState } from '@shared/types'
import { normalizeUrl } from '@shared/url'
import type { ProxyAuth } from './auth'
import { applySessionIdentity, applyViewIdentity } from './identity'

const TILE_RADIUS = 8

/** Storage partition for a profile: cookies, cache, localStorage, IndexedDB. */
export const partitionFor = (profileId: string): string => `persist:profile-${profileId}`

/** Network + identity settings for one profile. */
export interface ProfileNet {
  proxy?: ProxyConfig
  timezone: string
  locale: string
}

const DIRECT: ProfileNet = { timezone: '', locale: '' }

export interface SessionHostEvents {
  /** Main-frame URL changed (for restoring on next launch). */
  onUrl?: (id: string, url: string) => void
}

/** One WebContentsView per session, laid over its tile in the main window. */
export class SessionHost {
  private views = new Map<string, WebContentsView>()
  private errors = new Map<string, string>()
  /** Last tile bounds from the UI; kept even before a view exists. */
  private bounds = new Map<string, Rect | null>()
  private configs = new Map<string, ProfileNet>()
  /** Per-profile chain so a page never loads before its proxy/identity is in place. */
  private ready = new Map<string, Promise<void>>()

  constructor(
    private readonly win: BrowserWindow,
    private readonly auth: ProxyAuth,
    private readonly events: SessionHostEvents = {}
  ) {
    win.on('closed', () => this.views.clear())
  }

  /** Apply proxy + identity to the profile's storage partition and open view. */
  configure(id: string, net: ProfileNet): Promise<void> {
    this.configs.set(id, net)
    return this.queue(id, async () => {
      const partition = partitionFor(id)
      const ses = session.fromPartition(partition)
      await ses.setProxy(net.proxy ? { proxyRules: proxyRule(net.proxy) } : { mode: 'direct' })
      await ses.closeAllConnections() // drop sockets opened through the old route
      applySessionIdentity(partition, net)
      const wc = this.views.get(id)?.webContents
      if (wc && !wc.isDestroyed()) await this.applyViewConfig(wc, net)
    })
  }

  /** Reload the profile's page if it has one (after its settings changed). */
  reload(id: string): void {
    const wc = this.views.get(id)?.webContents
    if (wc && !wc.isDestroyed() && wc.getURL()) wc.reload()
  }

  private queue(id: string, task: () => Promise<void>): Promise<void> {
    const next = (this.ready.get(id) ?? Promise.resolve()).then(task)
    this.ready.set(id, next.catch(() => {}))
    return next
  }

  private async applyViewConfig(wc: WebContents, net: ProfileNet): Promise<void> {
    // With a proxy, WebRTC may only use it (no UDP straight from this machine).
    // Without one, at least never reveal local network addresses.
    wc.setWebRTCIPHandlingPolicy(net.proxy ? 'disable_non_proxied_udp' : 'default_public_interface_only')
    this.auth.reset(wc)
    await applyViewIdentity(wc, net)
  }

  /** Close every page (stored data is kept), including one whose opening is still queued. */
  closeAll(): void {
    for (const id of new Set([...this.views.keys(), ...this.ready.keys()])) {
      this.closeView(id)
      void this.queue(id, async () => this.closeView(id))
    }
  }

  /** Close the profile's view and forget its settings (its stored data is kept). */
  destroy(id: string): void {
    this.closeView(id)
    this.bounds.delete(id)
    this.configs.delete(id)
  }

  private closeView(id: string): void {
    const view = this.views.get(id)
    this.views.delete(id)
    this.errors.delete(id)
    if (!view) return
    if (!this.win.isDestroyed()) this.win.contentView.removeChildView(view)
    if (!view.webContents.isDestroyed()) view.webContents.close()
  }

  /** Wipe cookies, storage and cache for a profile, then reload its page. */
  async clearData(id: string): Promise<void> {
    const ses = session.fromPartition(partitionFor(id))
    await ses.clearStorageData()
    await ses.clearCache()
    await ses.clearAuthCache()
    const wc = this.views.get(id)?.webContents
    if (wc && !wc.isDestroyed() && wc.getURL()) wc.reload()
  }

  /** The tile's page, if it has been opened. */
  webContents(id: string): WebContents | undefined {
    const wc = this.views.get(id)?.webContents
    return wc && !wc.isDestroyed() ? wc : undefined
  }

  /** Which profile a tile page belongs to (undefined for anything else). */
  idOf(wc: WebContents): string | undefined {
    for (const [id, view] of this.views) if (view.webContents === wc) return id
    return undefined
  }

  /** Resolves once the load has started (not finished). */
  navigate(id: string, input: string): Promise<void> {
    const url = normalizeUrl(input)
    return this.queue(id, async () => {
      const { view, created } = this.ensure(id)
      const wc = view.webContents
      if (created) await this.applyViewConfig(wc, this.configs.get(id) ?? DIRECT)
      void wc.loadURL(url).catch(() => {
        /* load errors are reported through did-fail-load */
      })
    })
  }

  command(id: string, cmd: SessionCommand): void {
    const wc = this.views.get(id)?.webContents
    if (!wc) return
    const history = wc.navigationHistory
    if (cmd === 'back' && history.canGoBack()) history.goBack()
    else if (cmd === 'forward' && history.canGoForward()) history.goForward()
    else if (cmd === 'reload') wc.reload()
    else if (cmd === 'stop') wc.stop()
  }

  /** Place the view over its tile; null hides it (tile not on screen). */
  setBounds(id: string, rect: Rect | null): void {
    this.bounds.set(id, rect)
    const view = this.views.get(id)
    if (view) this.applyBounds(view, rect)
  }

  private applyBounds(view: WebContentsView, rect: Rect | null | undefined): void {
    if (!rect || rect.width < 1 || rect.height < 1) {
      view.setVisible(false)
      return
    }
    view.setBounds({
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.round(rect.width),
      height: Math.round(rect.height)
    })
    view.setVisible(true)
  }

  state(id: string): SessionState | null {
    const wc = this.views.get(id)?.webContents
    if (!wc || wc.isDestroyed()) return null
    return {
      id,
      url: wc.getURL(),
      title: wc.getTitle(),
      loading: wc.isLoading(),
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
      error: this.errors.get(id)
    }
  }

  private ensure(id: string): { view: WebContentsView; created: boolean } {
    const existing = this.views.get(id)
    if (existing) return { view: existing, created: false }

    const view = new WebContentsView({
      webPreferences: {
        // Each session gets its own persistent storage (cookies, cache, localStorage).
        partition: partitionFor(id),
        // Sync helper; runs in an isolated world the page can't reach.
        preload: join(__dirname, '../preload/session.js'),
        // Tiles you aren't looking at must keep running at full speed while syncing.
        backgroundThrottling: false,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false
      }
    })
    view.setBorderRadius(TILE_RADIUS)
    view.setBackgroundColor('#ffffff')
    this.win.contentView.addChildView(view)
    this.views.set(id, view)
    this.applyBounds(view, this.bounds.get(id))

    const wc = view.webContents
    this.auth.register(wc, () => this.configs.get(id)?.proxy)

    const push = (): void => {
      const s = this.state(id)
      if (s && !this.win.isDestroyed()) this.win.webContents.send('session:state', s)
    }

    // Popups open in the same tile, so the session stays one view.
    wc.setWindowOpenHandler(({ url }) => {
      void wc.loadURL(normalizeUrl(url)).catch(() => {})
      return { action: 'deny' }
    })

    wc.on('did-start-loading', () => {
      this.errors.delete(id)
      push()
    })
    wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
      if (isMainFrame && code !== -3 /* ABORTED */) {
        this.errors.set(id, `${desc} (${url})`)
        push()
      }
    })
    wc.on('did-navigate', (_e, url, code) => {
      // Rejected proxy login: Chromium shows the proxy's (usually empty) 407 page, not an error.
      if (code === 407) this.errors.set(id, 'Proxy login failed: check the username and password (407)')
      this.events.onUrl?.(id, url)
    })
    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => isMainFrame && this.events.onUrl?.(id, url))

    for (const ev of ['did-stop-loading', 'did-navigate', 'did-navigate-in-page', 'page-title-updated'] as const) {
      wc.on(ev as 'did-stop-loading', push)
    }

    return { view, created: true }
  }
}
