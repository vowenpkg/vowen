import assert from 'node:assert/strict'
import test from 'node:test'

import type {
  ConsumerEvidence,
  FamilyEvidence,
} from '../../../../.vowen/scripts/analyze-range-consolidation/adapter.mts'
import {
  classifyOverrideAudit,
  collectDeclaredRangeSet,
  describeForcedConsumers,
  filterOverrideAuditByOrigin,
  findForcedOverrideConsumers,
  findOverrideRangesExcluding,
  findUnreadableOverrideRanges,
  sortOverrideAuditRows,
  summarizeOverrideAudit,
} from '../../../../.vowen/scripts/analyze-range-consolidation/override-audit.mts'
import type {
  ForcedConsumerProof,
  OverrideAuditRow,
  OverrideEntry,
} from '../../../../.vowen/scripts/analyze-range-consolidation/override-audit.mts'
import { satisfiesSemverRange } from '../../../../.vowen/scripts/analyze-range-consolidation/verdict.mts'

function makeEntry(overrides: Partial<OverrideEntry> = {}): OverrideEntry {
  return {
    appliedToTree: true,
    key: 'foo@^1.0.0',
    name: 'foo',
    origin: 'vowen-canonical',
    pinnedVersion: '1.2.3',
    redirectsToOtherPackage: false,
    scopeRange: '^1.0.0',
    value: '1.2.3',
    ...overrides,
  }
}

function makeConsumer(
  overrides: Partial<ConsumerEvidence> = {},
): ConsumerEvidence {
  return {
    consumer: 'app-a',
    consumerKind: 'importer',
    declaredRange: '^1.0.0',
    rangeSource: 'packages/app-a/package.json',
    resolvedVersion: '1.2.3',
    unreadableReason: undefined,
    ...overrides,
  }
}

function makeEvidence(overrides: Partial<FamilyEvidence> = {}): FamilyEvidence {
  return {
    consumers: [makeConsumer()],
    name: 'foo',
    resolvedVersions: ['1.2.3'],
    ...overrides,
  }
}

test('findForcedOverrideConsumers finds consumers whose resolved version falls outside declared range', () => {
  const evidence = makeEvidence({
    consumers: [
      makeConsumer({
        consumer: 'matching-app',
        declaredRange: '^1.0.0',
        resolvedVersion: '1.2.3',
      }),
      makeConsumer({
        consumer: 'unreadable-app',
        declaredRange: undefined,
        resolvedVersion: '1.2.3',
        unreadableReason: 'missing field',
      }),
      makeConsumer({
        consumer: 'forced-pkg',
        consumerKind: 'package',
        declaredRange: '^2.0.0',
        resolvedVersion: '1.2.3',
      }),
    ],
  })

  const forced = findForcedOverrideConsumers({
    evidence,
    satisfies: satisfiesSemverRange,
  })

  assert.deepEqual(forced, [
    {
      consumer: 'forced-pkg',
      consumerKind: 'package',
      declaredRange: '^2.0.0',
      resolvedVersion: '1.2.3',
    },
  ])
})

test('findUnreadableOverrideRanges returns only consumers with undefined declaredRange', () => {
  const unreadable = makeConsumer({
    consumer: 'blind-app',
    declaredRange: undefined,
    unreadableReason: 'workspace protocol',
  })
  const evidence = makeEvidence({
    consumers: [makeConsumer(), unreadable],
  })

  assert.deepEqual(findUnreadableOverrideRanges(evidence), [unreadable])
})

test('findOverrideRangesExcluding returns consumers with readable ranges that exclude target version', () => {
  const excluding = makeConsumer({
    consumer: 'old-app',
    declaredRange: '^1.0.0',
    resolvedVersion: '1.5.0',
  })
  const evidence = makeEvidence({
    consumers: [
      makeConsumer({
        consumer: 'new-app',
        declaredRange: '^2.0.0',
        resolvedVersion: '2.0.0',
      }),
      makeConsumer({
        consumer: 'blind-app',
        declaredRange: undefined,
        resolvedVersion: '2.0.0',
      }),
      excluding,
    ],
  })

  assert.deepEqual(
    findOverrideRangesExcluding({
      evidence,
      satisfies: satisfiesSemverRange,
      version: '2.0.0',
    }),
    [excluding],
  )
})

test('collectDeclaredRangeSet deduplicates readable ranges and skips undefined ranges', () => {
  const evidence = makeEvidence({
    consumers: [
      makeConsumer({ consumer: 'a', declaredRange: '^1.0.0' }),
      makeConsumer({ consumer: 'b', declaredRange: '^1.0.0' }),
      makeConsumer({ consumer: 'c', declaredRange: '~1.2.0' }),
      makeConsumer({ consumer: 'd', declaredRange: undefined }),
    ],
  })

  assert.deepEqual(
    [...collectDeclaredRangeSet(evidence)].toSorted(),
    ['^1.0.0', '~1.2.0'].toSorted(),
  )
})

