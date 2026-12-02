import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import {
  configuredFastBudgetMs,
  COVER_BUDGET_MS,
  COVERAGE_BASELINE_HEADROOM_RATIO,
  COVERAGE_EXPIRY_MODES,
  COVERAGE_EXPIRY_VALUES,
  coverBudgetMs,
  LANE_BUDGET_MS,
  laneBudgetMs,
  normalizeCoverageExpiry,
  TEST_BUDGET_MS,
} from '../../../../.vowen/scripts/constants/test-budget.mts'
import {
  MILLISECONDS_PER_MINUTE,
  MILLISECONDS_PER_SECOND,
} from '../../../../.vowen/scripts/constants/time.mts'
import { withEnvSync } from '../../../../.vowen/scripts/env/rewire.mts'

test('budget constants encode expected lane and whole-run ceilings', () => {
  assert.equal(LANE_BUDGET_MS['fast'], 10 * MILLISECONDS_PER_SECOND)
  assert.equal(LANE_BUDGET_MS['mid'], 30 * MILLISECONDS_PER_SECOND)
  assert.equal(LANE_BUDGET_MS['slow'], MILLISECONDS_PER_MINUTE)
  assert.equal(TEST_BUDGET_MS, LANE_BUDGET_MS['fast'])
  assert.equal(COVERAGE_BASELINE_HEADROOM_RATIO, 0.05)

  assert.equal(COVER_BUDGET_MS.ci, 10 * MILLISECONDS_PER_MINUTE)
  assert.equal(COVER_BUDGET_MS.local, 2 * MILLISECONDS_PER_MINUTE)

  const laneSum =
    LANE_BUDGET_MS['fast']! + LANE_BUDGET_MS['mid']! + LANE_BUDGET_MS['slow']!
  assert.ok(COVER_BUDGET_MS.local > laneSum)
  assert.ok(COVER_BUDGET_MS.ci > laneSum)
})

test('normalizeCoverageExpiry handles undefined, canonical modes, aliases, and invalid values', () => {
  assert.equal(COVERAGE_EXPIRY_MODES.length, 2)
  assert.deepEqual(COVERAGE_EXPIRY_VALUES, [
    'default',
    'auto',
    'yes',
    'never',
    'no',
    'infinity',
  ])

  assert.equal(normalizeCoverageExpiry(undefined), 'default')
  assert.equal(normalizeCoverageExpiry('default'), 'default')
  assert.equal(normalizeCoverageExpiry('AUTO'), 'default')
  assert.equal(normalizeCoverageExpiry('yes'), 'default')
  assert.equal(normalizeCoverageExpiry('never'), 'never')
  assert.equal(normalizeCoverageExpiry('No'), 'never')
  assert.equal(normalizeCoverageExpiry('infinity'), 'never')

  for (const invalid of ['', 'soon', 42, null, {}]) {
    assert.throws(
      () => normalizeCoverageExpiry(invalid),
      /Coverage expiry is invalid\./,
    )
  }
})

test('laneBudgetMs caps fast lane at TEST_BUDGET_MS and preserves mid/slow ceilings', () => {
  assert.equal(laneBudgetMs('fast'), TEST_BUDGET_MS)
  assert.equal(laneBudgetMs('fast', {}), TEST_BUDGET_MS)
  assert.equal(laneBudgetMs('fast', { configuredFast: 4000 }), 4000)
  assert.equal(
    laneBudgetMs('fast', { configuredFast: TEST_BUDGET_MS + 5000 }),
    TEST_BUDGET_MS,
  )

  for (const invalid of [0, -100, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(
      laneBudgetMs('fast', { configuredFast: invalid }),
      TEST_BUDGET_MS,
    )
  }

  assert.equal(
    laneBudgetMs('mid', { configuredFast: 1000 }),
    LANE_BUDGET_MS['mid'],
  )
  assert.equal(
    laneBudgetMs('slow', { configuredFast: 1000 }),
    LANE_BUDGET_MS['slow'],
  )
})

test('configuredFastBudgetMs reads repo settings with precedence and falls back safely', t => {
  const emptyDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-budget-empty-'))
  t.after(() => rmSync(emptyDir, { recursive: true, force: true }))
  assert.equal(configuredFastBudgetMs(emptyDir), TEST_BUDGET_MS)

  const rootFileDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-budget-root-'))
  t.after(() => rmSync(rootFileDir, { recursive: true, force: true }))
  writeFileSync(
    path.join(rootFileDir, '.vowen.json'),
    JSON.stringify({ vitest: { testBudgetMs: 2500 } }),
  )
  assert.equal(configuredFastBudgetMs(rootFileDir), 2500)

  const precedenceDir = mkdtempSync(
    path.join(os.tmpdir(), 'vowen-budget-precedence-'),
  )
  t.after(() => rmSync(precedenceDir, { recursive: true, force: true }))
  mkdirSync(path.join(precedenceDir, '.config/repo'), { recursive: true })
  writeFileSync(
    path.join(precedenceDir, '.config/repo/vowen.json'),
    JSON.stringify({ vitest: { testBudgetMs: 3500 } }),
  )
  writeFileSync(
    path.join(precedenceDir, '.vowen.json'),
    JSON.stringify({ vitest: { testBudgetMs: 1500 } }),
  )
  assert.equal(configuredFastBudgetMs(precedenceDir), 3500)

  const missingKeyDir = mkdtempSync(
    path.join(os.tmpdir(), 'vowen-budget-missing-key-'),
  )
  t.after(() => rmSync(missingKeyDir, { recursive: true, force: true }))
  writeFileSync(path.join(missingKeyDir, '.vowen.json'), JSON.stringify({}))
  assert.equal(configuredFastBudgetMs(missingKeyDir), TEST_BUDGET_MS)

  const invalidJsonDir = mkdtempSync(
    path.join(os.tmpdir(), 'vowen-budget-invalid-json-'),
  )
  t.after(() => rmSync(invalidJsonDir, { recursive: true, force: true }))
  writeFileSync(path.join(invalidJsonDir, '.vowen.json'), '{not valid json')
  assert.equal(configuredFastBudgetMs(invalidJsonDir), TEST_BUDGET_MS)
})

test('coverBudgetMs switches between CI and local ceilings', t => {
  const hadCI = Object.prototype.hasOwnProperty.call(process.env, 'CI')
  const originalCI = process.env['CI']
  t.after(() => {
    if (hadCI) {
      process.env['CI'] = originalCI
    } else {
      delete process.env['CI']
    }
  })

  delete process.env['CI']
  assert.equal(
    withEnvSync({}, () => coverBudgetMs()),
    COVER_BUDGET_MS.local,
  )
  assert.equal(
    withEnvSync({ CI: 'true' }, () => coverBudgetMs()),
    COVER_BUDGET_MS.ci,
  )
})
