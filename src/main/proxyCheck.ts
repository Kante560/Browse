import { randomUUID } from 'node:crypto'
import { app, BrowserWindow, session } from 'electron'
import { localeForCountry } from '@shared/geo'
import { proxyRule } from '@shared/proxy'
import type { ProxyCheckResult, ProxyConfig } from '@shared/types'
import type { ProxyAuth } from './auth'
import { cleanUserAgent } from './identity'

/** IP + location lookup. Returns {ip, country, timezone}. Override for tests or a paid plan. */
const GEO_URL = process.env['ZYNC_GEO_URL'] || 'https://ipinfo.io/json'
const TIMEOUT_MS = 15_000

/**
 * Load the geo endpoint through the proxy, in a throwaway in-memory session,
 * the same way a tile would: same network stack, same login handling.
 */
export async function checkProxy(cfg: ProxyConfig | undefined, auth: ProxyAuth): Promise<ProxyCheckResult> {
  const partition = `zync-check-${randomUUID()}`
  const ses = session.fromPartition(partition)
  await ses.setProxy(cfg ? { proxyRules: proxyRule(cfg) } : { mode: 'direct' })
  ses.setUserAgent(cleanUserAgent(app.userAgentFallback))

  const win = new BrowserWindow({ show: false, webPreferences: { partition, sandbox: true, contextIsolation: true } })
  auth.register(win.webContents, () => cfg)
  let timer: NodeJS.Timeout | undefined
  try {
    await Promise.race([
      win.loadURL(GEO_URL),
      new Promise((_, reject) => (timer = setTimeout(() => reject(new Error('Timed out')), TIMEOUT_MS)))
    ])
    const text = (await win.webContents.executeJavaScript('document.body.innerText')) as string
    const data = JSON.parse(text) as Record<string, unknown>
    const ip = String(data['ip'] ?? data['query'] ?? '')
    if (!ip) return { ok: false, error: 'Location service gave no IP' }
    const country = typeof data['country'] === 'string' ? data['country'] : undefined
    const timezone = typeof data['timezone'] === 'string' ? data['timezone'] : undefined
    return { ok: true, ip, country, timezone, locale: localeForCountry(country) }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return { ok: false, error: /ERR_[A-Z_]+/.exec(msg)?.[0] ?? msg }
  } finally {
    clearTimeout(timer)
    win.destroy()
    void ses.clearStorageData()
  }
}
