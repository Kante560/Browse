# Zync — v1 Plan

Run 4–6 isolated web sessions side by side. Act in one (master); the same action is mirrored in the others.

## 1. Stack decision

| Choice | Pick | Why |
|---|---|---|
| Shell | **Electron** (not raw CEF) | Has built-in per-profile isolation (`partition`), per-session proxy and CDP (`webContents.debugger`). Ships to Linux and Windows from one codebase. CEF in C++ would take months to reach the same point. |
| Language | TypeScript everywhere | One language for main, preload and UI |
| UI | React + Vite + Tailwind | Fast to build the grid, editor and log |
| Storage | SQLite (built-in `node:sqlite`) | Profiles, settings, relay log. No native module to rebuild per OS |
| Tests | Vitest (unit) + Playwright `_electron` (e2e) | Playwright can drive Electron directly |
| Packaging | electron-builder + electron-updater | NSIS (Windows), AppImage + .deb (Linux), auto-update |

**Fingerprint scope for v1:** UA, timezone, locale and language follow each profile's proxy country, set via CDP. WebRTC leak protection is on. **No** canvas/WebGL noise and no bot-detection evasion: this is a productivity tool, not an anti-detect browser. That avoids the arms race and keeps the tool trustworthy for business buyers.

## 2. Architecture

```
Main process
 ├─ ProfileManager   SQLite + partition "persist:<id>" per profile
 ├─ ProxyManager     session.setProxy + login handler per profile
 ├─ SessionHost      one WebContentsView per profile, tiled grid
 ├─ SyncEngine       master → bus → slaves
 │    ├─ capture     (preload in master)
 │    ├─ resolve     (preload in each slave, fallback selector chain)
 │    └─ dispatch    (CDP Input.* = trusted events)
 ├─ Guardrails       destructive-action detection, confirm, dry-run
 └─ RelayLog         per action, per session result
Renderer (React)     toolbar, grid chrome, profile editor, log panel
```

## 3. Sync engine (the core product)

**Captured actions:** click, text input, key (Enter/Tab/Esc), select/checkbox, scroll, navigation (back, forward, reload, URL bar).

**Target descriptor** (all recorded; slave tries them in order):
1. `data-testid` / `id` (if stable-looking)
2. ARIA role + accessible name
3. Visible text + tag
4. Short CSS path
5. Relative position inside nearest stable ancestor

**Slave execution:**
wait for target (≤ 5 s, configurable) → scroll into view → CDP `Input.dispatchMouseEvent` / `Input.insertText` at the element's center → report `ok | not_found | ambiguous | paused | blocked`.

**Per-session variables:** typing `{{name}}` or `{{email}}` inserts each profile's own value.

**Controls:**
- Sync on/off (global)
- Pause/resume per session (2FA, captcha, a different state)
- Re-elect master (click any tile)
- "Catch up": navigate the slave to the master's current URL

**Guardrails:**
- Flag a click as destructive if its target text or label matches delete / remove / submit / pay / send / transfer / publish / confirm (editable list), or if it is a form submit.
- Destructive action → modal: "Mirror to N sessions?" → Confirm / Master only / Cancel.
- Dry-run mode: slaves highlight the resolved target and do not act.

## 4. Repo layout

```
zync/
├─ electron-builder.yml
├─ src/
│  ├─ main/
│  │  ├─ index.ts             app entry, window
│  │  ├─ profiles.ts          SQLite CRUD, partitions
│  │  ├─ proxy.ts             setProxy, auth, WebRTC policy
│  │  ├─ sessions.ts          WebContentsView lifecycle + tiling
│  │  ├─ cdp.ts               debugger attach, emulation, input
│  │  ├─ sync/
│  │  │  ├─ bus.ts            action routing, per-session state
│  │  │  ├─ dispatch.ts       CDP trusted input
│  │  │  └─ guardrails.ts
│  │  └─ log.ts
│  ├─ preload/
│  │  ├─ session.ts           capture + resolve (runs in every tile)
│  │  └─ app.ts               UI bridge
│  ├─ shared/types.ts         Action, Target, Result, Profile
│  └─ renderer/               React UI
├─ tests/
│  ├─ fixtures/               local test site (variants per "account")
│  ├─ isolation.spec.ts       no cookie or storage leakage
│  ├─ proxy.spec.ts           per-profile egress IP
│  ├─ sync.spec.ts            master → slaves round trip
│  └─ resolver.test.ts        fallback chain unit tests
└─ docs/
```

## 5. Build phases

| # | Phase | Done when |
|---|---|---|
| 0 | Scaffold (Electron + Vite + React + TS + builder) | App window opens on Linux |
| 1 | One session tile renders a page | Loads any URL in the grid |
| 2 | 4–6 isolated profiles | `isolation.spec` passes |
| 3 | Proxy per profile + WebRTC policy + UA/timezone/locale | `proxy.spec` shows a different IP per tile |
| 4 | Sync engine: capture → resolve → dispatch | `sync.spec` passes on the fixture site, including UI variants |
| 5 | Controls: pause, master election, guardrails, dry-run, catch-up | Manual check + e2e |
| 6 | UI polish: profile editor, relay log, layouts (2×2, 3×2, 1+N) | — |
| 7 | Packaging: AppImage, .deb, NSIS, auto-update, CI release (done; see docs/RELEASE.md). Signing: last, after first prod release | Clean install on both OSes |
| 8 | Access keys + admin dashboard (`admin/`), 24 h offline grace period | `access.spec` passes; server deployed |

## 6. Risks

- **Sites that differ per account:** the fallback chain + `not_found` status + pause is the answer; no silent misfires.
- **Platform terms of service:** some sites forbid automation or multiple accounts. Add a first-run notice; the user is responsible.
- **Memory:** about 250 MB per tile, so 6 tiles ≈ 1.5 GB. Fine for v1.
- **Electron upgrades:** ~8-week cadence, much easier than CEF. Pin the version and bump it each quarter.
- **Windows signing:** an OV/EV certificate is needed before public release.

## 7. Known limits (from phase 3)

- **SOCKS5 with login:** Chromium can't do it. Rejected with a message for now; fix later with a small local relay.
- **Location lookup:** "Test proxy" uses `https://ipinfo.io/json` (free tier, rate-limited). Before selling, move to a paid plan or our own endpoint (`ZYNC_GEO_URL`).
- **Timezone/locale overrides** cover pages and iframes, not Web Workers. Fine for v1 (not an anti-detect product).

## 8. Sync limits (from phase 4)

- **Iframes:** actions inside iframes (embedded payment and login widgets) are not mirrored yet. Only the main page is.
- **Not mirrored:** drag-and-drop, hover-only menus, right-click, file uploads and keyboard shortcuts (Ctrl+…). Typing, clicks, dropdowns, checkboxes, Enter/Tab/Esc, scrolling, address bar, Back/Forward/Reload are.
- **Dropdowns:** a `<select>` is set directly in other tiles (not via its popup). Custom JS dropdowns are mirrored as clicks.
