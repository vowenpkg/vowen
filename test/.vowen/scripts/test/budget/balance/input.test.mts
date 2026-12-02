import assert from 'node:assert/strict'
import test from 'node:test'

import {
  readCompletedFiles,
  readMeasuredFile,
} from '../../../../../../.vowen/scripts/test/budget/balance/input.mts'

function makeFile(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    name: 'test/a.test.ts',
    status: 'passed',
    startTime: 100,
    endTime: 250,
    assertionResults: [{ status: 'passed' }, { status: 'passed' }],
    ...overrides,
  }
}

test('readMeasuredFile parses valid file entries including zero-duration and zero-test files', () => {
  assert.deepEqual(readMeasuredFile(makeFile()), {
    name: 'test/a.test.ts',
    durationMs: 150,
    tests: 2,
  })

  assert.deepEqual(
    readMeasuredFile(
      makeFile({
        name: 'test/empty.test.ts',
        startTime: 500,
        endTime: 500,
        assertionResults: [],
      }),
    ),
    {
      name: 'test/empty.test.ts',
      durationMs: 0,
      tests: 0,
    },
  )
})

test('readMeasuredFile rejects malformed file entries', () => {
  assert.throws(() => readMeasuredFile(null))
  assert.throws(() => readMeasuredFile('not-an-object'))
  assert.throws(() => readMeasuredFile(makeFile({ name: '' })))
  assert.throws(() => readMeasuredFile(makeFile({ name: 123 })))
  assert.throws(() => readMeasuredFile(makeFile({ status: 'failed' })))
  assert.throws(() => readMeasuredFile(makeFile({ startTime: Number.NaN })))
  assert.throws(() =>
    readMeasuredFile(makeFile({ endTime: Number.POSITIVE_INFINITY })),
  )
  assert.throws(() =>
    readMeasuredFile(makeFile({ startTime: 200, endTime: 100 })),
  )
  assert.throws(() => readMeasuredFile(makeFile({ assertionResults: null })))
  assert.throws(() =>
    readMeasuredFile(
      makeFile({
        assertionResults: [{ status: 'passed' }, { status: 'failed' }],
      }),
    ),
  )
})

test('readCompletedFiles returns measured files for a complete passing report', () => {
  const report = {
    success: true,
    numTotalTests: 3,
    numPassedTests: 3,
    testResults: [
      makeFile({
        name: 'test/a.test.ts',
        startTime: 10,
        endTime: 50,
        assertionResults: [{ status: 'passed' }],
      }),
      makeFile({
        name: 'test/b.test.ts',
        startTime: 20,
        endTime: 120,
        assertionResults: [{ status: 'passed' }, { status: 'passed' }],
      }),
    ],
  }

  assert.deepEqual(readCompletedFiles(report), [
    { name: 'test/a.test.ts', durationMs: 40, tests: 1 },
    { name: 'test/b.test.ts', durationMs: 100, tests: 2 },
  ])
})

test('readCompletedFiles rejects incomplete, duplicate, or inconsistent reports', () => {
  assert.throws(() => readCompletedFiles(null))
  assert.throws(() => readCompletedFiles('bad'))
  assert.throws(
    () =>
      readCompletedFiles({
        success: false,
        numTotalTests: 1,
        numPassedTests: 1,
        testResults: [makeFile()],
      }),
    /Resolve failing or incomplete runs before planning shards/,
  )
  assert.throws(() =>
    readCompletedFiles({
      success: true,
      numTotalTests: 0,
      numPassedTests: 0,
      testResults: [],
    }),
  )
  assert.throws(
    () =>
      readCompletedFiles({
        success: true,
        numTotalTests: 4,
        numPassedTests: 4,
        testResults: [makeFile(), makeFile()],
      }),
    /Duplicate file identities require separate reports per test project/,
  )
  assert.throws(
    () =>
      readCompletedFiles({
        success: true,
        numTotalTests: 5,
        numPassedTests: 2,
        testResults: [makeFile()],
      }),
    /The report must account for every test/,
  )
  assert.throws(
    () =>
      readCompletedFiles({
        success: true,
        numTotalTests: 2,
        numPassedTests: 1,
        testResults: [makeFile()],
      }),
    /Skipped or missing tests cannot establish the support inventory/,
  )
})
