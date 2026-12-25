# Releasing Zync

## Outputs

| OS      | File                          | Auto-update                     |
| ------- | ----------------------------- | ------------------------------- |
| Linux   | `Zync-<v>-x86_64.AppImage`    | yes                             |
| Linux   | `Zync-<v>-amd64.deb`          | no (users install the new .deb) |
| Windows | `Zync-Setup-<v>.exe` (NSIS)   | yes                             |

Update feeds: `latest-linux.yml` (AppImage) and `latest.yml` + `.exe.blockmap` (Windows).

## Local builds

```bash
npm run dist:linux        # dist/*.AppImage, dist/*.deb
npm run dist:win          # dist/Zync-Setup-*.exe (on Linux this needs Wine)
npm run test:packaged     # fuse check + full e2e suite against the packaged app
npm run bench             # click/typing latency (close other heavy apps first)
```

Local builds have no update feed unless `ZYNC_UPDATE_URL` or `GITHUB_REPOSITORY` is set.

## Update feed (choose one)

- **GitHub Releases** (the default in CI). Apps check the repo's latest *published* release.
  A private repo needs a token in the app, so use a public releases repo or the option below.
- **Your own static host** (S3, R2, nginx, …). Set the repo variable `ZYNC_UPDATE_URL=https://dl.example.com/zync`.
  Then upload the installers and `latest*.yml` files to that URL.

Apps check 15 s after start, then every 4 h. Updates download in the background, and the footer shows "Update to <v> — restart".
`ZYNC_DISABLE_UPDATES=1` turns updates off.

## Server address (required for releases)

Release builds ask for an access key and connect to the admin server (`admin/README.md`). Deploy it first, then set the
GitHub repo variable `ZYNC_SERVER_URL`, for example `https://zync-admin.<you>.workers.dev`. The address is baked in at build
time, and tagged builds fail without it. Once released, keep that address working: installed apps depend on it.

Builds without the variable need no key. CI tests the packaged app in that form, then rebuilds it with the address for release.

## Release checklist

0. Check the server is deployed and create a key for yourself.
1. Bump `version` in `package.json`, for example `0.2.0`.
2. Locally: `npm run typecheck && npm test && npm run test:e2e && npm run bench`.
3. Commit, then `git tag v0.2.0 && git push --tags`.
4. CI (`.github/workflows/release.yml`):
   - runs the tests
   - builds Linux and Windows
   - runs the e2e suite against each packaged app
   - creates a **draft** release
5. Smoke-test the draft's installers on clean machines (Windows 10/11, Ubuntu 22.04/24.04):
   - install and launch; the Terms screen appears, then accept
   - enter your access key; you appear in the dashboard; disconnect yourself and reconnect
   - sign in on 2 tiles; mirror a click and some typing
   - set a proxy
   - restart and check logins are kept
   - uninstall
6. Publish the draft. Existing installs update within about 4 h.
7. If something is wrong, mark the release as a pre-release or delete it. Apps only follow published releases.

## Notes

- `appId` (`app.zync.desktop`) must never change after release. It keys Windows installs and user data.
- **Terms of Service:** the source is `docs/TERMS.md`, and users must accept it on first launch.
  - Bump `TERMS_VERSION` in `src/shared/terms.ts` to make everyone accept again after a change.
  - Have the terms reviewed by a lawyer before charging money.
- Licensing: free during early access. Access keys are managed in the admin dashboard.
- Logs are written to `<userData>/logs/zync.log` (*Help → Open logs folder*). User data lives in:
  - `~/.config/Zync` on Linux
  - `%APPDATA%\Zync` on Windows

## Known limits (unsigned builds)

- **Windows:** SmartScreen shows "Windows protected your PC". Users click *More info → Run anyway*.
- **Linux AppImage on Ubuntu 24.04+:** Chromium's sandbox can be blocked by AppArmor. The .deb ships an AppArmor profile, so prefer it there.

## Code signing (last step, after the first successful prod release)

Do not add signing until an unsigned release has shipped and updated cleanly.

- **Windows:**
  1. Get an OV/EV certificate, or use Azure Trusted Signing.
  2. Add `win.signtoolOptions` or `win.azureSignOptions` to `electron-builder.config.cjs`.
  3. Add the secrets (`CSC_LINK`, `CSC_KEY_PASSWORD`, or the Azure credentials) to the CI build job.
  4. Once signed, add `publisherName` so electron-updater checks the signature of updates.
- **Linux:** optionally sign `latest-linux.yml` or the AppImage with GPG. Nothing requires it.
