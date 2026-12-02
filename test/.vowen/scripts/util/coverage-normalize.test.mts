import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  coverageLocationKey,
  normalizeCoverageLocations,
} from '../../../../.vowen/scripts/util/coverage-normalize.mts'

describe('coverage-normalize', () => {
  it('produces identical canonical keys regardless of object property order', () => {
    const first = {
      end: { column: 10, line: 2 },
      start: { column: 0, line: 1 },
    }
    const second = {
      start: { line: 1, column: 0 },
      end: { line: 2, column: 10 },
    }

    assert.equal(coverageLocationKey(first), coverageLocationKey(second))
    assert.equal(
      coverageLocationKey(first),
      '{"end":{"column":10,"line":2},"start":{"column":0,"line":1}}',
    )
  })

  it('normalizes arrays, primitives, and non-finite numeric endpoints to null', () => {
    const value = {
      items: [
        { z: 1, a: 2 },
        null,
        'text',
        true,
        { end: { column: Number.POSITIVE_INFINITY, line: 4 } },
      ],
      nanValue: Number.NaN,
    }

    assert.equal(
      coverageLocationKey(value),
      '{"items":[{"a":2,"z":1},null,"text",true,{"end":{"column":null,"line":4}}],"nanValue":null}',
    )
  })

  it('returns a detached normalized copy from normalizeCoverageLocations', () => {
    const original = {
      statementMap: {
        '0': {
          start: { line: 1, column: 0 },
          end: { line: 1, column: Number.POSITIVE_INFINITY },
        },
      },
      s: { '0': 2 },
    }

    const normalized = normalizeCoverageLocations(original)
    assert.notEqual(normalized, original)
    assert.deepEqual(normalized, {
      s: { '0': 2 },
      statementMap: {
        '0': {
          end: { column: null, line: 1 },
          start: { column: 0, line: 1 },
        },
      },
    })

    normalized.s['0'] = 99
    assert.equal(original.s['0'], 2)
  })
})
