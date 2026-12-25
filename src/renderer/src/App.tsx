import { useEffect, useState, type CSSProperties } from 'react'
import {
  MAX_PROFILES,
  type AppInfo,
  type LayoutId,
  type Profile,
  type SessionState,
  type SyncResult,
  type SyncState,
  type UpdateState
} from '@shared/types'
import { AccessStatus, AdminMessages } from './Access'
import { ActivityPanel, useActivity } from './ActivityPanel'
import { ProfileDrawer } from './ProfileDrawer'
import { SessionTile } from './SessionTile'
import logo from '../../../build/icon.svg' // the brand mark; installers' icons are rendered from it
import { SyncSettingsDrawer } from './SyncSettingsDrawer'

const LAYOUTS: { id: LayoutId; label: string }[] = [
  { id: '2x2', label: '2×2' },
  { id: '3x2', label: '3×2' },
  { id: '1+N', label: '1+N' }
]

export function App() {
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [layout, setLayout] = useState<LayoutId>('2x2')
  const [profiles, setProfiles] = useState<Profile[] | null>(null)
  const [states, setStates] = useState<Record<string, SessionState>>({})
  const [renaming, setRenaming] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [sync, setSync] = useState<SyncState>({
    enabled: false,
    masterId: null,
    paused: [],
    dryRun: false,
    confirmRisky: true,
    pending: []
  })
  /** Last mirrored-action result per tile; only problems are shown. */
  const [results, setResults] = useState<Record<string, SyncResult>>({})
  const [activityOpen, setActivityOpen] = useState(false)
  const [syncSettingsOpen, setSyncSettingsOpen] = useState(false)
  /** One tile shown alone (e.g. to deal with a 2FA prompt); the others keep syncing. */
  const [expanded, setExpanded] = useState<string | null>(null)
  const activity = useActivity()
  const [update, setUpdate] = useState<UpdateState>({ status: 'idle' })

  useEffect(() => {
    // window.zync only exists inside the Electron app, not when the dev URL is opened in a normal browser.
    const z = window.zync
    if (!z) return
    void z.info().then(setInfo)
    void z.settings.layout().then(setLayout)
    void z.profiles.list().then(setProfiles)
    void z.sync.get().then(setSync)
    void z.update.state().then(setUpdate)
    const offs = [
      z.profiles.onChanged(setProfiles),
      z.profiles.onRename(setRenaming),
      z.profiles.onEdit((id) => {
        setSyncSettingsOpen(false)
        setEditing(id)
      }),
      z.update.onState(setUpdate),
      z.ui.onCommand((c) => {
        if (c.type === 'layout') chooseLayout(c.layout)
        if (c.type === 'activity') setActivityOpen((o) => !o)
      }),
      z.session.onState((s) => setStates((prev) => ({ ...prev, [s.id]: s }))),
      z.sync.onState((s) => {
        setSync(s)
        if (!s.enabled) setResults({})
      }),
      z.sync.onResult((r) =>
        setResults((prev) => {
          // A routine scroll that worked must not hide a problem from the action before it.
          if (r.status === 'ok' && (r.kind === 'scroll' || r.kind === 'prepare') && prev[r.profileId]) return prev
          return { ...prev, [r.profileId]: r }
        })
      )
    ]
    return () => offs.forEach((off) => off())
  }, [])

  const chooseLayout = (l: LayoutId): void => {
    setLayout(l)
    window.zync?.settings.setLayout(l)
  }

  const count = profiles?.length ?? 0
  const editingProfile = profiles?.find((p) => p.id === editing)
  const shown = expanded && profiles?.some((p) => p.id === expanded) ? profiles.filter((p) => p.id === expanded) : profiles
  const canAdd = profiles !== null && count < MAX_PROFILES

  return (
    <div className="flex h-full flex-col">
      <header className="flex h-12 shrink-0 items-center gap-4 border-b border-line bg-panel px-4">
        <span className="flex items-center gap-2 text-lg font-semibold tracking-tight">
          <img src={logo} alt="" className="h-7 w-7" draggable={false} />
          <span>
            Z<span className="text-accent">ync</span>
          </span>
        </span>

        <div className="flex rounded-md border border-line p-0.5" role="radiogroup" aria-label="Layout">
          {LAYOUTS.map((l) => (
            <button
              key={l.id}
              role="radio"
              aria-checked={layout === l.id}
              onClick={() => chooseLayout(l.id)}
              className={`rounded px-2.5 py-1 text-xs ${
                layout === l.id ? 'bg-accent text-white' : 'text-muted hover:text-white'
              }`}
            >
              {l.label}
            </button>
          ))}
        </div>

        <div className="ml-auto flex items-center gap-2">
          {sync.enabled && (
            <>
              <button
                role="switch"
                aria-checked={sync.dryRun}
                aria-label="Dry run"
                title="Other tiles highlight what they would do, without doing it"
                onClick={() => window.zync?.sync.dryRun(!sync.dryRun)}
                className={`rounded-md px-3 py-1 text-xs ${
                  sync.dryRun ? 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/40' : 'text-muted hover:text-white'
                }`}
              >
                Dry run
              </button>
              <button
                title="Send every tile to the master's current page"
                onClick={() => window.zync?.sync.catchUp(null)}
                className="rounded-md px-3 py-1 text-xs text-muted hover:text-white"
              >
                Catch up
              </button>
              <span className="mx-1 h-4 w-px bg-line" />
            </>
          )}
          <button
            aria-label="Sync settings"
            title="Sync settings & shortcuts"
            onClick={() => {
              setEditing(null)
              setSyncSettingsOpen((o) => !o)
            }}
            className={`grid size-7 place-items-center rounded-md text-sm ${syncSettingsOpen ? 'bg-line text-white' : 'text-muted hover:text-white'}`}
          >
            ⚙
          </button>
          <span className="text-xs text-muted">
            {count}/{MAX_PROFILES}
          </span>
          <button
            disabled={!canAdd}
            onClick={() => void window.zync?.profiles.create()}
            title={canAdd ? 'Add a profile' : `Up to ${MAX_PROFILES} profiles`}
            className="rounded-md border border-line px-3 py-1 text-xs text-white/90 hover:border-accent/60 disabled:opacity-40 disabled:hover:border-line"
          >
            + Profile
          </button>
          <button
            role="switch"
            aria-checked={sync.enabled}
            aria-label="Sync"
            disabled={count < 2}
            title={count < 2 ? 'Add a second profile to sync' : 'Copy what you do in the master tile to all others'}
            onClick={() => window.zync?.sync.set(!sync.enabled)}
            className={`flex items-center gap-1.5 rounded-md px-3 py-1 text-xs transition-colors disabled:opacity-40 ${
              sync.enabled ? 'bg-accent text-white' : 'border border-line text-white/80 hover:border-accent/60'
            }`}
          >
            <span className={`size-1.5 rounded-full ${sync.enabled ? 'animate-pulse bg-white' : 'bg-muted'}`} />
            {sync.enabled ? 'Sync on' : 'Sync off'}
          </button>
        </div>
      </header>

      <AdminMessages />
      {sync.enabled && sync.pending[0] && <ConfirmBar pending={sync.pending[0]} more={sync.pending.length - 1} />}

      <div className="flex min-h-0 flex-1">
      {profiles && count === 0 ? (
        <main className="grid min-w-0 flex-1 place-items-center">
          <div className="text-center">
            <p className="mb-3 text-sm text-muted">No profiles yet</p>
            <button
              onClick={() => void window.zync?.profiles.create()}
              className="rounded-md bg-accent px-4 py-2 text-sm text-white hover:bg-accent/90"
            >
              + Add profile
            </button>
          </div>
        </main>
      ) : (
        <main
          className="grid min-h-0 min-w-0 flex-1 gap-2 p-2"
          style={gridStyle(expanded ? '1+N' : layout, shown?.length ?? 0)}
        >
          {shown?.map((p, i) => (
            <SessionTile
              key={p.id}
              profile={p}
              master={p.id === sync.masterId}
              syncing={sync.enabled}
              paused={sync.paused.includes(p.id)}
              dryRun={sync.dryRun}
              result={results[p.id]}
              state={states[p.id]}
              renaming={renaming === p.id}
              onRenameStart={() => setRenaming(p.id)}
              onSettings={() => {
                setSyncSettingsOpen(false)
                setEditing(p.id)
              }}
              expanded={expanded === p.id}
              onExpand={() => setExpanded((cur) => (cur === p.id ? null : p.id))}
              onRenameDone={() => setRenaming(null)}
              style={!expanded && layout === '1+N' && i === 0 ? { gridRow: `span ${Math.max(1, count - 1)}` } : undefined}
            />
          ))}
        </main>
      )}
      {editingProfile && <ProfileDrawer key={editingProfile.id} profile={editingProfile} onClose={() => setEditing(null)} />}
      {syncSettingsOpen && !editingProfile && (
        <SyncSettingsDrawer confirmRisky={sync.confirmRisky} onClose={() => setSyncSettingsOpen(false)} />
      )}
      </div>

      {activityOpen && profiles && (
        <ActivityPanel
          entries={activity.entries}
          profiles={profiles}
          masterId={sync.masterId}
          onClear={activity.clear}
          onClose={() => setActivityOpen(false)}
        />
      )}

      <footer className="flex h-6 shrink-0 items-center gap-3 border-t border-line bg-panel px-3 text-[11px] text-muted">
        <button
          onClick={() => setActivityOpen((o) => !o)}
          aria-pressed={activityOpen}
          className={`flex items-center gap-1.5 hover:text-white ${activityOpen ? 'text-white' : ''}`}
        >
          Activity
          {activity.issues > 0 && (
            <span className="rounded bg-amber-500/20 px-1 text-amber-300" aria-label={`${activity.issues} with problems`}>
              {activity.issues}
            </span>
          )}
        </button>
        <span className="h-3 w-px bg-line" />
        <span>Zync {info?.version}</span>
        <span>Electron {info?.electron}</span>
        <span>Chromium {info?.chrome}</span>
        <span className="ml-auto" />
        <AccessStatus />
        {update.status === 'downloading' && <span>Downloading update… {update.percent}%</span>}
        {update.status === 'ready' && (
          <button
            onClick={() => window.zync?.update.install()}
            className="rounded bg-accent px-2 text-white hover:bg-accent/90"
            title="Zync restarts; your profiles and logins are kept"
          >
            Update to {update.version} — restart
          </button>
        )}
        <span>{info?.platform}</span>
      </footer>
    </div>
  )
}

