import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface MockHttpResponse {
  ok: boolean
  status: number
  json: <T>() => T
}

interface GoSharedMockState {
  httpCalls: Array<{ options: unknown; url: string }>
  httpRequest: (url: string, options?: unknown) => Promise<MockHttpResponse>
}

const MOCK_KEY = Symbol.for('vowen.test.registryGoSharedMocks')
const defaultHttpHandler = async (): Promise<MockHttpResponse> => ({
  ok: false,
  status: 404,
  json: () => ({}) as never,
})

const mockState: GoSharedMockState = {
  httpCalls: [],
  httpRequest: defaultHttpHandler,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const resolveUrl = (rel: string): string =>
  pathToFileURL(fileURLToPath(new URL(rel, import.meta.url))).href

const SHARED_URL = resolveUrl(
  '../../../../../.vowen/scripts/registry/go/shared.mts',
)
const HTTP_REQUEST_URL = resolveUrl(
  '../../../../../.vowen/scripts/http-request.mts',
)

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SHARED_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === HTTP_REQUEST_URL) {
        return { shortCircuit: true, url: 'mock:go-shared-http-request' }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:go-shared-http-request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registryGoSharedMocks')]
          export function httpRequest(url, options) {
            state.httpCalls.push({ options, url })
            return state.httpRequest(url, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  DEFAULT_VERIFY_INITIAL_DELAY_MS,
  DEFAULT_VERIFY_MAX_ATTEMPTS,
  PUBLIC_GO_PROXY,
  VERIFY_MAX_DELAY_MS,
  buildModuleTag,
  canonicalVersion,
  escapeModulePath,
  fetchProxyInfo,
  isValidReleaseTag,
  majorSuffixError,
  parseModuleDirective,
  parseReleaseTag,
  proxyInfoUrl,
  verifyModuleAvailable,
  versionMajor,
} = await import('../../../../../.vowen/scripts/registry/go/shared.mts')

test.after(() => {
  hooks.deregister()
})

test('exports canonical constants and escapeModulePath helper', () => {
  assert.equal(PUBLIC_GO_PROXY, 'https://proxy.golang.org')
  assert.equal(DEFAULT_VERIFY_MAX_ATTEMPTS, 8)
  assert.equal(DEFAULT_VERIFY_INITIAL_DELAY_MS, 5000)
  assert.equal(VERIFY_MAX_DELAY_MS, 60_000)
  assert.equal(
    escapeModulePath('github.com/SocketDev/Mod'),
    'github.com/!socket!dev/!mod',
  )
})

test('canonicalVersion and versionMajor parse plain semver cores', () => {
  assert.equal(canonicalVersion('1.2.3'), 'v1.2.3')
  assert.equal(canonicalVersion('  v0.10.20  '), 'v0.10.20')
  assert.equal(canonicalVersion('1.2'), undefined)
  assert.equal(canonicalVersion('v1.2.3-rc.1'), undefined)
  assert.equal(canonicalVersion(''), undefined)

  assert.equal(versionMajor('v0.1.0'), 0)
  assert.equal(versionMajor(' 2.3.4 '), 2)
  assert.equal(versionMajor('v1.2'), undefined)
  assert.equal(versionMajor('nope'), undefined)
})

test('isValidReleaseTag and parseReleaseTag handle root and nested module tags', () => {
  assert.equal(isValidReleaseTag('v1.2.3'), true)
  assert.equal(isValidReleaseTag('pkg/sub/v2.0.1'), true)
  assert.equal(isValidReleaseTag('1.2.3'), false)
  assert.equal(isValidReleaseTag('/v1.2.3'), false)
  assert.equal(isValidReleaseTag('pkg/v1.2'), false)
  assert.equal(isValidReleaseTag('v1.2.3-alpha'), false)

  assert.deepEqual(parseReleaseTag('v1.2.3'), {
    prefix: '',
    version: 'v1.2.3',
    major: 1,
  })
  assert.deepEqual(parseReleaseTag('packages/core/v3.4.5'), {
    prefix: 'packages/core',
    version: 'v3.4.5',
    major: 3,
  })
  assert.equal(parseReleaseTag('not-a-tag'), undefined)
})

test('buildModuleTag normalizes subdir paths and rejects non-semver versions', () => {
  assert.equal(buildModuleTag('.', '1.2.3'), 'v1.2.3')
  assert.equal(buildModuleTag('', 'v1.2.3'), 'v1.2.3')
  assert.equal(buildModuleTag('./sub/', '1.2.3'), 'sub/v1.2.3')
  assert.equal(buildModuleTag('a/b///', 'v2.0.0'), 'a/b/v2.0.0')
  assert.equal(buildModuleTag('sub', 'v1.2.3-beta'), undefined)
})

test('majorSuffixError enforces Go semantic import versioning rules', () => {
  assert.equal(majorSuffixError('github.com/org/mod', 0), undefined)
  assert.equal(majorSuffixError('github.com/org/mod', 1), undefined)
  assert.match(
    majorSuffixError('github.com/org/mod/v1', 1) ?? '',
    /v0\/v1 release must NOT carry a \/vN suffix/,
  )
  assert.match(
    majorSuffixError('github.com/org/mod/v2', 0) ?? '',
    /v0\/v1 release must NOT carry a \/vN suffix/,
  )

  assert.equal(majorSuffixError('github.com/org/mod/v2', 2), undefined)
  assert.match(
    majorSuffixError('github.com/org/mod', 2) ?? '',
    /v2 release requires the module path to end with \/v2/,
  )
  assert.match(
    majorSuffixError('github.com/org/mod/v3', 2) ?? '',
    /v2 release requires the module path to end with \/v2/,
  )
})

test('parseModuleDirective and proxyInfoUrl extract module paths and escape proxy URLs', () => {
  assert.equal(
    parseModuleDirective(
      '// header\n  module github.com/SocketDev/X/v2 // c\n',
    ),
    'github.com/SocketDev/X/v2',
  )
  assert.equal(parseModuleDirective('go 1.22\n'), undefined)

  assert.equal(
    proxyInfoUrl(
      'https://proxy.golang.org///',
      'github.com/SocketDev/X',
      'v1.2.3',
    ),
    'https://proxy.golang.org/github.com/!socket!dev/!x/@v/v1.2.3.info',
  )
})

test('fetchProxyInfo handles 200, 404, 410, and unexpected status codes', async t => {
  t.after(() => {
    mockState.httpCalls = []
    mockState.httpRequest = defaultHttpHandler
  })

  mockState.httpRequest = async () => ({
    ok: true,
    status: 200,
    json: <T,>() => ({ Version: 'v1.2.3', Time: '2026-01-01T00:00:00Z' }) as T,
  })
  const okResult = await fetchProxyInfo(
    'https://proxy.golang.org/x/@v/v1.2.3.info',
  )
  assert.deepEqual(okResult, {
    found: true,
    info: { Version: 'v1.2.3', Time: '2026-01-01T00:00:00Z' },
  })
  assert.deepEqual(mockState.httpCalls[0], {
    options: { timeout: 30_000 },
    url: 'https://proxy.golang.org/x/@v/v1.2.3.info',
  })

  for (const status of [404, 410]) {
    mockState.httpRequest = async () => ({
      ok: false,
      status,
      json: () => ({}) as never,
    })
    assert.deepEqual(
      await fetchProxyInfo('https://proxy.golang.org/x/@v/v1.2.3.info'),
      { found: false },
    )
  }

  mockState.httpRequest = async () => ({
    ok: false,
    status: 500,
    json: () => ({}) as never,
  })
  await assert.rejects(
    () => fetchProxyInfo('https://proxy.golang.org/x/@v/v1.2.3.info'),
    /proxy returned 500 for https:\/\/proxy\.golang\.org\/x\/@v\/v1\.2\.3\.info/,
  )
})

test('verifyModuleAvailable uses default fetcher and sleep when omitted', async t => {
  t.after(() => {
    mockState.httpCalls = []
    mockState.httpRequest = defaultHttpHandler
  })

  let callCount = 0
  mockState.httpRequest = async () => {
    callCount += 1
    if (callCount === 1) {
      return { ok: false, status: 404, json: () => ({}) as never }
    }
    return {
      ok: true,
      status: 200,
      json: <T,>() => ({ Version: 'v1.2.3' }) as T,
    }
  }

  const retried = await verifyModuleAvailable({
    modulePath: 'github.com/SocketDev/Mod',
    version: 'v1.2.3',
    initialDelayMs: 1,
    maxAttempts: 2,
  })
  assert.equal(retried.ok, true)
  assert.equal(retried.attempts, 2)
  assert.match(retried.detail, /github\.com\/SocketDev\/Mod@v1\.2\.3 resolved/)

  // Also cover all default options (proxyBase, fetchInfo, sleep, maxAttempts, initialDelayMs).
  const immediate = await verifyModuleAvailable({
    modulePath: 'github.com/org/mod',
    version: 'v1.2.3',
  })
  assert.equal(immediate.ok, true)
  assert.equal(immediate.attempts, 1)
})

test('verifyModuleAvailable handles backoff capping, version mismatch, errors, and zero attempts', async () => {
  const sleepDelays: number[] = []
  let attempt = 0
  const responses = [
    { found: false },
    { found: true, info: { Version: 'v0.0.0-pseudo' } },
    { found: true, info: {} },
    { found: true, info: { Version: 'v2.0.0' } },
  ]
  const okAfterRetries = await verifyModuleAvailable({
    modulePath: 'github.com/org/mod/v2',
    version: 'v2.0.0',
    proxyBase: 'https://proxy.example.test',
    initialDelayMs: 40_000,
    maxAttempts: 5,
    fetchInfo: async () => responses[attempt++]!,
    sleep: async ms => {
      sleepDelays.push(ms)
    },
  })
  assert.equal(okAfterRetries.ok, true)
  assert.equal(okAfterRetries.attempts, 4)
  assert.deepEqual(sleepDelays, [40_000, 60_000, 60_000])

  const mismatchFail = await verifyModuleAvailable({
    modulePath: 'github.com/org/mod',
    version: 'v1.0.0',
    maxAttempts: 1,
    fetchInfo: async () => ({ found: true, info: {} }),
    sleep: async () => {},
  })
  assert.equal(mismatchFail.ok, false)
  assert.equal(mismatchFail.attempts, 1)
  assert.match(
    mismatchFail.detail,
    /proxy resolved '<none>', expected 'v1\.0\.0'/,
  )

  let errTurn = 0
  const errorFail = await verifyModuleAvailable({
    modulePath: 'github.com/org/mod',
    version: 'v1.0.0',
    maxAttempts: 2,
    initialDelayMs: 1,
    fetchInfo: async () => {
      errTurn += 1
      if (errTurn === 1) {
        throw new Error('upstream 502')
      }
      throw 'raw failure'
    },
    sleep: async () => {},
  })
  assert.equal(errorFail.ok, false)
  assert.equal(errorFail.attempts, 2)
  assert.match(errorFail.detail, /proxy read error: raw failure/)

  const zeroAttempts = await verifyModuleAvailable({
    modulePath: 'github.com/org/mod',
    version: 'v1.0.0',
    maxAttempts: 0,
    fetchInfo: async () => ({ found: true, info: { Version: 'v1.0.0' } }),
    sleep: async () => {},
  })
  assert.equal(zeroAttempts.ok, false)
  assert.equal(zeroAttempts.attempts, 0)
  assert.match(zeroAttempts.detail, /not indexed yet at/)
})
