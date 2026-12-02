import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { countProseWords } from '../../../../.vowen/scripts/prose/util.mts'

describe('prose/util', () => {
  it('returns 0 for empty or whitespace-only text', () => {
    assert.equal(countProseWords(''), 0)
    assert.equal(countProseWords('   \t\n  '), 0)
  })

  it('counts single and multiple whitespace-separated words', () => {
    assert.equal(countProseWords('hello'), 1)
    assert.equal(countProseWords('  hello  '), 1)
    assert.equal(countProseWords('  one   two\n\tthree  four '), 4)
  })
})
