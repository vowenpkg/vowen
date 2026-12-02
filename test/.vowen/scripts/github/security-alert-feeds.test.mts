import assert from 'node:assert/strict'
import test from 'node:test'

import {
  ALERT_FEEDS,
  SECRET_SCANNING_GENERIC_QUERY,
  SECRET_SCANNING_GENERIC_TYPES,
  classifyFeedResponse,
  classifySecretScanningResponses,
  formatFeedReport,
  hasActionableFindings,
  isDisabledMessage,
} from '../../../../.vowen/scripts/github/security-alert-feeds.mts'

test('feed constants expose expected REST paths and generic secret types query', () => {
  assert.deepEqual(ALERT_FEEDS, [
    'dependabot/alerts',
    'secret-scanning/alerts',
    'code-scanning/alerts',
  ])
  assert.ok(SECRET_SCANNING_GENERIC_TYPES.includes('password'))
  assert.equal(
    SECRET_SCANNING_GENERIC_QUERY,
    `secret_type=${encodeURIComponent(SECRET_SCANNING_GENERIC_TYPES.join(','))}`,
  )
})

test('isDisabledMessage detects known GitHub feature-disabled phrases case-insensitively', () => {
  assert.equal(
    isDisabledMessage('Secret scanning is disabled on this repository.'),
    true,
  )
  assert.equal(
    isDisabledMessage(
      'Code Security MUST BE ENABLED FOR THIS REPOSITORY to use code scanning.',
    ),
    true,
  )
  assert.equal(isDisabledMessage('No analysis found for commits'), true)
  assert.equal(
    isDisabledMessage('Dependabot alerts are not enabled for this repository.'),
    true,
  )
  assert.equal(
    isDisabledMessage('Resource not accessible by integration'),
    false,
  )
  assert.equal(isDisabledMessage(''), false)
})

test('classifyFeedResponse handles ok, disabled, non-JSON, and error payloads', () => {
  assert.deepEqual(classifyFeedResponse('dependabot/alerts', 'not-json{'), {
    detail: 'response was not JSON',
    feed: 'dependabot/alerts',
    openCount: 0,
    state: 'error',
  })

  assert.deepEqual(
    classifyFeedResponse(
      'dependabot/alerts',
      JSON.stringify([
        { state: 'open' },
        { state: 'dismissed' },
        { state: 'fixed' },
        null,
        { state: 'open' },
      ]),
    ),
    {
      feed: 'dependabot/alerts',
      openCount: 2,
      state: 'ok',
    },
  )

  assert.deepEqual(
    classifyFeedResponse(
      'code-scanning/alerts',
      JSON.stringify({
        message:
          'Code Security must be enabled for this repository to use code scanning.',
      }),
    ),
    {
      detail:
        'Code Security must be enabled for this repository to use code scanning.',
      feed: 'code-scanning/alerts',
      openCount: 0,
      state: 'disabled',
    },
  )

  assert.deepEqual(
    classifyFeedResponse(
      'dependabot/alerts',
      JSON.stringify({ message: 'Bad credentials' }),
    ),
    {
      detail: 'Bad credentials',
      feed: 'dependabot/alerts',
      openCount: 0,
      state: 'error',
    },
  )

  assert.deepEqual(classifyFeedResponse('dependabot/alerts', 'null'), {
    detail: 'unrecognised response',
    feed: 'dependabot/alerts',
    openCount: 0,
    state: 'error',
  })

  assert.deepEqual(
    classifyFeedResponse('dependabot/alerts', JSON.stringify({})),
    {
      detail: 'unrecognised response',
      feed: 'dependabot/alerts',
      openCount: 0,
      state: 'error',
    },
  )
})

