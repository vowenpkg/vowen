import assert from 'node:assert/strict'
import test from 'node:test'

import {
  ALL_SOURCES,
  defaultPlan,
  KEYLESS_SOURCES,
  validatePlan,
} from '../../../../../.vowen/scripts/researching-recency/lib/plan.mts'

test('ALL_SOURCES and KEYLESS_SOURCES expose expected source lists', () => {
  assert.deepEqual(ALL_SOURCES, [
    'bluesky',
    'devto',
    'github',
    'hackernews',
    'lobsters',
    'reddit',
    'web',
    'x',
  ])
  assert.deepEqual(KEYLESS_SOURCES, [
    'devto',
    'github',
    'hackernews',
    'lobsters',
    'reddit',
    'web',
  ])
})

test('defaultPlan builds single-subquery plan with keyless or custom sources', () => {
  assert.deepEqual(defaultPlan('rolldown'), {
    intent: 'overview',
    freshnessMode: 'balancedRecent',
    rawTopic: 'rolldown',
    subqueries: [
      {
        label: 'main',
        searchQuery: 'rolldown',
        rankingQuery: 'rolldown',
        sources: [...KEYLESS_SOURCES],
        weight: 1,
      },
    ],
    sourceWeights: {},
    notes: [],
  })

  const custom = defaultPlan('oxc', ['github', 'hackernews'])
  assert.deepEqual(custom.subqueries[0]?.sources, ['github', 'hackernews'])
})

test('validatePlan accepts full and minimal plans and fills defaults', () => {
  const minimal = validatePlan(
    {
      subqueries: [
        {
          label: 'core',
          searchQuery: 'rolldown bundler',
          sources: ['github', 'web'],
        },
      ],
    },
    'rolldown',
  )
  assert.deepEqual(minimal, {
    intent: 'overview',
    freshnessMode: 'balancedRecent',
    rawTopic: 'rolldown',
    subqueries: [
      {
        label: 'core',
        searchQuery: 'rolldown bundler',
        rankingQuery: 'rolldown bundler',
        sources: ['github', 'web'],
        weight: 1,
      },
    ],
    sourceWeights: {},
    notes: [],
    xHandles: undefined,
  })

  const full = validatePlan(
    {
      intent: 'comparison',
      freshnessMode: 'strictRecent',
      sourceWeights: { github: 1.5 },
      notes: ['focus on v1', 42, 'ignore forks'],
      xHandles: { allowed: ['youyuxi', 'patak_dev'] },
      subqueries: [
        {
          label: 'perf-bench',
          searchQuery: 'rolldown vs esbuild',
          rankingQuery: 'rolldown benchmark',
          sources: ['hackernews', 'x'],
          weight: 2,
        },
        {
          label: 'releases',
          searchQuery: 'rolldown release',
          rankingQuery: '   ',
          sources: ['github'],
        },
      ],
    },
    'rolldown',
  )
  assert.equal(full.intent, 'comparison')
  assert.equal(full.freshnessMode, 'strictRecent')
  assert.deepEqual(full.sourceWeights, { github: 1.5 })
  assert.deepEqual(full.notes, ['focus on v1', 'ignore forks'])
  assert.deepEqual(full.xHandles, {
    allowed: ['youyuxi', 'patak_dev'],
    excluded: undefined,
  })
  assert.equal(full.subqueries[0]?.rankingQuery, 'rolldown benchmark')
  assert.equal(full.subqueries[0]?.weight, 2)
  assert.equal(full.subqueries[1]?.rankingQuery, 'rolldown release')
  assert.equal(full.subqueries[1]?.weight, 1)

  const excludedHandles = validatePlan(
    {
      freshnessMode: 'evergreenOk',
      xHandles: { excluded: ['spam_bot'] },
      subqueries: [
        { label: 'main', searchQuery: 'vite', sources: ['bluesky'] },
      ],
    },
    'vite',
  )
  assert.equal(excludedHandles.freshnessMode, 'evergreenOk')
  assert.deepEqual(excludedHandles.xHandles, {
    allowed: undefined,
    excluded: ['spam_bot'],
  })
})

