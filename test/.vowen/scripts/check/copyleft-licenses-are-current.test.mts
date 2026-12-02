import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { COPYLEFT_UPSTREAMS as REAL_COPYLEFT_UPSTREAMS } from '../../../../packages/ai/catalog/hooks/vowen/_shared/copyleft-upstreams.mts'
import type { CopyleftUpstream } from '../../../../packages/ai/catalog/hooks/vowen/_shared/copyleft-upstreams.mts'
import type { VowenLicenseArtifact } from '../../../../.vowen/scripts/check/copyleft-licenses-are-current.mts'

const TARGET_SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/copyleft-licenses-are-current.mts',
    import.meta.url,
  ),
)
const TARGET_SCRIPT_URL = pathToFileURL(TARGET_SCRIPT_PATH).href
const REAL_UTILS_URL = new URL(
  '../../../../.vowen/scripts/check/_shared/utils.mts',
  import.meta.url,
).href
const REAL_UPSTREAMS_URL = new URL(
  '../../../../packages/ai/catalog/hooks/vowen/_shared/copyleft-upstreams.mts',
  import.meta.url,
).href

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'log' | 'success' | 'warn'
  message: string
}

interface MockChild extends EventEmitter {
  stdout: EventEmitter | null
}

type SpawnHandler = (
  command: string,
  args: readonly string[],
  options?: unknown,
) => MockChild

type BatchFetchHandler = (
  payload: { components: Array<{ purl: string }> },
  query: { licensedetails?: boolean },
) => Promise<{
  success?: boolean
  status?: number
  data?: VowenLicenseArtifact[]
}>

interface MockState {
  batchFetchHandler: BatchFetchHandler
  logs: LogEntry[]
  onClientConstruct?: (token: string) => void
  spawnHandler: SpawnHandler
  token: string | undefined
  upstreams: CopyleftUpstream[]
}

