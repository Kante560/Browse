import { useEffect, useRef, useState } from 'react'
import type { Profile, SyncActionInfo, SyncResult } from '@shared/types'

export interface ActivityEntry {
  key: number
  summary: string
  kind: SyncActionInfo['kind']
  targetKey?: string
  at: number
  held?: boolean
  results: Record<string, SyncResult>
}

const MAX_ENTRIES = 200

/** Collects mirrored actions + per-tile results. Live typing and scrolling merge into one entry. */
export function useActivity(): { entries: ActivityEntry[]; issues: number; clear: () => void } {
  const [entries, setEntries] = useState<ActivityEntry[]>([])
  const ownerRef = useRef(new Map<number, number>()) // actionId → entry key

  useEffect(() => {
    const z = window.zync
    if (!z) return
    const owner = ownerRef.current
    const offs = [
      z.sync.onAction((a) =>
        setEntries((prev) => {
          const top = prev[0]
          const merge =
            top && top.kind === a.kind && (a.kind === 'scroll' || (a.kind === 'input' && top.targetKey === a.targetKey))
          if (merge) {
            owner.set(a.actionId, top.key)
            return [{ ...top, summary: a.summary, at: a.at }, ...prev.slice(1)]
          }
          owner.set(a.actionId, a.actionId)
          const entry: ActivityEntry = { key: a.actionId, summary: a.summary, kind: a.kind, targetKey: a.targetKey, at: a.at, held: a.held, results: {} }
          return [entry, ...prev].slice(0, MAX_ENTRIES)
        })
      ),
      z.sync.onResult((r) =>
        setEntries((prev) => {
          const key = owner.get(r.actionId)
          if (key === undefined) return prev
          return prev.map((e) => (e.key === key ? { ...e, results: { ...e.results, [r.profileId]: r } } : e))
        })
      )
    ]
    return () => offs.forEach((off) => off())
  }, [])

  const issues = entries.filter((e) => Object.values(e.results).some((r) => PROBLEM.has(r.status))).length
  return { entries, issues, clear: () => setEntries([]) }
}

const PROBLEM = new Set<SyncResult['status']>(['not_found', 'ambiguous', 'blocked', 'error'])

const DOT: Record<SyncResult['status'], string> = {
  ok: 'bg-emerald-400',
  preview: 'bg-accent',
  skipped: 'bg-muted/60',
  paused: 'bg-muted/60',
  not_found: 'bg-amber-400',
  ambiguous: 'bg-amber-400',
  blocked: 'bg-amber-400',
  error: 'bg-red-400'
}

const time = (t: number): string => new Date(t).toLocaleTimeString([], { hour12: false })

export function ActivityPanel(props: {
  entries: ActivityEntry[]
  profiles: Profile[]
  masterId: string | null
  onClear: () => void
  onClose: () => void
}) {
  const { entries, profiles, masterId, onClear, onClose } = props
  const others = profiles.filter((p) => p.id !== masterId)
  return (
    <section aria-label="Activity" className="flex h-48 shrink-0 flex-col border-t border-line bg-panel text-xs">
      <div className="flex h-8 shrink-0 items-center gap-3 border-b border-line px-3">
        <span className="font-medium">Activity</span>
        <span className="text-muted">What the master did and how each tile followed</span>
        <div className="ml-auto flex items-center gap-3">
          {others.map((p) => (
            <span key={p.id} className="flex items-center gap-1 text-muted">
              <span className="size-2 rounded-full" style={{ background: p.color }} />
              {p.name}
            </span>
          ))}
          <button onClick={onClear} className="text-muted hover:text-white">
            Clear
          </button>
          <button onClick={onClose} aria-label="Close activity" className="text-muted hover:text-white">
            ×
          </button>
        </div>
      </div>
      <ol className="min-h-0 flex-1 overflow-y-auto">
        {entries.length === 0 && (
          <li className="grid h-full place-items-center text-muted">Actions in the master tile show up here, with how each tile followed.</li>
        )}
        {entries.map((e) => {
          const rs = Object.values(e.results)
          const slowest = rs.reduce((m, r) => Math.max(m, r.ms ?? 0), 0)
          return (
            <li key={e.key} className="flex h-7 items-center gap-3 border-b border-line/50 px-3 hover:bg-line/30">
              <span className="w-16 shrink-0 text-muted tabular-nums">{time(e.at)}</span>
              <span className="min-w-0 flex-1 truncate">
                {e.held && <span className="mr-1 text-amber-300">⚠</span>}
                {e.summary}
              </span>
              <span className="flex shrink-0 items-center gap-1.5">
                {others.map((p) => {
                  const r = e.results[p.id]
                  const tip = r
                    ? `${p.name}: ${r.status.replace('_', ' ')}${r.ms !== undefined ? ` · ${r.ms} ms` : ''}${r.detail ? ` · ${r.detail}` : ''}`
                    : `${p.name}: waiting`
                  return (
                    <span
                      key={p.id}
                      title={tip}
                      aria-label={tip}
                      className={`size-2.5 rounded-full ${r ? DOT[r.status] : 'border border-muted/60'}`}
                    />
                  )
                })}
              </span>
              <span className="w-14 shrink-0 text-right text-muted tabular-nums">{slowest ? `${Math.round(slowest)} ms` : ''}</span>
            </li>
          )
        })}
      </ol>
    </section>
  )
}
