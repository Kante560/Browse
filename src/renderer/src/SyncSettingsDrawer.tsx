import { useEffect, useState } from 'react'
import { DEFAULT_RISKY_WORDS } from '@shared/guard'

/** App-wide sync settings: risky-click confirmation and its word list. */
export function SyncSettingsDrawer({ confirmRisky, onClose }: { confirmRisky: boolean; onClose: () => void }) {
  // Show the change at once; the main process confirms it via sync state shortly after.
  const [confirm, setConfirm] = useState(confirmRisky)
  useEffect(() => setConfirm(confirmRisky), [confirmRisky])
  const [words, setWords] = useState('')
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    void window.zync?.sync.riskyWords().then((w) => setWords(w.join('\n')))
  }, [])

  const save = async (): Promise<void> => {
    const list = await window.zync.sync.setRiskyWords(words.split('\n'))
    setWords(list.join('\n'))
    setSaved(true)
    setTimeout(() => setSaved(false), 1500)
  }

  return (
    <aside
      aria-label="Sync settings"
      className="flex w-[340px] shrink-0 flex-col border-l border-line bg-panel text-xs"
      onKeyDown={(e) => e.key === 'Escape' && onClose()}
    >
      <div className="flex h-10 shrink-0 items-center border-b border-line px-4 text-sm">
        <span className="font-medium">Sync settings</span>
        <button onClick={onClose} aria-label="Close sync settings" className="ml-auto text-muted hover:text-white">
          ×
        </button>
      </div>

      <div className="flex-1 space-y-5 overflow-y-auto p-4">
        <label className="flex cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            aria-label="Confirm risky clicks"
            checked={confirm}
            onChange={(e) => {
              setConfirm(e.target.checked)
              window.zync?.sync.confirmRisky(e.target.checked)
            }}
            className="mt-0.5 size-4 accent-[#6d8bff]"
          />
          <span>
            <span className="block text-white">Confirm risky clicks</span>
            <span className="text-muted">
              When the master clicks something like Delete, Pay or Publish, the other tiles wait until you choose
              Repeat or Skip.
            </span>
          </span>
        </label>

        <div className="space-y-1.5">
          <span className="block text-muted">Risky words (one per line, whole words, any case)</span>
          <textarea
            aria-label="Risky words"
            value={words}
            onChange={(e) => setWords(e.target.value)}
            spellCheck={false}
            rows={14}
            className="w-full rounded-md border border-line bg-ink p-2.5 font-mono text-xs text-white outline-none focus:border-accent/60"
          />
          <button onClick={() => setWords(DEFAULT_RISKY_WORDS.join('\n'))} className="text-accent hover:underline">
            Reset to defaults
          </button>
        </div>

        <div className="space-y-1 text-muted">
          <span className="block text-white">Shortcuts</span>
          <Shortcut keys="Ctrl+Shift+S" what="Sync on / off" />
          <Shortcut keys="Ctrl+Shift+D" what="Dry run on / off" />
          <Shortcut keys="Ctrl+Shift+U" what="Catch up all tiles" />
          <Shortcut keys="Ctrl+Shift+Enter" what="Repeat held risky click" />
          <Shortcut keys="Ctrl+Shift+Backspace" what="Skip held risky click" />
          <Shortcut keys="Ctrl+1 / 2 / 3" what="Layout 2×2 / 3×2 / 1+N" />
          <Shortcut keys="Ctrl+Shift+A" what="Activity panel" />
        </div>
      </div>

      <div className="flex shrink-0 items-center justify-end gap-2 border-t border-line p-4">
        {saved && <span className="mr-auto text-emerald-400">Saved</span>}
        <button onClick={onClose} className="rounded-md px-3 py-1.5 text-muted hover:text-white">
          Close
        </button>
        <button onClick={() => void save()} className="rounded-md bg-accent px-4 py-1.5 text-white hover:bg-accent/90">
          Save words
        </button>
      </div>
    </aside>
  )
}

function Shortcut({ keys, what }: { keys: string; what: string }) {
  return (
    <div className="flex justify-between gap-3">
      <span>{what}</span>
      <kbd className="rounded bg-ink px-1.5 font-mono text-[11px] text-white/80">{keys}</kbd>
    </div>
  )
}
