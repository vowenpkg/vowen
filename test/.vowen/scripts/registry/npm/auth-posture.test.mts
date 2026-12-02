import assert from 'node:assert/strict'
import test from 'node:test'

import {
  isPlaceholderReservation,
  isRunnerContext,
  LONG_LIVED_NPM_TOKEN_ENV_VARS,
  logPublishAuthPosture,
  longLivedNpmTokensIn,
  oidcExchangeFailureIn,
  PLACEHOLDER_RESERVATION_VERSION,
  publishAuthPostflight,
  publishAuthPreflight,
  RUNNER_CONTEXT_ENV_VARS,
} from '../../../../../.vowen/scripts/registry/npm/auth-posture.mts'
import { logger } from '../../../../../.vowen/scripts/registry/shared.mts'

test('policy constants expose expected reservation version and env var lists', () => {
  assert.equal(PLACEHOLDER_RESERVATION_VERSION, '0.0.0')
  assert.deepEqual(LONG_LIVED_NPM_TOKEN_ENV_VARS, [
    'NODE_AUTH_TOKEN',
    'NPM_AUTH_TOKEN',
    'NPM_TOKEN',
  ])
  assert.deepEqual(RUNNER_CONTEXT_ENV_VARS, ['CI', 'GITHUB_ACTIONS'])
})

test('isRunnerContext detects CI and GITHUB_ACTIONS only when non-empty', () => {
  assert.equal(isRunnerContext({}), false)
  assert.equal(isRunnerContext({ CI: '', GITHUB_ACTIONS: '' }), false)
  assert.equal(isRunnerContext({ CI: 'true' }), true)
  assert.equal(isRunnerContext({ GITHUB_ACTIONS: 'true' }), true)
})

test('longLivedNpmTokensIn returns populated token names in declaration order without values', () => {
  assert.deepEqual(longLivedNpmTokensIn({}), [])
  assert.deepEqual(
    longLivedNpmTokensIn({
      NODE_AUTH_TOKEN: '',
      NPM_AUTH_TOKEN: '',
      NPM_TOKEN: '',
    }),
    [],
  )
  assert.deepEqual(
    longLivedNpmTokensIn({
      NPM_TOKEN: 'secret-3',
      NODE_AUTH_TOKEN: 'secret-1',
      NPM_AUTH_TOKEN: 'secret-2',
    }),
    ['NODE_AUTH_TOKEN', 'NPM_AUTH_TOKEN', 'NPM_TOKEN'],
  )
})

test('isPlaceholderReservation requires direct mode, 0.0.0 version, and non-CI env', () => {
  assert.equal(
    isPlaceholderReservation({ env: {}, mode: 'direct', version: '0.0.0' }),
    true,
  )
  assert.equal(
    isPlaceholderReservation({
      env: { CI: 'true' },
      mode: 'direct',
      version: '0.0.0',
    }),
    false,
  )
  assert.equal(
    isPlaceholderReservation({ env: {}, mode: 'staged', version: '0.0.0' }),
    false,
  )
  assert.equal(
    isPlaceholderReservation({ env: {}, mode: 'direct', version: '1.0.0' }),
    false,
  )
  assert.equal(
    isPlaceholderReservation({ env: {}, mode: 'direct', version: undefined }),
    false,
  )
})

test('oidcExchangeFailureIn extracts trimmed OIDC failure lines across line endings', () => {
  assert.equal(oidcExchangeFailureIn(''), undefined)
  assert.equal(
    oidcExchangeFailureIn('Published package@1.0.0\nDone in 2s'),
    undefined,
  )
  assert.equal(
    oidcExchangeFailureIn(
      'line 1\n   ERR_PNPM_AUTH_TOKEN_EXCHANGE 404 Not Found   \nline 3',
    ),
    'ERR_PNPM_AUTH_TOKEN_EXCHANGE 404 Not Found',
  )
  assert.equal(
    oidcExchangeFailureIn(
      'first\r\n  Skipped OIDC: fallback to token  \r\nlast',
    ),
    'Skipped OIDC: fallback to token',
  )
})

test('publishAuthPreflight refuses non-reservation direct publishes', () => {
  const realVersion = publishAuthPreflight({
    env: {},
    mode: 'direct',
    version: '1.2.3',
  })
  assert.equal(realVersion.ok, false)
  assert.equal(realVersion.verdict, 'direct-publish-is-not-a-reservation')
  assert.match(realVersion.lines[1] ?? '', /direct publish at version 1\.2\.3/u)

  const unreadable = publishAuthPreflight({
    env: {},
    mode: 'direct',
    version: undefined,
  })
  assert.equal(unreadable.ok, false)
  assert.equal(unreadable.verdict, 'direct-publish-is-not-a-reservation')
  assert.match(
    unreadable.lines[1] ?? '',
    /direct publish at version <unreadable>/u,
  )
})

test('publishAuthPreflight refuses 0.0.0 reservations inside CI', () => {
  const result = publishAuthPreflight({
    env: { CI: 'true', GITHUB_ACTIONS: 'true' },
    mode: 'direct',
    version: '0.0.0',
  })
  assert.equal(result.ok, false)
  assert.equal(result.verdict, 'placeholder-in-ci')
  assert.match(result.lines[1] ?? '', /CI and GITHUB_ACTIONS/u)
})

