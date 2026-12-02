import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface LoginProviderMock {
  id: string
  methods: string[]
  slot: string
}

interface TypeSafeMockState {
  aiSourceDir: string
  credentialDefinition: { provider: string; purpose: string } | undefined
  credentialSlot: { definitionId: string; envVar: string }
  debugCalls: Array<{ ns: string; msg: string }>
  fails: string[]
  judgmentModel: string
  judgmentProfiles: Record<string, { maxStateBytes: number }>
  loginProviders: LoginProviderMock[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => number
    meta: { describe: string; help: string; json: string }
  }>
  typesafeApiOrigin: string
  typesafeDefaultModel: string
  typesafeJudgmentPrefix: string
  typesafeLocalPrefix: string
  typesafeLoopbackBytes: number
  typesafeProvider: string
}

const MOCK_KEY = Symbol.for('vowen.typesafe-provider-is-wired.test.mocks')
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/typesafe-provider-is-wired.mts'),
).href

const tmpMainRepo = mkdtempSync(path.join(os.tmpdir(), 'vowen-typesafe-wire-'))
const tmpAiDir = path.join(tmpMainRepo, '.vowen', 'scripts', 'ai')

function writeValidSourceTree(repoRoot: string): void {
  const aiDir = path.join(repoRoot, '.vowen', 'scripts', 'ai')
  mkdirSync(path.join(aiDir, 'balancer'), { recursive: true })
  mkdirSync(path.join(aiDir, 'typed-judgment'), { recursive: true })
  mkdirSync(path.join(repoRoot, 'scripts', 'vowen', 'comment-review'), {
    recursive: true,
  })
  mkdirSync(path.join(repoRoot, 'scripts', 'vowen', 'prose', 'tone'), {
    recursive: true,
  })

  writeFileSync(
    path.join(aiDir, 'balancer', 'typesafe-protocol.mts'),
    'export const URL = `${TYPESAFE_API_ORIGIN}/v1/systemone`\n',
    'utf8',
  )
  writeFileSync(
    path.join(aiDir, 'balancer', 'typesafe-dispatch.mts'),
    [
      "const endpoint = 'https://api.typesafe.ai/v1/systemone'",
      'export function createTypeSafeJudgmentTransport() {',
      '  return endpoint',
      '}',
      '',
    ].join('\n'),
    'utf8',
  )
  writeFileSync(
    path.join(aiDir, 'typed-judgment', 'policy.mts'),
    "export const JUDGMENT_MODEL = 'jev-1.13.0'\n",
    'utf8',
  )
  writeFileSync(
    path.join(aiDir, 'typed-judgment', 'notes.md'),
    'ignored non-mts file\n',
    'utf8',
  )
  writeFileSync(
    path.join(repoRoot, 'scripts', 'vowen', 'comment-review', 'index.mts'),
    'export const ok = true\n',
    'utf8',
  )
  writeFileSync(
    path.join(repoRoot, 'scripts', 'vowen', 'prose', 'tone', 'index.mts'),
    'export const ok = true\n',
    'utf8',
  )
}

function defaultMockState(): Omit<
  TypeSafeMockState,
  'aiSourceDir' | 'debugCalls' | 'fails' | 'repoRoot' | 'runMainCalls'
> {
  return {
    credentialDefinition: {
      provider: 'typesafe',
      purpose: 'api-key',
    },
    credentialSlot: {
      definitionId: 'typesafe-api-key',
      envVar: 'TYPESAFE_API_KEY',
    },
    judgmentModel: 'jev-1.13.0',
    judgmentProfiles: {
      'compaction-v1': { maxStateBytes: 320 * 1024 },
      'explicit-v1': { maxStateBytes: 64 * 1024 },
      'hook-v1': { maxStateBytes: 16 * 1024 },
      'routing-v1': { maxStateBytes: 16 * 1024 },
    },
    loginProviders: [
      { id: 'typesafe', methods: ['key'], slot: 'typesafeApiKey' },
    ],
    typesafeApiOrigin: 'https://api.typesafe.ai',
    typesafeDefaultModel: 'jev-1.13.0',
    typesafeJudgmentPrefix: '/v1/judgments',
    typesafeLocalPrefix: '/typesafe',
    typesafeLoopbackBytes: 32,
    typesafeProvider: 'typesafe',
  }
}

writeValidSourceTree(tmpMainRepo)

