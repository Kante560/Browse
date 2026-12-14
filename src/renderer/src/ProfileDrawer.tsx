import { useMemo, useState, type ReactNode } from 'react'
import { parseProxy } from '@shared/proxy'
import { PROFILE_COLORS, type Profile, type ProfilePatch, type ProxyCheckResult, type ProxyScheme } from '@shared/types'

type Scheme = ProxyScheme | 'none'

interface Form {
  name: string
  color: string
  startUrl: string
  scheme: Scheme
  host: string
  port: string
  username: string
  password: string // blank = keep saved
  timezone: string
  locale: string
  variables: [string, string][]
}

const fromProfile = (p: Profile): Form => ({
  name: p.name,
  color: p.color,
  startUrl: p.startUrl,
  scheme: p.proxy?.scheme ?? 'none',
  host: p.proxy?.host ?? '',
  port: p.proxy ? String(p.proxy.port) : '',
  username: p.proxy?.username ?? '',
  password: '',
  timezone: p.timezone,
  locale: p.locale,
  variables: Object.entries(p.variables)
})

const varsObject = (rows: [string, string][]): Record<string, string> =>
  Object.fromEntries(rows.filter(([k]) => k.trim()).map(([k, v]) => [k.trim(), v]))

const COMMON_LOCALES = [
  'en-US', 'en-GB', 'en-CA', 'en-AU', 'en-IN', 'en-NG', 'de-DE', 'fr-FR', 'es-ES', 'es-MX', 'it-IT', 'nl-NL',
  'pt-BR', 'pt-PT', 'pl-PL', 'sv-SE', 'tr-TR', 'ru-RU', 'uk-UA', 'ar-AE', 'ja-JP', 'ko-KR', 'zh-CN', 'zh-TW'
]

