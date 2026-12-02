import assert from 'node:assert/strict'
import test from 'node:test'

import {
  SlackApiError,
  slackApiErrorMessage,
  slackErrorCode,
  slackFailureMessage,
} from '../../../../../.vowen/scripts/mcp/slack/errors.mts'

test('SlackApiError sets name, code, and message', () => {
  const err = new SlackApiError('missing_scope', 'slack failed')
  assert.ok(err instanceof Error)
  assert.equal(err.name, 'SlackApiError')
  assert.equal(err.code, 'missing_scope')
  assert.equal(err.message, 'slack failed')
})

test('slackErrorCode accepts valid snake_case codes and falls back to unknown_error', () => {
  assert.equal(slackErrorCode('invalid_auth'), 'invalid_auth')
  assert.equal(slackErrorCode('a'), 'a')
  assert.equal(slackErrorCode('a'.repeat(64)), 'a'.repeat(64))

  assert.equal(slackErrorCode('a'.repeat(65)), 'unknown_error')
  assert.equal(slackErrorCode(''), 'unknown_error')
  assert.equal(slackErrorCode('INVALID_AUTH'), 'unknown_error')
  assert.equal(slackErrorCode('err-1'), 'unknown_error')
  assert.equal(slackErrorCode(undefined), 'unknown_error')
  assert.equal(slackErrorCode(null), 'unknown_error')
  assert.equal(slackErrorCode(123), 'unknown_error')
})

test('slackApiErrorMessage formats scopes and known fixes safely', () => {
  assert.equal(
    slackApiErrorMessage('unknown_error', 'search.messages'),
    'slack search.messages failed: unknown_error',
  )

  assert.equal(
    slackApiErrorMessage('__proto__', 'users.info'),
    'slack users.info failed: __proto__',
  )

  assert.equal(
    slackApiErrorMessage('missing_scope', 'conversations.history', {
      needed: 'channels:history, groups:history',
    }),
    'slack conversations.history failed: missing_scope (needs channels:history, groups:history)\n  Fix: Ask the app administrator to grant the reported User Token Scope. Hosted authentication does not change the local token scope.',
  )

  assert.equal(
    slackApiErrorMessage('missing_scope', 'conversations.history', {
      needed: 'bad!scope',
    }),
    'slack conversations.history failed: missing_scope\n  Fix: Ask the app administrator to grant the reported User Token Scope. Hosted authentication does not change the local token scope.',
  )

  assert.equal(
    slackApiErrorMessage('missing_scope', 'conversations.history', {
      needed: 'a'.repeat(257),
    }),
    'slack conversations.history failed: missing_scope\n  Fix: Ask the app administrator to grant the reported User Token Scope. Hosted authentication does not change the local token scope.',
  )

  for (const code of [
    'account_inactive',
    'channel_not_found',
    'invalid_auth',
    'not_authed',
    'not_in_channel',
    'ratelimited',
    'token_expired',
    'token_revoked',
  ]) {
    const msg = slackApiErrorMessage(code, 'chat.postMessage')
    assert.match(
      msg,
      new RegExp(`^slack chat\\.postMessage failed: ${code}\n  Fix: `),
    )
  }
})

test('slackFailureMessage maps SlackApiError, timeout/abort codes, and generic errors', () => {
  const apiErr = new SlackApiError(
    'ratelimited',
    'slack chat.postMessage failed: ratelimited',
  )
  assert.equal(slackFailureMessage(apiErr), apiErr.message)

  assert.match(
    slackFailureMessage({ code: 'ABORT_ERR' }),
    /Saw: request timed out or was cancelled\./,
  )
  assert.match(
    slackFailureMessage({ code: 'ETIMEDOUT' }),
    /Saw: request timed out or was cancelled\./,
  )
  assert.match(
    slackFailureMessage({ code: 'ECONNRESET' }),
    /Saw: transport unavailable or invalid response\./,
  )
  assert.match(
    slackFailureMessage(new Error('network down')),
    /Saw: transport unavailable or invalid response\./,
  )
  assert.match(
    slackFailureMessage(null),
    /Saw: transport unavailable or invalid response\./,
  )
  assert.match(
    slackFailureMessage('boom'),
    /Saw: transport unavailable or invalid response\./,
  )
})
