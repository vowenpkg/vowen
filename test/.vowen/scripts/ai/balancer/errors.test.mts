import assert from 'node:assert/strict'
import test from 'node:test'

import {
  balancerError,
  everyProviderRateLimitedError,
  providerBrokeMidResponseError,
  providerCredentialMissingError,
  providerStalledError,
  providerUnreachableError,
  rungModelNotDeployedError,
  UNKNOWN_PROVIDER,
} from '../../../../../.vowen/scripts/ai/balancer/errors.mts'

test('UNKNOWN_PROVIDER and balancerError shape Anthropic error envelopes', () => {
  assert.equal(UNKNOWN_PROVIDER, 'unknown provider')
  assert.deepEqual(balancerError('invalid_request_error', 'bad payload'), {
    error: { message: 'bad payload', type: 'invalid_request_error' },
    type: 'error',
  })
})

test('providerUnreachableError distinguishes loopback vs remote hosts and optional detail', () => {
  const loopback = providerUnreachableError('odai', {
    host: '127.0.0.1',
    port: 11_434,
  })
  assert.equal(loopback.type, 'error')
  assert.equal(loopback.error.type, 'api_error')
  assert.match(
    loopback.error.message,
    /could not reach odai\. Where: 127\.0\.0\.1:11434\./,
  )
  assert.match(
    loopback.error.message,
    /Saw: the connection was refused or reset; wanted an HTTP response\./,
  )
  assert.match(
    loopback.error.message,
    /Fix: Start the odai server on 127\.0\.0\.1:11434/,
  )

  const localhostWithDetail = providerUnreachableError(
    'typesafe',
    { host: 'localhost', port: 7779 },
    { detail: 'ECONNRESET' },
  )
  assert.match(
    localhostWithDetail.error.message,
    /refused or reset \(ECONNRESET\); wanted an HTTP response\./,
  )
  assert.match(
    localhostWithDetail.error.message,
    /Start the typesafe server on localhost:7779/,
  )

  const remote = providerUnreachableError(
    'fireworks-ai',
    { host: 'api.fireworks.ai', port: 443 },
    { detail: undefined },
  )
  assert.match(
    remote.error.message,
    /Fix: Check network reachability to api\.fireworks\.ai, then retry\./,
  )
})

test('providerCredentialMissingError renders model and reconnect options', () => {
  const minimal = providerCredentialMissingError('fireworks-ai')
  assert.equal(minimal.error.type, 'authentication_error')
  assert.match(
    minimal.error.message,
    /Where: the balancer's server-side credential attach\./,
  )
  assert.match(
    minimal.error.message,
    /Fix: Supply the fireworks-ai credential, then restart the balancer\./,
  )

  const emptyReconnect = providerCredentialMissingError('anthropic', {
    model: 'claude-sonnet-4-5',
    reconnect: [],
  })
  assert.match(
    emptyReconnect.error.message,
    /credential attach for claude-sonnet-4-5\./,
  )
  assert.match(
    emptyReconnect.error.message,
    /Supply the anthropic credential, then restart the balancer\./,
  )

  const withReconnect = providerCredentialMissingError('github-copilot', {
    model: 'gpt-4.1',
    reconnect: ['gh auth login', 'pnpm run ai-balancer:auth'],
  })
  assert.match(
    withReconnect.error.message,
    /Fix: Reconnect github-copilot: gh auth login — or — pnpm run ai-balancer:auth/,
  )
})

test('rungModelNotDeployedError, providerStalledError, providerBrokeMidResponseError, and everyProviderRateLimitedError', () => {
  const notDeployed = rungModelNotDeployedError({
    provider: 'fireworks-ai',
    requestedModel: 'claude-sonnet-4-5',
    wireModel: 'accounts/fireworks/models/qwen3-coder-480b',
  })
  assert.equal(notDeployed.error.type, 'not_found_error')
  assert.match(
    notDeployed.error.message,
    /routed claude-sonnet-4-5 to fireworks-ai as accounts\/fireworks\/models\/qwen3-coder-480b/,
  )
  assert.match(
    notDeployed.error.message,
    /the model you selected is not the problem/,
  )

  const stalled = providerStalledError(
    'anthropic',
    { host: 'api.anthropic.com', port: 443 },
    15_400,
  )
  assert.equal(stalled.error.type, 'api_error')
  assert.match(stalled.error.message, /Where: api\.anthropic\.com:443\./)
  assert.match(
    stalled.error.message,
    /Saw: no response for 15s; wanted an answer\./,
  )

  const broke = providerBrokeMidResponseError('synthetic')
  assert.equal(broke.error.type, 'api_error')
  assert.match(
    broke.error.message,
    /lost the response from synthetic partway through/,
  )

  const rateLimited = everyProviderRateLimitedError(
    ['anthropic', 'fireworks-ai'],
    429,
  )
  assert.equal(rateLimited.error.type, 'rate_limit_error')
  assert.match(rateLimited.error.message, /Saw: 429 from the first choice/)
  assert.match(rateLimited.error.message, /Tried: anthropic → fireworks-ai\./)

  const noProviders = everyProviderRateLimitedError([], 529)
  assert.match(noProviders.error.message, /Saw: 529 from the first choice/)
  assert.match(noProviders.error.message, /Tried: none\./)
})
