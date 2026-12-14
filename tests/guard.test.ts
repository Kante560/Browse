import { describe, expect, it } from 'vitest'
import { DEFAULT_RISKY_WORDS, riskyWord } from '../src/shared/guard'
import type { TargetDescriptor } from '../src/shared/types'

const t = (label: string): TargetDescriptor => ({ tag: 'button', role: 'button', cssPath: 'button', label })

describe('riskyWord', () => {
  it.each([
    ['Delete account', 'delete'],
    ['Pay $20', 'pay'],
    ['Place order', 'place order'],
    ['Send message', 'send'],
    ['PUBLISH', 'publish'],
    ['Confirm transfer', 'transfer'],
    ['Supprimer / Delete', 'delete']
  ])('%s → %s', (label, word) => expect(riskyWord(t(label), DEFAULT_RISKY_WORDS)).toBe(word))

  it.each(['Save', 'Sign in', 'Next', 'Payment history', 'Repost settings', 'Sender name', 'Deleted items', 'Open'])(
    'not risky: %s',
    (label) => expect(riskyWord(t(label), DEFAULT_RISKY_WORDS)).toBeUndefined()
  )

  it('uses the given list', () => {
    expect(riskyWord(t('Launch rocket'), ['launch'])).toBe('launch')
    expect(riskyWord(t('Delete'), [])).toBeUndefined()
  })
})
