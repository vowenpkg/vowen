import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { interleavedBenchmarkOrder } from '../../../../../.vowen/scripts/ai/eval/interleave.mts'

describe('interleave', () => {
  it('generates rotated interleaved order with default 3 repeats', () => {
    const order = interleavedBenchmarkOrder(
      ['clf-a', 'clf-b', 'clf-c'],
      ['case-1', 'case-2'],
    )

    assert.equal(order.length, 18)
    assert.deepEqual(
      order.map(entry => entry.order),
      Array.from({ length: 18 }, (_, index) => index),
    )

    // Repeat 0 starts with clf-a, repeat 1 starts with clf-b, repeat 2 starts with clf-c
    assert.deepEqual(
      order.slice(0, 3).map(entry => entry.classifierId),
      ['clf-a', 'clf-b', 'clf-c'],
    )
    assert.deepEqual(
      order.slice(6, 9).map(entry => entry.classifierId),
      ['clf-b', 'clf-c', 'clf-a'],
    )
    assert.deepEqual(
      order.slice(12, 15).map(entry => entry.classifierId),
      ['clf-c', 'clf-a', 'clf-b'],
    )
  })

  it('supports explicit repeats >= 3 and undefined options.repeats', () => {
    const fourRepeats = interleavedBenchmarkOrder(['a', 'b'], ['c1'], {
      repeats: 4,
    })
    assert.equal(fourRepeats.length, 8)
    assert.equal(fourRepeats[7]?.repeat, 3)
    assert.equal(fourRepeats[7]?.order, 7)

    const defaultViaUndefined = interleavedBenchmarkOrder(['a'], ['c1'], {
      repeats: undefined,
    })
    assert.equal(defaultViaUndefined.length, 3)
  })

  it('rejects invalid repeats or empty classifier/case lists', () => {
    assert.throws(
      () => interleavedBenchmarkOrder(['a'], ['c1'], { repeats: 2 }),
      /at least three repeats/,
    )
    assert.throws(
      () => interleavedBenchmarkOrder(['a'], ['c1'], { repeats: 3.5 }),
      /at least three repeats/,
    )
    assert.throws(
      () => interleavedBenchmarkOrder(['a'], ['c1'], { repeats: Number.NaN }),
      /at least three repeats/,
    )
    assert.throws(
      () => interleavedBenchmarkOrder([], ['c1']),
      /require classifiers and cases/,
    )
    assert.throws(
      () => interleavedBenchmarkOrder(['a'], []),
      /require classifiers and cases/,
    )
  })
})
