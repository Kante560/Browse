// First run: create .dev.vars with a random local admin password.
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

const file = new URL('../.dev.vars', import.meta.url)
if (!existsSync(file)) writeFileSync(file, `ADMIN_PASSWORD=${randomBytes(9).toString('hex')}\n`, { mode: 0o600 })
console.log(`\n  Dashboard:      http://localhost:8787\n  Local password: ${/ADMIN_PASSWORD=(.*)/.exec(readFileSync(file, 'utf8'))?.[1]}\n`)
