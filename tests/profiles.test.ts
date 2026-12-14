import { describe, expect, it } from 'vitest'
import { ProfileStore } from '../src/main/profiles'
import { MAX_PROFILES } from '../src/shared/types'

const store = () => new ProfileStore(':memory:')

describe('ProfileStore', () => {
  it('creates profiles with unique names, colors and positions', () => {
    const s = store()
    const a = s.create()
    const b = s.create('Client B')
    expect(a.name).toBe('Profile 1')
    expect(b.name).toBe('Client B')
    expect(a.color).not.toBe(b.color)
    expect(s.list().map((p) => p.id)).toEqual([a.id, b.id])
  })

  it(`caps at ${MAX_PROFILES} profiles`, () => {
    const s = store()
    for (let i = 0; i < MAX_PROFILES; i++) s.create()
    expect(() => s.create()).toThrow(/up to/)
  })

  it('updates fields and keeps the old name if the new one is blank', () => {
    const s = store()
    const p = s.create()
    expect(s.update(p.id, { name: '  ', startUrl: 'https://x.test/' })).toMatchObject({ name: 'Profile 1', startUrl: 'https://x.test/' })
    expect(s.update(p.id, { variables: { email: 'a@x.test' } })?.variables).toEqual({ email: 'a@x.test' })
  })

  it('remembers the last url and removes profiles', () => {
    const s = store()
    const p = s.create()
    s.setLastUrl(p.id, 'https://x.test/a')
    expect(s.get(p.id)?.lastUrl).toBe('https://x.test/a')
    expect(s.remove(p.id)).toBe(true)
    expect(s.list()).toEqual([])
  })

  it('stores settings', () => {
    const s = store()
    s.setSetting('layout', '3x2')
    s.setSetting('layout', '1+N')
    expect(s.getSetting('layout')).toBe('1+N')
  })
})

describe('ProfileStore proxy + identity', () => {
  const reversing = { encrypt: (s: string) => `enc:${[...s].reverse().join('')}`, decrypt: (s: string) => [...s.slice(4)].reverse().join('') }

  it('encrypts the proxy password and never exposes it in profiles', () => {
    const s = new ProfileStore(':memory:', reversing)
    const p = s.create()
    const updated = s.update(p.id, { proxy: { scheme: 'http', host: 'h', port: 8080, username: 'u', password: 'secret' } })
    expect(updated?.proxy).toEqual({ scheme: 'http', host: 'h', port: 8080, username: 'u', hasPassword: true })
    expect(JSON.stringify(s.list())).not.toContain('secret')
    expect(s.proxyConfig(p.id)).toEqual({ scheme: 'http', host: 'h', port: 8080, username: 'u', password: 'secret' })
  })

  it('keeps the password when omitted, clears it with "", removes proxy with null', () => {
    const s = new ProfileStore(':memory:', reversing)
    const p = s.create()
    s.update(p.id, { proxy: { scheme: 'http', host: 'h', port: 1, username: 'u', password: 'pw' } })
    s.update(p.id, { proxy: { scheme: 'http', host: 'h2', port: 2, username: 'u' } })
    expect(s.proxyConfig(p.id)).toMatchObject({ host: 'h2', password: 'pw' })
    s.update(p.id, { proxy: { scheme: 'http', host: 'h2', port: 2, username: 'u', password: '' } })
    expect(s.proxyConfig(p.id)?.password).toBeUndefined()
    s.update(p.id, { proxy: null })
    expect(s.get(p.id)?.proxy).toBeUndefined()
  })

  it('stores timezone and locale', () => {
    const s = new ProfileStore(':memory:')
    const p = s.create()
    expect(s.update(p.id, { timezone: 'Asia/Tokyo', locale: 'ja-JP' })).toMatchObject({ timezone: 'Asia/Tokyo', locale: 'ja-JP' })
  })

  it('upgrades a database created before versioning', async () => {
    const { DatabaseSync } = await import('node:sqlite')
    const { mkdtempSync } = await import('node:fs')
    const { join } = await import('node:path')
    const { tmpdir } = await import('node:os')
    const file = join(mkdtempSync(join(tmpdir(), 'zync-db-')), 'old.db')
    const old = new DatabaseSync(file)
    old.exec(`CREATE TABLE profiles (id TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL, start_url TEXT NOT NULL DEFAULT '',
      last_url TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL, proxy TEXT, variables TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL);
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO profiles (id, name, color, position, created_at) VALUES ('old', 'Old', '#000000', 0, 0);`)
    old.close()
    const s = new ProfileStore(file)
    expect(s.get('old')).toMatchObject({ name: 'Old', timezone: '', locale: '' })
    s.close()
    expect(new ProfileStore(file).get('old')?.name).toBe('Old') // reopening is a no-op
  })
})
