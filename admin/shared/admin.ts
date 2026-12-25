/** What the server sends to the dashboard. */
import type { AppOs } from './protocol'

export interface Session {
  id: string
  personId: number
  name: string
  deviceId: string
  os: AppOs
  version: string
  connectedAt: number
  lastSeen: number
  /** Round trip app → server → app, ms. null until the first report. */
  rtt: number | null
  tiles: number
  sync: boolean
  ok: number
  failed: number
}

export type PersonStatus = 'active' | 'blocked' | 'revoked'

export interface Person {
  id: number
  name: string
  /** Last 4 characters of the key. The key itself is not stored. */
  keyHint: string
  status: PersonStatus
  createdAt: number
  lastSeen: number | null
}

export type ActivityKind =
  | 'sign_in' | 'sign_out' | 'lost' | 'refused' | 'crash'
  | 'disconnect' | 'block' | 'unblock' | 'revoke' | 'create_key' | 'message'
  | 'admin_login' | 'admin_login_failed'

export interface Activity {
  id: number
  at: number
  kind: ActivityKind
  name: string | null
  detail: string
}

export type LiveMessage =
  | { type: 'state'; now: number; sessions: Session[]; people: Person[]; activity: Activity[] }
  | { type: 'session'; session: Session }
  | { type: 'gone'; id: string }
  | { type: 'people'; people: Person[] }
  | { type: 'activity'; entry: Activity }
