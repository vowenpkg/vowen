import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildConsolidationCandidate,
  buildConsolidationCandidates,
  describeUnreadableRanges,
  findConsumerEvidence,
  unionRangeWith,
} from '../../../../.vowen/scripts/analyze-range-consolidation/adapter.mts'
import type {
  ConsumerEvidence,
  FamilyEvidence,
  FamilyReading,
} from '../../../../.vowen/scripts/analyze-range-consolidation/adapter.mts'

function makeConsumerEvidence(
  overrides: Partial<ConsumerEvidence> = {},
): ConsumerEvidence {
  return {
    consumer: 'packages/app (dependencies pkg)',
    consumerKind: 'importer',
    declaredRange: '^1.0.0',
    rangeSource: 'pnpm-lock.yaml importers.packages/app.dependencies.pkg',
    resolvedVersion: '1.0.0',
    unreadableReason: undefined,
    ...overrides,
  }
}

function makeReading(config: {
  consumers: readonly ConsumerEvidence[]
  hasOverride?: boolean | undefined
  name?: string | undefined
  publishedVersions?: readonly string[] | undefined
  resolvedVersions: readonly string[]
  satisfies?: ((version: string, range: string) => boolean) | undefined
}): FamilyReading {
  const name = config.name ?? 'example-pkg'
  const evidence: FamilyEvidence = {
    consumers: config.consumers,
    name,
    resolvedVersions: config.resolvedVersions,
  }
  return {
    evidence,
    input: {
      consumers: config.consumers.map(row => ({
        consumer: row.consumer,
        range: row.declaredRange,
      })),
      hasOverride: config.hasOverride ?? false,
      name,
      ...(config.publishedVersions !== undefined
        ? { publishedVersions: config.publishedVersions }
        : {}),
      resolvedVersions: config.resolvedVersions,
      ...(config.satisfies !== undefined
        ? { satisfies: config.satisfies }
        : {}),
    },
  }
}

test('unionRangeWith combines declared range and target with ||', () => {
  assert.equal(unionRangeWith('^1.0.0', '2.0.0'), '^1.0.0 || 2.0.0')
})

test('findConsumerEvidence locates matching consumer or returns undefined', () => {
  const rowA = makeConsumerEvidence({ consumer: 'app-a' })
  const rowB = makeConsumerEvidence({ consumer: 'app-b' })
  const evidence: FamilyEvidence = {
    consumers: [rowA, rowB],
    name: 'pkg',
    resolvedVersions: ['1.0.0', '2.0.0'],
  }

  assert.equal(findConsumerEvidence(evidence, 'app-b'), rowB)
  assert.equal(findConsumerEvidence(evidence, 'missing'), undefined)
})

test('describeUnreadableRanges formats singular, plural, and fallback reasons', () => {
  const rowA = makeConsumerEvidence({
    consumer: 'app-a',
    declaredRange: undefined,
    unreadableReason: 'missing manifest',
  })
  const rowB = makeConsumerEvidence({
    consumer: 'app-b',
    declaredRange: undefined,
    unreadableReason: undefined,
  })
  const evidence: FamilyEvidence = {
    consumers: [rowA, rowB],
    name: 'pkg',
    resolvedVersions: ['1.0.0', '2.0.0'],
  }

  assert.equal(
    describeUnreadableRanges(evidence, [
      { consumer: 'app-a', range: undefined },
    ]),
    'no verdict — 1 consumer states a range this adapter could not read: app-a (missing manifest).',
  )
  assert.equal(
    describeUnreadableRanges(evidence, [
      { consumer: 'app-b', range: undefined },
      { consumer: 'ghost-consumer', range: undefined },
    ]),
    'no verdict — 2 consumers state a range this adapter could not read: app-b (the lockfile records no specifier); ghost-consumer (the lockfile records no specifier).',
  )
})

test('buildConsolidationCandidate returns consolidatable when one resolved version fits all ranges', () => {
  const reading = makeReading({
    consumers: [
      makeConsumerEvidence({
        consumer: 'app-a',
        declaredRange: '^1.0.0',
        resolvedVersion: '1.0.0',
      }),
      makeConsumerEvidence({
        consumer: 'app-b',
        declaredRange: '>=1.2.0 <2.0.0',
        resolvedVersion: '1.2.0',
      }),
    ],
    hasOverride: true,
    resolvedVersions: ['1.0.0', '1.2.0'],
  })

  const candidate = buildConsolidationCandidate({
    purlType: 'pkg:npm',
    reading,
  })

  assert.equal(candidate.purlType, 'pkg:npm')
  assert.equal(candidate.status, 'consolidatable')
  assert.equal(candidate.verdict, 'range-consolidable')
  assert.equal(candidate.target, '1.2.0')
  assert.equal(candidate.retirableOverride, true)
  assert.equal(candidate.unprovenReason, undefined)
  assert.deepEqual(candidate.widenings, [])
})

