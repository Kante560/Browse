import type { WebContents } from 'electron'
import type { SyncKey } from '@shared/types'

/**
 * One DevTools-protocol connection per tile. Used for identity overrides and for
 * trusted input (isTrusted=true events, like a real user), which sites can't tell from typing.
 */

export async function send(wc: WebContents, method: string, params: Record<string, unknown> = {}): Promise<unknown> {
  await attach(wc)
  return wc.debugger.sendCommand(method, params)
}

export async function attach(wc: WebContents): Promise<void> {
  if (wc.debugger.isAttached()) return
  // A view that never loaded anything has no renderer yet, and CDP commands would wait forever.
  if (!wc.getURL()) await wc.loadURL('about:blank')
  wc.debugger.attach('1.3')
  // Every tile behaves as if focused, so focus/blur logic works in tiles you aren't looking at.
  await wc.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
}

/** Drop all overrides (detach), then attach fresh. */
export async function reset(wc: WebContents): Promise<void> {
  if (wc.debugger.isAttached()) wc.debugger.detach()
  await attach(wc)
}

export async function click(wc: WebContents, x: number, y: number): Promise<void> {
  await attach(wc)
  const base = { x, y, button: 'left', clickCount: 1 }
  // Pipelined: commands on one session run in order, so there's no need to wait between them.
  await Promise.all([
    wc.debugger.sendCommand('Input.dispatchMouseEvent', { ...base, type: 'mousePressed', buttons: 1 }),
    wc.debugger.sendCommand('Input.dispatchMouseEvent', { ...base, type: 'mouseReleased', buttons: 0 })
  ])
}

/** Types into the focused element, replacing any selection. */
export async function insertText(wc: WebContents, text: string): Promise<void> {
  if (text) await send(wc, 'Input.insertText', { text })
  else await press(wc, 'Delete')
}

const KEYS: Record<SyncKey | 'Delete', { code: string; vk: number; text?: string }> = {
  Enter: { code: 'Enter', vk: 13, text: '\r' },
  Tab: { code: 'Tab', vk: 9 },
  Escape: { code: 'Escape', vk: 27 },
  Delete: { code: 'Delete', vk: 46 }
}

export async function press(wc: WebContents, key: SyncKey | 'Delete'): Promise<void> {
  await attach(wc)
  const k = KEYS[key]
  const base = { key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk }
  await Promise.all([
    wc.debugger.sendCommand('Input.dispatchKeyEvent', {
      ...base,
      type: k.text ? 'keyDown' : 'rawKeyDown',
      ...(k.text ? { text: k.text } : {})
    }),
    wc.debugger.sendCommand('Input.dispatchKeyEvent', { ...base, type: 'keyUp' })
  ])
}
