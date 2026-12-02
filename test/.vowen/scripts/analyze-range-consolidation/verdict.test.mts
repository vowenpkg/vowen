import assert from 'node:assert/strict'
import test from 'node:test'

import {
  compareSemverVersions,
  highestVersion,
  judgeFamilies,
  judgeFamily,
  satisfiesSemverRange,
} from '../../../../.vowen/scripts/analyze-range-consolidation/verdict.mts'
import type { FamilyInput } from '../../../../.vowen/scripts/analyze-range-consolidation/verdict.mts'

test('satisfiesSemverRange checks semver ranges and handles unparsable inputs without throwing', () => {
  assert.equal(satisfiesSemverRange('1.2.3', '^1.0.0'), true)
  assert.equal(satisfiesSemverRange('2.0.0', '^1.0.0'), false)
  assert.equal(satisfiesSemverRange('not-a-version', '^1.0.0'), false)
  assert.equal(satisfiesSemverRange('1.2.3', 'not a valid range !!!'), false)
})

test('compareSemverVersions orders valid versions and returns NaN on unparsable inputs', () => {
  assert.equal(compareSemverVersions('1.0.0', '2.0.0'), -1)
  assert.equal(compareSemverVersions('2.0.0', '2.0.0'), 0)
  assert.equal(compareSemverVersions('2.1.0', '2.0.0'), 1)
  assert.ok(Number.isNaN(compareSemverVersions('invalid', '1.0.0')))
  assert.ok(Number.isNaN(compareSemverVersions('1.0.0', 'invalid')))
})

test('highestVersion finds highest orderable version and skips unorderable entries', () => {
  assert.equal(highestVersion([], compareSemverVersions), undefined)
  assert.equal(
    highestVersion(['bad-a', 'bad-b'], compareSemverVersions),
    undefined,
  )
  assert.equal(
    highestVersion(
      ['invalid', '1.2.0', '2.0.0', '1.9.0', '2.0.0', 'also-bad'],
      compareSemverVersions,
    ),
    '2.0.0',
  )
})

test('judgeFamily returns inconclusive when any consumer range is unreadable', () => {
  const verdict = judgeFamily({
    consumers: [
      { consumer: 'app-a', range: '^1.0.0' },
      { consumer: 'app-b', range: undefined },
    ],
    hasOverride: true,
    name: 'lodash',
    resolvedVersions: ['1.0.0', '2.0.0'],
  })

  assert.deepEqual(verdict, {
    blockedBy: [{ consumer: 'app-b', range: undefined }],
    name: 'lodash',
    retirableOverride: false,
    target: undefined,
    verdict: 'inconclusive',
  })
})

test('judgeFamily returns range-consolidable when zero or one version resolved', () => {
  const single = judgeFamily({
    consumers: [{ consumer: 'app-a', range: '^1.0.0' }],
    hasOverride: true,
    name: 'single-pkg',
    resolvedVersions: ['1.2.0'],
  })
  assert.deepEqual(single, {
    blockedBy: [],
    name: 'single-pkg',
    retirableOverride: true,
    target: '1.2.0',
    verdict: 'range-consolidable',
  })

  const empty = judgeFamily({
    consumers: [],
    hasOverride: false,
    name: 'empty-pkg',
    resolvedVersions: [],
  })
  assert.deepEqual(empty, {
    blockedBy: [],
    name: 'empty-pkg',
    retirableOverride: false,
    target: undefined,
    verdict: 'range-consolidable',
  })
})

test('judgeFamily picks highest resolved version satisfying all declared ranges', () => {
  const verdict = judgeFamily({
    consumers: [
      { consumer: 'app-a', range: '>=1.0.0 <3.0.0' },
      { consumer: 'app-b', range: '^1.2.0 || ^2.0.0' },
    ],
    hasOverride: true,
    name: 'chalk',
    resolvedVersions: ['1.2.0', '2.4.0', '2.1.0', '3.0.0'],
  })

  assert.deepEqual(verdict, {
    blockedBy: [],
    name: 'chalk',
    retirableOverride: true,
    target: '2.4.0',
    verdict: 'range-consolidable',
  })
})

