const SEARCH = 'https://duckduckgo.com/?q='
const ALLOWED = new Set(['http:', 'https:', 'about:'])

/** Turn whatever the user typed into a loadable URL (or a search). */
export function normalizeUrl(input: string): string {
  const text = input.trim()
  if (!text) return 'about:blank'

  if (/^[a-z][a-z0-9+.-]*:/i.test(text)) {
    try {
      const url = new URL(text)
      if (ALLOWED.has(url.protocol)) return url.href
    } catch {
      /* fall through to host check / search */
    }
  }

  // host[:port][/path] — localhost, IPs, or anything with a dot and no spaces
  if (!/\s/.test(text) && /^(localhost|\d{1,3}(\.\d{1,3}){3}|[^/]+\.[a-z]{2,})(:\d+)?(\/.*)?$/i.test(text)) {
    const scheme = /^(localhost|\d{1,3}(\.\d{1,3}){3})/i.test(text) ? 'http://' : 'https://'
    try {
      return new URL(scheme + text).href
    } catch {
      /* search */
    }
  }

  return SEARCH + encodeURIComponent(text)
}
