import { describe, expect, it } from 'vitest'
import { parseProxy, proxyRule, validateProxy } from '../src/shared/proxy'
import { isValidLocale, isValidTimezone, localeForCountry } from '../src/shared/geo'

describe('parseProxy', () => {
  it.each([
    ['1.2.3.4:8080', { scheme: 'http', host: '1.2.3.4', port: 8080 }],
    ['socks5://1.2.3.4:1080', { scheme: 'socks5', host: '1.2.3.4', port: 1080 }],
    ['http://user:p%40ss@proxy.example.com:3128', { scheme: 'http', host: 'proxy.example.com', port: 3128, username: 'user', password: 'p@ss' }],
    ['user:pass@gate.example.com:7000', { scheme: 'http', host: 'gate.example.com', port: 7000, username: 'user', password: 'pass' }],
    ['gate.example.com:7000:user:pa:ss', { scheme: 'http', host: 'gate.example.com', port: 7000, username: 'user', password: 'pa:ss' }],
    ['https://gate.example.com:443/', { scheme: 'https', host: 'gate.example.com', port: 443 }]
  ])('%s', (text, out) => expect(parseProxy(text)).toEqual(out))

  it.each(['', 'nonsense', 'ftp://h:1', 'host:0', 'host:70000', 'host'])('rejects %j', (t) =>
    expect(parseProxy(t)).toBeNull()
  )
})

describe('validateProxy / proxyRule', () => {
  it('builds rules without credentials', () => {
    expect(proxyRule({ scheme: 'socks5', host: 'h', port: 1 })).toBe('socks5://h:1')
  })
  it('flags unsupported SOCKS5 logins', () => {
    expect(validateProxy({ scheme: 'socks5', host: 'h', port: 1, username: 'u' })).toMatch(/SOCKS5/)
    expect(validateProxy({ scheme: 'http', host: 'h', port: 1, username: 'u' })).toBeNull()
    expect(validateProxy({ scheme: 'http', host: 'bad host', port: 1 })).toMatch(/host/)
  })
})

describe('geo helpers', () => {
  it('suggests locales and validates values', () => {
    expect(localeForCountry('de')).toBe('de-DE')
    expect(localeForCountry('ZZ')).toBeUndefined()
    expect(isValidTimezone('Europe/Berlin')).toBe(true)
    expect(isValidTimezone('Mars/Base')).toBe(false)
    expect(isValidLocale('pt-BR')).toBe(true)
    expect(isValidLocale('not a locale')).toBe(false)
  })
})
