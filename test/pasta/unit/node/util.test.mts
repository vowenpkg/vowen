/**
 * @file Unit tests for src/node/util.ts.
 */

import { describe, expect, it } from 'vitest'

// Rationale: getNodeUtil is the system-under-test; the assertions exercise its return value and idempotent identity, not a builder of expected values.
import { getNodeUtil } from '../../../../packages/pasta/src/node/util.mts'

describe('node/util', () => {
  it('returns the node:util module', () => {
    const util = getNodeUtil()!
    expect(typeof util.promisify).toBe('function')
    expect(typeof util.inspect).toBe('function')
    expect(typeof util.format).toBe('function')
  })

  it('is idempotent across repeated calls', () => {
    expect(getNodeUtil()).toBe(getNodeUtil())
  })

  it('does not throw', () => {
    expect(() => getNodeUtil()).not.toThrow()
  })
})
