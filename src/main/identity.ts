import { app, BrowserWindow, protocol, session, type WebContents } from 'electron'
import * as cdp from './cdp'

/**
 * Per-profile identity: user agent cleanup, locale and timezone.
 * Only what's configured is overridden; everything else stays Chromium's real value,
 * and every overridden value is kept consistent across headers and JS APIs.
 */

export interface Identity {
  timezone: string
  locale: string
}

/** Chrome-shaped UA: no "Electron/x" or app token, reduced version like real Chrome. */
export function cleanUserAgent(ua: string): string {
  return ua
    .replace(/\s(Electron|zync|Zync)\/\S+/g, '')
    .replace(/Chrome\/(\d+)\.[\d.]+/, 'Chrome/$1.0.0.0')
}

export function acceptLanguages(locale: string): string {
  const base = locale.split('-')[0]
  return base && base !== locale ? `${locale},${base}` : locale
}

// --- Real client-hint values, read once from Chromium itself ----------------

const PROBE_SCHEME = 'zync-probe'

/** Must run before app 'ready'. */
export function registerProbeScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: PROBE_SCHEME, privileges: { standard: true, secure: true } }])
}

type UAMetadata = Record<string, unknown>
let metadata: Promise<UAMetadata | null> | null = null

/** navigator.userAgentData high-entropy values, as CDP's userAgentMetadata. */
export function userAgentMetadata(): Promise<UAMetadata | null> {
  metadata ??= (async () => {
    const partition = 'zync-probe' // in-memory
    const ses = session.fromPartition(partition)
    ses.protocol.handle(PROBE_SCHEME, () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } }))
    const win = new BrowserWindow({ show: false, webPreferences: { partition, sandbox: true, contextIsolation: true } })
    try {
      await win.loadURL(`${PROBE_SCHEME}://probe/`)
      const v = (await win.webContents.executeJavaScript(
        `navigator.userAgentData.getHighEntropyValues(['architecture','bitness','fullVersionList','model','platformVersion','wow64','formFactors'])`
      )) as Record<string, unknown>
      return {
        brands: v['brands'],
        fullVersionList: v['fullVersionList'],
        platform: v['platform'],
        platformVersion: v['platformVersion'] ?? '',
        architecture: v['architecture'] ?? '',
        model: v['model'] ?? '',
        mobile: !!v['mobile'],
        bitness: v['bitness'] ?? '',
        wow64: !!v['wow64'],
        formFactors: v['formFactors'] ?? []
      }
    } catch {
      return null
    } finally {
      win.destroy()
    }
  })()
  return metadata
}

// --- Applying ------------------------------------------------------------------

/** Headers for every request of the profile, including service workers. */
export function applySessionIdentity(partition: string, id: Identity): void {
  const ses = session.fromPartition(partition)
  ses.setUserAgent(cleanUserAgent(app.userAgentFallback), id.locale ? acceptLanguages(id.locale) : undefined)
}

/** JS-visible values (navigator.language, Intl, Date) for one view, via DevTools protocol. */
export async function applyViewIdentity(wc: WebContents, id: Identity): Promise<void> {
  // Start clean so removed overrides really go away.
  await cdp.reset(wc)
  if (id.timezone) await cdp.send(wc, 'Emulation.setTimezoneOverride', { timezoneId: id.timezone })
  if (id.locale) {
    await cdp.send(wc, 'Emulation.setLocaleOverride', { locale: id.locale })
    const meta = await userAgentMetadata()
    await cdp.send(wc, 'Emulation.setUserAgentOverride', {
      userAgent: cleanUserAgent(app.userAgentFallback),
      acceptLanguage: acceptLanguages(id.locale),
      ...(meta ? { userAgentMetadata: meta } : {})
    })
  }
}
