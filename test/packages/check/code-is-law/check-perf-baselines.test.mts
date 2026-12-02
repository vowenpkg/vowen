import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  DEFAULT_PERF_BASELINES_PATH,
  MAX_ALLOWED_REGRESSION_PCT,
  checkPerfBaselines,
  runCheckPerfBaselinesCli,
  validatePerfBaselineContent,
} from '../../../../packages/check/code-is-law/check-perf-baselines.mts'

test('validatePerfBaselineContent validates JSON, schema, metrics, and <= 3% regression threshold', () => {
  assert.equal(MAX_ALLOWED_REGRESSION_PCT, 3)

  const ok = validatePerfBaselineContent(
    DEFAULT_PERF_BASELINES_PATH,
    JSON.stringify({
      schemaVersion: 1,
      maxRegressionPct: 3,
      unit: 'ms',
      metrics: { 'parse.small': 0.5, 'parse.large': 24.9 },
    }),
  )
  assert.deepEqual(ok, [])

  const badJson = validatePerfBaselineContent(
    DEFAULT_PERF_BASELINES_PATH,
    '{not-json',
  )
  assert.equal(badJson[0]?.rule, 'invalid-perf-baseline')

  const badRoot = validatePerfBaselineContent(
    DEFAULT_PERF_BASELINES_PATH,
    '[]',
  )
  assert.equal(badRoot[0]?.rule, 'invalid-perf-baseline')

  const badFields = validatePerfBaselineContent(
    DEFAULT_PERF_BASELINES_PATH,
    JSON.stringify({
      schemaVersion: 0,
      unit: '   ',
      maxRegressionPct: -1,
      metrics: [],
    }),
  )
  assert.equal(badFields.length, 4)
  assert.ok(badFields.every(v => v.rule === 'invalid-perf-baseline'))

  const loosened = validatePerfBaselineContent(
    DEFAULT_PERF_BASELINES_PATH,
    JSON.stringify({
      maxRegressionPct: 5,
      metrics: { ' ': -2 },
    }),
  )
  assert.ok(loosened.some(v => v.rule === 'excessive-regression-threshold'))
  assert.ok(loosened.some(v => v.rule === 'invalid-perf-baseline'))

  const emptyMetrics = validatePerfBaselineContent(
    DEFAULT_PERF_BASELINES_PATH,
    JSON.stringify({ metrics: {} }),
  )
  assert.equal(emptyMetrics[0]?.rule, 'invalid-perf-baseline')
})

test('checkPerfBaselines checks placement, directory fallback, missing override, and CLI modes', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-perf-baselines-'))
  try {
    // Repo without baselines passes with 0 checked.
    const empty = checkPerfBaselines(root)
    assert.equal(empty.ok, true)
    assert.equal(empty.checkedBaselines, 0)
    assert.equal(runCheckPerfBaselinesCli([], root), 0)
    assert.equal(runCheckPerfBaselinesCli(['--json'], root), 0)

    // Canonical baseline passes.
    mkdirSync(path.join(root, 'data'), { recursive: true })
    writeFileSync(
      path.join(root, DEFAULT_PERF_BASELINES_PATH),
      JSON.stringify({
        schemaVersion: 1,
        maxRegressionPct: 3,
        unit: 'ms',
        metrics: { bench: 12.5 },
      }),
    )
    const valid = checkPerfBaselines(root)
    assert.equal(valid.ok, true)
    assert.equal(valid.checkedBaselines, 1)

    // Misplaced baseline and loosened threshold fail.
    mkdirSync(path.join(root, '.config'), { recursive: true })
    writeFileSync(
      path.join(root, '.config/perf-baselines.json'),
      JSON.stringify({ maxRegressionPct: 10, metrics: { bench: 10 } }),
    )
    const bad = checkPerfBaselines(root)
    assert.equal(bad.ok, false)
    assert.ok(bad.violations.some(v => v.rule === 'misplaced-perf-baseline'))
    assert.ok(
      bad.violations.some(v => v.rule === 'excessive-regression-threshold'),
    )
    assert.equal(runCheckPerfBaselinesCli([], root), 1)

    // Explicit file list with non-existent path reports misplaced without crashing.
    const ghost = checkPerfBaselines(root, {
      files: ['benchmarks/perf-baselines.json'],
    })
    assert.equal(ghost.ok, false)
    assert.equal(ghost.checkedBaselines, 0)
    assert.equal(ghost.violations[0]?.rule, 'misplaced-perf-baseline')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('check-perf-baselines CLI runs on live git repo and --describe', () => {
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-perf-baselines.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.match(desc.stdout, /3%/)

  const live = checkPerfBaselines()
  assert.equal(live.ok, true)
})
