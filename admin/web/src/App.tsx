import { useCallback, useEffect, useState, type FormEvent } from 'react'
import type { Activity, ActivityKind, Person, Session } from '../../shared/admin'
import { REPORT_EVERY_SEC } from '../../shared/protocol'
import { api, useLive, type LiveData } from './live'
import { ActionDialog, ago, Dialog, Empty, Ping, Status } from './ui'

const OS = { windows: 'Windows', linux: 'Linux', mac: 'macOS', other: 'Other' }
const TABS = ['Live', 'People', 'Activity'] as const
type Tab = (typeof TABS)[number]

export function App() {
  const [signedIn, setSignedIn] = useState<boolean | null>(null)
  const signedOut = useCallback(() => setSignedIn(false), [])
  useEffect(() => {
    void fetch('/api/me').then((r) => setSignedIn(r.ok), signedOut)
  }, [signedOut])
  if (signedIn === null) return null
  return signedIn ? <Dashboard onSignedOut={signedOut} /> : <Login onDone={() => setSignedIn(true)} />
}

function Login({ onDone }: { onDone: () => void }) {
  const [visible, setVisible] = useState(false)
  const [error, setError] = useState('')
  const submit = async (e: FormEvent<HTMLFormElement>): Promise<void> => {
    e.preventDefault()
    setError('')
    try {
      await api('/api/login', { password: new FormData(e.currentTarget).get('password') })
      onDone()
    } catch (err) {
      setError((err as Error).message)
    }
  }
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <form onSubmit={(e) => void submit(e)} className="w-full max-w-sm rounded-lg border border-line bg-panel p-6">
        <h1 className="mb-5 flex items-center gap-3 text-lg font-semibold"><img src="/icon.svg" alt="" className="h-9 w-9" />Zync Admin</h1>
        <label htmlFor="password" className="text-sm text-muted">Password</label>
        <div className="relative mt-1">
          <input id="password" name="password" type={visible ? 'text' : 'password'} autoComplete="current-password" autoCapitalize="none" spellCheck={false} required autoFocus className="field pr-11! text-white" />
          <button type="button" aria-label={visible ? 'Hide password' : 'Show password'} title={visible ? 'Hide password' : 'Show password'} onClick={() => setVisible(!visible)}
            className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-md text-muted hover:text-white">
            <svg aria-hidden width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
              <circle cx="12" cy="12" r="3" />
              {visible && <path d="M4 4l16 16" />}
            </svg>
          </button>
        </div>
        {error && <p role="alert" className="mt-3 text-sm text-bad">{error}</p>}
        <button className="btn-main mt-5 w-full">Sign in</button>
      </form>
    </main>
  )
}

