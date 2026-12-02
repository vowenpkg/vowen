import assert from 'node:assert/strict'
import process from 'node:process'
import test from 'node:test'

const prevArgv = process.argv
const prevLane = process.env['VOWEN_COVER_LANE']
const prevMeasure = process.env['VOWEN_COVER_MEASURE']

delete process.env['VOWEN_COVER_LANE']
delete process.env['VOWEN_COVER_MEASURE']
process.argv = ['node', '/tmp/run.mts', '--measure', '--lane', 'fast']

const {
  COVERAGE_MEASUREMENT,
  COVERAGE_MEASUREMENT_ARTIFACTS,
  COVERAGE_SCOPE,
  coverageOutputSegments,
  resolveCoverageMeasurement,
  resolveCoverageScope,
} = await import('../../../../.vowen/scripts/cover/scope.mts')

process.argv = prevArgv
if (prevLane === undefined) {
  delete process.env['VOWEN_COVER_LANE']
} else {
  process.env['VOWEN_COVER_LANE'] = prevLane
}
if (prevMeasure === undefined) {
  delete process.env['VOWEN_COVER_MEASURE']
} else {
  process.env['VOWEN_COVER_MEASURE'] = prevMeasure
}

test('module top-level evaluation resolves scope and sets VOWEN_COVER_MEASURE for run.mts --measure', () => {
  assert.equal(COVERAGE_SCOPE, 'fast')
  assert.equal(COVERAGE_MEASUREMENT, true)
  assert.equal(COVERAGE_MEASUREMENT_ARTIFACTS, true)
})

test('resolveCoverageScope resolves lane from run.mts argv or inherited option and validates lane', () => {
  assert.equal(
    resolveCoverageScope(['node', '/repo/run.mts', '--lane', 'fast']),
    'fast',
  )
  assert.equal(
    resolveCoverageScope(['node', '/repo/run.mts', '--lane=mid']),
    'mid',
  )
  assert.equal(
    resolveCoverageScope(['node', '/repo/run.mts'], { inherited: 'slow' }),
    'slow',
  )
  assert.equal(
    resolveCoverageScope(['node', '/repo/other.mts', '--lane', 'fast'], {
      inherited: 'mid',
    }),
    'mid',
  )
  assert.equal(resolveCoverageScope(['node']), undefined)

  assert.throws(
    () =>
      resolveCoverageScope(['node', '/repo/other.mts'], {
        inherited: 'invalid',
      }),
    /Invalid coverage lane; expected fast, mid, or slow/u,
  )
})

test('resolveCoverageMeasurement detects measurement flags and requires a lane', () => {
  assert.equal(resolveCoverageMeasurement(['node']), false)
  assert.equal(
    resolveCoverageMeasurement(['node', '/repo/other.mts', '--measure']),
    false,
  )
  assert.equal(
    resolveCoverageMeasurement([
      'node',
      '/repo/run.mts',
      '--measure',
      '--lane',
      'fast',
    ]),
    true,
  )
  assert.equal(
    resolveCoverageMeasurement([
      'node',
      '/repo/run.mts',
      '--max-ms',
      'auto',
      '--lane=mid',
    ]),
    true,
  )
  assert.equal(
    resolveCoverageMeasurement(['node', '/repo/run.mts', '--lane', 'fast']),
    false,
  )

  assert.throws(
    () => resolveCoverageMeasurement(['node', '/repo/run.mts', '--measure']),
    /Coverage measurement requires --lane fast, mid, or slow\./u,
  )
  assert.throws(
    () =>
      resolveCoverageMeasurement(['node', '/repo/run.mts', '--max-ms=auto']),
    /Coverage measurement requires --lane fast, mid, or slow\./u,
  )
})

test('coverageOutputSegments builds output directory segments', () => {
  assert.deepEqual(coverageOutputSegments(undefined), ['coverage'])
  assert.deepEqual(coverageOutputSegments('fast'), ['coverage', 'lane-fast'])
  assert.deepEqual(coverageOutputSegments('slow', { measurement: true }), [
    'coverage',
    'measurement',
    'lane-slow',
  ])
  assert.deepEqual(coverageOutputSegments(undefined, { measurement: true }), [
    'coverage',
    'measurement',
  ])
})
