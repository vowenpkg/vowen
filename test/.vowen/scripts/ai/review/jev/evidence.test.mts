import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { hasCorroboration } from '../../../../../../.vowen/scripts/ai/review/jev/evidence.mts'

describe('hasCorroboration', () => {
  it('returns true only when at least one source is strictly true', () => {
    assert.equal(
      hasCorroboration(['lint', 'secret-scan'], { lint: true }),
      true,
    )
    assert.equal(
      hasCorroboration(['lint', 'secret-scan'], {
        lint: false,
        'secret-scan': false,
      }),
      false,
    )
    assert.equal(hasCorroboration([], { lint: true }), false)
  })
})
