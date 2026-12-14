import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

export const GEO_HOST = 'geo.zync.test'
export const GEO_URL = `http://${GEO_HOST}/json`

export interface FakeProxy {
  port: number
  /** Proxy-Authorization attempts that were rejected. */
  rejected: number
  /** Hosts requested through this proxy. */
  hosts: string[]
  close: () => Promise<void>
}

/**
 * HTTP proxy that answers every request itself with "via <name>",
 * so tests can tell which proxy a profile used without real internet.
 */
export async function startFakeProxy(
  name: string,
  opts: { user?: string; pass?: string; geo?: Record<string, string> } = {}
): Promise<FakeProxy> {
  const state = { rejected: 0, hosts: [] as string[] }
  const expected = opts.user ? 'Basic ' + Buffer.from(`${opts.user}:${opts.pass ?? ''}`).toString('base64') : null

  const server = createServer((req, res) => {
    if (expected && req.headers['proxy-authorization'] !== expected) {
      if (req.headers['proxy-authorization']) state.rejected++
      res.writeHead(407, { 'proxy-authenticate': 'Basic realm="fake"' }).end()
      return
    }
    const host = new URL(req.url ?? '/', 'http://x').host
    state.hosts.push(host)
    if (host === GEO_HOST) {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(opts.geo ?? { ip: '203.0.113.1' }))
      return
    }
    res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><title>via ${name}</title>`)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return {
    port: (server.address() as AddressInfo).port,
    get rejected() {
      return state.rejected
    },
    hosts: state.hosts,
    close: () => new Promise((r) => server.close(() => r()))
  }
}