test('judgeFamily returns range-by-bump when no resolved version fits all ranges but a published version does', () => {
  const verdict = judgeFamily({
    consumers: [
      { consumer: 'app-a', range: '>=1.2.0' },
      { consumer: 'app-b', range: '>=1.5.0 <3.0.0' },
    ],
    hasOverride: true,
    name: 'debug',
    publishedVersions: ['1.4.0', '1.6.0', '2.1.0', '3.0.0'],
    resolvedVersions: ['1.3.0', '3.1.0'],
  })

  assert.deepEqual(verdict, {
    blockedBy: [],
    name: 'debug',
    retirableOverride: false,
    target: '2.1.0',
    verdict: 'range-by-bump',
  })
})

test('judgeFamily falls back to needs-override when publishedVersions has no universally fitting version', () => {
  const verdict = judgeFamily({
    consumers: [
      { consumer: 'app-a', range: '^1.0.0' },
      { consumer: 'app-b', range: '^2.0.0' },
      { consumer: 'app-c', range: '>=2.0.0' },
    ],
    hasOverride: true,
    name: 'semver',
    publishedVersions: ['1.9.0', '2.5.0'],
    resolvedVersions: ['1.0.0', '2.0.0', '2.3.0'],
  })

  assert.deepEqual(verdict, {
    blockedBy: [{ consumer: 'app-a', range: '^1.0.0' }],
    name: 'semver',
    retirableOverride: false,
    target: '2.3.0',
    verdict: 'needs-override',
  })
})

test('judgeFamily picks highest resolved version on needs-override tie without publishedVersions', () => {
  const verdict = judgeFamily({
    consumers: [
      { consumer: 'app-a', range: '^1.0.0' },
      { consumer: 'app-b', range: '^2.0.0' },
    ],
    hasOverride: false,
    name: 'ws',
    resolvedVersions: ['1.5.0', '2.2.0'],
  })

  assert.deepEqual(verdict, {
    blockedBy: [{ consumer: 'app-a', range: '^1.0.0' }],
    name: 'ws',
    retirableOverride: false,
    target: '2.2.0',
    verdict: 'needs-override',
  })
})

test('judgeFamily handles unorderable resolved versions in needs-override by blaming all consumers', () => {
  const consumers = [
    { consumer: 'app-a', range: '^1.0.0' },
    { consumer: 'app-b', range: '^2.0.0' },
  ]
  const verdict = judgeFamily({
    consumers,
    hasOverride: false,
    name: 'custom-pkg',
    resolvedVersions: ['unorderable-a', 'unorderable-b'],
  })

  assert.deepEqual(verdict, {
    blockedBy: consumers,
    name: 'custom-pkg',
    retirableOverride: false,
    target: undefined,
    verdict: 'needs-override',
  })
})

test('judgeFamily respects custom satisfies and compare hooks and judgeFamilies maps multiple inputs', () => {
  const inputs: FamilyInput[] = [
    {
      compare: (a, b) => Number(a.slice(1)) - Number(b.slice(1)),
      consumers: [
        { consumer: 'crate-a', range: 'r1' },
        { consumer: 'crate-b', range: 'r2' },
      ],
      hasOverride: false,
      name: 'custom-eco',
      resolvedVersions: ['v10', 'v20'],
      satisfies: (version, range) =>
        range === 'r1' || (range === 'r2' && version === 'v20'),
    },
    {
      consumers: [{ consumer: 'app-a', range: '^1.0.0' }],
      hasOverride: false,
      name: 'plain',
      resolvedVersions: ['1.0.0'],
    },
  ]

  assert.deepEqual(judgeFamilies(inputs), [
    {
      blockedBy: [],
      name: 'custom-eco',
      retirableOverride: false,
      target: 'v20',
      verdict: 'range-consolidable',
    },
    {
      blockedBy: [],
      name: 'plain',
      retirableOverride: false,
      target: '1.0.0',
      verdict: 'range-consolidable',
    },
  ])
})
