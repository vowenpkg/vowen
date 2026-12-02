import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import type http from 'node:http'
import { registerHooks } from 'node:module'
import test from 'node:test'

import { withEnvSync } from '../../../../.vowen/scripts/env/rewire.mts'

interface BrowseTaskStub {
  close: () => Promise<void>
  handoff: (reason: string, timeoutMs: number) => Promise<unknown>
}

interface FakeServerRequest {
  url?: string | undefined
}

interface FakeServerResponse {
  end: (chunk?: string) => void
  writeHead: (status: number, headers?: Record<string, string>) => void
}

type FakeRequestListener = (
  req: FakeServerRequest,
  res: FakeServerResponse,
) => void

interface OAuthMockState {
  activeListener: FakeRequestListener | undefined
  browseCalls: Array<{
    allowedOrigins: readonly string[]
    group: string
    targetUrl: string
  }>
  browseHandler: (options: {
    allowedOrigins: readonly string[]
    group: string
    targetUrl: string
  }) => Promise<BrowseTaskStub>
  createServerOverride:
    | ((listener: http.RequestListener) => http.Server)
    | undefined
  logs: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.vowenOAuthMocks')
const mockState: OAuthMockState = {
  activeListener: undefined,
  browseCalls: [],
  browseHandler: async () => ({
    close: async () => {},
    handoff: async () => ({ outcome: 'continued' }),
  }),
  createServerOverride: undefined,
  logs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:vowen-oauth-browse-task') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.vowenOAuthMocks')]
          export async function openBrowseTask(options) {
            state.browseCalls.push(options)
            return await state.browseHandler(options)
          }
        `,
      }
    }
    if (url === 'mock:vowen-oauth-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.vowenOAuthMocks')]
          export const logger = {
            log: message => state.logs.push(String(message)),
          }
        `,
      }
    }
    if (url === 'mock:vowen-oauth-http') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { EventEmitter } from 'node:events'
          const state = globalThis[Symbol.for('vowen.test.vowenOAuthMocks')]
          export function createServer(listener) {
            if (state.createServerOverride) {
              return state.createServerOverride(listener)
            }
            const server = new EventEmitter()
            state.activeListener = listener
            server.address = () => ({ address: '127.0.0.1', family: 'IPv4', port: 43210 })
            server.close = () => {
              if (state.activeListener === listener) {
                state.activeListener = undefined
              }
            }
            server.listen = (_port, _host, cb) => {
              queueMicrotask(cb)
            }
            return server
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/registry/vowen-oauth.mts')
    ) {
      if (specifier === '../browser/browse/task.mts') {
        return { shortCircuit: true, url: 'mock:vowen-oauth-browse-task' }
      }
      if (specifier === './shared.mts') {
        return { shortCircuit: true, url: 'mock:vowen-oauth-shared' }
      }
      if (specifier === 'node:http') {
        return { shortCircuit: true, url: 'mock:vowen-oauth-http' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  CALLBACK_TIMEOUT_MS,
  VOWEN_OAUTH_CLI_CLIENT_ID_ENV_VAR,
  VOWEN_OAUTH_ISSUER_ENV_VAR,
  VOWEN_SCAN_SCOPES,
  acquireVowenTokenViaOAuth,
  buildAuthorizationUrl,
  buildDiscoveryUrl,
  discoverAuthServer,
  generatePkcePair,
  parseCallbackRequest,
  resolveVowenOAuthSettings,
  socketOAuthConfigured,
} = await import('../../../../.vowen/scripts/registry/vowen-oauth.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.activeListener = undefined
  mockState.browseCalls.length = 0
  mockState.browseHandler = async () => ({
    close: async () => {},
    handoff: async () => ({ outcome: 'continued' }),
  })
  mockState.createServerOverride = undefined
  mockState.logs.length = 0
}

function getCallbackUrl(authUrl: string): {
  redirectUri: string
  state: string
} {
  const parsed = new URL(authUrl)
  return {
    redirectUri: parsed.searchParams.get('redirect_uri')!,
    state: parsed.searchParams.get('state')!,
  }
}

async function hitCallback(
  url: string | undefined,
): Promise<{ body: string; status: number }> {
  return await new Promise((resolve, reject) => {
    setImmediate(() => {
      const listener = mockState.activeListener
      if (!listener) {
        reject(new Error('No active OAuth callback listener'))
        return
      }
      let status = 0
      let body = ''
      const requestPath = url
        ? `${new URL(url).pathname}${new URL(url).search}`
        : undefined
      listener(
        { url: requestPath },
        {
          end(chunk = '') {
            body += chunk
            resolve({ body, status })
          },
          writeHead(code) {
            status = code
          },
        },
      )
    })
  })
}

function makeFakeServer(): EventEmitter & {
  address: () => unknown
  close: () => void
  listen: (port: number, host: string, cb: () => void) => void
} {
  const emitter = new EventEmitter() as EventEmitter & {
    address: () => unknown
    close: () => void
    listen: (port: number, host: string, cb: () => void) => void
  }
  emitter.address = () => null
  emitter.close = () => {}
  emitter.listen = (_port, _host, cb) => {
    queueMicrotask(cb)
  }
  return emitter
}

test('settings helpers, constants, and PKCE generation work as specified', () => {
  assert.equal(VOWEN_OAUTH_ISSUER_ENV_VAR, 'VOWEN_OAUTH_ISSUER')
  assert.equal(VOWEN_OAUTH_CLI_CLIENT_ID_ENV_VAR, 'VOWEN_OAUTH_CLI_CLIENT_ID')
  assert.deepEqual(VOWEN_SCAN_SCOPES, ['full-scans', 'report'])
  assert.equal(CALLBACK_TIMEOUT_MS, 5 * 60 * 1000)

  assert.equal(resolveVowenOAuthSettings({}), undefined)
  assert.equal(
    resolveVowenOAuthSettings({ VOWEN_OAUTH_ISSUER: 'https://auth.vowen.dev' }),
    undefined,
  )
  assert.equal(
    resolveVowenOAuthSettings({ VOWEN_OAUTH_CLI_CLIENT_ID: 'cli-id' }),
    undefined,
  )
  assert.deepEqual(
    resolveVowenOAuthSettings({
      VOWEN_OAUTH_CLI_CLIENT_ID: 'cli-id',
      VOWEN_OAUTH_ISSUER: 'https://auth.vowen.dev',
    }),
    { clientId: 'cli-id', issuer: 'https://auth.vowen.dev' },
  )
  assert.equal(socketOAuthConfigured({}), false)
  assert.equal(
    socketOAuthConfigured({
      VOWEN_OAUTH_CLI_CLIENT_ID: 'cli-id',
      VOWEN_OAUTH_ISSUER: 'https://auth.vowen.dev',
    }),
    true,
  )
  // Also exercise default env argument
  assert.equal(typeof socketOAuthConfigured(), 'boolean')

  const pkce = generatePkcePair()
  const expectedChallenge = crypto
    .createHash('sha256')
    .update(pkce.verifier)
    .digest('base64url')
  assert.equal(pkce.challenge, expectedChallenge)
})

test('buildDiscoveryUrl enforces HTTPS non-loopback origin policy and preserves issuer paths', () => {
  assert.equal(
    buildDiscoveryUrl('https://auth.vowen.dev'),
    'https://auth.vowen.dev/.well-known/oauth-authorization-server',
  )
  assert.equal(
    buildDiscoveryUrl('https://auth.vowen.dev/tenant/'),
    'https://auth.vowen.dev/.well-known/oauth-authorization-server/tenant',
  )
  // Non-loopback IPv4 and IPv6 addresses are allowed
  assert.equal(
    buildDiscoveryUrl('https://192.0.2.1'),
    'https://192.0.2.1/.well-known/oauth-authorization-server',
  )
  assert.equal(
    buildDiscoveryUrl('https://[2001:db8::1]'),
    'https://[2001:db8::1]/.well-known/oauth-authorization-server',
  )

  const invalidIssuers = [
    123 as unknown as string,
    'not-a-url',
    'http://auth.vowen.dev',
    'https://user:pass@auth.vowen.dev',
    'https://auth.vowen.dev/#frag',
    'https://auth.vowen.dev?q=1',
    'https://localhost',
    'https://app.localhost',
    'https://localhost.',
    'https://127.0.0.1',
    'https://127.0.0.42',
    'https://0.0.0.0',
    'https://[::1]',
    'https://[::]',
  ]
  for (const issuer of invalidIssuers) {
    assert.throws(() => buildDiscoveryUrl(issuer), /endpoint policy rejected/)
  }
})

test('discoverAuthServer validates HTTP status, redirects, issuer match, and endpoint origins', async () => {
  const issuer = 'https://auth.vowen.dev'

  const meta = await discoverAuthServer(issuer, async url => {
    assert.equal(
      url,
      'https://auth.vowen.dev/.well-known/oauth-authorization-server',
    )
    return new Response(
      JSON.stringify({
        authorization_endpoint:
          'https://auth.vowen.dev/authorize?prompt=consent',
        issuer,
        token_endpoint: 'https://auth.vowen.dev/oauth/token',
      }),
      { status: 200 },
    )
  })
  assert.deepEqual(meta, {
    authorizationEndpoint: 'https://auth.vowen.dev/authorize?prompt=consent',
    tokenEndpoint: 'https://auth.vowen.dev/oauth/token',
  })

  await assert.rejects(
    () =>
      discoverAuthServer(issuer, async () => new Response('', { status: 500 })),
    /issuer metadata fetch failed/,
  )

  await assert.rejects(
    () =>
      discoverAuthServer(issuer, async () => {
        const res = new Response('{}', { status: 200 })
        Object.defineProperty(res, 'redirected', { value: true })
        return res
      }),
    /issuer metadata fetch failed/,
  )

  await assert.rejects(
    () =>
      discoverAuthServer(
        issuer,
        async () =>
          new Response(JSON.stringify({ issuer: 'https://evil.example' }), {
            status: 200,
          }),
      ),
    /issuer mismatch in metadata/,
  )

  await assert.rejects(
    () =>
      discoverAuthServer(
        issuer,
        async () =>
          new Response(
            JSON.stringify({
              authorization_endpoint: 'https://auth.vowen.dev/authorize',
              issuer,
            }),
            { status: 200 },
          ),
      ),
    /metadata is missing required endpoints/,
  )

  await assert.rejects(
    () =>
      discoverAuthServer(
        issuer,
        async () =>
          new Response(
            JSON.stringify({
              authorization_endpoint: 'https://other.vowen.dev/authorize',
              issuer,
              token_endpoint: 'https://auth.vowen.dev/token',
            }),
            { status: 200 },
          ),
      ),
    /endpoint policy rejected/,
  )
})

test('buildAuthorizationUrl and parseCallbackRequest handle parameters and callback responses', () => {
  const url = buildAuthorizationUrl({
    authorizationEndpoint: 'https://auth.vowen.dev/authorize',
    challenge: 'chal-123',
    clientId: 'cli-id',
    redirectUri: 'http://127.0.0.1:4321/callback',
    scopes: ['full-scans', 'report'],
    state: 'state-xyz',
  })
  const parsed = new URL(url)
  assert.equal(parsed.searchParams.get('client_id'), 'cli-id')
  assert.equal(parsed.searchParams.get('code_challenge'), 'chal-123')
  assert.equal(parsed.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(
    parsed.searchParams.get('redirect_uri'),
    'http://127.0.0.1:4321/callback',
  )
  assert.equal(parsed.searchParams.get('response_type'), 'code')
  assert.equal(parsed.searchParams.get('scope'), 'full-scans report')
  assert.equal(parsed.searchParams.get('state'), 'state-xyz')

  assert.deepEqual(
    parseCallbackRequest('/callback?error=access_denied', 's1'),
    { error: 'access_denied' },
  )
  assert.deepEqual(
    parseCallbackRequest(
      '/callback?error=access_denied&error_description=User+cancelled',
      's1',
    ),
    { error: 'access_denied: User cancelled' },
  )
  assert.deepEqual(
    parseCallbackRequest('/callback?code=abc&state=wrong', 's1'),
    { error: 'state mismatch — callback not initiated by this run' },
  )
  assert.deepEqual(parseCallbackRequest('/callback?state=s1', 's1'), {
    error: 'callback carried no authorization code',
  })
  assert.deepEqual(parseCallbackRequest('/callback?code=abc&state=s1', 's1'), {
    code: 'abc',
  })
})

test('acquireVowenTokenViaOAuth throws when env is unconfigured', async () => {
  resetMocks()
  await assert.rejects(
    () => acquireVowenTokenViaOAuth({ env: {} }),
    /flow is not configured/,
  )
})

test('acquireVowenTokenViaOAuth succeeds via default openBrowseTask flow and closes task', async () => {
  resetMocks()
  const issuer = 'https://auth.vowen.dev'
  const env = {
    VOWEN_OAUTH_CLI_CLIENT_ID: 'cli-1',
    VOWEN_OAUTH_ISSUER: issuer,
  }
  let closed = false
  let callbackPromise: Promise<{ body: string; status: number }> | undefined

  mockState.browseHandler = async opts => ({
    close: async () => {
      closed = true
    },
    handoff: async (_reason, timeoutMs) => {
      assert.equal(timeoutMs, CALLBACK_TIMEOUT_MS)
      const { redirectUri, state } = getCallbackUrl(opts.targetUrl)
      callbackPromise = hitCallback(
        `${redirectUri}?code=auth-code&state=${state}`,
      )
      return { outcome: 'continued' }
    },
  })

  let tokenBody = ''
  const token = await acquireVowenTokenViaOAuth({
    env,
    fetchImpl: async (url, init) => {
      if (String(url).includes('.well-known')) {
        return new Response(
          JSON.stringify({
            authorization_endpoint: `${issuer}/authorize`,
            issuer,
            token_endpoint: `${issuer}/token`,
          }),
          { status: 200 },
        )
      }
      tokenBody = String(init?.body ?? '')
      return new Response(JSON.stringify({ access_token: 'tok-secret' }), {
        status: 200,
      })
    },
  })

  assert.equal(token, 'tok-secret')
  assert.equal(closed, true)
  assert.equal(mockState.browseCalls.length, 1)
  assert.equal(mockState.browseCalls[0]!.group, 'vowen-oauth')
  assert.equal(mockState.browseCalls[0]!.allowedOrigins[0], issuer)
  assert.ok(tokenBody.includes('code=auth-code'))
  assert.ok(tokenBody.includes('grant_type=authorization_code'))
  const cbRes = await callbackPromise!
  assert.equal(cbRes.status, 200)
  assert.ok(cbRes.body.includes('Authenticated'))
  assert.deepEqual(mockState.logs, [
    'Vowen OAuth: shared browser opened for authorization.',
  ])
})

test('acquireVowenTokenViaOAuth rejects when browser handoff does not continue and closes task', async () => {
  resetMocks()
  const issuer = 'https://auth.vowen.dev'
  const env = {
    VOWEN_OAUTH_CLI_CLIENT_ID: 'cli-1',
    VOWEN_OAUTH_ISSUER: issuer,
  }
  let closed = false

  mockState.browseHandler = async () => ({
    close: async () => {
      closed = true
    },
    handoff: async () => ({ outcome: 'cancelled' }),
  })

  await assert.rejects(
    () =>
      acquireVowenTokenViaOAuth({
        env,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              authorization_endpoint: `${issuer}/authorize`,
              issuer,
              token_endpoint: `${issuer}/token`,
            }),
            { status: 200 },
          ),
      }),
    /browser authorization did not continue/,
  )
  assert.equal(closed, true)
})