test('buildConsolidationCandidate returns unproven on inconclusive verdict', () => {
  const reading = makeReading({
    consumers: [
      makeConsumerEvidence({
        consumer: 'app-a',
        declaredRange: undefined,
        unreadableReason: 'catalog entry missing',
      }),
    ],
    resolvedVersions: ['1.0.0', '2.0.0'],
  })

  const candidate = buildConsolidationCandidate({
    purlType: 'pkg:npm',
    reading,
  })

  assert.equal(candidate.status, 'unproven')
  assert.equal(candidate.verdict, 'inconclusive')
  assert.equal(candidate.target, undefined)
  assert.equal(
    candidate.unprovenReason,
    'no verdict — 1 consumer states a range this adapter could not read: app-a (catalog entry missing).',
  )
  assert.deepEqual(candidate.widenings, [])
})

test('buildConsolidationCandidate returns unproven on range-by-bump verdict', () => {
  const reading = makeReading({
    consumers: [
      makeConsumerEvidence({
        consumer: 'app-a',
        declaredRange: '>=1.0.0',
        resolvedVersion: '1.0.0',
      }),
      makeConsumerEvidence({
        consumer: 'app-b',
        declaredRange: '>=1.2.0',
        resolvedVersion: '1.1.0',
      }),
    ],
    publishedVersions: ['1.2.0', '1.3.0'],
    resolvedVersions: ['1.0.0', '1.1.0'],
  })

  const candidate = buildConsolidationCandidate({
    purlType: 'pkg:npm',
    reading,
  })

  assert.equal(candidate.status, 'unproven')
  assert.equal(candidate.verdict, 'range-by-bump')
  assert.equal(candidate.target, '1.3.0')
  assert.match(candidate.unprovenReason ?? '', /published version 1\.3\.0/)
  assert.deepEqual(candidate.widenings, [])
})

test('buildConsolidationCandidate returns unproven when no resolved version is orderable', () => {
  const reading = makeReading({
    consumers: [
      makeConsumerEvidence({
        consumer: 'app-a',
        declaredRange: '^1.0.0',
        resolvedVersion: 'invalid-a',
      }),
      makeConsumerEvidence({
        consumer: 'app-b',
        declaredRange: '^2.0.0',
        resolvedVersion: 'invalid-b',
      }),
    ],
    resolvedVersions: ['invalid-a', 'invalid-b'],
  })

  const candidate = buildConsolidationCandidate({
    purlType: 'pkg:npm',
    reading,
  })

  assert.equal(candidate.status, 'unproven')
  assert.equal(candidate.verdict, 'needs-override')
  assert.equal(candidate.target, undefined)
  assert.match(
    candidate.unprovenReason ?? '',
    /no resolved version could be ordered/,
  )
  assert.deepEqual(candidate.widenings, [])
})

test('buildConsolidationCandidate rejects widening when blocker is a package or missing from evidence', () => {
  const pkgBlocker = buildConsolidationCandidate({
    purlType: 'pkg:npm',
    reading: makeReading({
      consumers: [
        makeConsumerEvidence({
          consumer: 'dep-a@1.0.0',
          consumerKind: 'package',
          declaredRange: '^1.0.0',
          resolvedVersion: '1.0.0',
        }),
        makeConsumerEvidence({
          consumer: 'app-b',
          consumerKind: 'importer',
          declaredRange: '^2.0.0',
          resolvedVersion: '2.0.0',
        }),
      ],
      resolvedVersions: ['1.0.0', '2.0.0'],
    }),
  })

  assert.equal(pkgBlocker.status, 'unproven')
  assert.equal(pkgBlocker.verdict, 'needs-override')
  assert.equal(pkgBlocker.target, '2.0.0')
  assert.match(
    pkgBlocker.unprovenReason ?? '',
    /dep-a@1\.0\.0 declares \^1\.0\.0, which excludes 2\.0\.0.*published package/,
  )

  const missingEvidenceReading: FamilyReading = {
    evidence: {
      consumers: [
        makeConsumerEvidence({
          consumer: 'app-b',
          consumerKind: 'importer',
          declaredRange: '^2.0.0',
          resolvedVersion: '2.0.0',
        }),
      ],
      name: 'example-pkg',
      resolvedVersions: ['1.0.0', '2.0.0'],
    },
    input: {
      consumers: [
        { consumer: 'phantom-consumer', range: '^1.0.0' },
        { consumer: 'app-b', range: '^2.0.0' },
      ],
      hasOverride: false,
      name: 'example-pkg',
      resolvedVersions: ['1.0.0', '2.0.0'],
    },
  }

  const missingBlocker = buildConsolidationCandidate({
    purlType: 'pkg:npm',
    reading: missingEvidenceReading,
  })

  assert.equal(missingBlocker.status, 'unproven')
  assert.match(missingBlocker.unprovenReason ?? '', /phantom-consumer/)
})

