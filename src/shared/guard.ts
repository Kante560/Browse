import type { TargetDescriptor } from './types'

/**
 * Clicks whose label contains one of these (as whole words) are held until the user
 * confirms repeating them in the other tiles. Editable in settings.
 */
export const DEFAULT_RISKY_WORDS = [
  'delete', 'remove', 'destroy', 'erase', 'discard',
  'pay', 'purchase', 'buy', 'checkout', 'place order', 'order now', 'subscribe',
  'send', 'transfer', 'withdraw', 'deposit', 'swap', 'approve', 'sign transaction',
  'publish', 'post', 'submit', 'confirm',
  'unsubscribe', 'deactivate', 'close account', 'cancel subscription', 'terminate', 'revoke', 'ban', 'block'
]

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The risky word matched by the click target's label or text, if any. */
export function riskyWord(target: TargetDescriptor, words: readonly string[]): string | undefined {
  const text = `${target.label ?? ''} ${target.text ?? ''}`.toLowerCase()
  if (!text.trim()) return undefined
  return words.find((w) => w.trim() && new RegExp(`(^|[^\\p{L}\\p{N}])${escape(w.trim().toLowerCase())}($|[^\\p{L}\\p{N}])`, 'u').test(text))
}

/** What to show the user for a held click. */
export const targetLabel = (t: TargetDescriptor): string => (t.label || t.text || t.role).slice(0, 60)