test('acquireVowenTokenViaOAuth handles callback error, openUrl rejection, and token exchange failures', async () => {
  resetMocks()
  const issuer = 'https://auth.vowen.dev'
  const env = {
    VOWEN_OAUTH_CLI_CLIENT_ID: 'cli-1',
    VOWEN_OAUTH_ISSUER: issuer,
  }
  const metadataFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        authorization_endpoint: `${issuer}/authorize`,
        issuer,
        token_endpoint: `${issuer}/token`,
      }),
      { status: 200 },
    )

  // 1. Callback returns OAuth error
  let errorPagePromise: Promise<{ body: string; status: number }> | undefined
  await assert.rejects(
    () =>
      acquireVowenTokenViaOAuth({
        env,
        fetchImpl: metadataFetch,
        openUrl: url => {
          const { redirectUri } = getCallbackUrl(url)
          errorPagePromise = hitCallback(`${redirectUri}?error=access_denied`)
        },
      }),
    /authorization callback failed/,
  )
  const errPage = await errorPagePromise!
  assert.equal(errPage.status, 200)
  assert.ok(errPage.body.includes('Authentication failed'))

  // 2. openUrl rejects
  await assert.rejects(
    () =>
      acquireVowenTokenViaOAuth({
        env,
        fetchImpl: metadataFetch,
        openUrl: async () => {
          throw new Error('browser launch failed')
        },
      }),
    /browser launch failed/,
  )

  // 3. Token exchange returns non-200
  await assert.rejects(
    () =>
      acquireVowenTokenViaOAuth({
        env,
        fetchImpl: async url => {
          if (String(url).includes('.well-known')) {
            return new Response(
              JSON.stringify({
                authorization_endpoint: `${issuer}/authorize`,
                issuer,
                token_endpoint: `${issuer}/token`,
              }),
              { status: 200 },
            )
          }
          return new Response('bad', { status: 400 })
        },
        openUrl: url => {
          const { redirectUri, state } = getCallbackUrl(url)
          void hitCallback(`${redirectUri}?code=c1&state=${state}`)
        },
      }),
    /token exchange failed/,
  )

  // 4. Token exchange returns redirected response
  await assert.rejects(
    () =>
      acquireVowenTokenViaOAuth({
        env,
        fetchImpl: async url => {
          if (String(url).includes('.well-known')) {
            return new Response(
              JSON.stringify({
                authorization_endpoint: `${issuer}/authorize`,
                issuer,
                token_endpoint: `${issuer}/token`,
              }),
              { status: 200 },
            )
          }
          const res = new Response(JSON.stringify({ access_token: 'x' }), {
            status: 200,
          })
          Object.defineProperty(res, 'redirected', { value: true })
          return res
        },
        openUrl: url => {
          const { redirectUri, state } = getCallbackUrl(url)
          void hitCallback(`${redirectUri}?code=c1&state=${state}`)
        },
      }),
    /token exchange failed/,
  )

  // 5. Token exchange returns 200 without access_token
  await assert.rejects(
    () =>
      acquireVowenTokenViaOAuth({
        env,
        fetchImpl: async url => {
          if (String(url).includes('.well-known')) {
            return new Response(
              JSON.stringify({
                authorization_endpoint: `${issuer}/authorize`,
                issuer,
                token_endpoint: `${issuer}/token`,
              }),
              { status: 200 },
            )
          }
          return new Response(JSON.stringify({ token_type: 'bearer' }), {
            status: 200,
          })
        },
        openUrl: url => {
          const { redirectUri, state } = getCallbackUrl(url)
          void hitCallback(`${redirectUri}?code=c1&state=${state}`)
        },
      }),
    /token response carried no access_token/,
  )
})