const MOCK_KEY = Symbol.for('vowen.test.copyleftLicensesAreCurrentMocks')
const mockState: MockState = {
  batchFetchHandler: async () => ({ success: true, data: [] }),
  logs: [],
  spawnHandler: () => createMockChild({ code: 1, stdout: '' }),
  token: undefined,
  upstreams: [...REAL_COPYLEFT_UPSTREAMS],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

function createMockChild(options: {
  code: number | null
  signal?: NodeJS.Signals | null
  stdout?: string | null
  stdoutChunks?: string[]
}): MockChild {
  const child = new EventEmitter() as MockChild
  if (options.stdout === null) {
    child.stdout = null
  } else {
    const stdout = new EventEmitter() as EventEmitter & {
      setEncoding: (enc: string) => void
    }
    stdout.setEncoding = () => {}
    child.stdout = stdout
  }
  queueMicrotask(() => {
    if (child.stdout) {
      const chunks =
        options.stdoutChunks ?? (options.stdout ? [options.stdout] : [])
      for (const chunk of chunks) {
        child.stdout.emit('data', chunk)
      }
    }
    child.emit('close', options.code, options.signal ?? null)
  })
  return child
}

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:copyleft-licenses-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.copyleftLicensesAreCurrentMocks')
          const emit = (level, message) => {
            globalThis[key].logs.push({ level, message })
          }
          export function getScriptLogger() {
            return {
              info: m => emit('info', m),
              log: m => emit('log', m),
              warn: m => emit('warn', m),
              error: m => emit('error', m),
              fail: m => emit('fail', m),
              success: m => emit('success', m),
            }
          }
        `,
      }
    }
    if (url === 'mock:copyleft-licenses-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.copyleftLicensesAreCurrentMocks')
          export function spawn(command, args, options) {
            return globalThis[key].spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:copyleft-licenses-utils') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { errorMessage } from ${JSON.stringify(REAL_UTILS_URL)}
          const key = Symbol.for('vowen.test.copyleftLicensesAreCurrentMocks')
          export { errorMessage }
          export async function readVowenApiToken() {
            return globalThis[key].token
          }
        `,
      }
    }
    if (url === 'mock:copyleft-licenses-api-client') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const key = Symbol.for('vowen.test.copyleftLicensesAreCurrentMocks')
          export class VowenApiClient {
            constructor(token) {
              globalThis[key].onClientConstruct?.(token)
            }
            async batchPackageFetch(payload, query) {
              return globalThis[key].batchFetchHandler(payload, query)
            }
          }
        `,
      }
    }
    if (url === 'mock:copyleft-licenses-upstreams') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as real from ${JSON.stringify(REAL_UPSTREAMS_URL)}
          const key = Symbol.for('vowen.test.copyleftLicensesAreCurrentMocks')
          export const COPYLEFT_UPSTREAMS = new Proxy([], {
            get(_target, prop) {
              const arr = globalThis[key].upstreams
              const value = Reflect.get(arr, prop)
              return typeof value === 'function' ? value.bind(arr) : value
            },
          })
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_SCRIPT_URL) {
      if (specifier === '../process/script-output.mts') {
        return {
          shortCircuit: true,
          url: 'mock:copyleft-licenses-script-output',
        }
      }
      if (specifier === 'node:child_process') {
        return {
          shortCircuit: true,
          url: 'mock:copyleft-licenses-child-process',
        }
      }
      if (specifier === './_shared/utils.mts') {
        return { shortCircuit: true, url: 'mock:copyleft-licenses-utils' }
      }
      if (specifier === '../registry/npm/api-client.mts') {
        return { shortCircuit: true, url: 'mock:copyleft-licenses-api-client' }
      }
      if (
        specifier ===
        '../../../packages/ai/catalog/hooks/vowen/_shared/copyleft-upstreams.mts'
      ) {
        return { shortCircuit: true, url: 'mock:copyleft-licenses-upstreams' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const mod =
  await import('../../../../.vowen/scripts/check/copyleft-licenses-are-current.mts')

const {
  judgeLicenseAgainstPin,
  main,
  probeAllCopyleftLicenses,
  probeCopyleftLicense,
  resolveLatestReleaseTag,
} = mod

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

const SAMPLE_UPSTREAM = REAL_COPYLEFT_UPSTREAMS[0]!

function setupMainTest(
  t: test.TestContext,
  options: {
    argv?: string[]
    batchFetchHandler?: BatchFetchHandler
    onClientConstruct?: (token: string) => void
    spawnHandler?: SpawnHandler
    token?: string | undefined
    upstreams?: CopyleftUpstream[]
  },
): void {
  const prevArgv = process.argv
  const prevExitCode = process.exitCode
  const prevState = {
    batchFetchHandler: mockState.batchFetchHandler,
    onClientConstruct: mockState.onClientConstruct,
    spawnHandler: mockState.spawnHandler,
    token: mockState.token,
    upstreams: mockState.upstreams,
  }

  mockState.logs.length = 0
  mockState.token = options.token
  mockState.batchFetchHandler =
    options.batchFetchHandler ?? (async () => ({ success: true, data: [] }))
  mockState.onClientConstruct = options.onClientConstruct
  mockState.spawnHandler =
    options.spawnHandler ?? (() => createMockChild({ code: 1, stdout: '' }))
  mockState.upstreams = options.upstreams ?? [...REAL_COPYLEFT_UPSTREAMS]
  process.argv = ['node', TARGET_SCRIPT_PATH, ...(options.argv ?? [])]
  process.exitCode = undefined

  t.after(() => {
    mockState.batchFetchHandler = prevState.batchFetchHandler
    mockState.onClientConstruct = prevState.onClientConstruct
    mockState.spawnHandler = prevState.spawnHandler
    mockState.token = prevState.token
    mockState.upstreams = prevState.upstreams
    process.argv = prevArgv
    process.exitCode = prevExitCode
  })
}

test('judgeLicenseAgainstPin handles missing artifacts, details confidence, and summary fallback', () => {
  assert.deepEqual(judgeLicenseAgainstPin('AGPL-3.0', undefined), {
    reason: 'purl did not resolve',
    verdict: 'unverified',
  })

  assert.deepEqual(
    judgeLicenseAgainstPin('AGPL-3.0', {
      licenseDetails: [{ errorData: 'parse failed', match_strength: 1 }],
    }),
    {
      reason: 'license parsing reported an error: parse failed',
      verdict: 'unverified',
    },
  )

  assert.deepEqual(
    judgeLicenseAgainstPin('AGPL-3.0', {
      licenseDetails: [{ spdxDisj: 'AGPL-3.0' }],
    }),
    {
      reason: 'match_strength 0 is below the 0.8 floor',
      verdict: 'unverified',
    },
  )

  assert.deepEqual(
    judgeLicenseAgainstPin('AGPL-3.0', {
      licenseDetails: [{ match_strength: 0.79, spdxDisj: 'AGPL-3.0' }],
    }),
    {
      reason: 'match_strength 0.79 is below the 0.8 floor',
      verdict: 'unverified',
    },
  )

  assert.deepEqual(
    judgeLicenseAgainstPin('AGPL-3.0', {
      licenseDetails: [
        { match_strength: 0.9, spdxDisj: '' },
        { match_strength: 0.9, spdxDisj: 'AGPL-3.0 OR MIT' },
      ],
    }),
    {
      observed: 'AGPL-3.0 OR MIT',
      verdict: 'match',
    },
  )

  assert.deepEqual(
    judgeLicenseAgainstPin('AGPL-3.0', {
      licenseDetails: [{ match_strength: 0.95, spdxDisj: 'MIT' }],
    }),
    {
      observed: 'MIT',
      verdict: 'mismatch',
    },
  )

  assert.deepEqual(
    judgeLicenseAgainstPin('AGPL-3.0', {
      licenseDetails: [{ match_strength: 0.95 }],
    }),
    {
      reason: 'no license data in the response',
      verdict: 'unverified',
    },
  )

  assert.deepEqual(
    judgeLicenseAgainstPin('LGPL-3.0', { license: 'LGPL-3.0-only' }),
    {
      observed: 'LGPL-3.0-only',
      verdict: 'match',
    },
  )

  assert.deepEqual(judgeLicenseAgainstPin('LGPL-3.0', { license: 'MIT' }), {
    observed: 'MIT',
    verdict: 'mismatch',
  })
})

test('resolveLatestReleaseTag resolves trimmed tags and falls back to undefined on errors', async t => {
  let lastCommand = ''
  let lastArgs: readonly string[] = []
  setupMainTest(t, {
    spawnHandler: (cmd, args) => {
      lastCommand = cmd
      lastArgs = args
      return createMockChild({
        code: 0,
        stdoutChunks: ['  v2.10.', '0  \n'],
      })
    },
  })

  const tag = await resolveLatestReleaseTag(SAMPLE_UPSTREAM)
  assert.equal(tag, 'v2.10.0')
  assert.equal(lastCommand, 'gh')
  assert.deepEqual(lastArgs, [
    'api',
    `repos/${SAMPLE_UPSTREAM.owner}/${SAMPLE_UPSTREAM.repo}/releases/latest`,
    '--jq',
    '.tag_name',
  ])

  mockState.spawnHandler = () => createMockChild({ code: 0, stdout: '   \n' })
  assert.equal(await resolveLatestReleaseTag(SAMPLE_UPSTREAM), undefined)

  mockState.spawnHandler = () => createMockChild({ code: 1, stdout: 'v2.10.0' })
  assert.equal(await resolveLatestReleaseTag(SAMPLE_UPSTREAM), undefined)

  mockState.spawnHandler = () =>
    createMockChild({ code: 0, signal: 'SIGTERM', stdout: 'v2.10.0' })
  assert.equal(await resolveLatestReleaseTag(SAMPLE_UPSTREAM), undefined)

  mockState.spawnHandler = () => createMockChild({ code: 0, stdout: null })
  assert.equal(await resolveLatestReleaseTag(SAMPLE_UPSTREAM), undefined)

  mockState.spawnHandler = () => {
    throw new Error('spawn ENOENT')
  }
  assert.equal(await resolveLatestReleaseTag(SAMPLE_UPSTREAM), undefined)
})

test('probeCopyleftLicense handles API success, refusal, missing data, and rejection', async t => {
  setupMainTest(t, {})
  const api = {
    async batchPackageFetch(
      payload: { components: Array<{ purl: string }> },
      query: { licensedetails?: boolean },
    ) {
      return mockState.batchFetchHandler(payload, query)
    },
  } as never

  mockState.batchFetchHandler = async () => ({
    success: false,
    status: 403,
  })
  assert.deepEqual(await probeCopyleftLicense(api, SAMPLE_UPSTREAM, 'v2.9.1'), {
    purl: `${SAMPLE_UPSTREAM.purl}@v2.9.1`,
    reason: 'Socket API returned status 403 — the pin was not verified',
    upstream: SAMPLE_UPSTREAM,
    verdict: 'unverified',
  })

  mockState.batchFetchHandler = async () => ({
    success: false,
  })
  assert.deepEqual(await probeCopyleftLicense(api, SAMPLE_UPSTREAM, 'v2.9.1'), {
    purl: `${SAMPLE_UPSTREAM.purl}@v2.9.1`,
    reason: 'Socket API returned status unknown — the pin was not verified',
    upstream: SAMPLE_UPSTREAM,
    verdict: 'unverified',
  })

  mockState.batchFetchHandler = async () => ({
    success: true,
    data: [{ license: 'LGPL-3.0' }],
  })
  assert.deepEqual(await probeCopyleftLicense(api, SAMPLE_UPSTREAM, 'v2.9.1'), {
    observed: 'LGPL-3.0',
    purl: `${SAMPLE_UPSTREAM.purl}@v2.9.1`,
    reason: undefined,
    upstream: SAMPLE_UPSTREAM,
    verdict: 'match',
  })

  mockState.batchFetchHandler = async () => {
    throw new Error('network timeout')
  }
  assert.deepEqual(await probeCopyleftLicense(api, SAMPLE_UPSTREAM, 'v2.9.1'), {
    purl: `${SAMPLE_UPSTREAM.purl}@v2.9.1`,
    reason: 'Socket API call failed: network timeout',
    upstream: SAMPLE_UPSTREAM,
    verdict: 'unverified',
  })
})

test('probeAllCopyleftLicenses probes verifiedVersion and distinct latest release tags', async t => {
  const probedPurls: string[] = []
  setupMainTest(t, {
    spawnHandler: (_cmd, args) => {
      if (args[1]?.includes('rust-cache')) {
        return createMockChild({
          code: 0,
          stdout: REAL_COPYLEFT_UPSTREAMS[0]!.verifiedVersion,
        })
      }
      return createMockChild({ code: 0, stdout: 'v3.99.0' })
    },
    batchFetchHandler: async payload => {
      const purl = payload.components[0]!.purl
      probedPurls.push(purl)
      return { success: true, data: [{ license: 'AGPL-3.0 LGPL-3.0' }] }
    },
  })

  const api = {
    async batchPackageFetch(
      payload: { components: Array<{ purl: string }> },
      query: { licensedetails?: boolean },
    ) {
      return mockState.batchFetchHandler(payload, query)
    },
  } as never

  const results = await probeAllCopyleftLicenses(api)
  assert.equal(results.length, 3)
  assert.deepEqual(probedPurls, [
    `${REAL_COPYLEFT_UPSTREAMS[0]!.purl}@${REAL_COPYLEFT_UPSTREAMS[0]!.verifiedVersion}`,
    `${REAL_COPYLEFT_UPSTREAMS[1]!.purl}@${REAL_COPYLEFT_UPSTREAMS[1]!.verifiedVersion}`,
    `${REAL_COPYLEFT_UPSTREAMS[1]!.purl}@v3.99.0`,
  ])
})

test('main skips cleanly when no token is available', async t => {
  setupMainTest(t, { token: undefined })

  await main()

  assert.equal(process.exitCode, 0)
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]?.level, 'warn')
  assert.match(mockState.logs[0]!.message, /no Socket API token available/u)
})

test('main skips cleanly when constructing the API client or probing throws', async t => {
  setupMainTest(t, {
    token: 'invalid-token',
    onClientConstruct: () => {
      throw new Error('Socket API token is invalid.')
    },
  })

  await main()

  assert.equal(process.exitCode, 0)
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]?.level, 'warn')
  assert.match(
    mockState.logs[0]!.message,
    /Socket API was unreachable: Socket API token is invalid\./u,
  )
})

test('main reports confirmed pins, respects --quiet, and surfaces unverified notices', async t => {
  setupMainTest(t, {
    token: 'tok-123',
    upstreams: [REAL_COPYLEFT_UPSTREAMS[0]!],
    batchFetchHandler: async () => ({
      success: true,
      data: [{ license: 'LGPL-3.0' }],
    }),
  })

  await main()
  assert.equal(process.exitCode, 0)
  assert.deepEqual(mockState.logs, [
    {
      level: 'log',
      message:
        'copyleft-licenses-are-current: 1 pin(s) confirmed against Vowen license data.',
    },
  ])

  mockState.logs.length = 0
  process.argv = ['node', TARGET_SCRIPT_PATH, '--quiet']
  mockState.batchFetchHandler = async () => ({
    success: true,
    data: [],
  })

  await main()
  assert.equal(process.exitCode, 0)
  assert.equal(mockState.logs.length, 1)
  assert.equal(mockState.logs[0]?.level, 'warn')
  assert.match(mockState.logs[0]!.message, /UNVERIFIED .*purl did not resolve/u)
})

test('main fails with exitCode 1 when a confident license mismatch is found', async t => {
  setupMainTest(t, {
    token: 'tok-123',
    upstreams: [REAL_COPYLEFT_UPSTREAMS[1]!],
    batchFetchHandler: async () => ({
      success: true,
      data: [{ licenseDetails: [{ match_strength: 0.99, spdxDisj: 'MIT' }] }],
    }),
  })

  await main()

  assert.equal(process.exitCode, 1)
  assert.equal(mockState.logs.length, 3)
  assert.ok(mockState.logs.every(entry => entry.level === 'fail'))
  assert.match(
    mockState.logs[0]!.message,
    /1 pinned license\(s\) no longer match/u,
  )
  assert.match(
    mockState.logs[1]!.message,
    /pinned `AGPL-3\.0`, Vowen reports `MIT`/u,
  )
  assert.match(mockState.logs[2]!.message, /copyleft-boundaries\.md/u)
})
