import { useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import type { Profile, Rect, SessionState, SyncResult } from '@shared/types'

interface Props {
  profile: Profile
  master: boolean
  syncing: boolean
  paused: boolean
  dryRun: boolean
  /** Last mirrored action in this tile. */
  result?: SyncResult
  state?: SessionState
  renaming: boolean
  onRenameStart: () => void
  onSettings: () => void
  expanded: boolean
  onExpand: () => void
  onRenameDone: () => void
  style?: CSSProperties
}

export function SessionTile({ profile, master, syncing, paused, dryRun, result, state, renaming, onRenameStart, onSettings, expanded, onExpand, onRenameDone, style }: Props) {
  const { id, name, color } = profile
  const contentRef = useRef<HTMLDivElement>(null)
  const lastRect = useRef<string>('')
  const [draft, setDraft] = useState<string | null>(null) // non-null while editing the address
  const url = draft ?? (state?.url === 'about:blank' ? '' : (state?.url ?? ''))

  // Keep the native browser view glued to this tile's content area.
  const report = (): void => {
    const el = contentRef.current
    if (!el || !window.zync) return
    const r = el.getBoundingClientRect()
    const rect: Rect = { x: r.left, y: r.top, width: r.width, height: r.height }
    const key = JSON.stringify(rect)
    if (key === lastRect.current) return
    lastRect.current = key
    window.zync.session.setBounds(id, rect)
  }

  useLayoutEffect(() => {
    const el = contentRef.current
    if (!el || !window.zync) return
    const ro = new ResizeObserver(report)
    ro.observe(el)
    window.addEventListener('resize', report)
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', report)
      lastRect.current = ''
      window.zync.session.setBounds(id, null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  // Tiles can move without resizing (e.g. a profile before this one was removed).
  useLayoutEffect(report)

  const submit = (e: FormEvent): void => {
    e.preventDefault()
    if (draft === null || !draft.trim()) return
    window.zync?.session.navigate(id, draft)
    setDraft(null)
    ;(document.activeElement as HTMLElement | null)?.blur()
  }

  const cmd = (c: 'back' | 'forward' | 'reload' | 'stop') => () => window.zync?.session.command(id, c)

  return (
    <section
      data-session={id}
      style={style}
      className={`flex min-h-0 flex-col overflow-hidden rounded-lg border bg-panel ${
        syncing && master ? 'border-accent/70' : syncing && paused ? 'border-line opacity-70' : 'border-line'
      }`}
    >
      <div className="flex h-8 shrink-0 items-center gap-1.5 border-b border-line px-2 text-xs">
        <button
          aria-label={`${name} settings`}
          title={profile.proxy ? `Settings · proxy ${profile.proxy.host}:${profile.proxy.port}` : 'Settings'}
          onClick={onSettings}
          className="ml-0.5 grid size-5 shrink-0 place-items-center rounded hover:bg-line"
        >
          <span
            className={`size-2 rounded-full ${profile.proxy ? 'ring-2 ring-offset-1 ring-offset-panel' : ''}`}
            style={{ background: color, ['--tw-ring-color' as string]: color }}
          />
        </button>
        {renaming ? (
          <NameEditor id={id} name={name} onDone={onRenameDone} />
        ) : (
          <span
            className="max-w-32 shrink-0 truncate"
            title={state?.title ? `${name} — ${state.title}` : `${name} (double-click to rename)`}
            onDoubleClick={onRenameStart}
          >
            {name}
          </span>
        )}
        {master && (
          <span
            className={`shrink-0 rounded px-1.5 text-[10px] ${syncing ? 'bg-accent text-white' : 'bg-accent/20 text-accent'}`}
          >
            MASTER
          </span>
        )}
        {syncing && !master && (
          <IconButton
            label={paused ? `Resume sync in ${name}` : `Pause sync in ${name}`}
            onClick={() => window.zync?.sync.pause(id, !paused)}
          >
            {paused ? '▶' : '⏸'}
          </IconButton>
        )}
        {syncing && !master && paused && (
          <span className="shrink-0 rounded bg-line px-1.5 text-[10px] text-muted">PAUSED</span>
        )}
        {syncing && !master && !paused && result && result.status !== 'ok' && (dryRun || result.status !== 'preview') && (
          <span role="status" title={result.detail} className={`shrink-0 rounded px-1.5 text-[10px] ${CHIP[result.status]}`}>
            {STATUS_TEXT[result.status]}
          </span>
        )}

        <div className="ml-1 flex shrink-0 items-center">
          <IconButton label="Back" disabled={!state?.canGoBack} onClick={cmd('back')}>
            ‹
          </IconButton>
          <IconButton label="Forward" disabled={!state?.canGoForward} onClick={cmd('forward')}>
            ›
          </IconButton>
          {state?.loading ? (
            <IconButton label="Stop" onClick={cmd('stop')}>
              ×
            </IconButton>
          ) : (
            <IconButton label="Reload" disabled={!state} onClick={cmd('reload')}>
              ↻
            </IconButton>
          )}
        </div>

        <form onSubmit={submit} className="min-w-0 flex-1">
          <input
            aria-label={`${name} address`}
            value={url}
            placeholder="Search or enter address"
            spellCheck={false}
            onChange={(e) => setDraft(e.target.value)}
            onFocus={(e) => {
              setDraft(url)
              e.target.select()
            }}
            onBlur={() => setDraft(null)}
            onKeyDown={(e) => e.key === 'Escape' && (e.target as HTMLInputElement).blur()}
            className="h-6 w-full rounded border border-transparent bg-ink/60 px-2 text-xs text-white/90 outline-none placeholder:text-muted/70 focus:border-accent/60"
          />
        </form>

        <IconButton label={expanded ? 'Show all tiles' : `Expand ${name}`} onClick={onExpand}>
          {expanded ? '⤡' : '⤢'}
        </IconButton>
        <IconButton label={`${name} options`} onClick={() => void window.zync?.profiles.menu(id)}>
          ⋯
        </IconButton>
      </div>

      <div ref={contentRef} className="relative min-h-0 flex-1">
        {state?.loading && <div className="absolute inset-x-0 top-0 h-0.5 animate-pulse bg-accent" />}
        <div className="grid h-full place-items-center px-4 text-center text-xs text-muted">
          {state?.error ?? (state ? '' : 'Enter an address to start')}
        </div>
      </div>
    </section>
  )
}

function NameEditor({ id, name, onDone }: { id: string; name: string; onDone: () => void }) {
  const [value, setValue] = useState(name)
  const finished = useRef(false)
  const finish = (keep: boolean): void => {
    if (finished.current) return
    finished.current = true
    if (keep && value.trim() && value.trim() !== name) void window.zync?.profiles.update(id, { name: value.trim() })
    onDone()
  }
  return (
    <input
      autoFocus
      aria-label="Profile name"
      value={value}
      maxLength={60}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(true)
        if (e.key === 'Escape') finish(false)
      }}
      className="h-6 w-32 shrink-0 rounded border border-accent/60 bg-ink px-2 text-xs text-white outline-none"
    />
  )
}

const STATUS_TEXT: Record<SyncResult['status'], string> = {
  ok: 'OK',
  not_found: '⚠ Not found',
  ambiguous: '⚠ Ambiguous',
  blocked: '⚠ Blocked',
  paused: 'Paused',
  error: '⚠ Error',
  preview: 'Dry run ✓',
  skipped: 'Skipped'
}

const WARN = 'bg-amber-500/20 text-amber-300'
const CHIP: Record<SyncResult['status'], string> = {
  ok: '',
  not_found: WARN,
  ambiguous: WARN,
  blocked: WARN,
  paused: 'bg-line text-muted',
  error: 'bg-red-500/20 text-red-300',
  preview: 'bg-accent/20 text-accent',
  skipped: 'bg-line text-muted'
}

function IconButton(props: { label: string; disabled?: boolean; onClick: () => void; children: string }) {
  return (
    <button
      type="button"
      aria-label={props.label}
      title={props.label}
      disabled={props.disabled}
      onClick={props.onClick}
      className="grid size-6 shrink-0 place-items-center rounded text-sm text-muted hover:bg-line hover:text-white disabled:opacity-30 disabled:hover:bg-transparent"
    >
      {props.children}
    </button>
  )
}