const mockState: TypeSafeMockState = {
  aiSourceDir: tmpAiDir,
  debugCalls: [],
  fails: [],
  repoRoot: tmpMainRepo,
  runMainCalls: [],
  ...defaultMockState(),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:ts-paths-ai') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const AI_SOURCE_DIR = globalThis[Symbol.for('vowen.typesafe-provider-is-wired.test.mocks')].aiSourceDir`,
      }
    }
    if (url === 'mock:ts-paths-runtime') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.typesafe-provider-is-wired.test.mocks')].repoRoot`,
      }
    }
    if (url === 'mock:ts-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.typesafe-provider-is-wired.test.mocks')]
          export function debugNs(ns, msg) { state.debugCalls.push({ ns, msg }) }
        `,
      }
    }
    if (url === 'mock:ts-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.typesafe-provider-is-wired.test.mocks')]
          export function getScriptLogger() {
            return { fail: msg => state.fails.push(msg) }
          }
        `,
      }
    }
    if (url === 'mock:ts-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:ts-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.typesafe-provider-is-wired.test.mocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    if (url === 'mock:ts-login') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.typesafe-provider-is-wired.test.mocks')]
          export let LOGIN_PROVIDERS = state.loginProviders
          export function __syncLogin() { LOGIN_PROVIDERS = state.loginProviders }
        `,
      }
    }
    if (url === 'mock:ts-dispatch') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.typesafe-provider-is-wired.test.mocks')]
          export let TYPESAFE_API_ORIGIN = state.typesafeApiOrigin
          export let TYPESAFE_DEFAULT_MODEL = state.typesafeDefaultModel
          export let TYPESAFE_JUDGMENT_PREFIX = state.typesafeJudgmentPrefix
          export let TYPESAFE_LOCAL_PREFIX = state.typesafeLocalPrefix
          export let TYPESAFE_PROVIDER = state.typesafeProvider
          export function __syncDispatch() {
            TYPESAFE_API_ORIGIN = state.typesafeApiOrigin
            TYPESAFE_DEFAULT_MODEL = state.typesafeDefaultModel
            TYPESAFE_JUDGMENT_PREFIX = state.typesafeJudgmentPrefix
            TYPESAFE_LOCAL_PREFIX = state.typesafeLocalPrefix
            TYPESAFE_PROVIDER = state.typesafeProvider
          }
        `,
      }
    }
    if (url === 'mock:ts-policy') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.typesafe-provider-is-wired.test.mocks')]
          export let JUDGMENT_MODEL = state.judgmentModel
          export let JUDGMENT_PROFILES = state.judgmentProfiles
          export function __syncPolicy() {
            JUDGMENT_MODEL = state.judgmentModel
            JUDGMENT_PROFILES = state.judgmentProfiles
          }
        `,
      }
    }
    if (url === 'mock:ts-loopback') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.typesafe-provider-is-wired.test.mocks')]
          export let TYPESAFE_LOOPBACK_CAPABILITY_BYTES = state.typesafeLoopbackBytes
          export function __syncLoopback() {
            TYPESAFE_LOOPBACK_CAPABILITY_BYTES = state.typesafeLoopbackBytes
          }
        `,
      }
    }
    if (url === 'mock:ts-creds') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.typesafe-provider-is-wired.test.mocks')]
          export const CREDENTIAL_SLOTS = {
            get typesafeApiKey() { return state.credentialSlot }
          }
        `,
      }
    }
    if (url === 'mock:ts-catalog') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.typesafe-provider-is-wired.test.mocks')]
          export function credentialDefinition() {
            return state.credentialDefinition
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const map: Record<string, string> = {
        './debug.mts': 'mock:ts-debug',
        '../ai/balancer/login.mts': 'mock:ts-login',
        '../ai/balancer/loopback-auth.mts': 'mock:ts-loopback',
        '../ai/balancer/typesafe-dispatch.mts': 'mock:ts-dispatch',
        '../ai/provider-credentials.mts': 'mock:ts-creds',
        '../ai/typed-judgment/policy.mts': 'mock:ts-policy',
        '../auth/catalog.mts': 'mock:ts-catalog',
        '../paths/ai.mts': 'mock:ts-paths-ai',
        '../paths/runtime.mts': 'mock:ts-paths-runtime',
        '../process/is-main-module.mts': 'mock:ts-is-main',
        '../process/main/run.mts': 'mock:ts-run-main',
        '../process/script-output.mts': 'mock:ts-logger',
      }
      if (specifier in map) {
        return { shortCircuit: true, url: map[specifier]! }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  main,
  typeSafeProviderWiringFindings,
  typeSafeSourceFiles,
  typeSafeTransportSourceFindings,
} =
  await import('../../../../.vowen/scripts/check/typesafe-provider-is-wired.mts')

const loginMock = (await import('mock:ts-login' as string)) as {
  __syncLogin: () => void
}
const dispatchMock = (await import('mock:ts-dispatch' as string)) as {
  __syncDispatch: () => void
}
const policyMock = (await import('mock:ts-policy' as string)) as {
  __syncPolicy: () => void
}
const loopbackMock = (await import('mock:ts-loopback' as string)) as {
  __syncLoopback: () => void
}
function syncMocks(): void {
  loginMock.__syncLogin()
  dispatchMock.__syncDispatch()
  policyMock.__syncPolicy()
  loopbackMock.__syncLoopback()
}

const originalArgv = [...process.argv]

afterEach(() => {
  Object.assign(mockState, defaultMockState())
  syncMocks()
  mockState.debugCalls.length = 0
  mockState.fails.length = 0
  process.argv = [...originalArgv]
  rmSync(tmpMainRepo, { force: true, recursive: true })
  writeValidSourceTree(tmpMainRepo)
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpMainRepo, { force: true, recursive: true })
})

describe('typesafe-provider-is-wired', () => {
  it('registers the entrypoint with runMain when loaded as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
  })

  it('typeSafeSourceFiles collects .mts files recursively and skips non-.mts files', () => {
    const files = typeSafeSourceFiles()
    const relPaths = files.map(f => f.path.replaceAll('\\', '/')).toSorted()
    assert.deepEqual(relPaths, [
      '.vowen/scripts/ai/balancer/typesafe/dispatch.mts',
      '.vowen/scripts/ai/balancer/typesafe/protocol.mts',
      '.vowen/scripts/ai/typed-judgment/policy.mts',
      'scripts/vowen/comment-review/index.mts',
      'scripts/vowen/prose/tone/index.mts',
    ])
  })

  it('typeSafeTransportSourceFindings detects inference bypass, duplicate model pins, and duplicate transport owners', () => {
    assert.deepEqual(
      typeSafeTransportSourceFindings([
        {
          path: 'a/ai/balancer/typesafe-dispatch.mts',
          source:
            'function createTypeSafeJudgmentTransport() {}\nconst x = TYPESAFE_API_ORIGIN + "/v1/systemone"',
        },
        {
          path: 'a/ai/balancer/typesafe-protocol.mts',
          source: 'const y = "https://api.typesafe.ai/v1/systemone"',
        },
        {
          path: 'a/ai/typed-judgment/policy.mts',
          source: 'export const M = "jev-1.2.3"',
        },
      ]),
      [],
    )

    const findings = typeSafeTransportSourceFindings([
      {
        path: 'a/other.mts',
        source:
          'const u = "https://api.typesafe.ai/v1/systemone"\nconst m = "jev-1.0.0"\nfunction createTypeSafeJudgmentTransport() {}',
      },
      {
        path: 'a/another.mts',
        source:
          'const u = TYPESAFE_API_ORIGIN + "/v1/systemone"\nconst m = "jev-1.0.1"\nfunction createTypeSafeJudgmentTransport() {}',
      },
    ])
    assert.deepEqual(findings, [
      'TypeSafe inference bypasses the canonical dispatch transport',
      'TypeSafe model pins have more than one source owner',
      'TypeSafe judgment transport has more than one source owner',
    ])
  })

  it('typeSafeProviderWiringFindings passes when wired and flags each contract drift independently', () => {
    assert.deepEqual(typeSafeProviderWiringFindings(), [])

    // Credential slot mismatch (wrong envVar / missing definition).
    mockState.credentialSlot = {
      definitionId: 'typesafe-api-key',
      envVar: 'WRONG_KEY',
    }
    assert.deepEqual(typeSafeProviderWiringFindings(), [
      'the TypeSafe credential slot does not match its contract',
    ])

    Object.assign(mockState, defaultMockState())
    mockState.credentialDefinition = undefined
    assert.deepEqual(typeSafeProviderWiringFindings(), [
      'the TypeSafe credential slot does not match its contract',
    ])

    // Login provider absent or ambiguous.
    Object.assign(mockState, defaultMockState())
    mockState.loginProviders = [
      { id: 'typesafe', methods: ['key', 'oauth'], slot: 'typesafeApiKey' },
    ]
    syncMocks()
    assert.deepEqual(typeSafeProviderWiringFindings(), [
      'the TypeSafe key login is absent or ambiguous',
    ])

    // Endpoint or default model drift.
    Object.assign(mockState, defaultMockState())
    mockState.typesafeApiOrigin = 'https://evil.example'
    syncMocks()
    assert.deepEqual(typeSafeProviderWiringFindings(), [
      'the TypeSafe endpoint or model default drifted',
    ])

    // Judgment profile limits drift.
    Object.assign(mockState, defaultMockState())
    mockState.judgmentProfiles = {
      ...defaultMockState().judgmentProfiles,
      'hook-v1': { maxStateBytes: 1 },
    }
    syncMocks()
    assert.deepEqual(typeSafeProviderWiringFindings(), [
      'the typed judgment profiles drifted from their byte limits',
    ])

    // Loopback capability size drift.
    Object.assign(mockState, defaultMockState())
    mockState.typesafeLoopbackBytes = 16
    syncMocks()
    assert.deepEqual(typeSafeProviderWiringFindings(), [
      'the TypeSafe loopback capability is not 256-bit',
    ])
  })

  it('main handles success (normal and --quiet) and failure modes', () => {
    process.argv = ['node', 'script.mts']
    assert.equal(mockState.runMainCalls[0]!.fn(), 0)
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]?.ns, 'vowen:check')

    mockState.debugCalls.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    assert.equal(main(), 0)
    assert.equal(mockState.debugCalls.length, 0)

    mockState.typesafeLoopbackBytes = 8
    syncMocks()
    assert.equal(main(), 1)
    assert.equal(mockState.fails.length, 1)
    assert.match(mockState.fails[0]!, /not 256-bit/)
  })
})
