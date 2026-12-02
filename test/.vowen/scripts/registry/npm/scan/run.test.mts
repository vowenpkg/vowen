import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type {
  ApiResult,
  VowenApiClient,
} from '../../../../../.vowen/scripts/registry/npm/scan/api-client.mts'
import type * as RunModule from '../../../../../.vowen/scripts/registry/npm/scan/run.mts'
import type { ThreatScanResult } from '../../../../../.vowen/scripts/registry/npm/threat-scan.mts'

interface LogEntry {
  level: 'fail' | 'log' | 'warn'
  message: string
}

interface MockState {
  acquireOAuthImpl?:
    | ((options: {
        env: NodeJS.ProcessEnv
        openUrl?: ((url: string) => void | Promise<void>) | undefined
      }) => Promise<string | undefined>)
    | undefined
  browserAuthImpl?:
    | ((
        taskName: string,
        run: (open: (url: string) => Promise<void>) => Promise<unknown>,
        options: { allowedOrigins: readonly string[] },
      ) => Promise<unknown>)
    | undefined
  defaultPackTarballImpl?:
    | ((name: string, version: string) => Promise<string | undefined>)
    | undefined
  logs: LogEntry[]
  passwordImpl?:
    | ((config: { message: string }) => Promise<string | undefined>)
    | undefined
  runCaptureImpl?:
    | ((
        cmd: string,
        args: string[],
        cwd: string,
      ) => Promise<{ code: number; stdout: string }>)
    | undefined
  sleepCalls: number[]
  sleepImpl?: ((ms: number) => Promise<void>) | undefined
}

const MOCK_KEY = Symbol.for('vowen.registry.npm.scan.run.test.mocks')
const mockState: MockState = {
  logs: [],
  sleepCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const RUN_PATH = path.resolve(
  process.cwd(),
  '.vowen/scripts/registry/npm/scan/run.mts',
)
const RUN_URL = pathToFileURL(RUN_PATH).href

const SHARED_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/registry/shared.mts'),
).href
const OAUTH_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/registry/vowen-oauth.mts'),
).href
const PACK_URL = pathToFileURL(
  path.resolve(
    process.cwd(),
    '.vowen/scripts/registry/npm/default-pack-tarball.mts',
  ),
).href
const HELPERS_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/registry/npm/vowen-helpers.mts'),
).href
const TIMERS_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/promises/timers.mts'),
).href
const AUTH_NAV_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/ai/browser/auth-navigation.mts'),
).href

const MOCK_SPECIFIERS = new Map<string, string>([
  [SHARED_URL, 'mock:npm-scan-run/shared'],
  [OAUTH_URL, 'mock:npm-scan-run/oauth'],
  [PACK_URL, 'mock:npm-scan-run/pack'],
  [HELPERS_URL, 'mock:npm-scan-run/helpers'],
  [TIMERS_URL, 'mock:npm-scan-run/timers'],
  [AUTH_NAV_URL, 'mock:npm-scan-run/auth-nav'],
])

const MOCK_SOURCES: Record<string, string> = {
  'mock:npm-scan-run/shared': `
import * as real from '${SHARED_URL}'
const state = globalThis[Symbol.for('vowen.registry.npm.scan.run.test.mocks')]
export const rootPath = real.rootPath
export const logger = {
  log(message) {
    state.logs.push({ level: 'log', message: String(message) })
  },
  warn(message) {
    state.logs.push({ level: 'warn', message: String(message) })
  },
  fail(message) {
    state.logs.push({ level: 'fail', message: String(message) })
  },
}
export async function runCapture(cmd, args, cwd) {
  if (state.runCaptureImpl) {
    return await state.runCaptureImpl(cmd, args, cwd)
  }
  return await real.runCapture(cmd, args, cwd)
}
`,
  'mock:npm-scan-run/oauth': `
import * as real from '${OAUTH_URL}'
const state = globalThis[Symbol.for('vowen.registry.npm.scan.run.test.mocks')]
export const resolveVowenOAuthSettings = real.resolveVowenOAuthSettings
export const socketOAuthConfigured = real.socketOAuthConfigured
export async function acquireVowenTokenViaOAuth(options) {
  if (state.acquireOAuthImpl) {
    return await state.acquireOAuthImpl(options)
  }
  return await real.acquireVowenTokenViaOAuth(options)
}
`,
  'mock:npm-scan-run/pack': `
import * as real from '${PACK_URL}'
const state = globalThis[Symbol.for('vowen.registry.npm.scan.run.test.mocks')]
export async function defaultPackTarball(name, version, options) {
  if (state.defaultPackTarballImpl) {
    return await state.defaultPackTarballImpl(name, version, options)
  }
  return await real.defaultPackTarball(name, version, options)
}
`,
  'mock:npm-scan-run/helpers': `
import * as real from '${HELPERS_URL}'
const state = globalThis[Symbol.for('vowen.registry.npm.scan.run.test.mocks')]
export const getVowenApiToken = real.getVowenApiToken
export const pRetry = real.pRetry
export async function password(config) {
  if (state.passwordImpl) {
    return await state.passwordImpl(config)
  }
  return await real.password(config)
}
`,
  'mock:npm-scan-run/timers': `
const state = globalThis[Symbol.for('vowen.registry.npm.scan.run.test.mocks')]
export async function sleep(ms) {
  state.sleepCalls.push(ms)
  if (state.sleepImpl) {
    return await state.sleepImpl(ms)
  }
}
`,
  'mock:npm-scan-run/auth-nav': `
import * as real from '${AUTH_NAV_URL}'
const state = globalThis[Symbol.for('vowen.registry.npm.scan.run.test.mocks')]
export async function withBrowserAuthNavigation(taskName, run, options) {
  if (state.browserAuthImpl) {
    return await state.browserAuthImpl(taskName, run, options)
  }
  return await real.withBrowserAuthNavigation(taskName, run, options)
}
`,
}

