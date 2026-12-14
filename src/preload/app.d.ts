import type { ZyncApi } from './app'

declare global {
  interface Window {
    zync: ZyncApi
  }
}

export {}
