import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'

export function Dialog({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => ref.current?.showModal(), [])
  return (
    <dialog ref={ref} onClose={onClose} aria-label={title} className="m-auto w-full max-w-md rounded-lg border border-line bg-panel p-6 text-[#e6e9f0]">
      <h2 className="mb-3 text-lg font-semibold">{title}</h2>
      {children}
    </dialog>
  )
}

/** A form in a dialog: runs `action`, shows its error, closes on success unless it returns false. */
export function ActionDialog(props: {
  title: string
  button: string
  danger?: boolean
  children: ReactNode
  action: (form: FormData) => Promise<unknown>
  onClose: () => void
}) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async (e: FormEvent<HTMLFormElement>): Promise<void> => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      if ((await props.action(new FormData(e.currentTarget))) !== false) props.onClose()
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }
  return (
    <Dialog title={props.title} onClose={props.onClose}>
      <form onSubmit={(e) => void submit(e)}>
        <div className="text-sm text-[#c9cfdb]">{props.children}</div>
        {error && <p role="alert" className="mt-3 text-sm text-bad">{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className="btn" onClick={props.onClose}>Cancel</button>
          <button disabled={busy} className={props.danger ? 'btn-bad' : 'btn-main'}>{props.button}</button>
        </div>
      </form>
    </Dialog>
  )
}

/** State is always written out; the dot only repeats it. */
export function Status({ tone, children }: { tone: 'good' | 'warn' | 'bad' | 'off'; children: ReactNode }) {
  const color = { good: 'bg-good', warn: 'bg-warn', bad: 'bg-bad', off: 'bg-muted' }[tone]
  return (
    <span className="inline-flex items-center gap-2">
      <span aria-hidden className={`h-2 w-2 rounded-full ${color}`} />
      {children}
    </span>
  )
}

export const Empty = ({ children }: { children: ReactNode }) => (
  <div className="card px-6 py-14 text-center text-sm text-muted">{children}</div>
)

export function ago(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s} s`
  if (s < 3600) return `${Math.floor(s / 60)} min`
  if (s < 86_400) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`
  return `${Math.floor(s / 86_400)} d`
}

const W = 96
const H = 26

/** Ping number plus its recent history. All rows share `max`, so lines can be compared. Hover reads past values. */
export function Ping({ values, current, max }: { values: number[]; current: number | null; max: number }) {
  const [at, setAt] = useState<number | null>(null)
  if (current === null) return <span className="text-muted">Measuring…</span>
  const x = (i: number): number => 3 + (i * (W - 6)) / Math.max(1, values.length - 1)
  const y = (v: number): number => H - 3 - (Math.min(v, max) / max) * (H - 6)
  const i = at === null ? null : Math.min(at, values.length - 1)
  const shown = i === null || i < 0 ? current : values[i]
  const [tone, word] = shown < 150 ? (['good', 'Good'] as const) : shown < 400 ? (['warn', 'Fair'] as const) : (['bad', 'Slow'] as const)
  return (
    <div className="flex items-center gap-3">
      <span className="w-32 tabular-nums"><Status tone={tone}>{shown} ms <span className="text-muted">{word}</span></Status></span>
      {values.length > 1 && (
        <svg
          width={W} height={H} role="img" aria-label={`Last ${values.length} pings, ${Math.min(...values)} to ${Math.max(...values)} ms`}
          onPointerMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            setAt(Math.max(0, Math.min(values.length - 1, Math.round(((e.clientX - r.left - 3) / (W - 6)) * (values.length - 1)))))
          }}
          onPointerLeave={() => setAt(null)}
        >
          <rect width={W} height={H} fill="transparent" />
          <polyline points={values.map((v, n) => `${x(n)},${y(v)}`).join(' ')} fill="none" stroke="var(--color-accent)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
          {i !== null && i >= 0 && <circle cx={x(i)} cy={y(values[i])} r="4" fill="var(--color-accent)" stroke="var(--color-panel)" strokeWidth="2" />}
        </svg>
      )}
    </div>
  )
}
