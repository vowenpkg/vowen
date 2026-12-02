import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  addToneUsage,
  type ToneUsage,
} from '../../../../../.vowen/scripts/prose/tone/usage.mts'

describe('prose/tone/usage', () => {
  it('increments requests with default options without mutating input', () => {
    const initial: ToneUsage = { cancelled: 1, requests: 2 }

    const next = addToneUsage(initial)

    assert.deepEqual(next, { cancelled: 1, requests: 3 })
    assert.deepEqual(initial, { cancelled: 1, requests: 2 })
  })

  it('handles explicit cancelled true, false, and undefined', () => {
    const base: ToneUsage = { cancelled: 0, requests: 0 }

    const notCancelled = addToneUsage(base, { cancelled: false })
    assert.deepEqual(notCancelled, { cancelled: 0, requests: 1 })

    const undefinedCancelled = addToneUsage(notCancelled, {
      cancelled: undefined,
    })
    assert.deepEqual(undefinedCancelled, { cancelled: 0, requests: 2 })

    const cancelled = addToneUsage(undefinedCancelled, { cancelled: true })
    assert.deepEqual(cancelled, { cancelled: 1, requests: 3 })
  })

  it('handles empty options object and ignores prototype properties', () => {
    const base: ToneUsage = { cancelled: 2, requests: 5 }
    const withEmpty = addToneUsage(base, {})
    assert.deepEqual(withEmpty, { cancelled: 2, requests: 6 })

    const parsed = JSON.parse('{"__proto__":{"cancelled":true}}') as {
      readonly cancelled?: boolean | undefined
    }
    const withParsed = addToneUsage(withEmpty, parsed)
    assert.deepEqual(withParsed, { cancelled: 2, requests: 7 })
  })
})
