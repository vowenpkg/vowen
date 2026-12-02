import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  compare,
  eq,
  gt,
  gte,
  lt,
  lte,
  neq,
  rsort,
  sort,
} from '../../../../.vowen/scripts/versions/compare.mts'

describe('versions/compare', () => {
  it('compares valid versions and returns undefined on invalid input', () => {
    assert.equal(compare('1.0.0', '2.0.0'), -1)
    assert.equal(compare('1.2.3', '1.2.3'), 0)
    assert.equal(compare('2.0.0', '1.0.0'), 1)
    assert.equal(compare('1.0.0-alpha.1', '1.0.0'), -1)
    assert.equal(compare('not-a-version', '1.0.0'), undefined)
    assert.equal(compare('1.0.0', 'not-a-version'), undefined)
  })

  it('checks equality and inequality', () => {
    assert.equal(eq('1.2.3', '1.2.3'), true)
    assert.equal(eq('v1.2.3', '1.2.3'), true)
    assert.equal(eq('1.2.3', '1.2.4'), false)

    assert.equal(neq('1.2.3', '1.2.4'), true)
    assert.equal(neq('1.2.3', '1.2.3'), false)
  })

  it('checks greater-than and less-than comparisons', () => {
    assert.equal(gt('2.0.0', '1.0.0'), true)
    assert.equal(gt('1.0.0', '1.0.0'), false)
    assert.equal(gt('1.0.0', '2.0.0'), false)

    assert.equal(gte('2.0.0', '1.0.0'), true)
    assert.equal(gte('1.0.0', '1.0.0'), true)
    assert.equal(gte('1.0.0', '2.0.0'), false)

    assert.equal(lt('1.0.0', '2.0.0'), true)
    assert.equal(lt('1.0.0', '1.0.0'), false)
    assert.equal(lt('2.0.0', '1.0.0'), false)

    assert.equal(lte('1.0.0', '2.0.0'), true)
    assert.equal(lte('1.0.0', '1.0.0'), true)
    assert.equal(lte('2.0.0', '1.0.0'), false)
  })

  it('sorts and reverse-sorts without mutating the input array', () => {
    const input = ['2.0.0', '1.0.0', '1.10.0', '1.2.0']
    const snapshot = [...input]

    assert.deepEqual(sort(input), ['1.0.0', '1.2.0', '1.10.0', '2.0.0'])
    assert.deepEqual(rsort(input), ['2.0.0', '1.10.0', '1.2.0', '1.0.0'])
    assert.deepEqual(input, snapshot)
    assert.deepEqual(sort([]), [])
    assert.deepEqual(rsort([]), [])
  })
})
