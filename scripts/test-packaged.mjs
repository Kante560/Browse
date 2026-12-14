/**
 * Run the end-to-end suite against the PACKAGED app (dist/linux-unpacked), not the dev build.
 *
 * Production fuses block the debugger attach Playwright needs, so we test a copy with exactly
 * one fuse turned back on (EnableNodeCliInspectArguments). Everything else is the shipped build.
 *
 *   npm run dist:linux && npm run test:packaged
 */
import { cpSync, existsSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { flipFuses, FuseV1Options, FuseVersion, getCurrentFuseWire } from '@electron/fuses'

const root = resolve(import.meta.dirname, '..')
const win = process.platform === 'win32'
const shipped = join(root, 'dist', win ? 'win-unpacked' : 'linux-unpacked')
const copy = join(root, 'dist', 'e2e-unpacked')
const bin = (dir) => join(dir, win ? 'Zync.exe' : 'zync')

if (!existsSync(bin(shipped))) {
  console.error(`No packaged app. Run: npm run ${win ? 'dist:win' : 'dist:linux'}`)
  process.exit(1)
}

// 1. The shipped binary must have its security fuses set.
const wire = await getCurrentFuseWire(bin(shipped))
const on = (o) => wire[o] === 0x31 // '1'
const expected = {
  RunAsNode: [FuseV1Options.RunAsNode, false],
  EnableNodeOptionsEnvironmentVariable: [FuseV1Options.EnableNodeOptionsEnvironmentVariable, false],
  EnableNodeCliInspectArguments: [FuseV1Options.EnableNodeCliInspectArguments, false],
  EnableCookieEncryption: [FuseV1Options.EnableCookieEncryption, true],
  OnlyLoadAppFromAsar: [FuseV1Options.OnlyLoadAppFromAsar, true]
}
let bad = false
for (const [name, [opt, want]] of Object.entries(expected)) {
  const ok = on(opt) === want
  console.log(`${ok ? '✓' : '✗'} fuse ${name} = ${on(opt)}`)
  bad ||= !ok
}
if (bad) process.exit(1)

// 2. Test copy: identical except the debugger fuse.
rmSync(copy, { recursive: true, force: true })
cpSync(shipped, copy, { recursive: true })
await flipFuses(bin(copy), { version: FuseVersion.V1, [FuseV1Options.EnableNodeCliInspectArguments]: true })

// 3. Full e2e suite against it.
const run = (args, env = {}) =>
  spawnSync('npx', ['playwright', 'test', '--project=e2e', ...args], {
    cwd: root,
    stdio: 'inherit',
    shell: win, // npx is npx.cmd on Windows
    env: { ...process.env, ZYNC_E2E_EXECUTABLE: bin(copy), ...env }
  }).status ?? 1

let status = run(process.argv.slice(2))
// 4. With the real OS keyring (cookie encryption): start, keep logins across a restart.
if (status === 0 && process.argv.length <= 2) {
  console.log('\n— with the OS keyring —')
  status = run(['--workers=1', 'tests/smoke.spec.ts', 'tests/isolation.spec.ts'], { ZYNC_E2E_KEYRING: '1' })
}
rmSync(copy, { recursive: true, force: true })
process.exit(status)
