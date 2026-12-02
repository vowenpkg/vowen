import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  alignCoverage,
  mergeExactCoverageLocations,
  preservesInitializerHits,
} from '../../../../.vowen/scripts/util/coverage-locations.mts'
import type { CoverageFileFinal } from '../../../../.vowen/scripts/util/coverage-merge.mts'

function loc(
  startLine: number,
  startCol: number,
  endLine: number,
  endCol: number,
) {
  return {
    start: { line: startLine, column: startCol },
    end: { line: endLine, column: endCol },
  }
}

describe('alignCoverage', () => {
  it('aligns statement, function, and branch counters by location and ignores fn decl end width', () => {
    const reference: CoverageFileFinal = {
      s: { s0: 1, s1: 0 },
      statementMap: {
        s0: loc(1, 0, 1, 10),
        s1: loc(2, 0, 2, 10),
      },
      f: { f0: 1, f1: 0 },
      fnMap: {
        f0: {
          name: 'alpha',
          loc: loc(1, 15, 3, 1),
          decl: loc(1, 0, 1, 14),
        },
        f1: {
          name: 'fallback',
          loc: loc(4, 0, 4, 10),
        },
      },
      b: { b0: [1, 0] },
      branchMap: {
        b0: { type: 'if', locations: [loc(2, 4, 2, 8), loc(2, 9, 2, 10)] },
      },
    }

    const incoming: CoverageFileFinal = {
      s: { i1: 4, i0: 2 },
      statementMap: {
        i0: loc(1, 0, 1, 10),
        i1: loc(2, 0, 2, 10),
      },
      f: { fnA: 3, fnB: 2 },
      fnMap: {
        fnA: {
          name: 'alpha',
          loc: loc(1, 15, 3, 1),
          decl: loc(1, 0, 3, 1),
        },
        fnB: {
          name: 'fallback',
          loc: loc(4, 0, 4, 10),
        },
      },
      b: { br0: [2, 1] },
      branchMap: {
        br0: { type: 'if', locations: [loc(2, 4, 2, 8), loc(2, 9, 2, 10)] },
      },
    }

    const aligned = alignCoverage(reference, incoming)
    assert.deepEqual(aligned.s, { s0: 2, s1: 4 })
    assert.deepEqual(aligned.f, { f0: 3, f1: 2 })
    assert.deepEqual(aligned.b, { b0: [2, 1] })
    assert.equal(aligned.statementMap, reference.statementMap)
    assert.equal(aligned.fnMap, reference.fnMap)
    assert.equal(aligned.branchMap, reference.branchMap)
  })

  it('handles empty optional maps and counters', () => {
    const aligned = alignCoverage({}, {})
    assert.deepEqual(aligned, {
      s: {},
      statementMap: {},
      f: {},
      fnMap: {},
      b: {},
      branchMap: {},
    })
  })

  it('throws on missing maps, duplicate or mismatched locations, and mismatched branch arms', () => {
    assert.throws(
      () =>
        alignCoverage(
          { s: {}, statementMap: {} },
          { s: { '0': 1 }, statementMap: {} },
        ),
      /Missing coverage statementMap for counter 0/,
    )

    assert.throws(
      () =>
        alignCoverage(
          {
            s: { '0': 1, '1': 1 },
            statementMap: { '0': loc(1, 0, 1, 5), '1': loc(1, 0, 1, 5) },
          },
          {
            s: { '0': 1, '1': 1 },
            statementMap: { '0': loc(1, 0, 1, 5), '1': loc(2, 0, 2, 5) },
          },
        ),
      /Incompatible coverage statementMap/,
    )

    assert.throws(
      () =>
        alignCoverage(
          { s: { '0': 1 }, statementMap: { '0': loc(1, 0, 1, 5) } },
          { s: { '0': 1 }, statementMap: { '0': loc(2, 0, 2, 5) } },
        ),
      /Incompatible coverage statementMap/,
    )

    assert.throws(
      () =>
        alignCoverage(
          {
            b: { '0': [1, 0] },
            branchMap: { '0': { type: 'if', locations: [loc(1, 0, 1, 2)] } },
          },
          {
            b: { '0': [1] },
            branchMap: { '0': { type: 'if', locations: [loc(1, 0, 1, 2)] } },
          },
        ),
      /Incompatible coverage branch arms/,
    )

    assert.throws(
      () =>
        alignCoverage(
          { s: { '0': 1 }, statementMap: { '0': loc(1, 0, 1, 5) } },
          { s: {}, statementMap: { '0': loc(1, 0, 1, 5) } },
        ),
      /Missing coverage statementMap for counter 0/,
    )
  })
})

