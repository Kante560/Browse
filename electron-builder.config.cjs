/**
 * electron-builder config: Linux (AppImage, .deb) and Windows (NSIS installer).
 *
 * Update feed, picked at build time:
 *   ZYNC_UPDATE_URL=https://…/zync   → any static host (S3, R2, nginx…) serving the dist/ files
 *   GITHUB_REPOSITORY=owner/repo     → GitHub Releases (set automatically in GitHub Actions)
 *   neither                          → no auto-update (local test builds)
 *
 * Code signing is intentionally not configured yet (see docs/RELEASE.md).
 */

function publish() {
  if (process.env.ZYNC_UPDATE_URL) return [{ provider: 'generic', url: process.env.ZYNC_UPDATE_URL }]
  if (process.env.GITHUB_REPOSITORY) {
    const [owner, repo] = process.env.GITHUB_REPOSITORY.split('/')
    return [{ provider: 'github', owner, repo, releaseType: 'release' }]
  }
  return null
}

/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: 'app.zync.desktop',
  productName: 'Zync',
  copyright: 'Copyright © 2026 Zync',
  directories: { buildResources: 'build', output: 'dist' },
  files: ['out/**/*', 'package.json'],
  asar: true,
  publish: publish(),

  // Security switches baked into the Electron binary.
  electronFuses: {
    runAsNode: false, // the app can't be used as a generic Node.js runtime
    enableNodeOptionsEnvironmentVariable: false, // NODE_OPTIONS can't inject code
    enableNodeCliInspectArguments: false, // no --inspect debugger attach
    enableCookieEncryption: true, // cookies encrypted at rest with the OS keychain
    enableEmbeddedAsarIntegrityValidation: true, // refuse a tampered app.asar
    onlyLoadAppFromAsar: true
  },

  linux: {
    target: ['AppImage', 'deb'],
    category: 'Network',
    syncDesktopName: true, // window ↔ .desktop entry (taskbar icon) on Wayland/X11
    icon: 'build/icons',
    synopsis: 'Run several browser accounts side by side and mirror your actions across them',
    artifactName: 'Zync-${version}-${arch}.${ext}'
  },
  deb: {
    // Electron's runtime libraries on Debian/Ubuntu.
    depends: ['libgtk-3-0', 'libnotify4', 'libnss3', 'libxss1', 'libxtst6', 'xdg-utils', 'libatspi2.0-0', 'libuuid1', 'libsecret-1-0']
  },

  win: {
    target: [{ target: 'nsis', arch: ['x64'] }],
    icon: 'build/icon.ico'
  },
  nsis: {
    oneClick: false,
    perMachine: false, // per-user install: no admin prompt, updates without UAC
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: 'Zync',
    deleteAppDataOnUninstall: false, // keep profiles/logins unless the user deletes them
    artifactName: 'Zync-Setup-${version}.${ext}'
  }
}