test('publishAuthPreflight allows local 0.0.0 reservations with or without long-lived tokens', () => {
  const withToken = publishAuthPreflight({
    env: { NPM_TOKEN: 'secret-token-value' },
    mode: 'direct',
    version: '0.0.0',
  })
  assert.equal(withToken.ok, true)
  assert.equal(withToken.verdict, 'placeholder-reservation')
  assert.match(withToken.lines[0] ?? '', /long-lived NPM_TOKEN credential/u)
  assert.doesNotMatch(withToken.lines.join('\n'), /secret-token-value/u)

  const withSession = publishAuthPreflight({
    env: {},
    mode: 'direct',
    version: '0.0.0',
  })
  assert.equal(withSession.ok, true)
  assert.equal(withSession.verdict, 'placeholder-reservation')
  assert.match(withSession.lines[0] ?? '', /local npm session/u)
})

test('publishAuthPreflight checks staged publishes for masking long-lived tokens', () => {
  const clean = publishAuthPreflight({
    env: { CI: 'true' },
    mode: 'staged',
    version: '2.0.0',
  })
  assert.deepEqual(clean, {
    lines: [],
    ok: true,
    verdict: 'no-long-lived-token',
  })

  const localMasked = publishAuthPreflight({
    env: { NODE_AUTH_TOKEN: 'tok' },
    mode: 'staged',
    version: '2.0.0',
  })
  assert.equal(localMasked.ok, false)
  assert.equal(localMasked.verdict, 'token-masks-trusted-publishing')
  assert.match(localMasked.lines[1] ?? '', /staged publish at version 2\.0\.0/u)
  assert.doesNotMatch(localMasked.lines[1] ?? '', /on a CI runner/u)

  const ciMasked = publishAuthPreflight({
    env: { CI: 'true', NODE_AUTH_TOKEN: 'tok1', NPM_TOKEN: 'tok2' },
    mode: 'staged',
    version: undefined,
  })
  assert.equal(ciMasked.ok, false)
  assert.equal(ciMasked.verdict, 'token-masks-trusted-publishing')
  assert.match(
    ciMasked.lines[1] ?? '',
    /staged publish at version <unreadable>, on a CI runner \(CI\)/u,
  )
  assert.match(ciMasked.lines[2] ?? '', /NODE_AUTH_TOKEN and NPM_TOKEN set/u)
})

test('publishAuthPostflight evaluates OIDC exchange failures across reservation and real releases', () => {
  assert.deepEqual(
    publishAuthPostflight({
      commandSucceeded: true,
      env: {},
      mode: 'staged',
      output: 'published cleanly',
      version: '1.0.0',
    }),
    { lines: [], ok: true, verdict: 'no-long-lived-token' },
  )

  assert.deepEqual(
    publishAuthPostflight({
      commandSucceeded: true,
      env: {},
      mode: 'direct',
      output: 'published cleanly',
      version: '0.0.0',
    }),
    { lines: [], ok: true, verdict: 'placeholder-reservation' },
  )

  const skippedReservation = publishAuthPostflight({
    commandSucceeded: true,
    env: { NPM_TOKEN: 'tok' },
    mode: 'direct',
    output: 'Skipped OIDC: no publisher configured yet',
    version: '0.0.0',
  })
  assert.equal(skippedReservation.ok, true)
  assert.equal(skippedReservation.verdict, 'placeholder-reservation')
  assert.match(
    skippedReservation.lines[2] ?? '',
    /Skipped OIDC: no publisher configured yet/u,
  )

  const falseGreen = publishAuthPostflight({
    commandSucceeded: true,
    env: { NODE_AUTH_TOKEN: 'tok' },
    mode: 'staged',
    output: 'ERR_PNPM_AUTH_TOKEN_EXCHANGE 404',
    version: '3.1.4',
  })
  assert.equal(falseGreen.ok, false)
  assert.equal(falseGreen.verdict, 'oidc-exchange-failed')
  assert.match(falseGreen.lines[0] ?? '', /exited 0/u)
  assert.match(
    falseGreen.lines[2] ?? '',
    /fell through to the long-lived NODE_AUTH_TOKEN credential/u,
  )

  const failedExchange = publishAuthPostflight({
    commandSucceeded: false,
    env: {},
    mode: 'staged',
    output: 'Skipped OIDC: 404',
    version: '3.1.4',
  })
  assert.equal(failedExchange.ok, false)
  assert.equal(failedExchange.verdict, 'oidc-exchange-failed')
  assert.equal(
    failedExchange.lines[0],
    'The OIDC trusted-publisher exchange FAILED.',
  )
  assert.match(
    failedExchange.lines[2] ?? '',
    /fell through to no credential at all/u,
  )
})

test('logPublishAuthPosture logs warn for ok lines, fail for blocking lines, and stays silent when empty', t => {
  const warns: string[] = []
  const fails: string[] = []
  t.mock.method(logger, 'warn', (msg: string) => {
    warns.push(msg)
  })
  t.mock.method(logger, 'fail', (msg: string) => {
    fails.push(msg)
  })

  assert.equal(
    logPublishAuthPosture({
      lines: [],
      ok: true,
      verdict: 'no-long-lived-token',
    }),
    true,
  )
  assert.deepEqual(warns, [])
  assert.deepEqual(fails, [])

  assert.equal(
    logPublishAuthPosture({
      lines: ['warn-1', 'warn-2'],
      ok: true,
      verdict: 'placeholder-reservation',
    }),
    true,
  )
  assert.deepEqual(warns, ['warn-1', 'warn-2'])
  assert.deepEqual(fails, [])

  warns.length = 0
  assert.equal(
    logPublishAuthPosture({
      lines: ['fail-1', 'fail-2'],
      ok: false,
      verdict: 'token-masks-trusted-publishing',
    }),
    false,
  )
  assert.deepEqual(warns, [])
  assert.deepEqual(fails, ['fail-1', 'fail-2'])
})