describe('mergeExactCoverageLocations', () => {
  it('max-merges unique matching locations and ignores duplicates or invalid hit values', () => {
    const reference: CoverageFileFinal = {
      s: { s0: 1, s1: 2, s2: 3, s3: 4, s4: 5 },
      statementMap: {
        s0: loc(1, 0, 1, 5),
        s1: loc(2, 0, 2, 5),
        s2: loc(3, 0, 3, 5),
        s3: loc(3, 0, 3, 5), // duplicate in reference -> ignored
        s4: loc(4, 0, 4, 5), // missing in incoming -> keeps 5
      },
      f: { f0: 0 },
      fnMap: { f0: { name: 'fn', loc: loc(5, 0, 6, 1) } },
      b: { b0: [1, 0], b1: [2, 1], b2: [1, 1] },
      branchMap: {
        b0: { type: 'if', locations: [loc(7, 0, 7, 2)] },
        b1: { type: 'if', locations: [loc(8, 0, 8, 2)] },
        b2: { type: 'if', locations: [loc(9, 0, 9, 2)] },
      },
    }

    const incoming: CoverageFileFinal = {
      s: { a0: 7, a1: -1, a2: 99, a3: 88 },
      statementMap: {
        a0: loc(1, 0, 1, 5),
        a1: loc(2, 0, 2, 5), // negative hit -> keeps reference 2
        a2: loc(3, 0, 3, 5),
        a3: loc(99, 0, 99, 1), // not in reference
      },
      f: { fx: Number.NaN },
      fnMap: { fx: { name: 'fn', loc: loc(5, 0, 6, 1) } },
      b: {
        k0: [0, 3],
        k1: [5], // wrong length -> keeps [2, 1]
        k2: [2, -1], // negative arm -> keeps [1, 1]
      },
      branchMap: {
        k0: { type: 'if', locations: [loc(7, 0, 7, 2)] },
        k1: { type: 'if', locations: [loc(8, 0, 8, 2)] },
        k2: { type: 'if', locations: [loc(9, 0, 9, 2)] },
      },
    }

    const merged = mergeExactCoverageLocations(reference, incoming)
    assert.deepEqual(merged.s, { s0: 7, s1: 2, s2: 3, s3: 4, s4: 5 })
    assert.deepEqual(merged.f, { f0: 0 })
    assert.deepEqual(merged.b, { b0: [1, 3], b1: [2, 1], b2: [1, 1] })

    // Undefined counter on reference leaves it unset even if map matches.
    const partialRef: CoverageFileFinal = {
      s: {},
      statementMap: { s0: loc(1, 0, 1, 5) },
    }
    const partialMerged = mergeExactCoverageLocations(partialRef, {
      s: { a0: 3 },
      statementMap: { a0: loc(1, 0, 1, 5) },
    })
    assert.deepEqual(partialMerged.s, {})
    assert.deepEqual(mergeExactCoverageLocations({}, {}), {
      s: {},
      f: {},
      b: {},
    })
  })
})

