import type { AuthInfo, Event, WebContents } from 'electron'
import type { ProxyConfig } from '@shared/types'

const MAX_ATTEMPTS = 2

/** Answers proxy login prompts with the owning profile's credentials. */
export class ProxyAuth {
  private owners = new Map<number, () => ProxyConfig | undefined>()
  private attempts = new Map<number, number>()

  register(wc: WebContents, creds: () => ProxyConfig | undefined): void {
    const id = wc.id
    this.owners.set(id, creds)
    // A new page load gets fresh attempts; wrong credentials still stop after MAX_ATTEMPTS.
    wc.on('did-start-navigation', (d) => d.isMainFrame && !d.isSameDocument && this.attempts.delete(id))
    wc.once('destroyed', () => {
      this.owners.delete(id)
      this.attempts.delete(id)
    })
  }

  reset(wc: WebContents): void {
    this.attempts.delete(wc.id)
  }

  /** Handler for app.on('login'). Anything not ours falls through to Chromium's default (cancel). */
  readonly handle = (
    event: Event,
    wc: WebContents | null,
    _details: unknown,
    authInfo: AuthInfo,
    callback: (username?: string, password?: string) => void
  ): void => {
    if (!wc || !authInfo.isProxy) return
    const cfg = this.owners.get(wc.id)?.()
    if (!cfg?.username) return
    const n = (this.attempts.get(wc.id) ?? 0) + 1
    this.attempts.set(wc.id, n)
    if (n > MAX_ATTEMPTS) return
    event.preventDefault()
    callback(cfg.username, cfg.password ?? '')
  }
}
