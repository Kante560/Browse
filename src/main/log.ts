import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'

/**
 * Plain local log file for support: <userData>/logs/zync.log (rotated at 5 MB, one old copy).
 * This file never leaves the machine (what the server gets is defined in admin/shared/protocol.ts). Never log typed text, passwords or proxy credentials.
 */

const MAX_BYTES = 5 * 1024 * 1024
let file: string | null = null

function path(): string {
  if (!file) {
    const dir = join(app.getPath('userData'), 'logs')
    mkdirSync(dir, { recursive: true })
    file = join(dir, 'zync.log')
  }
  return file
}

function write(level: string, args: unknown[]): void {
  const line = `${new Date().toISOString()} ${level.padEnd(5)} ${args
    .map((a) => (a instanceof Error ? (a.stack ?? a.message) : typeof a === 'string' ? a : JSON.stringify(a)))
    .join(' ')}\n`
  if (!app.isPackaged) process.stdout.write(line)
  try {
    const f = path()
    try {
      if (statSync(f).size > MAX_BYTES) renameSync(f, `${f}.1`)
    } catch {
      /* no file yet */
    }
    appendFileSync(f, line)
  } catch {
    /* logging must never crash the app */
  }
}

export const log = {
  info: (...a: unknown[]) => write('INFO', a),
  warn: (...a: unknown[]) => write('WARN', a),
  error: (...a: unknown[]) => write('ERROR', a),
  debug: (...a: unknown[]) => write('DEBUG', a)
}

export const logFile = (): string => path()

/** Record crashes and hangs instead of failing silently. */
export function installCrashLogging(): void {
  process.on('uncaughtException', (e) => log.error('uncaught exception', e))
  process.on('unhandledRejection', (e) => log.error('unhandled rejection', e))
  app.on('render-process-gone', (_e, wc, d) => log.error('renderer gone', d.reason, d.exitCode, wc.getURL().slice(0, 200)))
  app.on('child-process-gone', (_e, d) => log.error('child process gone', d.type, d.reason, d.exitCode))
}