/** A risky master click is held; the other tiles wait for this answer. Sits above the tiles, never under them. */
function ConfirmBar({ pending, more }: { pending: SyncState['pending'][number]; more: number }) {
  const decide = (repeat: boolean) => window.zync?.sync.decide(pending.id, repeat)
  return (
    <div
      role="alertdialog"
      aria-label="Confirm risky action"
      className="flex h-11 shrink-0 items-center gap-3 border-b border-amber-500/30 bg-amber-500/10 px-4 text-xs"
    >
      <span className="text-amber-300">⚠</span>
      <span className="min-w-0 truncate">
        The master clicked <b className="text-white">“{pending.label}”</b>
        <span className="text-muted"> ({pending.word})</span>. Repeat it in {pending.tiles}{' '}
        {pending.tiles === 1 ? 'tile' : 'tiles'}?
        {more > 0 && <span className="text-muted"> · {more} more waiting</span>}
      </span>
      <div className="ml-auto flex shrink-0 gap-2">
        <button onClick={() => decide(false)} className="rounded-md px-3 py-1 text-muted hover:text-white">
          Skip
        </button>
        <button onClick={() => decide(true)} className="rounded-md bg-amber-500 px-3 py-1 font-medium text-black hover:bg-amber-400">
          Repeat in {pending.tiles}
        </button>
      </div>
    </div>
  )
}

/** Grid shape for the chosen layout and current number of profiles. */
function gridStyle(layout: LayoutId, n: number): CSSProperties {
  const rows = (cols: number) => `repeat(${Math.max(1, Math.ceil(n / cols))}, minmax(0, 1fr))`
  switch (layout) {
    case '2x2':
      return { gridTemplateColumns: `repeat(${Math.min(2, Math.max(1, n))}, minmax(0, 1fr))`, gridTemplateRows: rows(2) }
    case '3x2':
      return { gridTemplateColumns: `repeat(${Math.min(3, Math.max(1, n))}, minmax(0, 1fr))`, gridTemplateRows: rows(3) }
    case '1+N':
      return n <= 1
        ? { gridTemplateColumns: 'minmax(0, 1fr)', gridTemplateRows: 'minmax(0, 1fr)' }
        : { gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 1fr)', gridTemplateRows: `repeat(${n - 1}, minmax(0, 1fr))` }
  }
}
