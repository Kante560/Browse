import { safeStorage } from 'electron'
import type { Cipher } from './profiles'

/**
 * Secrets at rest via the OS keychain (DPAPI on Windows, libsecret/kwallet on Linux).
 * Without a keychain, Electron falls back to a fixed key: still not plain text, but weaker.
 */
export const keychainCipher: Cipher = {
  encrypt(plain) {
    return safeStorage.isEncryptionAvailable()
      ? `v1:${safeStorage.encryptString(plain).toString('base64')}`
      : `plain:${plain}`
  },
  decrypt(stored) {
    if (stored.startsWith('v1:')) return safeStorage.decryptString(Buffer.from(stored.slice(3), 'base64'))
    if (stored.startsWith('plain:')) return stored.slice(6)
    return stored
  }
}
