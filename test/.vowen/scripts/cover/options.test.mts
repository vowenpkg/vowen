import assert from 'node:assert/strict'
import process from 'node:process'
import test from 'node:test'

import {
  COVERAGE_HELP,
  COVERAGE_MODE_FLAGS,
  coverageBaselineLane,
  coveragePassthroughArgs,
  extractCoverageMaximum,
  parseCoverageMaximum,
  parseCoverageOptions,
} from '../../../../.vowen/scripts/cover/options.mts'
import { MAX_CAPACITY_TIMEOUT_MS } from '../../../../.vowen/scripts/test/runtime/budget.mts'

function withEnvOverrides(
  t: test.TestContext,
  overrides: Record<string, string | undefined>,
): void {
  const previous = new Map<string, string | undefined>()
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key])
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  })
}

function withExecArgv(t: test.TestContext, execArgv: string[]): void {
  const original = process.execArgv
  Object.defineProperty(process, 'execArgv', {
    configurable: true,
    value: execArgv,
    writable: true,
  })
  t.after(() => {
    Object.defineProperty(process, 'execArgv', {
      configurable: true,
      value: original,
      writable: true,
    })
  })
}

test('COVERAGE_MODE_FLAGS and COVERAGE_HELP expose expected flags', () => {
  assert.deepEqual(COVERAGE_MODE_FLAGS, [
    '--code-only',
    '--type-only',
    '--summary',
    '--measure',
  ])
  assert.match(COVERAGE_HELP, /--code-only/)
  assert.match(COVERAGE_HELP, /--max-ms auto --lane <lane>/)
  assert.match(COVERAGE_HELP, /--expires/)
})

test('parseCoverageMaximum handles undefined, auto, valid integers, and invalid inputs', () => {
  assert.equal(parseCoverageMaximum(undefined), undefined)
  assert.equal(parseCoverageMaximum('auto'), 'auto')
  assert.equal(parseCoverageMaximum('AUTO'), 'auto')
  assert.equal(parseCoverageMaximum('1'), 1)
  assert.equal(
    parseCoverageMaximum(String(MAX_CAPACITY_TIMEOUT_MS)),
    MAX_CAPACITY_TIMEOUT_MS,
  )

  for (const invalid of [
    123,
    null,
    '',
    '0',
    '-5',
    '1.5',
    '10ms',
    '9007199254740992',
    String(MAX_CAPACITY_TIMEOUT_MS + 1),
  ]) {
    assert.throws(
      () => parseCoverageMaximum(invalid),
      /Coverage maximum is invalid/,
    )
  }
})

test('extractCoverageMaximum separates max-ms and expires while rejecting duplicates', () => {
  const inline = extractCoverageMaximum([
    '--summary',
    '--max-ms=1500',
    '--expires=never',
    '--lane',
    'fast',
    'test/a.test.mts',
  ])
  assert.equal(inline.maximum, 1500)
  assert.equal(inline.expires, 'never')
  assert.equal(inline.expiresSpecified, true)
  assert.deepEqual(inline.rest, [
    '--summary',
    '--lane',
    'fast',
    'test/a.test.mts',
  ])

  const spaced = extractCoverageMaximum([
    '--max-ms',
    'auto',
    '--expires',
    'auto',
    '--code-only',
  ])
  assert.equal(spaced.maximum, 'auto')
  assert.equal(spaced.expires, 'default')
  assert.equal(spaced.expiresSpecified, true)
  assert.deepEqual(spaced.rest, ['--code-only'])

  const absent = extractCoverageMaximum(['--summary'])
  assert.equal(absent.maximum, undefined)
  assert.equal(absent.expires, 'default')
  assert.equal(absent.expiresSpecified, false)
  assert.deepEqual(absent.rest, ['--summary'])

  assert.throws(
    () => extractCoverageMaximum(['--max-ms', '100', '--max-ms=200']),
    /Coverage option is repeated\. Where: --max-ms/,
  )
  assert.throws(
    () => extractCoverageMaximum(['--expires=default', '--expires', 'never']),
    /Coverage option is repeated\. Where: --expires/,
  )
})

