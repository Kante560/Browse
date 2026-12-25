// Contracts shared by main, preload and renderer.

export type LayoutId = '2x2' | '3x2' | '1+N'

export interface AppInfo {
  name: string
  version: string
  platform: NodeJS.Platform
  electron: string
  chrome: string
}

export interface Profile {
  id: string
  name: string
  color: string
  /** Opened when the profile has no saved page yet. */
  startUrl: string
  /** Last page the profile was on; restored on launch. */
  lastUrl: string
  /** Position in the grid (0 = first). */
  position: number
  /** Proxy without its password (that never leaves the main process). */
  proxy?: ProxyInfo
  /** IANA zone, e.g. "Europe/Berlin". Empty = system. */
  timezone: string
  /** BCP 47 locale, e.g. "de-DE". Empty = system. */
  locale: string
  variables: Record<string, string>
}

export type ProxyScheme = 'http' | 'https' | 'socks5'

/** Full proxy settings, main process only. */
export interface ProxyConfig {
  scheme: ProxyScheme
  host: string
  port: number
  username?: string
  password?: string
}

/** What the UI may see. */
export interface ProxyInfo {
  scheme: ProxyScheme
  host: string
  port: number
  username?: string
  hasPassword: boolean
}

/** Proxy from the UI. password undefined = keep the stored one, '' = remove it. */
export type ProxyInput = Omit<ProxyConfig, 'password'> & { password?: string }

export interface ProfilePatch {
  name?: string
  color?: string
  startUrl?: string
  timezone?: string
  locale?: string
  variables?: Record<string, string>
  /** null removes the proxy. */
  proxy?: ProxyInput | null
}

export type ProxyCheckResult =
  | { ok: true; ip: string; country?: string; timezone?: string; locale?: string }
  | { ok: false; error: string }

export const MAX_PROFILES = 6

export const PROFILE_COLORS = ['#6d8bff', '#3ecf8e', '#f5a524', '#f25f5c', '#b47cff', '#2ec4d6']

/** How a slave finds the element the master acted on. Strategies are tried in order. */
export interface TargetDescriptor {
  tag: string
  testId?: string
  /** Only ids that look hand-written (not generated). */
  id?: string
  /** name="" of a form field. */
  nameAttr?: string
  role: string
  /** Accessible name: aria-label, <label>, text, placeholder… */
  label?: string
  text?: string
  cssPath: string
  /** Position among elements with the same role + label, to tell repeated items apart. */
  nth?: number
  of?: number
}

export type SyncKey = 'Enter' | 'Tab' | 'Escape'

export type SyncAction =
  /** Mouse is down in the master: find the element now, so the click itself is instant. */
  | { kind: 'prepare'; target: TargetDescriptor }
  | { kind: 'click'; target: TargetDescriptor }
  | { kind: 'input'; target: TargetDescriptor; value: string; secret?: boolean }
  | { kind: 'key'; key: SyncKey }
  | { kind: 'select'; target: TargetDescriptor; value: string }
  | { kind: 'scroll'; x: number; y: number }
  | { kind: 'navigate'; to: string }
  | { kind: 'command'; command: 'back' | 'forward' | 'reload' }

export type SyncStatus =
  | 'ok'
  | 'not_found'
  | 'ambiguous'
  | 'blocked'
  | 'paused'
  | 'error'
  /** Dry run: the element was found and highlighted, nothing was done. */
  | 'preview'
  /** A risky click the user chose not to repeat. */
  | 'skipped'

export interface SyncResult {
  actionId: number
  profileId: string
  kind: SyncAction['kind']
  status: SyncStatus
  detail?: string
  /** From the master's action reaching the engine to done in this tile. */
  ms?: number
  /** Of which: finding the element in the page. */
  findMs?: number
}

/** One mirrored master action, for the activity log. */
export interface SyncActionInfo {
  actionId: number
  kind: SyncAction['kind']
  /** Human summary, e.g. 'Click “Save”'. Typed secrets are masked. */
  summary: string
  /** Field/element the action was on (to merge live typing into one entry). */
  targetKey?: string
  at: number
  held?: boolean
}

/** A risky master click waiting for "Repeat" or "Skip". */
export interface PendingConfirm {
  id: number
  label: string
  word: string
  tiles: number
}

export interface SyncState {
  enabled: boolean
  masterId: string | null
  /** Tiles that currently ignore mirrored actions. */
  paused: string[]
  /** Tiles highlight what they would do, without doing it. */
  dryRun: boolean
  /** Hold risky clicks for confirmation. */
  confirmRisky: boolean
  /** Oldest first; the UI asks about the first. */
  pending: PendingConfirm[]
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export type SessionCommand = 'back' | 'forward' | 'reload' | 'stop'

/** Live state of one tile's browser view, pushed from main to the UI. */
export interface SessionState {
  id: string
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  error?: string
}

export type AccessError = 'unknown_key' | 'blocked' | 'revoked' | 'bad_hello' | 'offline'

/** May this copy of Zync be used? Decided in the main process (src/main/access.ts). */
export type AccessState =
  /** Built without a server address: no access key needed. */
  | { status: 'off' }
  | { status: 'key'; busy?: boolean; error?: AccessError }
  | { status: 'checking' }
  /** until: when Zync locks if the server stays unreachable. */
  | { status: 'open'; name: string; online: boolean; until?: number }
  | { status: 'disconnected' }
  | { status: 'blocked' }
  /** The server has been unreachable for too long. */
  | { status: 'locked' }

export type UpdateState =
  | { status: 'idle' }
  | { status: 'downloading'; version?: string; percent: number }
  | { status: 'ready'; version: string }
