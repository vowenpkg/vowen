import assert from 'node:assert/strict'
import test from 'node:test'

import type {
  ConsumerEvidence,
  FamilyEvidence,
} from '../../../../.vowen/scripts/analyze-range-consolidation/adapter.mts'
import type {
  OverrideAuditRow,
  OverrideOrigin,
} from '../../../../.vowen/scripts/analyze-range-consolidation/override-audit.mts'
import {
  OVERRIDE_AUDIT_ORIGINS,
  OVERRIDE_EVIDENCE_SAMPLE_LIMIT,
  OVERRIDE_RANGE_HISTOGRAM_LIMIT,
  countDeclaredRangeUses,
  formatDeclaredRangeHistogram,
  formatOverrideAuditReportLines,
  formatOverrideAuditRowLines,
  formatOverrideAuditSummaryLine,
  pickOverrideEvidenceSamples,
  rankOverrideEvidenceRow,
} from '../../../../.vowen/scripts/analyze-range-consolidation/override-audit-report.mts'

function makeConsumer(
  overrides: Partial<ConsumerEvidence> & { consumer: string },
): ConsumerEvidence {
  return {
    consumerKind: 'package',
    declaredRange: '^1.0.0',
    rangeSource: 'node_modules/.pnpm/pkg/package.json',
    resolvedVersion: '1.2.3',
    unreadableReason: undefined,
    ...overrides,
  }
}

function makeRow(
  overrides: Partial<OverrideAuditRow> & {
    key?: string
    name?: string
    origin?: OverrideOrigin
    value?: string
  } = {},
): OverrideAuditRow {
  const {
    key = 'chalk',
    name = 'chalk',
    origin = 'vowen-canonical',
    value = '5.3.0',
    ...rest
  } = overrides
  return {
    auditClass: 'retirable',
    entry: {
      appliedToTree: true,
      key,
      name,
      origin,
      pinnedVersion: value,
      redirectsToOtherPackage: false,
      scopeRange: undefined,
      value,
    },
    evidence: {
      consumers: [],
      name,
      resolvedVersions: ['5.3.0'],
    },
    forced: [],
    provenBy: 'single-declared-range',
    reason: 'every consumer declares the same range',
    ...rest,
  }
}

test('constants expose sample limit, histogram limit, and origin order', () => {
  assert.equal(OVERRIDE_EVIDENCE_SAMPLE_LIMIT, 4)
  assert.equal(OVERRIDE_RANGE_HISTOGRAM_LIMIT, 6)
  assert.deepEqual(OVERRIDE_AUDIT_ORIGINS, ['vowen-canonical', 'repo-specific'])
})

test('formatOverrideAuditSummaryLine handles singular and plural counts', () => {
  assert.equal(
    formatOverrideAuditSummaryLine({
      label: 'pkg:npm overrides',
      summary: { loadBearing: 0, retirable: 1, total: 1, unproven: 0 },
    }),
    'pkg:npm overrides: 1 override entry — 1 retirable, 0 load-bearing, 0 unproven',
  )
  assert.equal(
    formatOverrideAuditSummaryLine({
      label: 'vowen-canonical',
      summary: { loadBearing: 1, retirable: 0, total: 2, unproven: 1 },
    }),
    'vowen-canonical: 2 override entries — 0 retirable, 1 load-bearing, 1 unproven',
  )
})

test('countDeclaredRangeUses counts, formats unreadable reasons, and sorts deterministically', () => {
  const evidence: FamilyEvidence = {
    name: 'chalk',
    resolvedVersions: ['5.3.0'],
    consumers: [
      makeConsumer({ consumer: 'a', declaredRange: '^5.0.0' }),
      makeConsumer({ consumer: 'b', declaredRange: '^4.0.0' }),
      makeConsumer({ consumer: 'c', declaredRange: '^4.0.0' }),
      makeConsumer({ consumer: 'd', declaredRange: '^3.0.0' }),
      makeConsumer({
        consumer: 'e',
        declaredRange: undefined,
        unreadableReason: 'missing manifest',
      }),
      makeConsumer({
        consumer: 'f',
        declaredRange: undefined,
        unreadableReason: undefined,
      }),
    ],
  }

  assert.deepEqual(countDeclaredRangeUses(evidence), [
    ['^4.0.0', 2],
    ['^3.0.0', 1],
    ['^5.0.0', 1],
    ['UNREADABLE (missing manifest)', 1],
    ['UNREADABLE (no reason)', 1],
  ])
})

