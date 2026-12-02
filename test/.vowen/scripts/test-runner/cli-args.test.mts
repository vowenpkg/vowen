import assert from 'node:assert/strict'
import test from 'node:test'

import {
  extractLane,
  parseTestRunnerArgs,
  VALID_LANES,
} from '../../../../.vowen/scripts/test-runner/cli-args.mts'

test('VALID_LANES contains fast, mid, and slow', () => {
  assert.deepEqual([...VALID_LANES].toSorted(), ['fast', 'mid', 'slow'])
})

test('extractLane handles --lane <value>, --lane=<value>, and missing flag', () => {
  assert.deepEqual(extractLane(['--all', 'foo.test.mts']), {
    lane: undefined,
    rest: ['--all', 'foo.test.mts'],
  })

  assert.deepEqual(extractLane(['--lane', 'fast', '--all']), {
    lane: 'fast',
    rest: ['--all'],
  })

  assert.deepEqual(extractLane(['--lane=mid', 'a.test.mts', '--lane=slow']), {
    lane: 'slow',
    rest: ['a.test.mts'],
  })
})

test('extractLane throws on missing or invalid lane values', () => {
  assert.throws(
    () => extractLane(['--lane']),
    /Saw: \(missing value\); wanted one of fast \| mid \| slow\./,
  )
  assert.throws(() => extractLane(['--lane=']), /Invalid --lane value\./)
  assert.throws(
    () => extractLane(['--lane', 'turbo']),
    /Saw: turbo; wanted one of fast \| mid \| slow\./,
  )
  assert.throws(
    () => extractLane(['--lane=unknown']),
    /Saw: unknown; wanted one of fast \| mid \| slow\./,
  )
})

test('parseTestRunnerArgs parses files, shards, unknown flags, and diagnostic options', () => {
  assert.deepEqual(
    parseTestRunnerArgs([
      '--all',
      '-u',
      'test/a.test.mts',
      '--shard',
      '1/4',
      '--maxWorkers',
      '2',
      '--execArgv=--cpu-prof',
      '--execArgv',
      '--cpu-prof-dir=/tmp/profiles',
      '--outputFile=report.json',
      '--reporter',
      'verbose',
      '--sequence.seed=-42',
      '--sequence.shuffle',
      '--sequence.shuffle',
      'false',
      '--sequence.shuffle=true',
      'test/b.test.mts',
    ]),
    {
      files: ['test/a.test.mts', 'test/b.test.mts'],
      passthroughArgs: [
        '--maxWorkers=2',
        '--execArgv=--cpu-prof',
        '--execArgv=--cpu-prof-dir=/tmp/profiles',
        '--outputFile=report.json',
        '--reporter=verbose',
        '--sequence.seed=-42',
        '--sequence.shuffle=true',
        '--sequence.shuffle=false',
        '--sequence.shuffle=true',
      ],
      shard: '1/4',
    },
  )

  assert.deepEqual(
    parseTestRunnerArgs([
      '--shard=2/3',
      '--sequence.shuffle',
      'test/c.test.mts',
    ]),
    {
      files: ['test/c.test.mts'],
      passthroughArgs: ['--sequence.shuffle=true'],
      shard: '2/3',
    },
  )
})

test('parseTestRunnerArgs throws on invalid diagnostic values', () => {
  const invalidCases: Array<[string[], RegExp]> = [
    [['--maxWorkers', '0'], /Invalid --maxWorkers value\./],
    [['--maxWorkers=abc'], /Invalid --maxWorkers value\./],
    [['--maxWorkers'], /Saw: \(missing value\);/],
    [['--maxWorkers=99999999999999999999'], /Invalid --maxWorkers value\./],
    [['--execArgv=--inspect'], /Invalid --execArgv value\./],
    [['--execArgv=--cpu-prof-dir=   '], /Invalid --execArgv value\./],
    [['--execArgv'], /Invalid --execArgv value\./],
    [['--sequence.seed=abc'], /Invalid --sequence\.seed value\./],
    [['--sequence.seed'], /Invalid --sequence\.seed value\./],
    [['--sequence.shuffle=yes'], /Invalid --sequence\.shuffle value\./],
    [['--outputFile', '-dash'], /Invalid --outputFile value\./],
    [['--outputFile=   '], /Invalid --outputFile value\./],
    [['--reporter'], /Invalid --reporter value\./],
  ]

  for (const [argv, pattern] of invalidCases) {
    assert.throws(() => parseTestRunnerArgs(argv), pattern)
  }
})

test('parseTestRunnerArgs throws on missing, malformed, out-of-range, or duplicate shard', () => {
  const invalidShards: Array<[string[], RegExp]> = [
    [['--shard'], /Saw: \(missing value\);/],
    [['--shard='], /Invalid test shard argument\./],
    [['--shard=0/4'], /Saw: 0\/4;/],
    [['--shard=5/4'], /Saw: 5\/4;/],
    [['--shard=abc'], /Saw: abc;/],
    [['--shard=1/2', '--shard=2/2'], /Saw: 2\/2;/],
  ]

  for (const [argv, pattern] of invalidShards) {
    assert.throws(() => parseTestRunnerArgs(argv), pattern)
  }
})
