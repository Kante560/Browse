import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const shared = { '@shared': resolve(__dirname, 'src/shared') }

const serverUrl = process.env['ZYNC_SERVER_URL'] ?? ''
if (serverUrl && !/^https:\/\/|^http:\/\/localhost(:|\/|$)/.test(serverUrl)) throw new Error('ZYNC_SERVER_URL must start with https://')

export default defineConfig({
  main: {
    // Address of the admin server (admin/). Empty = a build that needs no access key.
    define: { __ZYNC_SERVER_URL__: JSON.stringify(serverUrl) },
    resolve: { alias: shared }
  },
  preload: {
    resolve: { alias: shared },
    build: {
      rollupOptions: {
        input: {
          app: resolve(__dirname, 'src/preload/app.ts'),
          session: resolve(__dirname, 'src/preload/session.ts')
        }
      }
    }
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    resolve: { alias: shared },
    plugins: [react(), tailwindcss()],
    build: {
      rollupOptions: { input: resolve(__dirname, 'src/renderer/index.html') }
    }
  }
})