test('acquireVowenTokenViaOAuth handles loopback bind failures, server errors, and timeouts', async t => {
  resetMocks()
  const issuer = 'https://auth.vowen.dev'
  const env = {
    VOWEN_OAUTH_CLI_CLIENT_ID: 'cli-1',
    VOWEN_OAUTH_ISSUER: issuer,
  }
  const metadataFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        authorization_endpoint: `${issuer}/authorize`,
        issuer,
        token_endpoint: `${issuer}/token`,
      }),
      { status: 200 },
    )

  // 1. Server emits error before listening
  mockState.createServerOverride = () => {
    const server = makeFakeServer()
    server.listen = () => {
      queueMicrotask(() => server.emit('error', new Error('EADDRINUSE')))
    }
    return server as unknown as http.Server
  }
  await assert.rejects(
    () =>
      acquireVowenTokenViaOAuth({
        env,
        fetchImpl: metadataFetch,
        openUrl: () => {},
      }),
    /EADDRINUSE/,
  )

  // 2. Server.address() returns null / non-object string
  mockState.createServerOverride = () => {
    const server = makeFakeServer()
    server.address = () => null
    return server as unknown as http.Server
  }
  await assert.rejects(
    () =>
      acquireVowenTokenViaOAuth({
        env,
        fetchImpl: metadataFetch,
        openUrl: () => {},
      }),
    /loopback listener failed to bind/,
  )

  mockState.createServerOverride = () => {
    const server = makeFakeServer()
    server.address = () => '/tmp/vowen-oauth.sock'
    return server as unknown as http.Server
  }
  await assert.rejects(
    () =>
      acquireVowenTokenViaOAuth({
        env,
        fetchImpl: metadataFetch,
        openUrl: () => {},
      }),
    /loopback listener failed to bind/,
  )

  // 3. Callback request with undefined url falls back to '/' and fails state check
  mockState.createServerOverride = undefined
  await assert.rejects(
    () =>
      acquireVowenTokenViaOAuth({
        env,
        fetchImpl: metadataFetch,
        openUrl: () => {
          void hitCallback(undefined)
        },
      }),
    /state mismatch/,
  )

  // 4. Custom scopes and default global fetch work when fetchImpl is omitted
  t.mock.method(globalThis, 'fetch', async (url: unknown) => {
    if (String(url).includes('.well-known')) {
      return new Response(
        JSON.stringify({
          authorization_endpoint: `${issuer}/authorize`,
          issuer,
          token_endpoint: `${issuer}/token`,
        }),
        { status: 200 },
      )
    }
    return new Response(JSON.stringify({ access_token: 'tok-default-fetch' }), {
      status: 200,
    })
  })
  let seenScope = ''
  const customScopeToken = await acquireVowenTokenViaOAuth({
    env,
    openUrl: url => {
      seenScope = new URL(url).searchParams.get('scope') ?? ''
      const { redirectUri, state } = getCallbackUrl(url)
      void hitCallback(`${redirectUri}?code=c2&state=${state}`)
    },
    scopes: ['custom-scope'],
  })
  assert.equal(seenScope, 'custom-scope')
  assert.equal(customScopeToken, 'tok-default-fetch')

  // 5. No-args call reads process.env
  await assert.rejects(
    () =>
      withEnvSync(
        {
          VOWEN_OAUTH_CLI_CLIENT_ID: undefined,
          VOWEN_OAUTH_ISSUER: undefined,
        },
        () => acquireVowenTokenViaOAuth(),
      ),
    /flow is not configured/,
  )

  // 6. Callback timeout fires via mocked timer
  mockState.createServerOverride = undefined
  t.mock.timers.enable({ apis: ['setTimeout'] })
  await assert.rejects(
    () =>
      acquireVowenTokenViaOAuth({
        env,
        fetchImpl: metadataFetch,
        openUrl: () => {
          t.mock.timers.tick(CALLBACK_TIMEOUT_MS)
        },
      }),
    /timed out waiting for the browser approval/,
  )
})
