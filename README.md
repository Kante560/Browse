<p align="center"><img src="build/icon.svg" width="96" alt="Zync logo"></p>

<h1 align="center">Zync</h1>

<p align="center">Run 4–6 isolated browser accounts side by side and do the same thing in all of them at once.</p>

## Download

Get the latest version from [Releases](https://github.com/Kante560/Browse/releases):

- **Windows:** `Zync-Setup-<version>.exe`
- **Linux:** `Zync-<version>-x86_64.AppImage` or `Zync-<version>-amd64.deb`. Prefer the `.deb` on Ubuntu 24.04+.

Zync updates itself. It is free during early access. You need an access key to use it.

> Early builds are not code-signed yet. On Windows, SmartScreen may warn you: choose **More info → Run anyway**.

## What it does

- **Isolated profiles:** each tile has its own cookies, storage, proxy, timezone and language.
- **Mirrored actions:** clicks, typing, keys, selects, scrolling and navigation in the master tile are repeated in every other tile. A click usually reaches them in under 10 ms.
- **Per-account values:** variables such as `{{email}}` are filled in per profile.
- **Safety:**
  - pause any tile
  - dry run
  - confirm before risky clicks (Delete, Pay, Send…)
  - catch up
  - an activity log

## Terms

Using Zync requires accepting the [Terms of Service](docs/TERMS.md). You are responsible for following the rules of the websites you use it with.

## Development

You need Node.js 22.5 or newer.

```bash
npm install
npm run dev           # run the app
npm run typecheck && npm test && npm run test:e2e
npm run bench         # click/typing latency
npm run dist:linux    # or dist:win; installers go to dist/
```

- Admin server and dashboard: [admin/README.md](admin/README.md)
- Releases: [docs/RELEASE.md](docs/RELEASE.md)
- Architecture and roadmap: [docs/PLAN.md](docs/PLAN.md)
- Problems: [open an issue](https://github.com/Kante560/Browse/issues). Logs are under *Help → Open logs folder*.