test('validatePlan rejects invalid top-level fields with actionable errors', () => {
  assert.throws(
    () => validatePlan(null, 't'),
    /Plan must be a JSON object; saw object/,
  )
  assert.throws(
    () => validatePlan([], 't'),
    /Plan must be a JSON object; saw object/,
  )
  assert.throws(
    () => validatePlan('bad', 't'),
    /Plan must be a JSON object; saw string/,
  )
  assert.throws(
    () => validatePlan({}, 't'),
    /Plan\.subqueries must be a non-empty array/,
  )
  assert.throws(
    () => validatePlan({ subqueries: [] }, 't'),
    /Plan\.subqueries must be a non-empty array/,
  )
  assert.throws(
    () =>
      validatePlan(
        {
          freshnessMode: 'stale',
          subqueries: [{ label: 'a', searchQuery: 'x', sources: ['github'] }],
        },
        't',
      ),
    /Plan\.freshnessMode must be one of/,
  )
  assert.throws(
    () =>
      validatePlan(
        {
          sourceWeights: ['github'],
          subqueries: [{ label: 'a', searchQuery: 'x', sources: ['github'] }],
        },
        't',
      ),
    /Plan\.sourceWeights must be an object/,
  )
})

test('validatePlan rejects invalid subqueries and duplicate labels', () => {
  assert.throws(
    () => validatePlan({ subqueries: ['bad'] }, 't'),
    /Plan subqueries\[0\] must be an object/,
  )
  assert.throws(
    () =>
      validatePlan(
        { subqueries: [{ label: '  ', searchQuery: 'x', sources: ['web'] }] },
        't',
      ),
    /Plan subqueries\[0\]\.label must be a non-empty string/,
  )
  assert.throws(
    () =>
      validatePlan(
        {
          subqueries: [
            { label: 'has space', searchQuery: 'x', sources: ['web'] },
          ],
        },
        't',
      ),
    /Plan subqueries\[0\]\.label must not contain spaces/,
  )
  assert.throws(
    () =>
      validatePlan(
        { subqueries: [{ label: 'a', searchQuery: 'x', sources: [] }] },
        't',
      ),
    /Plan subqueries\[0\]\.sources must be a non-empty array/,
  )
  assert.throws(
    () =>
      validatePlan(
        {
          subqueries: [
            { label: 'a', searchQuery: 'x', sources: ['github', 'unknown'] },
          ],
        },
        't',
      ),
    /Plan subqueries\[0\]\.sources\[1\] is not a known source/,
  )
  assert.throws(
    () =>
      validatePlan(
        { subqueries: [{ label: 'a', searchQuery: '  ', sources: ['web'] }] },
        't',
      ),
    /Plan subqueries\[0\]\.searchQuery must be a non-empty string/,
  )
  assert.throws(
    () =>
      validatePlan(
        {
          subqueries: [
            { label: 'a', searchQuery: 'x', sources: ['web'], weight: 0 },
          ],
        },
        't',
      ),
    /Plan subqueries\[0\]\.weight must be a positive number/,
  )
  assert.throws(
    () =>
      validatePlan(
        {
          subqueries: [
            { label: 'a', searchQuery: 'x', sources: ['web'], weight: '2' },
          ],
        },
        't',
      ),
    /Plan subqueries\[0\]\.weight must be a positive number/,
  )
  assert.throws(
    () =>
      validatePlan(
        {
          subqueries: [
            { label: 'dup', searchQuery: 'x', sources: ['web'] },
            { label: 'dup', searchQuery: 'y', sources: ['github'] },
          ],
        },
        't',
      ),
    /Plan\.subqueries labels must be unique \(they key the fusion streams\); saw a repeated "dup"/,
  )
})

test('validatePlan rejects invalid xHandles shapes and conflicting lists', () => {
  const validSubqueries = [{ label: 'a', searchQuery: 'x', sources: ['x'] }]
  assert.throws(
    () => validatePlan({ subqueries: validSubqueries, xHandles: [] }, 't'),
    /Plan\.xHandles must be an object/,
  )
  assert.throws(
    () =>
      validatePlan(
        { subqueries: validSubqueries, xHandles: { allowed: 'youyuxi' } },
        't',
      ),
    /Plan\.xHandles\.allowed must be an array of X handle strings/,
  )
  assert.throws(
    () =>
      validatePlan(
        { subqueries: validSubqueries, xHandles: { excluded: [123] } },
        't',
      ),
    /Plan\.xHandles\.excluded must be an array of X handle strings/,
  )
  assert.throws(
    () =>
      validatePlan(
        {
          subqueries: validSubqueries,
          xHandles: { allowed: ['a'], excluded: ['b'] },
        },
        't',
      ),
    /Plan\.xHandles\.allowed and Plan\.xHandles\.excluded are mutually exclusive/,
  )
})
