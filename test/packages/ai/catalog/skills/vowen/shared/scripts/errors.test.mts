import { describe, expect, it } from 'vitest'

import { errorMessage } from '../../../../../../../../.vowen/scripts/errors/message.mts'

describe('Vowen error messages', () => {
  it('includes the cause chain for errors', () => {
    const error = new Error('outer', { cause: new Error('inner') })

    expect(errorMessage(error)).toBe('outer: inner')
  })

  it('uses the unknown-error fallback for empty caught values', () => {
    expect(errorMessage(null)).toBe('Unknown error')
    expect(errorMessage(undefined)).toBe('Unknown error')
    expect(errorMessage({})).toBe('Unknown error')
    expect(errorMessage('')).toBe('Unknown error')
  })

  it('coerces other caught values to text', () => {
    expect(errorMessage(7)).toBe('7')
    expect(errorMessage(new Error('failed'))).toBe('failed')
  })
})
