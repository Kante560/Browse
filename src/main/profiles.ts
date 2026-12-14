import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import {
  MAX_PROFILES,
  PROFILE_COLORS,
  type Profile,
  type ProfilePatch,
  type ProxyConfig,
  type ProxyInfo
} from '@shared/types'

/** Encrypts secrets at rest. The app uses the OS keychain; tests use plain text. */
export interface Cipher {
  encrypt(plain: string): string
  decrypt(stored: string): string
}

export const plainCipher: Cipher = { encrypt: (s) => s, decrypt: (s) => s }

interface Row {
  id: string
  name: string
  color: string
  start_url: string
  last_url: string
  position: number
  proxy: string | null
  timezone: string
  locale: string
  variables: string
}

/** Stored proxy JSON: password kept encrypted. */
interface StoredProxy extends Omit<ProxyConfig, 'password'> {
  passwordEnc?: string
}

// Each entry upgrades the schema by one version. Never edit old entries; append.
const MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS profiles (
     id         TEXT PRIMARY KEY,
     name       TEXT NOT NULL,
     color      TEXT NOT NULL,
     start_url  TEXT NOT NULL DEFAULT '',
     last_url   TEXT NOT NULL DEFAULT '',
     position   INTEGER NOT NULL,
     proxy      TEXT,
     variables  TEXT NOT NULL DEFAULT '{}',
     created_at INTEGER NOT NULL
   );
   CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);`,
  `ALTER TABLE profiles ADD COLUMN timezone TEXT NOT NULL DEFAULT '';
   ALTER TABLE profiles ADD COLUMN locale   TEXT NOT NULL DEFAULT '';`
]

/** Profiles + app settings, stored in one SQLite file. */
export class ProfileStore {
  private db: DatabaseSync

  constructor(
    file: string,
    private readonly cipher: Cipher = plainCipher
  ) {
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL')
    this.migrate()
  }

  private migrate(): void {
    const { user_version: current } = this.db.prepare('PRAGMA user_version').get() as { user_version: number }
    // Databases from before versioning already have the v1 tables.
    let v = current === 0 && this.hasTable('profiles') ? 1 : current
    for (; v < MIGRATIONS.length; v++) {
      this.db.exec('BEGIN')
      try {
        this.db.exec(MIGRATIONS[v])
        this.db.exec(`PRAGMA user_version = ${v + 1}`)
        this.db.exec('COMMIT')
      } catch (e) {
        this.db.exec('ROLLBACK')
        throw e
      }
    }
    if (v !== current) this.db.exec(`PRAGMA user_version = ${v}`)
  }

  private hasTable(name: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)
  }

  private toProfile(r: Row): Profile {
    const sp: StoredProxy | null = r.proxy ? JSON.parse(r.proxy) : null
    const proxy: ProxyInfo | undefined = sp
      ? { scheme: sp.scheme, host: sp.host, port: sp.port, username: sp.username, hasPassword: !!sp.passwordEnc }
      : undefined
    return {
      id: r.id,
      name: r.name,
      color: r.color,
      startUrl: r.start_url,
      lastUrl: r.last_url,
      position: r.position,
      proxy,
      timezone: r.timezone,
      locale: r.locale,
      variables: JSON.parse(r.variables)
    }
  }

  private row(id: string): Row | undefined {
    return this.db.prepare('SELECT * FROM profiles WHERE id = ?').get(id) as unknown as Row | undefined
  }

  list(): Profile[] {
    return (this.db.prepare('SELECT * FROM profiles ORDER BY position').all() as unknown as Row[]).map((r) =>
      this.toProfile(r)
    )
  }

  get(id: string): Profile | undefined {
    const r = this.row(id)
    return r && this.toProfile(r)
  }

  /** Full proxy settings including the decrypted password. Main process only. */
  proxyConfig(id: string): ProxyConfig | undefined {
    const raw = this.row(id)?.proxy
    if (!raw) return undefined
    const { passwordEnc, ...rest } = JSON.parse(raw) as StoredProxy
    return passwordEnc ? { ...rest, password: this.cipher.decrypt(passwordEnc) } : rest
  }

  create(name?: string): Profile {
    const existing = this.list()
    if (existing.length >= MAX_PROFILES) throw new Error(`Zync supports up to ${MAX_PROFILES} profiles`)
    const used = new Set(existing.map((p) => p.color))
    const color = PROFILE_COLORS.find((c) => !used.has(c)) ?? PROFILE_COLORS[existing.length % PROFILE_COLORS.length]
    const position = existing.length ? Math.max(...existing.map((p) => p.position)) + 1 : 0
    const id = randomUUID()
    this.db
      .prepare('INSERT INTO profiles (id, name, color, position, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, name?.trim() || this.nextName(existing), color, position, Date.now())
    return this.get(id)!
  }

  update(id: string, patch: ProfilePatch): Profile | undefined {
    const cur = this.get(id)
    const curRow = this.row(id)
    if (!cur || !curRow) return undefined

    let proxyJson = curRow.proxy
    if (patch.proxy === null) proxyJson = null
    else if (patch.proxy) {
      const { password, ...rest } = patch.proxy
      const prev: StoredProxy | null = curRow.proxy ? JSON.parse(curRow.proxy) : null
      // undefined = keep the stored password; '' = remove it.
      const passwordEnc =
        password === undefined ? prev?.passwordEnc : password === '' ? undefined : this.cipher.encrypt(password)
      const stored: StoredProxy = { ...rest, username: rest.username || undefined, passwordEnc }
      proxyJson = JSON.stringify(stored)
    }

    const next = { ...cur, ...patch }
    this.db
      .prepare(
        'UPDATE profiles SET name = ?, color = ?, start_url = ?, proxy = ?, timezone = ?, locale = ?, variables = ? WHERE id = ?'
      )
      .run(
        next.name.trim() || cur.name,
        next.color,
        next.startUrl,
        proxyJson,
        next.timezone,
        next.locale,
        JSON.stringify(next.variables),
        id
      )
    return this.get(id)
  }

  setLastUrl(id: string, url: string): void {
    this.db.prepare('UPDATE profiles SET last_url = ? WHERE id = ?').run(url, id)
  }

  remove(id: string): boolean {
    return this.db.prepare('DELETE FROM profiles WHERE id = ?').run(id).changes > 0
  }

  getSetting(key: string): string | undefined {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined
    return row?.value
  }

  setSetting(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value)
  }

  close(): void {
    this.db.close()
  }

  private nextName(existing: Profile[]): string {
    const names = new Set(existing.map((p) => p.name))
    let n = existing.length + 1
    while (names.has(`Profile ${n}`)) n++
    return `Profile ${n}`
  }
}
