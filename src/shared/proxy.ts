import type { ProxyInput, ProxyScheme } from './types'

const SCHEMES: ProxyScheme[] = ['http', 'https', 'socks5']

/**
 * Parse the formats proxy providers hand out:
 *   scheme://user:pass@host:port   user:pass@host:port
 *   host:port:user:pass            host:port
 */
export function parseProxy(text: string, fallbackScheme: ProxyScheme = 'http'): ProxyInput | null {
  let t = text.trim()
  if (!t) return null

  let scheme = fallbackScheme
  const m = /^([a-z0-9]+):\/\//i.exec(t)
  if (m) {
    const s = m[1].toLowerCase() === 'socks' || m[1].toLowerCase() === 'socks5h' ? 'socks5' : m[1].toLowerCase()
    if (!SCHEMES.includes(s as ProxyScheme)) return null
    scheme = s as ProxyScheme
    t = t.slice(m[0].length)
  }
  t = t.replace(/\/+$/, '')

  let username: string | undefined
  let password: string | undefined
  let hostPort = t

  const at = t.lastIndexOf('@')
  if (at >= 0) {
    const cred = t.slice(0, at)
    hostPort = t.slice(at + 1)
    const c = cred.indexOf(':')
    username = decodeURIComponent(c >= 0 ? cred.slice(0, c) : cred)
    password = c >= 0 ? decodeURIComponent(cred.slice(c + 1)) : undefined
  } else {
    const parts = t.split(':')
    if (parts.length >= 4) {
      hostPort = `${parts[0]}:${parts[1]}`
      username = parts[2]
      password = parts.slice(3).join(':')
    }
  }

  const hp = /^(\[[0-9a-f:]+\]|[a-z0-9.-]+):(\d{1,5})$/i.exec(hostPort)
  if (!hp) return null
  const port = Number(hp[2])
  if (port < 1 || port > 65535) return null

  return { scheme, host: hp[1], port, ...(username ? { username } : {}), ...(password ? { password } : {}) }
}

/** Chromium proxy rule, e.g. "socks5://1.2.3.4:1080". Credentials are never in the rule. */
export const proxyRule = (p: { scheme: ProxyScheme; host: string; port: number }): string =>
  `${p.scheme}://${p.host}:${p.port}`

export function validateProxy(p: ProxyInput): string | null {
  if (!SCHEMES.includes(p.scheme)) return 'Unknown proxy type'
  if (!/^(\[[0-9a-f:]+\]|[a-z0-9.-]+)$/i.test(p.host)) return 'Invalid host'
  if (!Number.isInteger(p.port) || p.port < 1 || p.port > 65535) return 'Port must be 1–65535'
  if (p.scheme === 'socks5' && p.username) return 'SOCKS5 with login is not supported yet: use an HTTP proxy from your provider'
  return null
}
