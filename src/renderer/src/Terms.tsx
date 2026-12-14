import { useEffect, useState, type ReactNode } from 'react'
import terms from '../../../docs/TERMS.md?raw' // single source: the same file is published in the repo
import logo from '../../../build/icon.svg'

/** Shows the Terms of Service until the current version is accepted; then the app. */
export function TermsGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ version: string; accepted: boolean } | null>(null)

  useEffect(() => {
    // Outside Electron (dev URL in a normal browser) there is nothing to gate.
    if (!window.zync) setState({ version: '', accepted: true })
    else void window.zync.terms.get().then(setState)
  }, [])

  if (!state) return null
  if (state.accepted) return <>{children}</>
  return <TermsScreen version={state.version} onAccepted={() => setState({ ...state, accepted: true })} />
}

function TermsScreen({ version, onAccepted }: { version: string; onAccepted: () => void }) {
  const [agreed, setAgreed] = useState(false)
  const [busy, setBusy] = useState(false)

  const accept = async (): Promise<void> => {
    setBusy(true)
    if (await window.zync.terms.accept(version)) onAccepted()
    else setBusy(false)
  }

  return (
    <div data-terms className="flex h-full items-center justify-center p-6">
      <section
        aria-labelledby="terms-title"
        className="flex max-h-full w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-line bg-panel shadow-2xl"
      >
        <header className="flex items-center gap-3 border-b border-line px-6 py-4">
          <img src={logo} alt="" className="h-9 w-9" draggable={false} />
          <div>
            <h1 id="terms-title" className="text-lg font-semibold">
              Welcome to Zync
            </h1>
            <p className="text-sm text-muted">Please read and accept the Terms of Service to continue.</p>
          </div>
        </header>

        <div
          tabIndex={0}
          aria-label="Terms of Service"
          className="min-h-0 flex-1 overflow-y-auto px-6 py-4 text-sm leading-relaxed text-[#c9cfdb] select-text"
        >
          <Markdown source={terms} />
        </div>

        <footer className="flex flex-wrap items-center gap-3 border-t border-line px-6 py-4">
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={agreed}
              onChange={(e) => setAgreed(e.target.checked)}
              className="h-4 w-4 accent-[var(--color-accent)]"
            />
            I have read and agree to the Terms of Service
          </label>
          <div className="ml-auto flex gap-2">
            <button
              onClick={() => void window.zync.terms.decline()}
              className="rounded-md px-4 py-2 text-sm text-muted hover:text-white"
            >
              Decline and quit
            </button>
            <button
              disabled={!agreed || busy}
              onClick={() => void accept()}
              className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white disabled:cursor-not-allowed disabled:opacity-40"
            >
              Accept and continue
            </button>
          </div>
        </footer>
      </section>
    </div>
  )
}

/** Just enough Markdown for docs/TERMS.md: headings, paragraphs, bullet lists, **bold**, *italic*, links. */
function Markdown({ source }: { source: string }) {
  const blocks: ReactNode[] = []
  let list: string[] = []
  const flush = (): void => {
    if (list.length) blocks.push(
      <ul key={blocks.length} className="my-2 list-disc space-y-1 pl-5">
        {list.map((item, i) => <li key={i}>{inline(item)}</li>)}
      </ul>
    )
    list = []
  }
  for (const line of source.split('\n')) {
    if (line.startsWith('- ')) {
      list.push(line.slice(2))
      continue
    }
    flush()
    if (line.startsWith('# ')) continue // the screen has its own title
    if (line.startsWith('## ')) blocks.push(<h2 key={blocks.length} className="mt-5 mb-1 font-semibold text-white">{line.slice(3)}</h2>)
    else if (line.trim()) blocks.push(<p key={blocks.length} className="my-2">{inline(line)}</p>)
  }
  flush()
  return <>{blocks}</>
}

function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|\*[^*]+\*|https:\/\/\S+)/).map((part, i) => {
    if (part.startsWith('**')) return <strong key={i} className="text-white">{part.slice(2, -2)}</strong>
    if (part.startsWith('*') && part.length > 2) return <em key={i}>{part.slice(1, -1)}</em>
    if (part.startsWith('https://')) return <a key={i} href={part} target="_blank" rel="noreferrer" className="text-accent underline">{part}</a>
    return part
  })
}