export function ProfileDrawer({ profile, onClose }: { profile: Profile; onClose: () => void }) {
  const original = useMemo(() => fromProfile(profile), [profile])
  const [form, setForm] = useState<Form>(original)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [check, setCheck] = useState<ProxyCheckResult | 'running' | null>(null)
  const [paste, setPaste] = useState('')
  const timezones = useMemo(() => Intl.supportedValuesOf('timeZone'), [])

  const set = <K extends keyof Form>(k: K, v: Form[K]): void => setForm((f) => ({ ...f, [k]: v }))

  const proxyInput = () =>
    form.scheme === 'none'
      ? null
      : {
          scheme: form.scheme,
          host: form.host.trim(),
          port: Number(form.port),
          username: form.username.trim() || undefined,
          password: form.password || undefined
        }

  const proxyChanged =
    form.scheme !== original.scheme ||
    form.host !== original.host ||
    form.port !== original.port ||
    form.username !== original.username ||
    form.password !== ''

  const applyPaste = (text: string): void => {
    setPaste(text)
    const p = parseProxy(text, form.scheme === 'none' ? 'http' : form.scheme)
    if (!p) return
    setForm((f) => ({
      ...f,
      scheme: p.scheme,
      host: p.host,
      port: String(p.port),
      username: p.username ?? '',
      password: p.password ?? ''
    }))
    setPaste('')
  }

  const runCheck = async (): Promise<void> => {
    setCheck('running')
    setCheck(await window.zync.profiles.checkProxy(profile.id, proxyInput()))
  }

  const save = async (): Promise<void> => {
    const patch: ProfilePatch = {}
    for (const k of ['name', 'color', 'startUrl', 'timezone', 'locale'] as const) {
      if (form[k] !== original[k]) patch[k] = form[k]
    }
    if (proxyChanged) patch.proxy = proxyInput()
    const vars = varsObject(form.variables)
    if (JSON.stringify(vars) !== JSON.stringify(varsObject(original.variables))) patch.variables = vars
    if (Object.keys(patch).length === 0) return onClose()
    setSaving(true)
    const res = await window.zync.profiles.update(profile.id, patch)
    setSaving(false)
    if (res.ok) onClose()
    else setError(res.error)
  }

  return (
    <aside
      aria-label="Profile settings"
      className="flex w-[340px] shrink-0 flex-col border-l border-line bg-panel"
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
    >
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line px-4 text-sm">
        <span className="size-2.5 rounded-full" style={{ background: form.color }} />
        <span className="truncate font-medium">{profile.name}</span>
        <button onClick={onClose} aria-label="Close settings" className="ml-auto text-muted hover:text-white">
          ×
        </button>
      </div>

      <div className="flex-1 space-y-5 overflow-y-auto p-4 text-xs">
        <Section title="Profile">
          <Field label="Name">
            <input className={inputCls} value={form.name} maxLength={60} onChange={(e) => set('name', e.target.value)} />
          </Field>
          <Field label="Color">
            <div className="flex gap-2.5 px-0.5 pt-1">
              {PROFILE_COLORS.map((c) => (
                <button
                  key={c}
                  aria-label={`Color ${c}`}
                  onClick={() => set('color', c)}
                  className={`size-5 rounded-full ${form.color === c ? 'ring-2 ring-white ring-offset-2 ring-offset-panel' : ''}`}
                  style={{ background: c }}
                />
              ))}
            </div>
          </Field>
          <Field label="Start page" hint="Opened when the profile has no saved page.">
            <input
              className={inputCls}
              value={form.startUrl}
              placeholder="https://…"
              onChange={(e) => set('startUrl', e.target.value)}
            />
          </Field>
        </Section>

        <Section title="Proxy">
          <Field label="Type">
            <select
              aria-label="Proxy type"
              className={inputCls}
              value={form.scheme}
              onChange={(e) => set('scheme', e.target.value as Scheme)}
            >
              <option value="none">No proxy (direct)</option>
              <option value="http">HTTP</option>
              <option value="https">HTTPS</option>
              <option value="socks5">SOCKS5</option>
            </select>
          </Field>

          {form.scheme !== 'none' && (
            <>
              <Field label="Paste" hint="host:port:user:pass, user:pass@host:port or a full URL">
                <input
                  aria-label="Paste proxy"
                  className={inputCls}
                  value={paste}
                  placeholder="Paste from your provider"
                  onChange={(e) => applyPaste(e.target.value)}
                />
              </Field>
              <div className="flex gap-2">
                <Field label="Host" grow>
                  <input aria-label="Proxy host" className={inputCls} value={form.host} onChange={(e) => set('host', e.target.value)} />
                </Field>
                <Field label="Port" width="w-20">
                  <input
                    aria-label="Proxy port"
                    className={inputCls}
                    inputMode="numeric"
                    value={form.port}
                    onChange={(e) => set('port', e.target.value.replace(/\D/g, ''))}
                  />
                </Field>
              </div>
              <div className="flex gap-2">
                <Field label="Username" grow>
                  <input
                    aria-label="Proxy username"
                    className={inputCls}
                    value={form.username}
                    autoComplete="off"
                    onChange={(e) => set('username', e.target.value)}
                  />
                </Field>
                <Field label="Password" grow>
                  <input
                    aria-label="Proxy password"
                    type="password"
                    className={inputCls}
                    value={form.password}
                    autoComplete="new-password"
                    placeholder={profile.proxy?.hasPassword ? 'Saved' : ''}
                    onChange={(e) => set('password', e.target.value)}
                  />
                </Field>
              </div>
            </>
          )}

          <div className="flex items-center gap-2">
            <button
              onClick={() => void runCheck()}
              disabled={check === 'running'}
              className="rounded-md border border-line px-3 py-1.5 hover:border-accent/60 disabled:opacity-50"
            >
              {check === 'running' ? 'Checking…' : form.scheme === 'none' ? 'Check connection' : 'Test proxy'}
            </button>
          </div>
          {check && check !== 'running' && (
            <div
              role="status"
              className={`rounded-md border px-3 py-2 ${check.ok ? 'border-emerald-500/30 bg-emerald-500/10' : 'border-red-500/30 bg-red-500/10'}`}
            >
              {check.ok ? (
                <div className="space-y-1.5">
                  <div>
                    Exit IP <b>{check.ip}</b>
                    {check.country && <> · {check.country}</>}
                    {check.timezone && <> · {check.timezone}</>}
                  </div>
                  {(check.timezone || check.locale) && (
                    <button
                      className="text-accent hover:underline"
                      onClick={() =>
                        setForm((f) => ({ ...f, timezone: check.timezone ?? f.timezone, locale: check.locale ?? f.locale }))
                      }
                    >
                      Match timezone & language to this location
                    </button>
                  )}
                </div>
              ) : (
                <span>Failed: {check.error}</span>
              )}
            </div>
          )}
        </Section>

        <Section
          title="Variables"
          hint="This account's own values. When the master types its value (e.g. its email), this tile types its own. {{name}} also works."
        >
          {form.variables.map(([k, v], i) => (
            <div key={i} className="flex gap-2">
              <input
                aria-label={`Variable ${i + 1} name`}
                className={`${inputCls} w-28 shrink-0`}
                value={k}
                placeholder="email"
                onChange={(e) => set('variables', form.variables.map((r, j) => (j === i ? [e.target.value, r[1]] : r)))}
              />
              <input
                aria-label={`Variable ${i + 1} value`}
                className={inputCls}
                value={v}
                placeholder="value for this account"
                onChange={(e) => set('variables', form.variables.map((r, j) => (j === i ? [r[0], e.target.value] : r)))}
              />
              <button
                aria-label={`Remove variable ${i + 1}`}
                onClick={() => set('variables', form.variables.filter((_, j) => j !== i))}
                className="px-1 text-muted hover:text-white"
              >
                ×
              </button>
            </div>
          ))}
          <button
            onClick={() => set('variables', [...form.variables, ['', '']])}
            className="text-accent hover:underline"
          >
            + Add variable
          </button>
        </Section>

        <Section title="Location & language" hint="Keep these matching the proxy's country. Empty = this computer's setting.">
          <Field label="Timezone">
            <input
              aria-label="Timezone"
              className={inputCls}
              list="zync-timezones"
              value={form.timezone}
              placeholder="e.g. Europe/Berlin"
              onChange={(e) => set('timezone', e.target.value)}
            />
            <datalist id="zync-timezones">
              {timezones.map((t) => (
                <option key={t} value={t} />
              ))}
            </datalist>
          </Field>
          <Field label="Language">
            <input
              aria-label="Language"
              className={inputCls}
              list="zync-locales"
              value={form.locale}
              placeholder="e.g. de-DE"
              onChange={(e) => set('locale', e.target.value)}
            />
            <datalist id="zync-locales">
              {COMMON_LOCALES.map((l) => (
                <option key={l} value={l} />
              ))}
            </datalist>
          </Field>
        </Section>
      </div>

      <div className="shrink-0 space-y-2 border-t border-line p-4">
        {error && (
          <p role="alert" className="text-xs text-red-400">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2 text-xs">
          <button onClick={onClose} className="rounded-md px-3 py-1.5 text-muted hover:text-white">
            Cancel
          </button>
          <button
            onClick={() => void save()}
            disabled={saving}
            className="rounded-md bg-accent px-4 py-1.5 text-white hover:bg-accent/90 disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </aside>
  )
}

const inputCls =
  'h-8 w-full rounded-md border border-line bg-ink px-2.5 text-xs text-white outline-none placeholder:text-muted/60 focus:border-accent/60'

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <div>
        <h3 className="text-[11px] font-semibold tracking-wide text-muted uppercase">{title}</h3>
        {hint && <p className="mt-0.5 text-[11px] text-muted/80">{hint}</p>}
      </div>
      {children}
    </section>
  )
}

function Field(props: { label: string; hint?: string; grow?: boolean; width?: string; children: ReactNode }) {
  const { label, hint, grow, width, children } = props
  return (
    <label className={`block space-y-1 ${grow ? 'min-w-0 flex-1' : ''} ${width ? `${width} shrink-0` : ''}`}>
      <span className="text-muted">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-muted/70">{hint}</span>}
    </label>
  )
}