test('describeForcedConsumers formats up to two consumers and summarizes extras', () => {
  const one: ForcedConsumerProof = {
    consumer: 'app-a',
    consumerKind: 'importer',
    declaredRange: '^1.0.0',
    resolvedVersion: '2.0.0',
  }
  const two: ForcedConsumerProof = {
    consumer: 'app-b',
    consumerKind: 'package',
    declaredRange: '~1.4.0',
    resolvedVersion: '2.0.0',
  }
  const three: ForcedConsumerProof = {
    consumer: 'app-c',
    consumerKind: 'package',
    declaredRange: '1.0.0',
    resolvedVersion: '2.0.0',
  }

  assert.equal(
    describeForcedConsumers([one]),
    'app-a declares ^1.0.0 yet resolved 2.0.0',
  )
  assert.equal(
    describeForcedConsumers([one, two]),
    'app-a declares ^1.0.0 yet resolved 2.0.0; app-b declares ~1.4.0 yet resolved 2.0.0',
  )
  assert.equal(
    describeForcedConsumers([one, two, three]),
    'app-a declares ^1.0.0 yet resolved 2.0.0; app-b declares ~1.4.0 yet resolved 2.0.0, and 1 more',
  )
})

test('classifyOverrideAudit marks unapplied entries as unproven', () => {
  const row = classifyOverrideAudit({
    entry: makeEntry({ appliedToTree: false, key: 'bar' }),
    evidence: makeEvidence(),
    satisfies: satisfiesSemverRange,
  })

  assert.equal(row.auditClass, 'unproven')
  assert.equal(row.provenBy, undefined)
  assert.match(row.reason, /carries no `bar` entry/)
})

test('classifyOverrideAudit marks package redirects as load-bearing via alias-redirect', () => {
  const row = classifyOverrideAudit({
    entry: makeEntry({
      key: 'foo',
      redirectsToOtherPackage: true,
      value: 'npm:@fork/foo@1.0.0',
    }),
    evidence: makeEvidence(),
    satisfies: satisfiesSemverRange,
  })

  assert.equal(row.auditClass, 'load-bearing')
  assert.equal(row.provenBy, 'alias-redirect')
  assert.match(row.reason, /redirects foo to npm:@fork\/foo@1\.0\.0/)
})

test('classifyOverrideAudit marks forced consumers as load-bearing via forced-consumer', () => {
  const row = classifyOverrideAudit({
    entry: makeEntry(),
    evidence: makeEvidence({
      consumers: [
        makeConsumer({
          consumer: 'pkg-a',
          declaredRange: '^1.0.0',
          resolvedVersion: '2.0.0',
        }),
        makeConsumer({
          consumer: 'pkg-b',
          declaredRange: undefined,
          resolvedVersion: '2.0.0',
        }),
      ],
      resolvedVersions: ['2.0.0'],
    }),
    satisfies: satisfiesSemverRange,
  })

  assert.equal(row.auditClass, 'load-bearing')
  assert.equal(row.provenBy, 'forced-consumer')
  assert.equal(row.forced.length, 1)
  assert.match(row.reason, /pkg-a declares \^1\.0\.0 yet resolved 2\.0\.0/)
})

test('classifyOverrideAudit marks zero resolved versions as unproven', () => {
  const row = classifyOverrideAudit({
    entry: makeEntry(),
    evidence: makeEvidence({ consumers: [], resolvedVersions: [] }),
    satisfies: satisfiesSemverRange,
  })

  assert.equal(row.auditClass, 'unproven')
  assert.equal(row.provenBy, undefined)
  assert.match(row.reason, /no registry version of foo resolved/)
})

test('classifyOverrideAudit marks multiple resolved versions with no forced consumers as unproven', () => {
  const row = classifyOverrideAudit({
    entry: makeEntry(),
    evidence: makeEvidence({
      consumers: [
        makeConsumer({
          consumer: 'app-a',
          declaredRange: '^1.0.0',
          resolvedVersion: '1.2.3',
        }),
        makeConsumer({
          consumer: 'app-b',
          declaredRange: '^2.0.0',
          resolvedVersion: '2.0.0',
        }),
      ],
      resolvedVersions: ['1.2.3', '2.0.0'],
    }),
    satisfies: satisfiesSemverRange,
  })

  assert.equal(row.auditClass, 'unproven')
  assert.equal(row.provenBy, undefined)
  assert.match(row.reason, /still resolves to 2 versions/)
  assert.match(row.reason, /1\.2\.3 and 2\.0\.0/)
})

test('classifyOverrideAudit marks unreadable consumer ranges as unproven', () => {
  const row = classifyOverrideAudit({
    entry: makeEntry(),
    evidence: makeEvidence({
      consumers: [
        makeConsumer({
          consumer: 'app-blind',
          declaredRange: undefined,
          resolvedVersion: '1.2.3',
          unreadableReason: 'missing from lockfile',
        }),
      ],
      resolvedVersions: ['1.2.3'],
    }),
    satisfies: satisfiesSemverRange,
  })

  assert.equal(row.auditClass, 'unproven')
  assert.equal(row.provenBy, undefined)
  assert.match(row.reason, /app-blind \(missing from lockfile\)/)
})