test('rankOverrideEvidenceRow and pickOverrideEvidenceSamples prioritize forced then unreadable rows', () => {
  const forcedConsumers = new Set(['forced-pkg'])
  assert.equal(
    rankOverrideEvidenceRow({
      consumer: makeConsumer({
        consumer: 'forced-pkg',
        declaredRange: '^1.0.0',
      }),
      forcedConsumers,
    }),
    0,
  )
  assert.equal(
    rankOverrideEvidenceRow({
      consumer: makeConsumer({
        consumer: 'unreadable-pkg',
        declaredRange: undefined,
        unreadableReason: 'not installed',
      }),
      forcedConsumers,
    }),
    1,
  )
  assert.equal(
    rankOverrideEvidenceRow({
      consumer: makeConsumer({
        consumer: 'normal-pkg',
        declaredRange: '^1.0.0',
      }),
      forcedConsumers,
    }),
    2,
  )

  const row = makeRow({
    auditClass: 'load-bearing',
    provenBy: 'forced-consumer',
    forced: [
      {
        consumer: 'forced-pkg',
        consumerKind: 'package',
        declaredRange: '^1.0.0',
        resolvedVersion: '2.0.0',
      },
    ],
    evidence: {
      name: 'chalk',
      resolvedVersions: ['2.0.0'],
      consumers: [
        makeConsumer({ consumer: 'normal-1' }),
        makeConsumer({ consumer: 'normal-2' }),
        makeConsumer({ consumer: 'normal-3' }),
        makeConsumer({
          consumer: 'unreadable-1',
          declaredRange: undefined,
          unreadableReason: 'missing',
        }),
        makeConsumer({ consumer: 'forced-pkg' }),
      ],
    },
  })

  const samples = pickOverrideEvidenceSamples(row)
  assert.deepEqual(
    samples.map(sample => sample.consumer),
    ['forced-pkg', 'unreadable-1', 'normal-1', 'normal-2'],
  )
})

test('formatDeclaredRangeHistogram caps distinct ranges at OVERRIDE_RANGE_HISTOGRAM_LIMIT', () => {
  const sixRanges: FamilyEvidence = {
    name: 'chalk',
    resolvedVersions: ['5.3.0'],
    consumers: ['1', '2', '3', '4', '5', '6'].map(n =>
      makeConsumer({ consumer: `p${n}`, declaredRange: `^${n}.0.0` }),
    ),
  }
  assert.equal(
    formatDeclaredRangeHistogram(sixRanges),
    '^1.0.0 x1, ^2.0.0 x1, ^3.0.0 x1, ^4.0.0 x1, ^5.0.0 x1, ^6.0.0 x1',
  )

  const eightRanges: FamilyEvidence = {
    name: 'chalk',
    resolvedVersions: ['5.3.0'],
    consumers: ['1', '2', '3', '4', '5', '6', '7', '8'].map(n =>
      makeConsumer({ consumer: `p${n}`, declaredRange: `^${n}.0.0` }),
    ),
  }
  assert.equal(
    formatDeclaredRangeHistogram(eightRanges),
    '^1.0.0 x1, ^2.0.0 x1, ^3.0.0 x1, ^4.0.0 x1, ^5.0.0 x1, ^6.0.0 x1, and 2 more ranges',
  )
})