registerHooks({
  load(url, context, nextLoad) {
    const source = MOCK_SOURCES[url]
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === RUN_URL) {
      const resolved = nextResolve(specifier, context)
      const mockUrl = MOCK_SPECIFIERS.get(resolved.url)
      if (mockUrl) {
        return { shortCircuit: true, url: mockUrl }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const runMod = (await import(RUN_URL)) as typeof RunModule
const {
  VOWEN_TOKEN_ENV_VAR,
  acquireVowenScanToken,
  createStagedArchiveScan,
  isNpmBlockingMalwareAlert,
  isResolvedPolicyAlert,
  isTransientNpmScanRead,
  npmBlockingMalwareAlerts,
  openVowenScanTokenPage,
  preflightVowenScanAuth,
  readFullScanEvidence,
  readStagedTarballShasum,
  resolveBoundScanTarball,
  resolveVowenApiToken,
  resolveVowenScanOrgSlug,
  retryNpmScanRead,
  runThreatLeg,
  scanRefused,
  scanStagedEntry,
  scanStagedEntryDetailed,
  streamFullScanAttempt,
  summarizeResolvedPolicyAlerts,
} = runMod

function resetMocks(t: test.TestContext): void {
  mockState.acquireOAuthImpl = undefined
  mockState.browserAuthImpl = undefined
  mockState.defaultPackTarballImpl = undefined
  mockState.logs = []
  mockState.passwordImpl = undefined
  mockState.runCaptureImpl = undefined
  mockState.sleepCalls = []
  mockState.sleepImpl = undefined
  t.after(() => {
    mockState.acquireOAuthImpl = undefined
    mockState.browserAuthImpl = undefined
    mockState.defaultPackTarballImpl = undefined
    mockState.logs = []
    mockState.passwordImpl = undefined
    mockState.runCaptureImpl = undefined
    mockState.sleepCalls = []
    mockState.sleepImpl = undefined
  })
}

function setEnvTemp(
  t: test.TestContext,
  overrides: Record<string, string | undefined>,
): void {
  const previous = new Map<string, string | undefined>()
  for (const key of Object.keys(overrides)) {
    previous.set(key, process.env[key])
    const value = overrides[key]
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  t.after(() => {
    for (const [key, value] of previous.entries()) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  })
}

function makeTempDir(t: test.TestContext, prefix = 'vowen-scan-run-'): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function ndjsonStream(
  lines: unknown[],
  withDestroy = true,
): AsyncIterable<Buffer> & { destroy?: () => void } {
  const body = `${lines.map(line => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n')}\n`
  const stream: AsyncIterable<Buffer> & { destroy?: () => void } = {
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(body, 'utf8')
    },
  }
  if (withDestroy) {
    stream.destroy = () => undefined
  }
  return stream
}

function makeFakeApi(
  overrides: Partial<{
    createOrgFullScanFromArchive: VowenApiClient['createOrgFullScanFromArchive']
    getQuota: VowenApiClient['getQuota']
    listOrganizations: VowenApiClient['listOrganizations']
    streamFullScan: VowenApiClient['streamFullScan']
  }> = {},
): VowenApiClient {
  return {
    createOrgFullScanFromArchive:
      overrides.createOrgFullScanFromArchive ??
      (async () => ({ success: true, status: 201, data: { id: 'scan-1' } })),
    getQuota:
      overrides.getQuota ??
      (async () => ({ success: true, status: 200, data: { quota: 100 } })),
    listOrganizations:
      overrides.listOrganizations ??
      (async () => ({
        success: true,
        status: 200,
        data: { organizations: { one: { slug: 'acme' } } },
      })),
    streamFullScan:
      overrides.streamFullScan ??
      (async () => ({
        success: true,
        status: 200,
        data: {
          rawResponse: ndjsonStream([
            { name: 'pkg', version: '1.0.0', alerts: [] },
          ]) as never,
        },
      })),
  } as unknown as VowenApiClient
}

test('openVowenScanTokenPage collects allowed origins with and without OAuth settings', async t => {
  resetMocks(t)
  const calls: Array<{
    allowedOrigins: readonly string[]
    taskName: string
  }> = []
  mockState.browserAuthImpl = async (taskName, run, options) => {
    calls.push({ allowedOrigins: options.allowedOrigins, taskName })
    return await run(async () => undefined)
  }

  setEnvTemp(t, {
    VOWEN_OAUTH_CLI_CLIENT_ID: undefined,
    VOWEN_OAUTH_ISSUER: undefined,
  })
  const first = await openVowenScanTokenPage(async open => {
    await open('https://socket.dev/dashboard')
    return 'without-oauth'
  })
  assert.equal(first, 'without-oauth')
  assert.deepEqual(calls[0], {
    allowedOrigins: ['https://socket.dev'],
    taskName: 'socket-scan',
  })

  setEnvTemp(t, {
    VOWEN_OAUTH_CLI_CLIENT_ID: 'client-123',
    VOWEN_OAUTH_ISSUER: 'https://auth.vowen.example/oauth',
  })
  const second = await openVowenScanTokenPage(async () => 'with-oauth')
  assert.equal(second, 'with-oauth')
  assert.deepEqual(calls[1], {
    allowedOrigins: ['https://socket.dev', 'https://auth.vowen.example'],
    taskName: 'socket-scan',
  })
})

test('resolveVowenApiToken reads custom env objects and process.env defaults', t => {
  setEnvTemp(t, {
    SOCKET_API_KEY: undefined,
    [VOWEN_TOKEN_ENV_VAR]: 'proc-token',
  })
  assert.equal(resolveVowenApiToken(), 'proc-token')
  assert.equal(
    resolveVowenApiToken({ resolveDefault: () => 'custom-default' }),
    'custom-default',
  )
  assert.equal(
    resolveVowenApiToken({ env: { [VOWEN_TOKEN_ENV_VAR]: 'env-token' } }),
    'env-token',
  )
  assert.equal(
    resolveVowenApiToken({ env: { [VOWEN_TOKEN_ENV_VAR]: '' } }),
    undefined,
  )
  assert.equal(resolveVowenApiToken({ env: {} }), undefined)
})

test('acquireVowenScanToken handles env, OAuth success/failure, interactive paste, and failure', async t => {
  resetMocks(t)

  assert.equal(
    await acquireVowenScanToken({
      env: { [VOWEN_TOKEN_ENV_VAR]: 'direct-token' },
      interactive: false,
    }),
    'direct-token',
  )

  mockState.acquireOAuthImpl = async () => 'oauth-token'
  assert.equal(
    await acquireVowenScanToken({
      env: {
        VOWEN_OAUTH_CLI_CLIENT_ID: 'client-1',
        VOWEN_OAUTH_ISSUER: 'https://auth.example.com',
      },
      interactive: false,
    }),
    'oauth-token',
  )

  mockState.acquireOAuthImpl = async () => {
    throw new Error('oauth failed')
  }
  const openedUrls: string[] = []
  assert.equal(
    await acquireVowenScanToken({
      env: {
        VOWEN_OAUTH_CLI_CLIENT_ID: 'client-1',
        VOWEN_OAUTH_ISSUER: 'https://auth.example.com',
      },
      interactive: true,
      openUrl: url => {
        openedUrls.push(url)
      },
      promptForToken: async () => '  pasted-token  ',
    }),
    'pasted-token',
  )
  assert.equal(openedUrls.length, 1)
  assert.equal(
    mockState.logs.some(
      entry => entry.level === 'warn' && entry.message.includes('oauth failed'),
    ),
    true,
  )

  mockState.acquireOAuthImpl = undefined
  const browserOpens: string[] = []
  mockState.browserAuthImpl = async (_name, run) =>
    await run(async url => {
      browserOpens.push(url)
    })
  mockState.passwordImpl = async () => '  masked-token  '
  assert.equal(
    await acquireVowenScanToken({
      env: {},
      interactive: true,
    }),
    'masked-token',
  )
  assert.equal(browserOpens.length, 1)

  mockState.passwordImpl = async () => undefined
  assert.equal(
    await acquireVowenScanToken({
      env: {},
      interactive: true,
    }),
    undefined,
  )
  assert.equal(
    mockState.logs.some(
      entry =>
        entry.level === 'fail' &&
        entry.message.includes('Scan gate: no Socket API token.'),
    ),
    true,
  )

  assert.equal(
    await acquireVowenScanToken({
      env: {},
      interactive: false,
    }),
    undefined,
  )
})

test('resolveVowenScanOrgSlug handles overrides, errors, empty/multiple orgs, and single org', async t => {
  resetMocks(t)

  assert.equal(
    await resolveVowenScanOrgSlug({
      api: makeFakeApi(),
      env: { VOWEN_ORG_SLUG: 'forced-org' },
    }),
    'forced-org',
  )

  assert.equal(
    await resolveVowenScanOrgSlug({
      api: makeFakeApi({
        listOrganizations: async () => {
          throw new Error('network down')
        },
      }),
      env: {},
    }),
    undefined,
  )
  assert.equal(
    mockState.logs.some(entry =>
      entry.message.includes('could not list organizations (network down)'),
    ),
    true,
  )

  assert.equal(
    await resolveVowenScanOrgSlug({
      api: makeFakeApi({
        listOrganizations: async () => ({ success: false, status: 500 }),
      }),
      env: {},
    }),
    undefined,
  )

  assert.equal(
    await resolveVowenScanOrgSlug({
      api: makeFakeApi({
        listOrganizations: async () => ({
          success: true,
          status: 200,
          data: { organizations: { a: {}, b: { slug: '' } } },
        }),
      }),
      env: {},
    }),
    undefined,
  )
  assert.equal(
    mockState.logs.some(entry =>
      entry.message.includes('no orgs on this token'),
    ),
    true,
  )

  assert.equal(
    await resolveVowenScanOrgSlug({
      api: makeFakeApi({
        listOrganizations: async () => ({
          success: true,
          status: 200,
          data: {
            organizations: {
              one: { slug: 'alpha' },
              two: { slug: 'beta' },
            },
          },
        }),
      }),
      env: {},
    }),
    undefined,
  )
  assert.equal(
    mockState.logs.some(entry =>
      entry.message.includes('multiple orgs (alpha, beta)'),
    ),
    true,
  )

  assert.equal(
    await resolveVowenScanOrgSlug({
      api: makeFakeApi(),
      env: {},
    }),
    'acme',
  )
})

test('preflightVowenScanAuth handles missing token, quota failures, org failures, and default apiFactory', async t => {
  resetMocks(t)

  setEnvTemp(t, {
    SOCKET_API_KEY: undefined,
    [VOWEN_TOKEN_ENV_VAR]: undefined,
    VOWEN_OAUTH_CLI_CLIENT_ID: undefined,
    VOWEN_OAUTH_ISSUER: undefined,
  })
  assert.equal(
    await preflightVowenScanAuth({ env: {}, interactive: false }),
    undefined,
  )

  assert.equal(
    await preflightVowenScanAuth({
      apiFactory: () =>
        makeFakeApi({
          getQuota: async () => {
            throw new Error('timeout')
          },
        }),
      env: { [VOWEN_TOKEN_ENV_VAR]: 'tok' },
      interactive: false,
    }),
    undefined,
  )
  assert.equal(
    mockState.logs.some(entry =>
      entry.message.includes('GET /quota (timeout)'),
    ),
    true,
  )

  assert.equal(
    await preflightVowenScanAuth({
      apiFactory: () =>
        makeFakeApi({
          getQuota: async () => ({ success: false, status: 401 }),
        }),
      env: { [VOWEN_TOKEN_ENV_VAR]: 'tok' },
      interactive: false,
    }),
    undefined,
  )
  assert.equal(
    mockState.logs.some(entry =>
      entry.message.includes('Socket API token was rejected'),
    ),
    true,
  )

  assert.equal(
    await preflightVowenScanAuth({
      apiFactory: () =>
        makeFakeApi({
          listOrganizations: async () => ({
            success: true,
            status: 200,
            data: { organizations: {} },
          }),
        }),
      env: { [VOWEN_TOKEN_ENV_VAR]: 'tok' },
      interactive: false,
    }),
    undefined,
  )

  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const url = String(input)
    if (url.endsWith('/quota')) {
      return Response.json({ quota: 50 })
    }
    if (url.endsWith('/organizations')) {
      return Response.json({ organizations: { primary: { slug: 'my-org' } } })
    }
    throw new Error(`Unexpected URL: ${url}`)
  })
  setEnvTemp(t, { [VOWEN_TOKEN_ENV_VAR]: 'default-factory-tok' })
  const context = await preflightVowenScanAuth({ interactive: false })
  assert.ok(context)
  assert.equal(context.orgSlug, 'my-org')
})

test('policy alert helpers classify and summarize resolved policy alerts', () => {
  assert.equal(
    isNpmBlockingMalwareAlert({ action: 'error', type: 'malware' }),
    true,
  )
  assert.equal(
    isNpmBlockingMalwareAlert({ action: 'warn', type: 'gptMalware' }),
    true,
  )
  assert.equal(
    isNpmBlockingMalwareAlert({ action: 'ignore', type: 'malware' }),
    false,
  )
  assert.equal(
    isNpmBlockingMalwareAlert({ action: 'error', type: 'cve' }),
    false,
  )

  assert.equal(isResolvedPolicyAlert(null), false)
  assert.equal(isResolvedPolicyAlert('bad'), false)
  assert.equal(isResolvedPolicyAlert({ action: 'error', type: '' }), false)
  assert.equal(isResolvedPolicyAlert({ action: 'block', type: 'cve' }), false)
  assert.equal(
    isResolvedPolicyAlert({ action: 'monitor', type: 'license' }),
    true,
  )

  assert.equal(summarizeResolvedPolicyAlerts([null as never]), undefined)
  assert.equal(
    summarizeResolvedPolicyAlerts([{ name: 'a', version: '1.0.0' }]),
    undefined,
  )
  assert.equal(
    summarizeResolvedPolicyAlerts([
      {
        name: 'a',
        version: '1.0.0',
        alerts: [{ action: 'unknown', type: 'cve' }],
      },
    ]),
    undefined,
  )

  const summary = summarizeResolvedPolicyAlerts([
    {
      alerts: [
        { action: 'error', severity: 'critical', type: 'malware' },
        { action: 'warn', type: 'gptMalware' },
        { action: 'ignore', severity: 'low', type: 'deprecated' },
        { action: 'monitor', severity: 'medium', type: 'network' },
      ],
    },
  ])
  assert.deepEqual(summary, {
    alerts: [
      {
        action: 'error',
        artifact: '<unnamed>@?',
        severity: 'critical',
        type: 'malware',
      },
      {
        action: 'warn',
        artifact: '<unnamed>@?',
        severity: 'unknown',
        type: 'gptMalware',
      },
      {
        action: 'ignore',
        artifact: '<unnamed>@?',
        severity: 'low',
        type: 'deprecated',
      },
      {
        action: 'monitor',
        artifact: '<unnamed>@?',
        severity: 'medium',
        type: 'network',
      },
    ],
    error: [
      {
        action: 'error',
        artifact: '<unnamed>@?',
        severity: 'critical',
        type: 'malware',
      },
    ],
    total: 4,
    warn: [
      {
        action: 'warn',
        artifact: '<unnamed>@?',
        severity: 'unknown',
        type: 'gptMalware',
      },
    ],
  })
  assert.deepEqual(npmBlockingMalwareAlerts(summary!), [
    {
      action: 'error',
      artifact: '<unnamed>@?',
      severity: 'critical',
      type: 'malware',
    },
    {
      action: 'warn',
      artifact: '<unnamed>@?',
      severity: 'unknown',
      type: 'gptMalware',
    },
  ])
})

test('readStagedTarballShasum and resolveBoundScanTarball verify tarball bytes', async t => {
  resetMocks(t)
  const dir = makeTempDir(t)
  const tarballPath = path.join(dir, 'pkg.tgz')
  writeFileSync(tarballPath, 'tarball-bytes')
  const expectedSha1 = crypto
    .createHash('sha1')
    .update('tarball-bytes')
    .digest('hex')

  assert.equal(await readStagedTarballShasum(tarballPath), expectedSha1)
  assert.equal(
    await readStagedTarballShasum(path.join(dir, 'missing.tgz')),
    undefined,
  )

  const missingResult = await resolveBoundScanTarball({
    expectedShasum: undefined,
    name: 'pkg',
    packTarball: async () => undefined,
    version: '1.0.0',
  })
  assert.deepEqual(
    missingResult.refusal,
    scanRefused(
      'no tarball to scan for pkg@1.0.0 — every artifact source came up empty',
    ),
  )

  const unreadableResult = await resolveBoundScanTarball({
    expectedShasum: expectedSha1,
    name: 'pkg',
    packTarball: async () => path.join(dir, 'gone.tgz'),
    version: '1.0.0',
  })
  assert.equal(unreadableResult.refusal?.detail.includes('<unreadable>'), true)

  const mismatchResult = await resolveBoundScanTarball({
    expectedShasum: '0000000000000000000000000000000000000000',
    name: 'pkg',
    packTarball: async () => tarballPath,
    version: '1.0.0',
  })
  assert.equal(
    mismatchResult.refusal?.detail.includes(
      `staged tarball sha1 ${expectedSha1}; wanted 0000000000000000000000000000000000000000`,
    ),
    true,
  )

  const okWithDigest = await resolveBoundScanTarball({
    expectedShasum: expectedSha1,
    name: 'pkg',
    packTarball: async () => tarballPath,
    version: '1.0.0',
  })
  assert.deepEqual(okWithDigest, { tarballPath })

  const okNoDigest = await resolveBoundScanTarball({
    expectedShasum: undefined,
    name: 'pkg',
    packTarball: async () => tarballPath,
    version: '1.0.0',
  })
  assert.deepEqual(okNoDigest, { tarballPath })
})

test('createStagedArchiveScan handles success, missing id, API errors, and exceptions', async t => {
  resetMocks(t)
  const baseConfig = {
    entryLabel: 'pkg@1.0.0',
    tarballPath: '/tmp/pkg.tgz',
  }

  assert.deepEqual(
    await createStagedArchiveScan({
      ...baseConfig,
      context: { api: makeFakeApi(), orgSlug: 'acme' },
    }),
    { scanId: 'scan-1' },
  )

  const noId = await createStagedArchiveScan({
    ...baseConfig,
    context: {
      api: makeFakeApi({
        createOrgFullScanFromArchive: async () => ({
          success: true,
          status: 201,
          data: {},
        }),
      }),
      orgSlug: 'acme',
    },
  })
  assert.equal(noId.refusal?.detail.includes('returned no scan id'), true)

  const apiErrWithMsg = await createStagedArchiveScan({
    ...baseConfig,
    context: {
      api: makeFakeApi({
        createOrgFullScanFromArchive: async () => ({
          success: false,
          status: 400,
          error: 'invalid tarball',
        }),
      }),
      orgSlug: 'acme',
    },
  })
  assert.equal(apiErrWithMsg.refusal?.detail.includes('(status 400)'), true)
  assert.equal(
    mockState.logs.some(entry => entry.message.includes('invalid tarball')),
    true,
  )

  const apiErrNoMsg = await createStagedArchiveScan({
    ...baseConfig,
    context: {
      api: makeFakeApi({
        createOrgFullScanFromArchive: async () => ({
          success: false,
          status: 502,
        }),
      }),
      orgSlug: 'acme',
    },
  })
  assert.equal(apiErrNoMsg.refusal?.detail.includes('(status 502)'), true)

  const threw = await createStagedArchiveScan({
    ...baseConfig,
    context: {
      api: makeFakeApi({
        createOrgFullScanFromArchive: async () => {
          throw new Error('upload aborted')
        },
      }),
      orgSlug: 'acme',
    },
  })
  assert.equal(threw.refusal?.detail.includes('upload aborted'), true)
})

test('isTransientNpmScanRead and retryNpmScanRead classify and retry transient errors', async () => {
  assert.equal(isTransientNpmScanRead(null), false)
  assert.equal(isTransientNpmScanRead('nope'), false)
  for (const status of [408, 429, 500, 503, 599]) {
    assert.equal(isTransientNpmScanRead({ status }), true)
  }
  for (const status of [400, 403, 404, 600]) {
    assert.equal(isTransientNpmScanRead({ status }), false)
  }
  for (const code of [
    'EAI_AGAIN',
    'ECONNRESET',
    'ECONNREFUSED',
    'ETIMEDOUT',
    'UND_ERR_CONNECT_TIMEOUT',
    'UND_ERR_HEADERS_TIMEOUT',
    'UND_ERR_SOCKET',
  ]) {
    assert.equal(isTransientNpmScanRead({ code }), true)
  }
  assert.equal(isTransientNpmScanRead({ code: 'ENOENT' }), false)

  assert.deepEqual(
    await retryNpmScanRead(async () => ({ missingStream: true })),
    { missingStream: true },
  )

  await assert.rejects(
    async () =>
      await retryNpmScanRead(async () => {
        throw new Error('permanent error')
      }),
    /permanent error/u,
  )

  let calls = 0
  const retried = await retryNpmScanRead(
    async () => {
      calls += 1
      return calls === 1 ? { readStatus: 503 } : { missingStream: true }
    },
    {
      retry: async (fn, opts) => {
        try {
          return await fn()
        } catch (err) {
          assert.equal(opts.onRetry?.(1, err, 0), true)
          return await fn()
        }
      },
    },
  )
  assert.deepEqual(retried, { missingStream: true })

  await assert.rejects(
    async () =>
      await retryNpmScanRead(async () => ({ missingStream: true }), {
        retry: async () => undefined,
      }),
    /Vowen scan read was interrupted/u,
  )
})

test('streamFullScanAttempt and readFullScanEvidence handle all scan stream outcomes', async t => {
  resetMocks(t)

  const failedStatus = await streamFullScanAttempt(
    makeFakeApi({
      streamFullScan: async () => ({ success: false, status: 404 }),
    }),
    'acme',
    'scan-1',
  )
  assert.deepEqual(failedStatus, { readStatus: 404 })

  const failedNoStatus = await streamFullScanAttempt(
    makeFakeApi({
      streamFullScan: async () => ({
        success: false,
        status: 'bad' as never,
      }),
    }),
    'acme',
    'scan-1',
  )
  assert.deepEqual(failedNoStatus, { readStatus: undefined })

  const missingStream = await streamFullScanAttempt(
    makeFakeApi({
      streamFullScan: async () => ({ success: true, status: 200, data: {} }),
    }),
    'acme',
    'scan-1',
  )
  assert.deepEqual(missingStream, { missingStream: true })

  let destroyed = false
  const streamWithDestroy = ndjsonStream([
    { name: 'pkg', version: '1.0.0', alerts: [] },
  ])
  streamWithDestroy.destroy = () => {
    destroyed = true
  }
  const parsedWithDestroy = await streamFullScanAttempt(
    makeFakeApi({
      streamFullScan: async () => ({
        success: true,
        status: 200,
        data: { rawResponse: streamWithDestroy as never },
      }),
    }),
    'acme',
    'scan-1',
  )
  assert.equal(destroyed, true)
  assert.equal('artifacts' in parsedWithDestroy, true)

  const parsedNoDestroy = await streamFullScanAttempt(
    makeFakeApi({
      streamFullScan: async () => ({
        success: true,
        status: 200,
        data: {
          rawResponse: ndjsonStream(
            [{ name: 'pkg', version: '1.0.0', alerts: [] }],
            false,
          ) as never,
        },
      }),
    }),
    'acme',
    'scan-1',
  )
  assert.equal('artifacts' in parsedNoDestroy, true)

  const forbidden = await readFullScanEvidence({
    context: {
      api: makeFakeApi({
        streamFullScan: async () => ({ success: false, status: 403 }),
      }),
      orgSlug: 'acme',
    },
    entryLabel: 'pkg@1.0.0',
    scanId: 'scan-403',
  })
  assert.equal(
    forbidden.refusal?.detail,
    'could not read full scan scan-403 for pkg@1.0.0 (status 403); required scope: full-scans:list',
  )

  const noStatusErr = await readFullScanEvidence({
    context: {
      api: makeFakeApi({
        streamFullScan: async () =>
          ({ success: false }) as ApiResult<{ rawResponse?: never }>,
      }),
      orgSlug: 'acme',
    },
    entryLabel: 'pkg@1.0.0',
    scanId: 'scan-nostatus',
  })
  assert.equal(
    noStatusErr.refusal?.detail,
    'could not read full scan scan-nostatus for pkg@1.0.0',
  )

  const missingStreamEvidence = await readFullScanEvidence({
    context: {
      api: makeFakeApi({
        streamFullScan: async () => ({ success: true, status: 200, data: {} }),
      }),
      orgSlug: 'acme',
    },
    entryLabel: 'pkg@1.0.0',
    scanId: 'scan-missing',
  })
  assert.equal(
    missingStreamEvidence.refusal?.detail.includes(
      'no readable response stream',
    ),
    true,
  )

  let pollAttempts = 0
  const polled = await readFullScanEvidence({
    context: {
      api: makeFakeApi({
        streamFullScan: async () => {
          pollAttempts += 1
          return {
            success: true,
            status: 200,
            data: {
              rawResponse: ndjsonStream(
                pollAttempts === 1
                  ? [{ id: 'scan-poll', status: 'processing' }]
                  : [{ name: 'pkg', version: '1.0.0', alerts: [] }],
              ) as never,
            },
          }
        },
      }),
      orgSlug: 'acme',
    },
    entryLabel: 'pkg@1.0.0',
    scanId: 'scan-poll',
  })
  assert.equal(mockState.sleepCalls.length, 1)
  assert.equal(polled.refusal, undefined)

  {
    let nowCalls = 0
    const dateMock = t.mock.method(Date, 'now', () => {
      nowCalls += 1
      return nowCalls === 1 ? 1000 : 1_000_000
    })
    const timedOut = await readFullScanEvidence({
      context: {
        api: makeFakeApi({
          streamFullScan: async () => ({
            success: true,
            status: 200,
            data: {
              rawResponse: ndjsonStream([
                { id: 'scan-timeout', status: 'processing' },
              ]) as never,
            },
          }),
        }),
        orgSlug: 'acme',
      },
      entryLabel: 'pkg@1.0.0',
      scanId: 'scan-timeout',
    })
    dateMock.mock.restore()
    assert.equal(
      timedOut.refusal?.detail,
      'full scan scan-timeout remained processing for pkg@1.0.0',
    )
  }

  const malformedNdjson = await readFullScanEvidence({
    context: {
      api: makeFakeApi({
        streamFullScan: async () => ({
          success: true,
          status: 200,
          data: { rawResponse: ndjsonStream(['{bad json']) as never },
        }),
      }),
      orgSlug: 'acme',
    },
    entryLabel: 'pkg@1.0.0',
    scanId: 'scan-bad-ndjson',
  })
  assert.equal(
    malformedNdjson.refusal?.detail.includes('malformed NDJSON'),
    true,
  )

  const emptyArtifacts = await readFullScanEvidence({
    context: {
      api: makeFakeApi({
        streamFullScan: async () => ({
          success: true,
          status: 200,
          data: { rawResponse: ndjsonStream([]) as never },
        }),
      }),
      orgSlug: 'acme',
    },
    entryLabel: 'pkg@1.0.0',
    scanId: 'scan-empty',
  })
  assert.equal(
    emptyArtifacts.refusal?.detail.includes('no recognizable artifacts'),
    true,
  )

  const unresolvedAlerts = await readFullScanEvidence({
    context: {
      api: makeFakeApi({
        streamFullScan: async () => ({
          success: true,
          status: 200,
          data: {
            rawResponse: ndjsonStream([
              {
                name: 'pkg',
                version: '1.0.0',
                alerts: [{ action: 'bogus', type: 'cve' }],
              },
            ]) as never,
          },
        }),
      }),
      orgSlug: 'acme',
    },
    entryLabel: 'pkg@1.0.0',
    scanId: 'scan-unresolved',
  })
  assert.equal(
    unresolvedAlerts.refusal?.detail.includes(
      'malformed or unresolved policy evidence',
    ),
    true,
  )

  const threwStream = await readFullScanEvidence({
    context: {
      api: makeFakeApi({
        streamFullScan: async () => {
          throw new Error('stream crashed')
        },
      }),
      orgSlug: 'acme',
    },
    entryLabel: 'pkg@1.0.0',
    scanId: 'scan-throw',
  })
  assert.equal(threwStream.refusal?.detail.includes('stream crashed'), true)
})

test('scanStagedEntry and scanStagedEntryDetailed cover preflight, refusals, alerts, threat leg, and cleanup', async t => {
  resetMocks(t)

  setEnvTemp(t, {
    SOCKET_API_KEY: undefined,
    [VOWEN_TOKEN_ENV_VAR]: undefined,
    VOWEN_OAUTH_CLI_CLIENT_ID: undefined,
    VOWEN_OAUTH_ISSUER: undefined,
  })
  const noContext = await scanStagedEntryDetailed({
    name: 'pkg',
    version: '1.0.0',
  })
  assert.equal(noContext.ok, false)
  assert.equal(noContext.detail.includes('no usable API token / org'), true)

  const tmpDir = makeTempDir(t)
  const tmpTarball = path.join(tmpDir, 'pkg-1.0.0.tgz')
  writeFileSync(tmpTarball, 'bytes')

  const tarballRefusal = await scanStagedEntryDetailed(
    { name: 'pkg', version: '1.0.0' },
    {
      context: { api: makeFakeApi(), orgSlug: 'acme' },
      packTarball: async () => undefined,
    },
  )
  assert.equal(tarballRefusal.ok, false)

  const createRefusal = await scanStagedEntryDetailed(
    { name: 'pkg', version: '1.0.0' },
    {
      context: {
        api: makeFakeApi({
          createOrgFullScanFromArchive: async () => ({
            success: false,
            status: 500,
          }),
        }),
        orgSlug: 'acme',
      },
      packTarball: async () => tmpTarball,
    },
  )
  assert.equal(createRefusal.ok, false)
  assert.equal(existsSync(tmpTarball), false)

  writeFileSync(tmpTarball, 'bytes')
  const evidenceRefusal = await scanStagedEntryDetailed(
    { name: 'pkg', version: '1.0.0' },
    {
      context: {
        api: makeFakeApi({
          streamFullScan: async () => ({ success: false, status: 404 }),
        }),
        orgSlug: 'acme',
      },
      packTarball: async () => tmpTarball,
    },
  )
  assert.equal(evidenceRefusal.ok, false)
  assert.equal(existsSync(tmpTarball), false)

  writeFileSync(tmpTarball, 'bytes')
  const blockedByMalware = await scanStagedEntryDetailed(
    { name: 'pkg', version: '1.0.0' },
    {
      context: {
        api: makeFakeApi({
          streamFullScan: async () => ({
            success: true,
            status: 200,
            data: {
              rawResponse: ndjsonStream([
                {
                  name: 'bad-dep',
                  version: '0.1.0',
                  alerts: [
                    { action: 'error', severity: 'critical', type: 'malware' },
                    { action: 'warn', severity: 'high', type: 'gptMalware' },
                  ],
                },
              ]) as never,
            },
          }),
        }),
        orgSlug: 'acme',
      },
      packTarball: async () => tmpTarball,
    },
  )
  assert.equal(blockedByMalware.ok, false)
  assert.equal(blockedByMalware.blockingAlerts, 2)
  assert.equal(blockedByMalware.errorAlerts.length, 1)
  assert.equal(blockedByMalware.warnAlerts.length, 1)
  assert.equal(blockedByMalware.detail.includes('blocking:'), true)
  assert.equal(existsSync(tmpTarball), false)

  mockState.runCaptureImpl = async () => ({ code: 2, stdout: '' })
  writeFileSync(tmpTarball, 'bytes')
  const threatFailed = await scanStagedEntryDetailed(
    { name: 'pkg', version: '1.0.0' },
    {
      context: { api: makeFakeApi(), orgSlug: 'acme' },
      packTarball: async () => tmpTarball,
      threatScan: true,
    },
  )
  assert.equal(threatFailed.ok, false)
  assert.equal(
    threatFailed.detail.includes('local code-threat leg refused'),
    true,
  )

  mockState.runCaptureImpl = async (_cmd, args) => {
    const outDir = args[3]!
    mkdirSync(path.join(outDir, 'package'), { recursive: true })
    return { code: 0, stdout: '' }
  }
  mockState.defaultPackTarballImpl = async () => tmpTarball
  writeFileSync(tmpTarball, 'bytes')
  const threatPassed = await scanStagedEntry(
    { name: 'pkg', version: '1.0.0' },
    {
      context: { api: makeFakeApi(), orgSlug: 'acme' },
      runThreat: async () => ({
        available: true,
        findings: [
          {
            confidence: 0.1,
            file: 'index.js',
            reasons: [],
            verdict: 'clean',
          },
        ],
      }),
      threatScan: true,
    },
  )
  assert.equal(threatPassed, true)

  const nonTmpTarball = path.join(process.cwd(), 'nonexistent-local-check.tgz')
  const nonTmpResult = await scanStagedEntryDetailed(
    { name: 'pkg', version: '1.0.0' },
    {
      context: { api: makeFakeApi(), orgSlug: 'acme' },
      packTarball: async () => nonTmpTarball,
    },
  )
  assert.equal(nonTmpResult.ok, true)
})

test('runThreatLeg handles untar errors, manifests, unavailable model, findings, and clean scans', async t => {
  resetMocks(t)
  const entry = { name: 'pkg', version: '1.0.0' }
  const seenExtractDirs: string[] = []

  mockState.runCaptureImpl = async (_cmd, args) => {
    seenExtractDirs.push(args[3]!)
    return { code: 1, stdout: '' }
  }
  assert.equal(
    await runThreatLeg('/tmp/fake.tgz', entry, async () => ({
      available: true,
      findings: [],
    })),
    false,
  )
  assert.equal(existsSync(seenExtractDirs[0]!), false)

  let capturedManifest: unknown
  mockState.runCaptureImpl = async (_cmd, args) => {
    const outDir = args[3]!
    seenExtractDirs.push(outDir)
    const pkgDir = path.join(outDir, 'package')
    mkdirSync(pkgDir, { recursive: true })
    writeFileSync(
      path.join(pkgDir, 'package.json'),
      JSON.stringify({ main: 'index.js' }),
    )
    return { code: 0, stdout: '' }
  }
  const unavailable = await runThreatLeg(
    '/tmp/fake.tgz',
    entry,
    async (_dir, opts): Promise<ThreatScanResult> => {
      capturedManifest = opts?.manifest
      return { available: false, findings: [] }
    },
  )
  assert.equal(unavailable, false)
  assert.deepEqual(capturedManifest, { main: 'index.js' })
  assert.equal(existsSync(seenExtractDirs[1]!), false)

  mockState.runCaptureImpl = async (_cmd, args) => {
    const outDir = args[3]!
    seenExtractDirs.push(outDir)
    mkdirSync(path.join(outDir, 'package'), { recursive: true })
    return { code: 0, stdout: '' }
  }
  const blocking = await runThreatLeg(
    '/tmp/fake.tgz',
    entry,
    async (_dir, opts): Promise<ThreatScanResult> => {
      capturedManifest = opts?.manifest
      return {
        available: true,
        findings: [
          {
            confidence: 0.95,
            file: 'postinstall.js',
            reasons: ['exfiltrates env'],
            verdict: 'malicious',
          },
        ],
      }
    },
  )
  assert.equal(blocking, false)
  assert.deepEqual(capturedManifest, {})
  assert.equal(
    mockState.logs.some(entryLog =>
      entryLog.message.includes('malicious (0.95) postinstall.js'),
    ),
    true,
  )

  const clean = await runThreatLeg('/tmp/fake.tgz', entry, async () => ({
    available: true,
    findings: [
      {
        confidence: 0.05,
        file: 'index.js',
        reasons: [],
        verdict: 'clean',
      },
    ],
  }))
  assert.equal(clean, true)
  assert.equal(
    mockState.logs.some(entryLog =>
      entryLog.message.includes('1 file(s) triaged clean'),
    ),
    true,
  )
})