test('classifyOverrideAudit marks single resolved version with zero consumers as unproven', () => {
  const row = classifyOverrideAudit({
    entry: makeEntry(),
    evidence: makeEvidence({
      consumers: [],
      resolvedVersions: ['1.2.3'],
    }),
    satisfies: satisfiesSemverRange,
  })

  assert.equal(row.auditClass, 'unproven')
  assert.equal(row.provenBy, undefined)
  assert.match(row.reason, /no consumer of it could be located/)
})

test('classifyOverrideAudit marks excluded resolved target as load-bearing via excluded-pin', () => {
  const row = classifyOverrideAudit({
    entry: makeEntry({ value: '2.0.0', pinnedVersion: '2.0.0' }),
    evidence: makeEvidence({
      consumers: [
        makeConsumer({
          consumer: 'app-old',
          declaredRange: '^1.0.0',
          resolvedVersion: '1.5.0',
        }),
      ],
      resolvedVersions: ['2.0.0'],
    }),
    satisfies: satisfiesSemverRange,
  })

  assert.equal(row.auditClass, 'load-bearing')
  assert.equal(row.provenBy, 'excluded-pin')
  assert.match(
    row.reason,
    /app-old declares \^1\.0\.0, which excludes the 2\.0\.0/,
  )
})

test('classifyOverrideAudit marks multiple distinct admitting ranges as unproven', () => {
  const row = classifyOverrideAudit({
    entry: makeEntry(),
    evidence: makeEvidence({
      consumers: [
        makeConsumer({
          consumer: 'app-a',
          declaredRange: '^1.0.0',
          resolvedVersion: '1.2.3',
        }),
        makeConsumer({
          consumer: 'app-b',
          declaredRange: '~1.2.0',
          resolvedVersion: '1.2.3',
        }),
      ],
      resolvedVersions: ['1.2.3'],
    }),
    satisfies: satisfiesSemverRange,
  })

  assert.equal(row.auditClass, 'unproven')
  assert.equal(row.provenBy, undefined)
  assert.match(row.reason, /all 2 declared ranges admit it/)
})

test('classifyOverrideAudit marks single shared admitting range as retirable via single-declared-range', () => {
  const row = classifyOverrideAudit({
    entry: makeEntry(),
    evidence: makeEvidence({
      consumers: [
        makeConsumer({
          consumer: 'app-a',
          declaredRange: '^1.0.0',
          resolvedVersion: '1.2.3',
        }),
        makeConsumer({
          consumer: 'app-b',
          declaredRange: '^1.0.0',
          resolvedVersion: '1.2.3',
        }),
      ],
      resolvedVersions: ['1.2.3'],
    }),
    satisfies: satisfiesSemverRange,
  })

  assert.equal(row.auditClass, 'retirable')
  assert.equal(row.provenBy, 'single-declared-range')
  assert.match(
    row.reason,
    /every consumer of foo declares the same range, \^1\.0\.0/,
  )
})

test('sortOverrideAuditRows, summarizeOverrideAudit, and filterOverrideAuditByOrigin process rows deterministically', () => {
  const rowZ = classifyOverrideAudit({
    entry: makeEntry({ key: 'zeta', origin: 'vowen-canonical' }),
    evidence: makeEvidence(),
    satisfies: satisfiesSemverRange,
  })
  const rowA = classifyOverrideAudit({
    entry: makeEntry({
      key: 'alpha',
      origin: 'repo-specific',
      redirectsToOtherPackage: true,
    }),
    evidence: makeEvidence(),
    satisfies: satisfiesSemverRange,
  })
  const rowM = classifyOverrideAudit({
    entry: makeEntry({
      appliedToTree: false,
      key: 'middle',
      origin: 'vowen-canonical',
    }),
    evidence: makeEvidence(),
    satisfies: satisfiesSemverRange,
  })

  const sorted = sortOverrideAuditRows([rowZ, rowA, rowM])
  assert.deepEqual(
    sorted.map((r: OverrideAuditRow) => r.entry.key),
    ['alpha', 'middle', 'zeta'],
  )

  assert.deepEqual(summarizeOverrideAudit(sorted), {
    loadBearing: 1,
    retirable: 1,
    total: 3,
    unproven: 1,
  })

  const canonical = filterOverrideAuditByOrigin(sorted, 'vowen-canonical')
  assert.deepEqual(
    canonical.map(r => r.entry.key),
    ['middle', 'zeta'],
  )

  const repoSpecific = filterOverrideAuditByOrigin(sorted, 'repo-specific')
  assert.deepEqual(
    repoSpecific.map(r => r.entry.key),
    ['alpha'],
  )
})