describe('preservesInitializerHits', () => {
  it('returns true when reference has only dominated statement hits and matching shapes', () => {
    const reference: CoverageFileFinal = {
      s: { s0: 1, s1: 0 },
      statementMap: { s0: loc(1, 0, 1, 5), s1: loc(2, 0, 2, 5) },
      f: { f0: 0 },
      fnMap: { f0: { name: 'fn', loc: loc(2, 0, 2, 5) } },
      b: { b0: [0, 0] },
      branchMap: { b0: { type: 'if', locations: [loc(2, 0, 2, 2)] } },
    }
    const incoming: CoverageFileFinal = {
      s: { i0: 0, i1: 2 },
      statementMap: { i0: loc(2, 0, 2, 5), i1: loc(1, 0, 1, 5) },
      f: { fi: 1 },
      fnMap: { fi: { name: 'fn', loc: loc(2, 0, 2, 5) } },
      b: { bi: [1, 0] },
      branchMap: { bi: { type: 'if', locations: [loc(2, 0, 2, 2)] } },
    }
    assert.equal(preservesInitializerHits(reference, incoming), true)
  })

  it('returns false for non-zero reference function/branch hits, mismatched shapes, or undominated statements', () => {
    const baseRef: CoverageFileFinal = {
      s: { s0: 1 },
      statementMap: { s0: loc(1, 0, 1, 5) },
      f: { f0: 0 },
      fnMap: { f0: { name: 'fn', loc: loc(2, 0, 2, 5) } },
      b: { b0: [0, 0] },
      branchMap: { b0: { type: 'if', locations: [loc(2, 0, 2, 2)] } },
    }
    const baseInc: CoverageFileFinal = {
      s: { s0: 1 },
      statementMap: { s0: loc(1, 0, 1, 5) },
      f: { f0: 0 },
      fnMap: { f0: { name: 'fn', loc: loc(2, 0, 2, 5) } },
      b: { b0: [0, 0] },
      branchMap: { b0: { type: 'if', locations: [loc(2, 0, 2, 2)] } },
    }

    // Non-zero function hit in reference.
    assert.equal(
      preservesInitializerHits({ ...baseRef, f: { f0: 1 } }, baseInc),
      false,
    )
    // Non-zero branch arm hit in reference.
    assert.equal(
      preservesInitializerHits({ ...baseRef, b: { b0: [0, 1] } }, baseInc),
      false,
    )
    // Missing map entry for counter id.
    assert.equal(
      preservesInitializerHits({ ...baseRef, s: { s0: 1, s1: 0 } }, baseInc),
      false,
    )
    // Different counter count between reference and incoming.
    assert.equal(
      preservesInitializerHits(baseRef, {
        ...baseInc,
        s: { s0: 1, s1: 1 },
        statementMap: { s0: loc(1, 0, 1, 5), s1: loc(3, 0, 3, 5) },
      }),
      false,
    )
    // Different total branch arm count.
    assert.equal(
      preservesInitializerHits(baseRef, {
        ...baseInc,
        b: { b0: [0, 0, 0] },
      }),
      false,
    )
    // Zero statement hits in reference -> preserved stays false.
    assert.equal(
      preservesInitializerHits({ ...baseRef, s: { s0: 0 } }, baseInc),
      false,
    )
    // Negative hit count in reference.
    assert.equal(
      preservesInitializerHits({ ...baseRef, s: { s0: -1 } }, baseInc),
      false,
    )
    // Duplicate statement location in reference or missing location in incoming.
    assert.equal(
      preservesInitializerHits(
        {
          s: { s0: 1, s1: 0 },
          statementMap: { s0: loc(1, 0, 1, 5), s1: loc(1, 0, 1, 5) },
        },
        {
          s: { i0: 1, i1: 1 },
          statementMap: { i0: loc(1, 0, 1, 5), i1: loc(2, 0, 2, 5) },
        },
      ),
      false,
    )
    // Undominated incoming statement hit.
    assert.equal(
      preservesInitializerHits(
        { s: { s0: 3 }, statementMap: { s0: loc(1, 0, 1, 5) } },
        { s: { s0: 2 }, statementMap: { s0: loc(1, 0, 1, 5) } },
      ),
      false,
    )
  })
})