test('coveragePassthroughArgs strips mode, lane, and budget flags', () => {
  assert.deepEqual(
    coveragePassthroughArgs([
      '--code-only',
      '--type-only',
      '--summary',
      '--measure',
      '--lane',
      'mid',
      '--max-ms=2000',
      '--expires=never',
      'test/unit.test.mts',
      '--bail',
    ]),
    ['test/unit.test.mts', '--bail'],
  )
})

test('coverageBaselineLane returns lane only when autoBudget is enabled', () => {
  assert.equal(coverageBaselineLane({ autoBudget: true }, 'fast'), 'fast')
  assert.equal(coverageBaselineLane({ autoBudget: true }, undefined), undefined)
  assert.equal(coverageBaselineLane({ autoBudget: false }, 'slow'), undefined)
})

test('parseCoverageOptions parses valid combinations and validates constraints', t => {
  withEnvOverrides(t, { NODE_OPTIONS: undefined })
  withExecArgv(t, [])

  const defaults = parseCoverageOptions([])
  assert.equal(defaults.measure, false)
  assert.equal(defaults.autoBudget, false)
  assert.equal(defaults.expires, 'default')
  assert.equal(defaults.maxMs, undefined)
  assert.equal(defaults['code-only'], false)
  assert.equal(defaults['type-only'], false)
  assert.equal(defaults.summary, false)

  const measured = parseCoverageOptions(['--measure', '--lane', 'fast'])
  assert.equal(measured.measure, true)
  assert.equal(measured.autoBudget, false)
  assert.equal(measured.maxMs, undefined)

  const auto = parseCoverageOptions([
    '--max-ms',
    'auto',
    '--lane=mid',
    '--expires',
    'never',
    '--code-only',
    '--summary',
  ])
  assert.equal(auto.measure, true)
  assert.equal(auto.autoBudget, true)
  assert.equal(auto.expires, 'never')
  assert.equal(auto.maxMs, undefined)
  assert.equal(auto['code-only'], true)
  assert.equal(auto.summary, true)

  const numeric = parseCoverageOptions(['--max-ms=2500', '--lane', 'slow'])
  assert.equal(numeric.measure, false)
  assert.equal(numeric.autoBudget, false)
  assert.equal(numeric.maxMs, 2500)

  assert.throws(
    () => parseCoverageOptions(['--expires', 'never']),
    /Coverage expiry requires a saved allowance/,
  )
  assert.throws(
    () => parseCoverageOptions(['--max-ms', '1000']),
    /Coverage maximum requires a lane/,
  )
  assert.throws(
    () =>
      parseCoverageOptions([
        '--max-ms',
        'auto',
        '--lane',
        'fast',
        '--type-only',
      ]),
    /Coverage baseline requires an unfiltered measurement/,
  )
  assert.throws(
    () =>
      parseCoverageOptions([
        '--max-ms',
        'auto',
        '--lane',
        'fast',
        'test/specific.test.mts',
      ]),
    /Coverage baseline requires an unfiltered measurement/,
  )
  assert.throws(
    () =>
      parseCoverageOptions(['--max-ms', '1000', '--lane', 'fast', '--measure']),
    /Coverage maximum conflicts with the selected mode/,
  )
  assert.throws(
    () =>
      parseCoverageOptions([
        '--max-ms',
        '1000',
        '--lane',
        'fast',
        '--type-only',
      ]),
    /Coverage maximum conflicts with the selected mode/,
  )
})

test('parseCoverageOptions rejects autoBudget when runtime profiling is active', t => {
  withExecArgv(t, [])
  withEnvOverrides(t, { NODE_OPTIONS: '--cpu-prof' })
  assert.throws(
    () => parseCoverageOptions(['--max-ms', 'auto', '--lane', 'fast']),
    /Coverage baseline requires an unfiltered measurement/,
  )

  withEnvOverrides(t, { NODE_OPTIONS: undefined })
  withExecArgv(t, ['--inspect'])
  assert.throws(
    () => parseCoverageOptions(['--max-ms', 'auto', '--lane', 'mid']),
    /Coverage baseline requires an unfiltered measurement/,
  )
})
