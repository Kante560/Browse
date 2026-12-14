import { describe, expect, it } from 'vitest'
import { normalizeUrl } from '../src/shared/url'

describe('normalizeUrl', () => {
  it.each([
    ['example.com', 'https://example.com/'],
    ['  example.com/path?q=1 ', 'https://example.com/path?q=1'],
    ['https://a.b/c', 'https://a.b/c'],
    ['http://localhost:3000', 'http://localhost:3000/'],
    ['localhost:5173/x', 'http://localhost:5173/x'],
    ['127.0.0.1:8080', 'http://127.0.0.1:8080/'],
    ['about:blank', 'about:blank'],
    ['', 'about:blank']
  ])('%s → %s', (input, out) => expect(normalizeUrl(input)).toBe(out))

  it('searches plain words', () => {
    expect(normalizeUrl('hello world')).toBe('https://duckduckgo.com/?q=hello%20world')
  })

  it('never loads unsafe schemes', () => {
    expect(normalizeUrl('javascript:alert(1)')).toMatch(/^https:\/\/duckduckgo\.com/)
    expect(normalizeUrl('file:///etc/passwd')).toMatch(/^https:\/\/duckduckgo\.com/)
  })
})