test('formatOverrideAuditRowLines formats empty, unreadable, proven, unproven, and truncated consumer rows', () => {
  const emptyUnproven = makeRow({
    auditClass: 'unproven',
    provenBy: undefined,
    evidence: {
      name: 'chalk',
      resolvedVersions: [],
      consumers: [],
    },
    reason: 'no registry version resolved',
  })
  assert.deepEqual(formatOverrideAuditRowLines(emptyUnproven), [
    'chalk -> 5.3.0 — unproven',
    '  origin: vowen-canonical',
    '  resolved: nothing in this tree',
    '  consumers: 0',
    '  why: no registry version resolved',
  ])

  const truncatedRow = makeRow({
    auditClass: 'load-bearing',
    origin: 'repo-specific',
    provenBy: 'forced-consumer',
    forced: [
      {
        consumer: 'c5',
        consumerKind: 'importer',
        declaredRange: '^4.0.0',
        resolvedVersion: '5.3.0',
      },
    ],
    evidence: {
      name: 'chalk',
      resolvedVersions: ['5.3.0'],
      consumers: [
        makeConsumer({ consumer: 'c1', declaredRange: '^5.0.0' }),
        makeConsumer({ consumer: 'c2', declaredRange: '^5.0.0' }),
        makeConsumer({ consumer: 'c3', declaredRange: '^5.0.0' }),
        makeConsumer({
          consumer: 'c4',
          declaredRange: undefined,
          unreadableReason: 'not installed',
        }),
        makeConsumer({
          consumer: 'c5',
          consumerKind: 'importer',
          declaredRange: '^4.0.0',
          resolvedVersion: '5.3.0',
        }),
      ],
    },
    reason: 'c5 was moved',
  })
  assert.deepEqual(formatOverrideAuditRowLines(truncatedRow), [
    'chalk -> 5.3.0 — load-bearing [forced-consumer]',
    '  origin: repo-specific',
    '  resolved: 5.3.0',
    '  consumers: 5',
    '  declared ranges: ^5.0.0 x3, ^4.0.0 x1, UNREADABLE (not installed) x1',
    '  importer c5 declares ^4.0.0, resolved 5.3.0',
    '  package c4 declares UNREADABLE (not installed), resolved 1.2.3',
    '  package c1 declares ^5.0.0, resolved 1.2.3',
    '  package c2 declares ^5.0.0, resolved 1.2.3',
    '  and 1 more consumers',
    '  why: c5 was moved',
  ])
})

test('formatOverrideAuditReportLines renders summary, present per-origin tallies, and row blocks', () => {
  assert.deepEqual(
    formatOverrideAuditReportLines({ purlType: 'pkg:npm', rows: [] }),
    [
      'pkg:npm overrides: 0 override entries — 0 retirable, 0 load-bearing, 0 unproven',
    ],
  )

  const canonicalOnly = formatOverrideAuditReportLines({
    purlType: 'pkg:npm',
    rows: [makeRow({ key: 'a', name: 'a', origin: 'vowen-canonical' })],
  })
  assert.deepEqual(canonicalOnly, [
    'pkg:npm overrides: 1 override entry — 1 retirable, 0 load-bearing, 0 unproven',
    '  vowen-canonical: 1 override entry — 1 retirable, 0 load-bearing, 0 unproven',
    '',
    'a -> 5.3.0 — retirable [single-declared-range]',
    '  origin: vowen-canonical',
    '  resolved: 5.3.0',
    '  consumers: 0',
    '  why: every consumer declares the same range',
  ])

  const bothOrigins = formatOverrideAuditReportLines({
    purlType: 'pkg:npm',
    rows: [
      makeRow({
        key: 'a',
        name: 'a',
        origin: 'vowen-canonical',
        auditClass: 'retirable',
      }),
      makeRow({
        key: 'b',
        name: 'b',
        origin: 'repo-specific',
        auditClass: 'unproven',
        provenBy: undefined,
        reason: 'missing range',
      }),
    ],
  })
  assert.equal(
    bothOrigins[0],
    'pkg:npm overrides: 2 override entries — 1 retirable, 0 load-bearing, 1 unproven',
  )
  assert.equal(
    bothOrigins[1],
    '  vowen-canonical: 1 override entry — 1 retirable, 0 load-bearing, 0 unproven',
  )
  assert.equal(
    bothOrigins[2],
    '  repo-specific: 1 override entry — 0 retirable, 0 load-bearing, 1 unproven',
  )
  assert.equal(bothOrigins[3], '')
  assert.equal(bothOrigins[4], 'a -> 5.3.0 — retirable [single-declared-range]')
  assert.equal(bothOrigins[9], '')
  assert.equal(bothOrigins[10], 'b -> 5.3.0 — unproven')
})