function Dashboard({ onSignedOut }: { onSignedOut: () => void }) {
  const [data, addOlder] = useLive(onSignedOut)
  const [tab, setTab] = useState<Tab>('Live')
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const serverNow = now + data.skew

  return (
    <div className="mx-auto max-w-7xl px-4 pb-16 sm:px-6">
      <header className="flex flex-wrap items-center gap-x-6 gap-y-2 py-4">
        <h1 className="flex items-center gap-2.5 font-semibold"><img src="/icon.svg" alt="" className="h-7 w-7" />Zync Admin</h1>
        <nav className="flex gap-1">
          {TABS.map((t) => (
            <button key={t} aria-current={t === tab ? 'page' : undefined} onClick={() => setTab(t)}
              className={`rounded-md px-3 py-1.5 text-sm ${t === tab ? 'bg-line text-white' : 'text-muted hover:text-white'}`}>
              {t}{t === 'Live' && data.loaded ? ` (${data.sessions.length})` : ''}
            </button>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-4 text-sm">
          <span role="status">{data.connected ? <Status tone="good">Live</Status> : <Status tone="warn">{data.loaded ? 'Reconnecting, data may be old' : 'Connecting…'}</Status>}</span>
          <button className="btn" onClick={() => void api('/api/logout').then(onSignedOut, () => {})}>Sign out</button>
        </div>
      </header>
      {data.loaded && (
        <main>
          {tab === 'Live' && <Live data={data} now={serverNow} onAddPerson={() => setTab('People')} />}
          {tab === 'People' && <People data={data} now={serverNow} />}
          {tab === 'Activity' && <ActivityLog entries={data.activity} onOlder={addOlder} />}
        </main>
      )}
    </div>
  )
}

function Live({ data, now, onAddPerson }: { data: LiveData; now: number; onAddPerson: () => void }) {
  const [open, setOpen] = useState<{ what: 'message' | 'disconnect' | 'block'; s: Session } | null>(null)
  const { sessions, pings } = data
  const close = (): void => setOpen(null)

  if (!sessions.length) {
    return (
      <Empty>
        <p className="mb-4">Nobody is using Zync right now. People appear here as soon as they sign in with their key.</p>
        {!data.people.length && <button className="btn-main" onClick={onAddPerson}>Create the first key</button>}
      </Empty>
    )
  }

  const max = Math.max(200, ...Object.values(pings).flat())
  const rtts = sessions.flatMap((s) => (s.rtt === null ? [] : [s.rtt])).sort((a, b) => a - b)
  const people = new Set(sessions.map((s) => s.personId)).size
  const rows = [...sessions].sort((a, b) => a.name.localeCompare(b.name) || a.connectedAt - b.connectedAt)

  return (
    <>
      <p className="mb-3 text-sm text-muted">
        {people} {people === 1 ? 'person' : 'people'} on {sessions.length} {sessions.length === 1 ? 'device' : 'devices'}
        {rtts.length > 0 && ` · typical ping ${rtts[Math.floor(rtts.length / 2)]} ms`}
      </p>
      <div className="card">
        <table className="w-full border-collapse">
          <thead><tr><th>Person</th><th>Ping</th><th>Online</th><th>Tiles</th><th>Sync</th><th>Synced / failed</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {rows.map((s) => {
              const silent = now - s.lastSeen > REPORT_EVERY_SEC * 1500
              return (
                <tr key={s.id}>
                  <td><div className="font-medium">{s.name}</div><div className="text-xs text-muted">{OS[s.os]} · Zync {s.version}</div></td>
                  <td>{silent ? <Status tone="bad">No reply for {ago(now - s.lastSeen)}</Status> : <Ping values={pings[s.id] ?? []} current={s.rtt} max={max} />}</td>
                  <td className="tabular-nums">{ago(now - s.connectedAt)}</td>
                  <td className="tabular-nums">{s.tiles}</td>
                  <td>{s.sync ? 'On' : <span className="text-muted">Off</span>}</td>
                  <td className="tabular-nums">{s.ok} / {s.failed}</td>
                  <td>
                    <div className="flex justify-end gap-2">
                      <button className="btn" onClick={() => setOpen({ what: 'message', s })}>Message</button>
                      <button className="btn" onClick={() => setOpen({ what: 'disconnect', s })}>Disconnect</button>
                      <button className="btn text-bad" onClick={() => setOpen({ what: 'block', s })}>Block</button>
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {open?.what === 'message' && (
        <ActionDialog title={`Message ${open.s.name}`} button="Send" onClose={close}
          action={(f) => api(`/api/sessions/${open.s.id}/message`, { text: f.get('text') })}>
          <label>Shown inside their Zync window
            <textarea name="text" required maxLength={500} rows={3} autoFocus className="field mt-2" />
          </label>
        </ActionDialog>
      )}
      {open?.what === 'disconnect' && (
        <ActionDialog title={`Disconnect ${open.s.name}?`} button="Disconnect" danger onClose={close}
          action={() => api(`/api/sessions/${open.s.id}/disconnect`)}>
          Ends this session now. They can sign in again with the same key.
        </ActionDialog>
      )}
      {open?.what === 'block' && <BlockDialog id={open.s.personId} name={open.s.name} onClose={close} />}
    </>
  )
}

const BlockDialog = ({ id, name, onClose }: { id: number; name: string; onClose: () => void }) => (
  <ActionDialog title={`Block ${name}?`} button="Block" danger onClose={onClose} action={() => api(`/api/people/${id}/block`)}>
    Ends their sessions on every device. Their key stops working until you unblock them.
  </ActionDialog>
)

function People({ data, now }: { data: LiveData; now: number }) {
  const [open, setOpen] = useState<{ what: 'add' } | { what: 'block' | 'revoke'; p: Person } | null>(null)
  const [created, setCreated] = useState<{ name: string; accessKey: string } | null>(null)
  const [error, setError] = useState('')
  const online = new Set(data.sessions.map((s) => s.personId))
  const close = (): void => setOpen(null)

  return (
    <>
      <div className="mb-3 flex items-center justify-between gap-4">
        <p className="text-sm text-muted">Each person signs in to Zync with their own key.</p>
        <button className="btn-main" onClick={() => setOpen({ what: 'add' })}>Add person</button>
      </div>
      {error && <p role="alert" className="mb-3 text-sm text-bad">{error}</p>}
      {!data.people.length ? <Empty>No keys yet. Add a person to create one.</Empty> : (
        <div className="card">
          <table className="w-full border-collapse">
            <thead><tr><th>Name</th><th>Key ends in</th><th>Status</th><th>Last seen</th><th>Added</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {data.people.map((p) => (
                <tr key={p.id} className={p.status === 'revoked' ? 'text-muted' : ''}>
                  <td className="font-medium">{p.name}</td>
                  <td className="font-mono">{p.keyHint}</td>
                  <td>
                    {p.status === 'blocked' ? <Status tone="bad">Blocked</Status>
                      : p.status === 'revoked' ? <Status tone="off">Revoked</Status>
                      : <Status tone={online.has(p.id) ? 'good' : 'off'}>{online.has(p.id) ? 'Online' : 'Offline'}</Status>}
                  </td>
                  <td>{online.has(p.id) ? 'Now' : p.lastSeen ? `${ago(now - p.lastSeen)} ago` : 'Never'}</td>
                  <td>{new Date(p.createdAt).toLocaleDateString()}</td>
                  <td>
                    {p.status !== 'revoked' && (
                      <div className="flex justify-end gap-2">
                        {p.status === 'blocked'
                          ? <button className="btn" onClick={() => { setError(''); void api(`/api/people/${p.id}/unblock`).catch((e: Error) => setError(e.message)) }}>Unblock</button>
                          : <button className="btn" onClick={() => setOpen({ what: 'block', p })}>Block</button>}
                        <button className="btn text-bad" onClick={() => setOpen({ what: 'revoke', p })}>Revoke</button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open?.what === 'add' && (
        <ActionDialog title="Add person" button="Create key" onClose={close}
          action={async (f) => {
            const name = String(f.get('name'))
            setCreated({ name, accessKey: (await api<{ key: string }>('/api/people', { name })).key })
          }}>
          <label>Name<input name="name" required maxLength={60} autoFocus autoComplete="off" className="field mt-2" /></label>
        </ActionDialog>
      )}
      {open?.what === 'block' && <BlockDialog id={open.p.id} name={open.p.name} onClose={close} />}
      {open?.what === 'revoke' && (
        <ActionDialog title={`Revoke ${open.p.name}’s key?`} button="Revoke for good" danger onClose={close}
          action={() => api(`/api/people/${open.p.id}/revoke`)}>
          Ends their sessions and disables this key permanently. To let them back in, you’ll need to create a new key.
        </ActionDialog>
      )}
      {created && <NewKey {...created} onClose={() => setCreated(null)} />}
    </>
  )
}

function NewKey({ name, accessKey, onClose }: { name: string; accessKey: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false)
  return (
    <Dialog title={`Key for ${name}`} onClose={onClose}>
      <p className="mb-3 text-sm text-[#c9cfdb]">Copy it now and send it to them privately. It won’t be shown again.</p>
      <code className="block rounded-md border border-line bg-ink p-3 text-sm break-all select-all">{accessKey}</code>
      <div className="mt-5 flex justify-end gap-2">
        <button className="btn" onClick={() => void navigator.clipboard.writeText(accessKey).then(() => setCopied(true))}>{copied ? 'Copied' : 'Copy key'}</button>
        <button className="btn-main" onClick={onClose}>Done</button>
      </div>
    </Dialog>
  )
}

const KINDS: Record<ActivityKind, string> = {
  sign_in: 'Signed in', sign_out: 'Signed out', lost: 'Connection lost', refused: 'Sign-in refused', crash: 'Crash',
  disconnect: 'You disconnected them', block: 'You blocked them', unblock: 'You unblocked them', revoke: 'You revoked their key',
  create_key: 'You created a key', message: 'You sent a message', admin_login: 'Admin signed in', admin_login_failed: 'Wrong admin password'
}
const FILTERS: Record<string, ActivityKind[] | null> = {
  Everything: null,
  Sessions: ['sign_in', 'sign_out', 'lost', 'refused'],
  Crashes: ['crash'],
  Admin: ['disconnect', 'block', 'unblock', 'revoke', 'create_key', 'message', 'admin_login', 'admin_login_failed']
}

function ActivityLog({ entries, onOlder }: { entries: Activity[]; onOlder: (a: Activity[]) => void }) {
  const [filter, setFilter] = useState('Everything')
  const [search, setSearch] = useState('')
  const [end, setEnd] = useState(false)
  const [error, setError] = useState('')
  const kinds = FILTERS[filter]
  const q = search.trim().toLowerCase()
  const rows = entries.filter((a) => (!kinds || kinds.includes(a.kind)) && (!q || `${a.name ?? ''} ${a.detail}`.toLowerCase().includes(q)))

  const older = async (): Promise<void> => {
    setError('')
    try {
      const more = await api<Activity[]>(`/api/activity?before=${entries.at(-1)?.id ?? 0}`, undefined, 'GET')
      if (more.length) onOlder(more)
      if (more.length < 100) setEnd(true)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  return (
    <>
      <div className="mb-3 flex flex-wrap gap-2">
        <select aria-label="Show" value={filter} onChange={(e) => setFilter(e.target.value)} className="field w-auto!">
          {Object.keys(FILTERS).map((f) => <option key={f}>{f}</option>)}
        </select>
        <input type="search" aria-label="Search loaded activity" placeholder="Search name or details" value={search} onChange={(e) => setSearch(e.target.value)} className="field max-w-xs" />
      </div>
      {!rows.length ? <Empty>Nothing to show in the {entries.length} loaded entries.</Empty> : (
        <div className="card">
          <table className="w-full border-collapse">
            <thead><tr><th>Time</th><th>Person</th><th>What happened</th><th className="w-full">Details</th></tr></thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.id}>
                  <td className="text-muted tabular-nums">{new Date(a.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'medium' })}</td>
                  <td>{a.name ?? '–'}</td>
                  <td className={a.kind === 'crash' || a.kind === 'admin_login_failed' ? 'text-bad' : ''}>{KINDS[a.kind]}</td>
                  <td className="min-w-60 whitespace-normal! text-muted">{a.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-bad">{error}</p>}
      {!end && entries.length >= 100 && <button className="btn mt-4" onClick={() => void older()}>Load older</button>}
    </>
  )
}
