import { useEffect, useState } from 'react'
import type { Activity, LiveMessage, Person, Session } from '../../shared/admin'

export interface LiveData {
  /** False while the connection to the server is down: what is shown may be out of date. */
  connected: boolean
  loaded: boolean
  /** Server clock minus this computer's clock. */
  skew: number
  sessions: Session[]
  people: Person[]
  activity: Activity[]
  /** Recent pings per session, oldest first. Kept in this tab only. */
  pings: Record<string, number[]>
}

const EMPTY: LiveData = { connected: false, loaded: false, skew: 0, sessions: [], people: [], activity: [], pings: {} }
const KEEP_PINGS = 30

export async function api<T = unknown>(path: string, body?: unknown, method = 'POST'): Promise<T> {
  const res = await fetch(path, { method, body: body === undefined ? undefined : JSON.stringify(body) }).catch(() => {
    throw new Error('Can’t reach the server')
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error ?? `Server error (${res.status})`)
  return data as T
}

function apply(d: LiveData, m: LiveMessage): LiveData {
  switch (m.type) {
    case 'state':
      return { ...d, connected: true, loaded: true, skew: m.now - Date.now(), sessions: m.sessions, people: m.people, activity: m.activity }
    case 'session': {
      const s = m.session
      const known = d.sessions.some((x) => x.id === s.id)
      const sessions = known ? d.sessions.map((x) => (x.id === s.id ? s : x)) : [...d.sessions, s]
      const pings = s.rtt === null ? d.pings : { ...d.pings, [s.id]: [...(d.pings[s.id] ?? []), s.rtt].slice(-KEEP_PINGS) }
      return { ...d, sessions, pings }
    }
    case 'gone': {
      const { [m.id]: _, ...pings } = d.pings
      return { ...d, sessions: d.sessions.filter((s) => s.id !== m.id), pings }
    }
    case 'people':
      return { ...d, people: m.people }
    case 'activity':
      return { ...d, activity: [m.entry, ...d.activity] }
  }
}

/** Live data from the server; reconnects by itself. */
export function useLive(onSignedOut: () => void): [LiveData, (older: Activity[]) => void] {
  const [data, setData] = useState(EMPTY)

  useEffect(() => {
    let ws: WebSocket
    let retry: ReturnType<typeof setTimeout>
    let stopped = false
    const connect = (): void => {
      ws = new WebSocket(`${location.origin.replace('http', 'ws')}/api/live`)
      ws.onmessage = (e) => setData((d) => apply(d, JSON.parse(e.data)))
      ws.onclose = async () => {
        if (stopped) return
        setData((d) => ({ ...d, connected: false }))
        const res = await fetch('/api/me').catch(() => null)
        if (stopped) return
        if (res?.status === 401) onSignedOut()
        else retry = setTimeout(connect, 3000)
      }
    }
    connect()
    return () => {
      stopped = true
      clearTimeout(retry)
      ws.close()
    }
  }, [onSignedOut])

  return [data, (older) => setData((d) => ({ ...d, activity: [...d.activity, ...older] }))]
}
