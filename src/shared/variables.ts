/**
 * Per-account values when mirroring typed text.
 *  - "{{email}}" anywhere is replaced with the slave's own variable.
 *  - Typing exactly the master's own value of a variable sends the slave's value instead.
 */
export function personalize(value: string, master: Record<string, string>, slave: Record<string, string>): string {
  for (const [k, v] of Object.entries(master)) {
    if (v && value === v && slave[k] !== undefined && slave[k] !== '') return slave[k]
  }
  return value.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (m, k: string) => slave[k] ?? m)
}

export const VARIABLE_KEY = /^[A-Za-z][\w.-]{0,31}$/
export const MAX_VARIABLES = 20