test('buildConsolidationCandidate rejects widening when ecosystem grammar refuses union or drops current version', () => {
  const refusesTarget = buildConsolidationCandidate({
    purlType: 'pkg:cargo',
    reading: makeReading({
      consumers: [
        makeConsumerEvidence({
          consumer: 'crate-a',
          declaredRange: '^1.0.0',
          resolvedVersion: '1.0.0',
        }),
        makeConsumerEvidence({
          consumer: 'crate-b',
          declaredRange: '^2.0.0',
          resolvedVersion: '2.0.0',
        }),
      ],
      resolvedVersions: ['1.0.0', '2.0.0'],
      satisfies(version, range) {
        if (range.includes('||')) {
          return false
        }
        return version.startsWith(range.slice(1, 3))
      },
    }),
  })

  assert.equal(refusesTarget.status, 'unproven')
  assert.match(
    refusesTarget.unprovenReason ?? '',
    /widened range `\^1\.0\.0 \|\| 2\.0\.0` does not admit 2\.0\.0/,
  )

  const dropsResolved = buildConsolidationCandidate({
    purlType: 'pkg:custom',
    reading: makeReading({
      consumers: [
        makeConsumerEvidence({
          consumer: 'mod-a',
          declaredRange: '^1.0.0',
          resolvedVersion: '1.0.0',
        }),
        makeConsumerEvidence({
          consumer: 'mod-b',
          declaredRange: '^2.0.0',
          resolvedVersion: '2.0.0',
        }),
      ],
      resolvedVersions: ['1.0.0', '2.0.0'],
      satisfies(version, range) {
        if (range === '^1.0.0 || 2.0.0') {
          return version === '2.0.0'
        }
        return version.startsWith(range.slice(1, 3))
      },
    }),
  })

  assert.equal(dropsResolved.status, 'unproven')
  assert.match(
    dropsResolved.unprovenReason ?? '',
    /widened range `\^1\.0\.0 \|\| 2\.0\.0` drops 1\.0\.0, the version mod-a resolves to today/,
  )
})

test('buildConsolidationCandidate produces consolidatable-by-widening for owned importers', () => {
  const reading = makeReading({
    consumers: [
      makeConsumerEvidence({
        consumer: 'app-a',
        consumerKind: 'importer',
        declaredRange: '^1.0.0',
        resolvedVersion: '1.0.0',
      }),
      makeConsumerEvidence({
        consumer: 'app-b',
        consumerKind: 'importer',
        declaredRange: '^1.5.0',
        resolvedVersion: '1.5.0',
      }),
      makeConsumerEvidence({
        consumer: 'app-c',
        consumerKind: 'importer',
        declaredRange: '^2.0.0',
        resolvedVersion: '2.0.0',
      }),
      makeConsumerEvidence({
        consumer: 'app-d',
        consumerKind: 'importer',
        declaredRange: '^2.0.0',
        resolvedVersion: '2.0.0',
      }),
    ],
    resolvedVersions: ['1.0.0', '1.5.0', '2.0.0'],
  })

  const candidate = buildConsolidationCandidate({
    purlType: 'pkg:npm',
    reading,
  })

  assert.equal(candidate.status, 'consolidatable-by-widening')
  assert.equal(candidate.verdict, 'needs-override')
  assert.equal(candidate.target, '2.0.0')
  assert.equal(candidate.unprovenReason, undefined)
  assert.deepEqual(candidate.widenings, [
    {
      consumer: 'app-a',
      consumerKind: 'importer',
      declaredRange: '^1.0.0',
      proposedRange: '^1.0.0 || 2.0.0',
    },
    {
      consumer: 'app-b',
      consumerKind: 'importer',
      declaredRange: '^1.5.0',
      proposedRange: '^1.5.0 || 2.0.0',
    },
  ])
})

test('buildConsolidationCandidates handles empty list and sorts candidates by family name', () => {
  assert.deepEqual(
    buildConsolidationCandidates({ purlType: 'pkg:npm', readings: [] }),
    [],
  )

  const candidates = buildConsolidationCandidates({
    purlType: 'pkg:npm',
    readings: [
      makeReading({
        consumers: [makeConsumerEvidence({ declaredRange: '^1.0.0' })],
        name: 'zebra',
        resolvedVersions: ['1.0.0', '1.1.0'],
      }),
      makeReading({
        consumers: [makeConsumerEvidence({ declaredRange: '^1.0.0' })],
        name: 'alpha',
        resolvedVersions: ['1.0.0', '1.1.0'],
      }),
    ],
  })

  assert.deepEqual(
    candidates.map(c => c.evidence.name),
    ['alpha', 'zebra'],
  )
})
