import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import type { AccessError, AccessState } from '@shared/types'
import logo from '../../../build/icon.svg'

const ERRORS: Record<AccessError, string> = {
  unknown_key: 'That key isn’t valid. Check that you copied all of it.',
  blocked: 'This key is blocked. Contact the person who gave it to you.',
  revoked: 'This key no longer works. Ask for a new one.',
  bad_hello: 'The server didn’t accept this version of Zync. Update Zync and try again.',
  offline: 'Can’t reach the Zync server. Check your internet connection and try again.'
}

export function useAccess(): AccessState | null {
  const [state, setState] = useState<AccessState | null>(null)
  useEffect(() => {
    // Outside Electron (dev URL in a normal browser) there is nothing to gate.
    if (!window.zync) return setState({ status: 'off' })
    const off = window.zync.access.onState(setState)
    void window.zync.access.get().then(setState)
    return off
  }, [])
  return state
}

/** Shows the app only while this copy of Zync is signed in. The main process closes the pages itself. */
export function AccessGate({ children }: { children: ReactNode }) {
  const state = useAccess()
  if (!state) return null
  switch (state.status) {
    case 'off':
    case 'open':
      return <>{children}</>
    case 'checking':
      return <Screen title="Connecting…">Checking your access key.</Screen>
    case 'key':
      return <KeyScreen busy={!!state.busy} error={state.error} />
    case 'disconnected':
      return (
        <Screen title="You’ve been disconnected" action="Reconnect">
          The administrator ended this session. Your profiles and logins are still saved on this computer.
        </Screen>
      )
    case 'blocked':
      return (
        <Screen title="Your access is blocked" action="Try again">
          Contact the person who gave you your key. Your profiles and logins are still saved on this computer.
        </Screen>
      )
    case 'locked':
      return (
        <Screen title="Can’t reach the Zync server" action="Try again now">
          Zync needs to reach its server to open. Check your internet connection. Zync keeps trying and opens by itself
          once it’s back. Your profiles and logins are still saved on this computer.
        </Screen>
      )
  }
}

function Screen({ title, action, children }: { title: string; action?: string; children: ReactNode }) {
  return (
    <main data-access className="flex h-full items-center justify-center p-6">
      <section className="w-full max-w-md rounded-xl border border-line bg-panel p-6">
        <img src={logo} alt="" className="mb-4 h-9 w-9" draggable={false} />
        <h1 className="text-lg font-semibold">{title}</h1>
        <div role="status" className="mt-2 text-sm leading-relaxed text-[#c9cfdb]">{children}</div>
        {action && (
          <button onClick={() => window.zync.access.retry()} className="mt-5 rounded-md bg-accent px-4 py-2 text-sm font-medium text-white">
            {action}
          </button>
        )}
      </section>
    </main>
  )
}

function KeyScreen({ busy, error }: { busy: boolean; error?: AccessError }) {
  const [key, setKey] = useState('')
  const submit = (e: FormEvent): void => {
    e.preventDefault()
    window.zync.access.signIn(key)
  }
  return (
    <main data-access className="flex h-full items-center justify-center p-6">
      <form onSubmit={submit} className="w-full max-w-md rounded-xl border border-line bg-panel p-6">
        <img src={logo} alt="" className="mb-4 h-9 w-9" draggable={false} />
        <h1 className="text-lg font-semibold">Enter your access key</h1>
        <p className="mt-2 text-sm text-[#c9cfdb]">It starts with “zync_”. You only need to do this once on this computer.</p>
        <input
          aria-label="Access key"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          maxLength={200}
          autoFocus
          autoComplete="off"
          spellCheck={false}
          className="mt-4 w-full rounded-md border border-line bg-ink px-3 py-2 font-mono text-sm select-text"
        />
        {error && !busy && <p role="alert" className="mt-3 text-sm text-red-300">{ERRORS[error]}</p>}
        <button disabled={busy || !key.trim()} className="mt-5 rounded-md bg-accent px-4 py-2 text-sm font-medium text-white disabled:opacity-40">
          {busy ? 'Checking…' : 'Continue'}
        </button>
      </form>
    </main>
  )
}

/** Messages from the administrator. Sits above the tiles, never under them. */
export function AdminMessages() {
  const [messages, setMessages] = useState<string[]>([])
  useEffect(() => window.zync?.access.onMessage((text) => setMessages((m) => [...m, text].slice(-20))), [])
  if (!messages.length) return null
  return (
    <div role="alert" className="flex shrink-0 items-start gap-3 border-b border-accent/40 bg-accent/10 px-4 py-2.5 text-xs">
      <span className="min-w-0 break-words select-text">
        <b className="text-white">Message from the administrator:</b> {messages[0]}
        {messages.length > 1 && <span className="text-muted"> · {messages.length - 1} more</span>}
      </span>
      <button onClick={() => setMessages((m) => m.slice(1))} className="ml-auto shrink-0 rounded-md px-3 text-muted hover:text-white">
        Dismiss
      </button>
    </div>
  )
}

/** Footer: who is signed in, and how long Zync keeps working without its server. */
export function AccessStatus() {
  const s = useAccess()
  if (s?.status !== 'open') return null
  if (s.online) return <span>Signed in as {s.name}</span>
  const until = new Date(s.until ?? 0).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })
  return <span className="text-amber-300">Can’t reach the Zync server · works until {until}</span>
}
