/**
 * Messages between the Zync app and the server (/v1/connect).
 *
 * Privacy rule: the app never sends URLs, typed text, button labels, profile names,
 * cookies or proxy details. Only what is listed here. Adding a field means updating the terms.
 */

export type AppOs = 'windows' | 'linux' | 'mac' | 'other'

export type ClientMessage =
  /** Must be the first message. The key goes here, not in the URL, so it never lands in logs. */
  | { type: 'hello'; key: string; deviceId: string; os: AppOs; version: string; tiles: number; sync: boolean }
  /** Every `reportEverySec`. ok/failed = mirrored actions since the last report. rtt = last hello/report → reply, in ms. */
  | { type: 'report'; rtt: number | null; tiles: number; sync: boolean; ok: number; failed: number }
  | { type: 'crash'; reason: string }

export type ServerMessage =
  | { type: 'welcome'; sessionId: string; name: string; reportEverySec: number }
  | { type: 'ack' }
  | { type: 'message'; text: string }
  /** The socket closes right after. Do not reconnect automatically. */
  | { type: 'disconnected' }
  | { type: 'denied'; reason: DenyReason }

export type DenyReason = 'unknown_key' | 'blocked' | 'revoked' | 'bad_hello'

/** WebSocket close codes. Any other code means "connection lost": the app should reconnect. */
export const CLOSE = { replaced: 4000, disconnected: 4001, denied: 4003, tooFast: 4008 } as const

export const REPORT_EVERY_SEC = 30
