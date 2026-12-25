import type { Env } from './hub'

export { Hub } from './hub'

const tooMany = (): Response => Response.json({ error: 'Too many attempts. Wait a minute and try again.' }, { status: 429 })

export default {
  async fetch(req, env): Promise<Response> {
    const { pathname } = new URL(req.url)
    const ip = req.headers.get('cf-connecting-ip') ?? 'local'

    if (pathname === '/api/login' && !(await env.LOGIN_LIMIT.limit({ key: ip })).success) return tooMany()
    if (pathname === '/v1/connect' && !(await env.CONNECT_LIMIT.limit({ key: ip })).success) return tooMany()

    // One hub holds every connection, so the dashboard always sees the whole picture.
    return env.HUB.get(env.HUB.idFromName('main')).fetch(req)
  }
} satisfies ExportedHandler<Env>
