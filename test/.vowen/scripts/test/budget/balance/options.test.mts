import assert from 'node:assert/strict'
import test from 'node:test'

import {
  parseBalanceArgs,
  parseDuration,
  parsePositiveInteger,
} from '../../../../../../.vowen/scripts/test/budget/balance/options.mts'

test('parseDuration parses supported units and decimals', () => {
  assert.equal(parseDuration('500us', '--budget'), 0.5)
  assert.equal(parseDuration('2000u', '--budget'), 2)
  assert.equal(parseDuration('15ms', '--budget'), 15)
  assert.equal(parseDuration('10.5s', '--budget'), 10_500)
  assert.equal(parseDuration('2m', '--budget'), 120_000)
  assert.equal(parseDuration('1h', '--budget'), 3_600_000)
})

test('parseDuration rejects missing, invalid, zero, and overflowing values', () => {
  assert.throws(
    () => parseDuration(undefined, '--budget'),
    /--budget needs a positive duration with a unit/,
  )
  assert.throws(
    () => parseDuration('10', '--elapsed'),
    /--elapsed needs a positive duration with a unit/,
  )
  assert.throws(
    () => parseDuration('-5s', '--budget'),
    /--budget needs a positive duration with a unit/,
  )
  assert.throws(
    () => parseDuration('0ms', '--budget'),
    /--budget must be greater than zero and finite/,
  )
  assert.throws(
    () => parseDuration(`${'9'.repeat(400)}h`, '--elapsed'),
    /--elapsed must be greater than zero and finite/,
  )
})

test('parsePositiveInteger accepts positive safe integers and rejects invalid strings', () => {
  assert.equal(parsePositiveInteger('1', '--shards'), 1)
  assert.equal(parsePositiveInteger('10', '--top'), 10)

  for (const bad of ['0', '-2', '1.5', 'abc', '9007199254740992']) {
    assert.throws(
      () => parsePositiveInteger(bad, '--shards'),
      /--shards needs a positive whole number/,
    )
  }
})

test('parseBalanceArgs parses required and optional CLI arguments', () => {
  assert.deepEqual(
    parseBalanceArgs([
      '-r',
      'report.json',
      '--budget',
      '10s',
      '--elapsed',
      '69.08s',
    ]),
    {
      report: 'report.json',
      budgetMs: 10_000,
      elapsedMs: 69_080,
      shards: undefined,
      top: 10,
      json: false,
    },
  )

  assert.deepEqual(
    parseBalanceArgs([
      '--report',
      '/tmp/vitest.json',
      '--budget',
      '500ms',
      '--elapsed',
      '2m',
      '--shards',
      '3',
      '--top',
      '4',
      '--json',
    ]),
    {
      report: '/tmp/vitest.json',
      budgetMs: 500,
      elapsedMs: 120_000,
      shards: 3,
      top: 4,
      json: true,
    },
  )
})

test('parseBalanceArgs rejects missing or blank report path', () => {
  assert.throws(
    () => parseBalanceArgs(['--budget', '10s', '--elapsed', '5s']),
    /Provide --report <vitest\.json> \(or -r\)/,
  )
  assert.throws(
    () =>
      parseBalanceArgs([
        '--report',
        '   ',
        '--budget',
        '10s',
        '--elapsed',
        '5s',
      ]),
    /Provide --report <vitest\.json> \(or -r\)/,
  )
})
