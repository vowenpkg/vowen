import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { withEnv } from '../../../../../.vowen/scripts/env/rewire.mts'
import type {
  HttpRequestOptions,
  HttpResponse,
} from '../../../../../.vowen/scripts/http-request.mts'
import { HttpResponseError } from '../../../../../.vowen/scripts/http-request/response-types.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/registry/cargo/trusted-token.mts',
    import.meta.url,
  ),
)
const RESPONSE_TYPES_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../.vowen/scripts/http-request/response-types.mts',
      import.meta.url,
    ),
  ),
).href

const MOCK_KEY = Symbol.for('vowen.test.cargoTrustedTokenHttpMocks')

interface HttpCall {
  options?: HttpRequestOptions | undefined
  url: string
}

interface HttpMockState {
  httpJsonImpl: (url: string, options?: HttpRequestOptions) => Promise<unknown>
  httpRequestImpl: (
    url: string,
    options?: HttpRequestOptions,
  ) => Promise<HttpResponse>
  jsonCalls: HttpCall[]
  requestCalls: HttpCall[]
}

const mockState: HttpMockState = {
  httpJsonImpl: async () => ({}),
  httpRequestImpl: async () => makeHttpResponse(204, ''),
  jsonCalls: [],
  requestCalls: [],
}

Reflect.set(globalThis, MOCK_KEY, mockState)

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cargo-http-request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { HttpResponseError } from ${JSON.stringify(RESPONSE_TYPES_URL)}
          const key = Symbol.for('vowen.test.cargoTrustedTokenHttpMocks')
          export async function httpJson(targetUrl, options) {
            const state = globalThis[key]
            state.jsonCalls.push({ url: targetUrl, options })
            return await state.httpJsonImpl(targetUrl, options)
          }
          export async function httpRequest(targetUrl, options) {
            const state = globalThis[key]
            state.requestCalls.push({ url: targetUrl, options })
            return await state.httpRequestImpl(targetUrl, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/registry/cargo/trusted-token.mts',
      ) &&
      specifier === '../../http-request.mts'
    ) {
      return { shortCircuit: true, url: 'mock:cargo-http-request' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  DEFAULT_REGISTRY_URL,
  REQUIRED_TEAM_OWNER,
  audienceFor,
  ensureTeamOwner,
  errorDetail,
  mintToken,
  normalizeRegistryUrl,
  parseMintedToken,
  requestIdToken,
  revokeToken,
  tokensEndpoint,
} =
  await import('../../../../../.vowen/scripts/registry/cargo/trusted-token.mts')

function makeHttpResponse(
  status: number,
  bodyText: string,
  options: { throwOnText?: boolean } = {},
): HttpResponse {
  const buffer = Buffer.from(bodyText, 'utf8')
  return {
    arrayBuffer: () => buffer.buffer.slice(0),
    body: buffer,
    headers: {},
    json<T = unknown>(): T {
      return JSON.parse(bodyText) as T
    },
    ok: status >= 200 && status < 300,
    status,
    statusText: 'Error',
    text: () => {
      if (options.throwOnText) {
        throw new Error('decode failed')
      }
      return bodyText
    },
  }
}

function resetMocks(): void {
  mockState.jsonCalls.length = 0
  mockState.requestCalls.length = 0
  mockState.httpJsonImpl = async () => ({})
  mockState.httpRequestImpl = async () => makeHttpResponse(204, '')
}

test('URL and payload helpers normalize inputs and parse tokens', () => {
  assert.equal(DEFAULT_REGISTRY_URL, 'https://crates.io')
  assert.equal(normalizeRegistryUrl(undefined), DEFAULT_REGISTRY_URL)
  assert.equal(normalizeRegistryUrl('   '), DEFAULT_REGISTRY_URL)
  assert.equal(normalizeRegistryUrl('https://crates.io/'), 'https://crates.io')
  assert.equal(
    normalizeRegistryUrl('http://127.0.0.1:8080'),
    'http://127.0.0.1:8080',
  )

  assert.equal(audienceFor('https://crates.io/'), 'crates.io')
  assert.equal(audienceFor('http://localhost:8080/'), 'localhost:8080')
  assert.equal(
    tokensEndpoint('https://crates.io/'),
    'https://crates.io/api/v1/trusted_publishing/tokens',
  )

  assert.equal(parseMintedToken(undefined), undefined)
  assert.equal(parseMintedToken({}), undefined)
  assert.equal(parseMintedToken({ token: '' }), undefined)
  assert.equal(parseMintedToken({ token: 42 }), undefined)
  assert.equal(parseMintedToken({ token: 'cio_tok_1' }), 'cio_tok_1')
})

test('errorDetail extracts crates.io details, raw body, HTTP status, or generic errors', () => {
  assert.equal(errorDetail(new Error('network down')), 'network down')
  assert.equal(errorDetail('plain failure'), 'plain failure')

  const withDetails = new HttpResponseError(
    makeHttpResponse(
      403,
      JSON.stringify({
        errors: [
          { detail: 'first reason' },
          { detail: 99 },
          null,
          { detail: 'second reason' },
        ],
      }),
    ),
  )
  assert.equal(errorDetail(withDetails), 'first reason; second reason')

  const emptyErrorsJson = new HttpResponseError(
    makeHttpResponse(400, JSON.stringify({ message: 'ignored' })),
  )
  assert.equal(errorDetail(emptyErrorsJson), '{"message":"ignored"}')

  const nonJsonBody = new HttpResponseError(
    makeHttpResponse(502, '  upstream gateway error  '),
  )
  assert.equal(errorDetail(nonJsonBody), 'upstream gateway error')

  const whitespaceBody = new HttpResponseError(makeHttpResponse(503, '   '))
  assert.equal(errorDetail(whitespaceBody), 'HTTP 503')

  const unreadableBody = new HttpResponseError(
    makeHttpResponse(500, 'ignored', { throwOnText: true }),
  )
  assert.equal(errorDetail(unreadableBody), 'HTTP 500')
})

test('requestIdToken validates OIDC env, handles errors and missing token, and returns JWT', async () => {
  await withEnv(
    {
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: undefined,
      ACTIONS_ID_TOKEN_REQUEST_URL: undefined,
    },
    async () => {
      await assert.rejects(
        () => requestIdToken('crates.io'),
        /No OIDC token request context/,
      )
    },
  )

  resetMocks()
  mockState.httpJsonImpl = async () => {
    throw new HttpResponseError(
      makeHttpResponse(
        403,
        JSON.stringify({ errors: [{ detail: 'oidc denied' }] }),
      ),
    )
  }
  await withEnv(
    {
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'req-secret',
      ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc.example.test/token?sig=1',
    },
    async () => {
      await assert.rejects(
        () => requestIdToken('crates.io'),
        /Could not get an OIDC token from the runner: oidc denied/,
      )
    },
  )

  resetMocks()
  mockState.httpJsonImpl = async () => ({ value: '' })
  await withEnv(
    {
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'req-secret',
      ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc.example.test/token?sig=1',
    },
    async () => {
      await assert.rejects(
        () => requestIdToken('crates.io'),
        /The runner returned an OIDC response with no token\./,
      )
    },
  )

  resetMocks()
  mockState.httpJsonImpl = async () => ({ value: 'signed.jwt.value' })
  await withEnv(
    {
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'req-secret',
      ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc.example.test/token?sig=1',
    },
    async () => {
      const jwt = await requestIdToken('crates.io')
      assert.equal(jwt, 'signed.jwt.value')
    },
  )

  assert.deepEqual(mockState.jsonCalls, [
    {
      options: { headers: { authorization: 'Bearer req-secret' } },
      url: 'https://oidc.example.test/token?sig=1&audience=crates.io',
    },
  ])
})

test('mintToken exchanges JWT, handles exchange errors and missing token', async () => {
  resetMocks()
  mockState.httpJsonImpl = async () => {
    throw new HttpResponseError(
      makeHttpResponse(
        401,
        JSON.stringify({ errors: [{ detail: 'invalid jwt' }] }),
      ),
    )
  }
  await assert.rejects(
    () => mintToken('https://registry.example.test', 'jwt-abc'),
    /refused the trusted-publishing exchange: invalid jwt/,
  )

  resetMocks()
  mockState.httpJsonImpl = async () => ({})
  await assert.rejects(
    () => mintToken('https://registry.example.test', 'jwt-abc'),
    /returned no token\. Confirm this repo is registered/,
  )

  resetMocks()
  mockState.httpJsonImpl = async () => ({ token: 'cio_minted_123' })
  const token = await mintToken('https://registry.example.test/', 'jwt-abc')
  assert.equal(token, 'cio_minted_123')
  assert.deepEqual(mockState.jsonCalls, [
    {
      options: {
        body: JSON.stringify({ jwt: 'jwt-abc' }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      },
      url: 'https://registry.example.test/api/v1/trusted_publishing/tokens',
    },
  ])
})

test('ensureTeamOwner verifies team membership and formats error or violation messages', async () => {
  resetMocks()
  mockState.httpJsonImpl = async () => {
    throw new HttpResponseError(
      makeHttpResponse(
        404,
        JSON.stringify({ errors: [{ detail: 'Not Found' }] }),
      ),
    )
  }
  assert.equal(
    await ensureTeamOwner('my/crate'),
    'the owners read failed: Not Found',
  )
  assert.equal(
    mockState.jsonCalls.at(-1)?.url,
    'https://crates.io/api/v1/crates/my%2Fcrate/owners',
  )

  resetMocks()
  mockState.httpJsonImpl = async () => ({ users: 'bad-shape' })
  assert.match(
    (await ensureTeamOwner('my-crate', {
      registryUrl: 'https://registry.example.test',
    })) ?? '',
    /missing the required team owner/,
  )

  resetMocks()
  mockState.httpJsonImpl = async () => ({
    users: [{ login: 123 }, { login: 'some-user' }],
  })
  assert.match(
    (await ensureTeamOwner('my-crate', {
      registryUrl: 'https://registry.example.test',
    })) ?? '',
    /sign out of crates\.io and sign back in via GitHub/,
  )

  resetMocks()
  mockState.httpJsonImpl = async () => ({
    users: [{ login: 'other' }, { login: REQUIRED_TEAM_OWNER }],
  })
  assert.equal(
    await ensureTeamOwner('my-crate', {
      registryUrl: 'https://registry.example.test',
    }),
    undefined,
  )
})

test('revokeToken sends DELETE and returns false on transport failure', async () => {
  resetMocks()
  assert.equal(
    await revokeToken('https://registry.example.test/', 'cio_tok'),
    true,
  )
  assert.deepEqual(mockState.requestCalls, [
    {
      options: {
        headers: { authorization: 'Bearer cio_tok' },
        method: 'DELETE',
      },
      url: 'https://registry.example.test/api/v1/trusted_publishing/tokens',
    },
  ])

  resetMocks()
  mockState.httpRequestImpl = async () => {
    throw new Error('socket closed')
  }
  assert.equal(
    await revokeToken('https://registry.example.test', 'cio_tok'),
    false,
  )
})

test('CLI covers --ensure-owner, --revoke, minting with GITHUB_OUTPUT, and --describe --json', t => {
  const describeResult = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0, describeResult.stderr)
  assert.match(describeResult.stdout, /trusted-publishing token/)

  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cargo-token-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cli-http-request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export { HttpResponseError } from ${JSON.stringify(RESPONSE_TYPES_URL)}
          export async function httpJson(targetUrl) {
            if (targetUrl.startsWith('https://oidc.example.test/')) {
              return { value: 'cli-oidc-jwt' }
            }
            if (targetUrl.endsWith('/api/v1/trusted_publishing/tokens')) {
              return { token: 'cio_cli_secret' }
            }
            if (targetUrl.endsWith('/owners')) {
              const hasOwner = process.env.MOCK_HAS_OWNER !== '0'
              return {
                users: hasOwner ? [{ login: 'github:example-org:developer-surfaces' }] : [],
              }
            }
            throw new Error('Unexpected URL: ' + targetUrl)
          }
          export async function httpRequest() {
            if (process.env.MOCK_REVOKE_FAIL === '1') {
              throw new Error('revoke failed')
            }
            return { ok: true, status: 204 }
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/registry/cargo/trusted-token.mts') &&
      specifier === '../../http-request.mts'
    ) {
      return { shortCircuit: true, url: 'mock:cli-http-request' }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const runWithMock = (
    args: readonly string[],
    envOverrides: Record<string, string | undefined> = {},
  ) => {
    const env: NodeJS.ProcessEnv = { ...process.env }
    for (const [key, value] of Object.entries(envOverrides)) {
      if (value === undefined) {
        delete env[key]
      } else {
        env[key] = value
      }
    }
    return spawnSync(
      process.execPath,
      ['--import', preloadPath, SCRIPT_PATH, ...args],
      { encoding: 'utf8', env },
    )
  }

  // --ensure-owner success (with --url flag)
  const ensureOk = runWithMock(
    ['--url', 'https://registry.example.test', '--ensure-owner', 'demo-crate'],
    { MOCK_HAS_OWNER: '1' },
  )
  assert.equal(ensureOk.status, 0, ensureOk.stderr)

  // --ensure-owner failure (with --flag=value syntax)
  const ensureFail = runWithMock(
    ['--url=https://registry.example.test', '--ensure-owner=demo-crate'],
    { MOCK_HAS_OWNER: '0' },
  )
  assert.equal(ensureFail.status, 1)
  assert.match(ensureFail.stderr, /missing the required team owner/)

  // --revoke with no CRATES_IO_TOKEN
  const revokeEmpty = runWithMock(['--revoke'], {
    CRATES_IO_TOKEN: undefined,
  })
  assert.equal(revokeEmpty.status, 0, revokeEmpty.stderr)
  assert.match(revokeEmpty.stdout, /nothing to revoke\./)

  // --revoke success
  const revokeOk = runWithMock(['--revoke'], {
    CRATES_IO_TOKEN: 'cio_cli_secret',
    MOCK_REVOKE_FAIL: '0',
  })
  assert.equal(revokeOk.status, 0, revokeOk.stderr)
  assert.match(revokeOk.stdout, /revoking at https:\/\/crates\.io\./)

  // --revoke failure warns and still exits 0
  const revokeWarn = runWithMock(['--revoke'], {
    CRATES_IO_TOKEN: 'cio_cli_secret',
    MOCK_REVOKE_FAIL: '1',
  })
  assert.equal(revokeWarn.status, 0, revokeWarn.stderr)
  assert.match(revokeWarn.stderr, /revoke failed; the token expires on its own/)

  // Default mint mode with GITHUB_OUTPUT
  const githubOutput = path.join(dir, 'github_output.txt')
  writeFileSync(githubOutput, '')
  const mintWithOutput = runWithMock([], {
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'runner-tok',
    ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc.example.test/token?sig=1',
    GITHUB_OUTPUT: githubOutput,
  })
  assert.equal(mintWithOutput.status, 0, mintWithOutput.stderr)
  assert.match(mintWithOutput.stdout, /::add-mask::cio_cli_secret/)
  assert.equal(readFileSync(githubOutput, 'utf8'), 'token=cio_cli_secret\n')

  // Default mint mode without GITHUB_OUTPUT
  const mintWithoutOutput = runWithMock([], {
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'runner-tok',
    ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc.example.test/token?sig=1',
    GITHUB_OUTPUT: undefined,
  })
  assert.equal(mintWithoutOutput.status, 0, mintWithoutOutput.stderr)
  assert.match(mintWithoutOutput.stdout, /::add-mask::cio_cli_secret/)
})
