import assert from 'node:assert/strict'
import process from 'node:process'
import test from 'node:test'

import {
  readActionsResultsUrl,
  readActionsRuntimeToken,
  requireActionsEnv,
} from '../../../../.vowen/scripts/github/actions-runtime.mts'

function restoreEnvVar(
  t: test.TestContext,
  key: string,
  value: string | undefined,
): void {
  const previous = process.env[key]
  if (value === undefined) {
    delete process.env[key]
  } else {
    process.env[key] = value
  }
  t.after(() => {
    if (previous === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = previous
    }
  })
}

test('requireActionsEnv returns present values and throws descriptive errors when missing or empty', () => {
  assert.equal(
    requireActionsEnv(
      { TEST_ACTIONS_VAR: 'https://example.invalid' },
      'TEST_ACTIONS_VAR',
      'test setting',
      'a test URL',
      'pass TEST_ACTIONS_VAR',
    ),
    'https://example.invalid',
  )

  for (const env of [
    {},
    { TEST_ACTIONS_VAR: '' },
    { TEST_ACTIONS_VAR: undefined },
  ]) {
    assert.throws(
      () =>
        requireActionsEnv(
          env,
          'TEST_ACTIONS_VAR',
          'test setting',
          'a test URL',
          'pass TEST_ACTIONS_VAR',
        ),
      error => {
        assert.ok(error instanceof Error)
        assert.match(error.message, /The test setting is missing\./)
        assert.match(
          error.message,
          /Where: the TEST_ACTIONS_VAR environment variable\./,
        )
        assert.match(error.message, /Saw: unset or empty; wanted a test URL\./)
        assert.match(error.message, /Fix: pass TEST_ACTIONS_VAR\./)
        return true
      },
    )
  }
})

test('readActionsResultsUrl reads explicit env and defaults to process.env', t => {
  assert.equal(
    readActionsResultsUrl({
      ACTIONS_RESULTS_URL: 'https://results.example.test',
    }),
    'https://results.example.test',
  )

  assert.throws(
    () => readActionsResultsUrl({}),
    /The results-service URL is missing\. Where: the ACTIONS_RESULTS_URL environment variable\./,
  )

  restoreEnvVar(
    t,
    'ACTIONS_RESULTS_URL',
    'https://process-results.example.test',
  )
  assert.equal(readActionsResultsUrl(), 'https://process-results.example.test')

  delete process.env['ACTIONS_RESULTS_URL']
  assert.throws(() => readActionsResultsUrl(), /ACTIONS_RESULTS_URL/)
})

test('readActionsRuntimeToken reads explicit env and defaults to process.env', t => {
  assert.equal(
    readActionsRuntimeToken({ ACTIONS_RUNTIME_TOKEN: 'rt-token-123' }),
    'rt-token-123',
  )

  assert.throws(
    () => readActionsRuntimeToken({ ACTIONS_RUNTIME_TOKEN: '' }),
    /The runtime auth token is missing\. Where: the ACTIONS_RUNTIME_TOKEN environment variable\./,
  )

  restoreEnvVar(t, 'ACTIONS_RUNTIME_TOKEN', 'process-rt-token')
  assert.equal(readActionsRuntimeToken(), 'process-rt-token')

  delete process.env['ACTIONS_RUNTIME_TOKEN']
  assert.throws(() => readActionsRuntimeToken(), /ACTIONS_RUNTIME_TOKEN/)
})