test('classifySecretScanningResponses merges default and generic queries and handles disabled, invalid, inconsistent, and conflicting responses', () => {
  // Both disabled.
  const disabledBody = JSON.stringify({
    message: 'Secret scanning is disabled on this repository.',
  })
  assert.deepEqual(
    classifySecretScanningResponses(disabledBody, disabledBody),
    {
      detail: 'secret scanning is disabled',
      feed: 'secret-scanning/alerts',
      openCount: 0,
      state: 'disabled',
    },
  )

  // One disabled, one ok -> inconsistent.
  assert.deepEqual(classifySecretScanningResponses(disabledBody, '[]'), {
    detail: 'secret scanning queries returned inconsistent states',
    feed: 'secret-scanning/alerts',
    openCount: 0,
    state: 'error',
  })
  assert.deepEqual(classifySecretScanningResponses('[]', disabledBody), {
    detail: 'secret scanning queries returned inconsistent states',
    feed: 'secret-scanning/alerts',
    openCount: 0,
    state: 'error',
  })

  // Malformed JSON, non-object entries, invalid number/state, non-array error.
  for (const badRaw of [
    'not-json',
    'null',
    JSON.stringify({ message: 'Bad credentials' }),
    JSON.stringify([null]),
    JSON.stringify(['bad']),
    JSON.stringify([{ number: 0, state: 'open' }]),
    JSON.stringify([{ number: 1.5, state: 'open' }]),
    JSON.stringify([{ number: '1', state: 'open' }]),
    JSON.stringify([{ number: 1, state: 'dismissed' }]),
  ]) {
    assert.deepEqual(classifySecretScanningResponses(badRaw, '[]'), {
      detail: 'secret scanning alert response was invalid',
      feed: 'secret-scanning/alerts',
      openCount: 0,
      state: 'error',
    })
  }

  // Conflicting alert state for the same alert number across queries.
  assert.deepEqual(
    classifySecretScanningResponses(
      JSON.stringify([{ number: 7, secret: 'x', state: 'open' }]),
      JSON.stringify([{ number: 7, secret: 'x', state: 'resolved' }]),
    ),
    {
      detail: 'secret scanning alert states conflicted across queries',
      feed: 'secret-scanning/alerts',
      openCount: 0,
      state: 'error',
    },
  )

  // Deduplicates overlapping alert numbers with matching state and counts open alerts.
  assert.deepEqual(
    classifySecretScanningResponses(
      JSON.stringify([
        { number: 1, state: 'open' },
        { number: 2, state: 'resolved' },
      ]),
      JSON.stringify([
        { number: 1, state: 'open' },
        { number: 3, state: 'open' },
        { number: 4, state: 'resolved' },
      ]),
    ),
    {
      feed: 'secret-scanning/alerts',
      openCount: 2,
      state: 'ok',
    },
  )
})

test('formatFeedReport and hasActionableFindings summarize feed states accurately', () => {
  const cleanResults = [
    { feed: 'dependabot/alerts', openCount: 0, state: 'ok' as const },
    {
      detail: 'Secret scanning is disabled on this repository.',
      feed: 'secret-scanning/alerts',
      openCount: 0,
      state: 'disabled' as const,
    },
  ]
  assert.deepEqual(formatFeedReport(cleanResults), [
    'dependabot/alerts: 0 open',
    'secret-scanning/alerts: DISABLED — reports nothing until switched on',
  ])
  assert.equal(hasActionableFindings(cleanResults), false)

  const errorResults = [
    {
      detail: 'Bad credentials',
      feed: 'dependabot/alerts',
      openCount: 0,
      state: 'error' as const,
    },
    { feed: 'code-scanning/alerts', openCount: 0, state: 'error' as const },
  ]
  assert.deepEqual(formatFeedReport(errorResults), [
    'dependabot/alerts: ERROR — Bad credentials',
    'code-scanning/alerts: ERROR — unknown',
  ])
  assert.equal(hasActionableFindings(errorResults), true)

  assert.equal(
    hasActionableFindings([
      { feed: 'dependabot/alerts', openCount: 1, state: 'ok' },
    ]),
    true,
  )
})
