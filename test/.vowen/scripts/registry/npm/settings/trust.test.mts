import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type {
  NpmApprovalOptions,
  TrustCommandResult,
} from '../../../../../../.vowen/scripts/registry/npm/settings/trust.mts'
import type { TrustedPublisherDesired } from '../../../../../../.vowen/scripts/registry/npm/settings/trusted-publisher/plan.mts'

interface FakeChild extends EventEmitter {
  kill: () => void
  stdin: { write: (data: string) => boolean }
  stderr: EventEmitter
  stdout: EventEmitter
}

interface LogEntry {
  level: 'error' | 'fail' | 'info' | 'log' | 'success' | 'warn'
  message: string
}

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface ApplyOneCall {
  config: Record<string, unknown>
  pkg: string
}

interface RunCaptureCall {
  args: readonly string[]
  cmd: string
  cwd: string
}

interface TrustMockState {
  applyOneImpl: (
    pkg: string,
    config: Record<string, unknown>,
  ) => Promise<{ status: string }>
  applyOneCalls: ApplyOneCall[]
  buildPtyInvocationImpl: (
    platform: NodeJS.Platform,
    cmd: string,
    args: readonly string[],
  ) => { args: string[]; command: string } | undefined
  currentPublisherRepositoryImpl: (repoRoot: string) => string | undefined
  existsSyncImpl: (target: string) => boolean
  isMainModule: boolean
  isWin32: boolean
  logs: LogEntry[]
  openNativeNpmGrantUrlImpl: (
    url: string,
    options?: { taskName?: string | undefined },
  ) => Promise<{ close: () => Promise<void> }>
  readPublisherNapiPlatformsCalls: string[]
  readPublisherNapiPlatformsImpl: (
    repository: string,
  ) => Promise<readonly string[]>
  repoRoot: string
  resolveNpmWorkspaceLayoutImpl: (repoRoot: string) => {
    packages: Array<{ name?: string | undefined }>
    subject?: { name?: string | undefined } | undefined
  }
  resolvePinnedNpmImpl: (config: { home: string; repoRoot: string }) => {
    npmPath?: string | undefined
    refusal?: string | undefined
  }
  runCaptureCalls: RunCaptureCall[]
  runCaptureImpl: (
    cmd: string,
    args: readonly string[],
    cwd: string,
  ) => Promise<{ code?: number; stderr?: string; stdout: string }>
  runMainCalls: Array<{ fn: () => unknown; meta: unknown }>
  scriptArgs: string[]
  sleepCalls: number[]
  spawnCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => FakeChild
  stdoutWrites: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.registryNpmTrustMocks')

const resolveUrl = (relativePath: string): string =>
  pathToFileURL(fileURLToPath(new URL(relativePath, import.meta.url))).href

const TRUST_URL = resolveUrl(
  '../../../../../../.vowen/scripts/registry/npm/settings/trust.mts',
)
const NATIVE_LOGIN_URL = resolveUrl(
  '../../../../../../.vowen/scripts/registry/npm/native-login.mts',
)
const REGISTRY_SHARED_URL = resolveUrl(
  '../../../../../../.vowen/scripts/registry/shared.mts',
)

function createScriptedChild(config: {
  closeDelayMs?: number | undefined
  exitCode?: number | null | undefined
  killImpl?: (() => void) | undefined
  onStdinWrite?: ((data: string) => void) | undefined
  steps?:
    | Array<{
        delayMs?: number | undefined
        stream: 'stderr' | 'stdout'
        text: string
      }>
    | undefined
}): FakeChild {
  const child = new EventEmitter() as FakeChild
  const stdout = new EventEmitter()
  const stderr = new EventEmitter()
  child.stdout = stdout
  child.stderr = stderr
  child.stdin = {
    write(data: string) {
      config.onStdinWrite?.(data)
      return true
    },
  }
  child.kill = () => {
    config.killImpl?.()
  }
  const emitStep = (step: { stream: 'stderr' | 'stdout'; text: string }) => {
    const emitter = step.stream === 'stderr' ? stderr : stdout
    emitter.emit('data', Buffer.from(step.text, 'utf8'))
  }
  const steps = config.steps ?? []
  let maxDelay = 0
  for (const step of steps) {
    const delay = step.delayMs ?? 0
    if (delay > maxDelay) {
      maxDelay = delay
    }
    if (delay === 0) {
      queueMicrotask(() => emitStep(step))
    } else {
      setTimeout(() => emitStep(step), delay)
    }
  }
  const closeDelay = config.closeDelayMs ?? maxDelay
  if (closeDelay === 0) {
    queueMicrotask(() => {
      child.emit('close', config.exitCode === undefined ? 0 : config.exitCode)
    })
  } else {
    setTimeout(() => {
      child.emit('close', config.exitCode === undefined ? 0 : config.exitCode)
    }, closeDelay)
  }
  return child
}

const mockState: TrustMockState = {
  applyOneCalls: [],
  applyOneImpl: async () => ({ status: 'applied' }),
  buildPtyInvocationImpl: (_platform, cmd, args) => ({
    args: ['-q', '/dev/null', cmd, ...args],
    command: 'script',
  }),
  currentPublisherRepositoryImpl: () => 'example-org/vowen',
  existsSyncImpl: () => true,
  isMainModule: true,
  isWin32: false,
  logs: [],
  openNativeNpmGrantUrlImpl: async () => ({
    close: async () => {},
  }),
  readPublisherNapiPlatformsCalls: [],
  readPublisherNapiPlatformsImpl: async () => [],
  repoRoot: '/mock/repo',
  resolveNpmWorkspaceLayoutImpl: () => ({
    packages: [{ name: 'pkg-b' }, { name: 'pkg-a' }],
    subject: { name: 'pkg-root' },
  }),
  resolvePinnedNpmImpl: () => ({ npmPath: '/mock/bin/npm' }),
  runCaptureCalls: [],
  runCaptureImpl: async () => ({ stdout: '11.10.0\n' }),
  runMainCalls: [],
  scriptArgs: [],
  sleepCalls: [],
  spawnCalls: [],
  spawnHandler: () => createScriptedChild({ exitCode: 0 }),
  stdoutWrites: [],
}

;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:trust-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registryNpmTrustMocks')]
          export function existsSync(target) {
            return state.existsSyncImpl(target)
          }
        `,
      }
    }
    if (url === 'mock:trust-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registryNpmTrustMocks')]
          export function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:trust-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registryNpmTrustMocks')]
          export function getScriptArgs() {
            return state.scriptArgs
          }
          export function scriptStdio(stdio) {
            return stdio
          }
          export function writeScriptStdout(chunk) {
            state.stdoutWrites.push(Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk))
            return true
          }
          export function getScriptLogger() {
            return {
              info: message => state.logs.push({ level: 'info', message }),
              log: message => state.logs.push({ level: 'log', message }),
              warn: message => state.logs.push({ level: 'warn', message }),
              error: message => state.logs.push({ level: 'error', message }),
              fail: message => state.logs.push({ level: 'fail', message }),
              success: message => state.logs.push({ level: 'success', message }),
            }
          }
        `,
      }
    }
    if (url === 'mock:trust-platform') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registryNpmTrustMocks')]
          export function isWin32() {
            return state.isWin32
          }
        `,
      }
    }
    if (url === 'mock:trust-timers') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registryNpmTrustMocks')]
          export async function sleep(ms) {
            state.sleepCalls.push(ms)
          }
        `,
      }
    }
    if (url === 'mock:trust-is-main-module') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registryNpmTrustMocks')]
          export function isMainModule() {
            return state.isMainModule
          }
        `,
      }
    }
    if (url === 'mock:trust-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registryNpmTrustMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:trust-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registryNpmTrustMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:trust-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { NON_INTERACTIVE_RENDER_ENV } from ${JSON.stringify(`${REGISTRY_SHARED_URL}?real=1`)}
          const state = globalThis[Symbol.for('vowen.test.registryNpmTrustMocks')]
          export function buildPtyInvocation(platform, cmd, args) {
            return state.buildPtyInvocationImpl(platform, cmd, args)
          }
          export async function runCapture(cmd, args, cwd) {
            state.runCaptureCalls.push({ cmd, args, cwd })
            return state.runCaptureImpl(cmd, args, cwd)
          }
        `,
      }
    }
    if (url === 'mock:trust-native-login') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export { redactNativeNpmGrantOutput } from ${JSON.stringify(`${NATIVE_LOGIN_URL}?real=1`)}
          const state = globalThis[Symbol.for('vowen.test.registryNpmTrustMocks')]
          export async function openNativeNpmGrantUrl(grantUrl, options) {
            return state.openNativeNpmGrantUrlImpl(grantUrl, options)
          }
        `,
      }
    }
    if (url === 'mock:trust-pinned-npm') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registryNpmTrustMocks')]
          export function resolvePinnedNpm(config) {
            return state.resolvePinnedNpmImpl(config)
          }
        `,
      }
    }
    if (url === 'mock:trust-browser') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registryNpmTrustMocks')]
          export async function applyOne(pkg, config) {
            state.applyOneCalls.push({ pkg, config })
            return state.applyOneImpl(pkg, config)
          }
        `,
      }
    }
    if (url === 'mock:trust-workspace') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registryNpmTrustMocks')]
          export function resolveNpmWorkspaceLayout(repoRoot) {
            return state.resolveNpmWorkspaceLayoutImpl(repoRoot)
          }
        `,
      }
    }
    if (url === 'mock:trust-publisher-source') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.registryNpmTrustMocks')]
          export function currentPublisherRepository(repoRoot) {
            return state.currentPublisherRepositoryImpl(repoRoot)
          }
          export async function readPublisherNapiPlatforms(repository) {
            state.readPublisherNapiPlatformsCalls.push(repository)
            return state.readPublisherNapiPlatformsImpl(repository)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TRUST_URL) {
      const mapping: Record<string, string> = {
        '../../../constants/platform.mts': 'mock:trust-platform',
        '../../../paths.mts': 'mock:trust-paths',
        '../../../process/is-main-module.mts': 'mock:trust-is-main-module',
        '../../../process/main/run.mts': 'mock:trust-run-main',
        '../../../process/script-output.mts': 'mock:trust-script-output',
        '../../../promises/timers.mts': 'mock:trust-timers',
        '../../shared.mts': 'mock:trust-shared',
        '../native-login.mts': 'mock:trust-native-login',
        '../pinned-npm.mts': 'mock:trust-pinned-npm',
        '../workspace.mts': 'mock:trust-workspace',
        './publisher-source.mts': 'mock:trust-publisher-source',
        './trusted-publisher/browser.mts': 'mock:trust-browser',
        'node:child_process': 'mock:trust-child-process',
        'node:fs': 'mock:trust-fs',
      }
      const target = mapping[specifier]
      if (target) {
        return { shortCircuit: true, url: target }
      }
    }
    return nextResolve(specifier, context)
  },
})

const trustMod =
  await import('../../../../../../.vowen/scripts/registry/npm/settings/trust.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetState(): void {
  process.exitCode = undefined
  mockState.applyOneCalls.length = 0
  mockState.applyOneImpl = async () => ({ status: 'applied' })
  mockState.buildPtyInvocationImpl = (_platform, cmd, args) => ({
    args: ['-q', '/dev/null', cmd, ...args],
    command: 'script',
  })
  mockState.currentPublisherRepositoryImpl = () => 'example-org/vowen'
  mockState.existsSyncImpl = () => true
  mockState.isWin32 = false
  mockState.logs.length = 0
  mockState.openNativeNpmGrantUrlImpl = async () => ({
    close: async () => {},
  })
  mockState.readPublisherNapiPlatformsCalls.length = 0
  mockState.readPublisherNapiPlatformsImpl = async () => []
  mockState.resolveNpmWorkspaceLayoutImpl = () => ({
    packages: [{ name: 'pkg-b' }, { name: 'pkg-a' }],
    subject: { name: 'pkg-root' },
  })
  mockState.resolvePinnedNpmImpl = () => ({ npmPath: '/mock/bin/npm' })
  mockState.runCaptureCalls.length = 0
  mockState.runCaptureImpl = async () => ({ stdout: '11.10.0\n' })
  mockState.scriptArgs = []
  mockState.sleepCalls.length = 0
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = () => createScriptedChild({ exitCode: 0 })
  mockState.stdoutWrites.length = 0
}

function makeDesired(
  overrides: Partial<TrustedPublisherDesired> = {},
): TrustedPublisherDesired {
  return {
    allowManageDistTags: true,
    allowNpmPublish: false,
    environmentName: 'publish-npm',
    repositoryName: 'vowen',
    repositoryOwner: 'example-org',
    workflowFilename: 'publish-npm.yml',
    ...overrides,
  }
}

function makeBindingJson(overrides: Record<string, unknown> = {}) {
  return {
    claims: {
      environment: 'publish-npm',
      repository: 'example-org/vowen',
      workflow_ref: { file: 'publish-npm.yml' },
    },
    id: 'binding-1',
    permissions: ['createStagedPackage', 'manageDistTags'],
    type: 'github',
    ...overrides,
  }
}

function makeHumanBinding(
  overrides: {
    environment?: string | undefined
    file?: string | undefined
    id?: string | undefined
    permissions?: string | undefined
    repository?: string | undefined
    type?: string | undefined
  } = {},
): string {
  return [
    `type: ${overrides.type ?? 'github'}`,
    `id: ${overrides.id ?? 'binding-1'}`,
    `repository: ${overrides.repository ?? 'example-org/vowen'}`,
    `file: ${overrides.file ?? 'publish-npm.yml'}`,
    `environment: ${overrides.environment ?? 'publish-npm'}`,
    `permissions: ${overrides.permissions ?? 'npm stage publish, npm dist-tag'}`,
  ].join('\n')
}

test('top-level entrypoint registers main via runMain when isMainModule is true', () => {
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(typeof entry.fn, 'function')
  assert.deepEqual(
    (entry.meta as { json?: string; describe?: string }).json,
    'result',
  )
})

test('parseTrustArgs parses apply, repo forms, positional packages, and ignores unknown flags', () => {
  assert.deepEqual(
    trustMod.parseTrustArgs([
      'pkg-a',
      '--apply',
      '--repo',
      'org/one',
      '--unknown',
      'pkg-b',
      '--repo=org/two',
    ]),
    {
      apply: true,
      packages: ['pkg-a', 'pkg-b'],
      repo: 'org/two',
    },
  )
  assert.deepEqual(trustMod.parseTrustArgs([]), {
    apply: false,
    packages: [],
    repo: undefined,
  })
})

test('meetsMinimumVersion compares numeric semver parts with v-prefix and missing parts', () => {
  assert.equal(trustMod.meetsMinimumVersion('v11.10.0', '11.10.0'), true)
  assert.equal(trustMod.meetsMinimumVersion('12', '11.10.0'), true)
  assert.equal(trustMod.meetsMinimumVersion('11.11.0', '11.10.0'), true)
  assert.equal(trustMod.meetsMinimumVersion('11.10.1', '11.10.0'), true)
  assert.equal(trustMod.meetsMinimumVersion('11.9.9', '11.10.0'), false)
  assert.equal(trustMod.meetsMinimumVersion('10.99.0', '11.10.0'), false)
  assert.equal(trustMod.meetsMinimumVersion('invalid', '11.10.0'), false)
  assert.equal(trustMod.meetsMinimumVersion('11.10.0', '11.10'), true)
})

test('repoFromRepositoryValue extracts GitHub owner/name from strings, shortcuts, and objects', () => {
  assert.equal(trustMod.repoFromRepositoryValue(null), undefined)
  assert.equal(trustMod.repoFromRepositoryValue(42), undefined)
  assert.equal(trustMod.repoFromRepositoryValue({ url: '' }), undefined)
  assert.equal(trustMod.repoFromRepositoryValue({ url: 123 }), undefined)
  assert.equal(
    trustMod.repoFromRepositoryValue('github:example-org/vowen'),
    'example-org/vowen',
  )
  assert.equal(
    trustMod.repoFromRepositoryValue('github:example-org/vowen#main'),
    'example-org/vowen',
  )
  assert.equal(
    trustMod.repoFromRepositoryValue(
      'https://github.com/example-org/vowen.git',
    ),
    'example-org/vowen',
  )
  assert.equal(
    trustMod.repoFromRepositoryValue({
      url: 'git@github.com:example-org/vowen.git',
    }),
    'example-org/vowen',
  )
  assert.equal(
    trustMod.repoFromRepositoryValue(
      'https://github.com/example-org/vowen/tree/main?x=1#top',
    ),
    'example-org/vowen',
  )
  assert.equal(
    trustMod.repoFromRepositoryValue('https://gitlab.com/example-org/vowen'),
    undefined,
  )
})

test('deriveRepoFromRegistry handles capture errors, empty output, bad JSON, and valid packuments', async () => {
  resetState()
  mockState.runCaptureImpl = async () => {
    throw new Error('network down')
  }
  assert.equal(
    await trustMod.deriveRepoFromRegistry('/bin/npm', 'pkg', '/tmp'),
    undefined,
  )

  mockState.runCaptureImpl = async () => ({ stdout: '   ' })
  assert.equal(
    await trustMod.deriveRepoFromRegistry('/bin/npm', 'pkg', '/tmp'),
    undefined,
  )

  mockState.runCaptureImpl = async () => ({ stdout: '{not-json' })
  assert.equal(
    await trustMod.deriveRepoFromRegistry('/bin/npm', 'pkg', '/tmp'),
    undefined,
  )

  mockState.runCaptureImpl = async () => ({
    stdout: JSON.stringify({ url: 'https://github.com/org/repo.git' }),
  })
  assert.equal(
    await trustMod.deriveRepoFromRegistry('/bin/npm', 'pkg', '/tmp'),
    'org/repo',
  )
})

test('enumerateRepoPackages deduplicates and sorts subject and workspace package names', () => {
  resetState()
  mockState.resolveNpmWorkspaceLayoutImpl = () => ({
    packages: [
      { name: 'z-pkg' },
      { name: '' },
      { name: undefined },
      { name: 'a-pkg' },
      { name: 'root-pkg' },
    ],
    subject: { name: 'root-pkg' },
  })
  assert.deepEqual(trustMod.enumerateRepoPackages('/repo'), [
    'a-pkg',
    'root-pkg',
    'z-pkg',
  ])

  mockState.resolveNpmWorkspaceLayoutImpl = () => ({
    packages: [],
    subject: undefined,
  })
  assert.deepEqual(trustMod.enumerateRepoPackages('/repo'), [])
})

test('trustConnectionId, buildTrustRevokeArgs, and buildTrustWriteArgs format args and validate grants', () => {
  assert.equal(trustMod.trustConnectionId('type: github\n'), undefined)
  assert.equal(trustMod.trustConnectionId('  id: abc-123  \n'), 'abc-123')
  assert.equal(trustMod.trustConnectionId('id: one\nid: two\n'), undefined)

  assert.deepEqual(trustMod.buildTrustRevokeArgs('my-pkg', 'id-1'), [
    'trust',
    'revoke',
    'my-pkg',
    '--id=id-1',
  ])

  assert.throws(
    () =>
      trustMod.buildTrustWriteArgs(
        'my-pkg',
        makeDesired({ allowManageDistTags: true }),
      ),
    /cannot grant dist-tag management/,
  )

  assert.deepEqual(
    trustMod.buildTrustWriteArgs(
      'my-pkg',
      makeDesired({ allowManageDistTags: false, allowNpmPublish: false }),
    ),
    [
      'trust',
      'github',
      'my-pkg',
      '--file',
      'publish-npm.yml',
      '--repository',
      'example-org/vowen',
      '--environment',
      'publish-npm',
      '--allow-stage-publish',
      '--yes',
    ],
  )

  assert.deepEqual(
    trustMod.buildTrustWriteArgs(
      'my-pkg',
      makeDesired({ allowManageDistTags: false, allowNpmPublish: true }),
    ),
    [
      'trust',
      'github',
      'my-pkg',
      '--file',
      'publish-npm.yml',
      '--repository',
      'example-org/vowen',
      '--environment',
      'publish-npm',
      '--allow-stage-publish',
      '--allow-publish',
      '--yes',
    ],
  )
})

test('listOutputMatches and formatters render expected messages', () => {
  const desired = makeDesired()
  assert.equal(trustMod.listOutputMatches(makeHumanBinding(), desired), true)
  assert.equal(
    trustMod.listOutputMatches(
      `${makeHumanBinding({ id: 'a' })}\n${makeHumanBinding({ id: 'b' })}`,
      desired,
    ),
    false,
  )

  const failureNonEmpty = trustMod.formatVerifyFailure(
    'pkg-a',
    desired,
    '  mismatch  ',
  )
  assert.match(failureNonEmpty, /Saw:\s+mismatch/)
  const failureEmpty = trustMod.formatVerifyFailure('pkg-a', desired, '  \n')
  assert.match(failureEmpty, /\(no configuration\)/)

  assert.match(
    trustMod.formatUnverifiable('pkg-a', desired, 0),
    /reported success/,
  )
  assert.match(trustMod.formatUnverifiable('pkg-a', desired, 2), /exited 2/)
  assert.match(trustMod.formatAuthGate(3), /first of 3 write\(s\)/)

  assert.equal(trustMod.isOtpRequired('npm error code EOTP'), true)
  assert.equal(
    trustMod.isOtpRequired('This operation requires a one-time password'),
    true,
  )
  assert.equal(trustMod.isOtpRequired('all good'), false)
})

test('tclWord, buildExpectPtyScript, isPtyAllocationFailure, and urlAfterMarker behave cleanly', () => {
  assert.equal(
    trustMod.tclWord('plain/arg@1.0:foo-bar_baz+qux,x=y%z!'),
    'plain/arg@1.0:foo-bar_baz+qux,x=y%z!',
  )
  assert.equal(trustMod.tclWord('hello {world}\\n'), '{hello \\{world\\}\\\\n}')
  assert.equal(trustMod.tclWord(''), '{}')

  const expectScript = trustMod.buildExpectPtyScript('/path/to/npm', [
    'trust',
    'revoke',
    'with space',
  ])
  assert.match(expectScript, /set timeout 360/)
  assert.match(
    expectScript,
    /spawn -noecho \/path\/to\/npm trust revoke \{with space\}/,
  )

  assert.equal(trustMod.isPtyAllocationFailure('anything', 0), false)
  assert.equal(trustMod.isPtyAllocationFailure('   \n', 1), true)
  assert.equal(
    trustMod.isPtyAllocationFailure('script: tcgetattr: invalid', 1),
    true,
  )
  assert.equal(
    trustMod.isPtyAllocationFailure('script: ok\nnpm error code EOTP', 1),
    false,
  )
  assert.equal(
    trustMod.isPtyAllocationFailure('custombin failed', 1, 'custombin'),
    false,
  )

  assert.equal(
    trustMod.urlAfterMarker(
      'open auth/cli/not-a-url\nplease visit auth/cli/id https://www.npmjs.com/auth/cli/abc-123\n',
      'auth/cli/',
    ),
    'https://www.npmjs.com/auth/cli/abc-123',
  )
  assert.equal(
    trustMod.urlAfterMarker('no marker here', 'auth/cli/'),
    undefined,
  )
})

test('classifyTrustReadFailure categorizes npm error codes, HTTP statuses, and fallbacks', () => {
  const mk = (code: number, output: string): TrustCommandResult => ({
    code,
    output,
  })
  assert.equal(
    trustMod.classifyTrustReadFailure(mk(1, 'npm error code EUNKNOWNCOMMAND')),
    'CLI unsupported (EUNKNOWNCOMMAND)',
  )
  assert.equal(
    trustMod.classifyTrustReadFailure(mk(1, 'npm code EUSAGE')),
    'CLI unsupported (EUSAGE)',
  )
  assert.equal(
    trustMod.classifyTrustReadFailure(mk(1, 'npm error code E401')),
    'permission or authentication scope (E401)',
  )
  assert.equal(
    trustMod.classifyTrustReadFailure(mk(1, 'npm error code E403')),
    'permission or authentication scope (E403)',
  )
  assert.equal(
    trustMod.classifyTrustReadFailure(mk(1, 'npm error code EOTP')),
    'one-time approval incomplete (EOTP)',
  )
  assert.equal(
    trustMod.classifyTrustReadFailure(mk(1, 'statusCode: 429')),
    'registry endpoint response (HTTP 429)',
  )
  assert.equal(
    trustMod.classifyTrustReadFailure(mk(0, 'garbled output')),
    'response parse failure',
  )
  assert.equal(
    trustMod.classifyTrustReadFailure(mk(7, 'unknown failure')),
    'command exit 7',
  )
})

test('parseTrustListJson extracts JSON bindings, handles malformed brackets, and falls back to human format', () => {
  assert.deepEqual(trustMod.parseTrustListJson('  \u001b[32m  \u001b[0m '), [])

  const noisyJson = [
    'npm notice some prefix {broken [json',
    '{"notABinding": true, "msg": "brace } [ \\"escaped\\" \\\\"}',
    '{mismatch]',
    '{"unterminated": "abc',
    JSON.stringify([
      'ignored',
      makeBindingJson(),
      { type: 'github', permissions: 'invalid-non-array' },
    ]),
    '{bad: json}',
  ].join('\n')
  const parsed = trustMod.parseTrustListJson(noisyJson)
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0]?.id, 'binding-1')

  const singleObj = trustMod.parseTrustListJson(
    JSON.stringify(makeBindingJson({ id: 'obj-1' })),
  )
  assert.equal(singleObj[0]?.id, 'obj-1')

  const humanParsed = trustMod.parseTrustListJson(
    makeHumanBinding({ id: 'h-1' }),
  )
  assert.equal(humanParsed[0]?.id, 'h-1')

  assert.throws(
    () => trustMod.parseTrustListJson('random text with no bindings'),
    /missing trusted-publisher data/,
  )
})

test('runCaptureBoth collects stdout and stderr and handles null exit codes', async () => {
  resetState()
  mockState.isWin32 = true
  mockState.spawnHandler = () =>
    createScriptedChild({
      exitCode: null,
      steps: [
        { stream: 'stdout', text: 'out-' },
        { stream: 'stderr', text: 'err' },
      ],
    })
  const res = await trustMod.runCaptureBoth(
    '/bin/npm',
    ['trust', 'list'],
    '/tmp',
  )
  assert.deepEqual(res, { code: 1, output: 'out-err' })
  assert.equal(mockState.spawnCalls[0]?.options['shell'], true)
})

test('openApprovalUrl, approvalDeps.startTask, and closeApprovalSession manage browser session lifecycle', async () => {
  resetState()
  const closed: string[] = []
  let callNum = 0
  mockState.openNativeNpmGrantUrlImpl = async (targetUrl, options) => {
    callNum += 1
    const idx = callNum
    assert.equal(targetUrl, 'https://www.npmjs.com/auth/cli/1')
    assert.equal(options?.taskName, idx === 1 ? 'Pkg publish' : 'npm-approval')
    return {
      async close() {
        closed.push(`session-${idx}`)
      },
    }
  }

  // Safe no-op when no session is open.
  await trustMod.closeApprovalSession()

  const opts: NpmApprovalOptions = {
    publishContext: { packageName: 'pkg', taskName: 'Pkg publish' },
  }
  await trustMod.openApprovalUrl('https://www.npmjs.com/auth/cli/1', opts)
  // Opening a second URL closes the first session first.
  await trustMod.openApprovalUrl('https://www.npmjs.com/auth/cli/1')
  assert.deepEqual(closed, ['session-1'])

  await trustMod.closeApprovalSession()
  assert.deepEqual(closed, ['session-1', 'session-2'])
})

test('runNativeNpmOperation handles non-PTY path, prompt answering, partial/trailing stdout/stderr, and redaction', async () => {
  resetState()
  mockState.buildPtyInvocationImpl = () => undefined
  const stdinWrites: string[] = []
  const openedUrls: string[] = []
  mockState.openNativeNpmGrantUrlImpl = async url => {
    openedUrls.push(url)
    return { close: async () => {} }
  }
  mockState.spawnHandler = () =>
    createScriptedChild({
      closeDelayMs: 320,
      exitCode: 0,
      onStdinWrite: data => stdinWrites.push(data),
      steps: [
        { delayMs: 0, stream: 'stdout', text: 'Press ENTER to continue' },
        { delayMs: 10, stream: 'stdout', text: ' (again press enter)\n' },
        { delayMs: 20, stream: 'stderr', text: 'err-part1' },
        { delayMs: 30, stream: 'stderr', text: ' err-part2\n' },
        // URL without trailing newline so the 250ms trailing timer fires!
        {
          delayMs: 40,
          stream: 'stdout',
          text: 'Approve at https://www.npmjs.com/auth/cli/token-123',
        },
      ],
    })

  const res = await trustMod.runTrustCommandInteractive(
    '/mock/npm',
    ['trust'],
    '/tmp',
  )
  assert.equal(res.code, 0)
  assert.match(res.output, /\[redacted npm authentication grant\]/)
  assert.deepEqual(stdinWrites, ['\n'])
  assert.deepEqual(openedUrls, ['https://www.npmjs.com/auth/cli/token-123'])
  assert.equal(mockState.spawnCalls.length, 1)
  assert.ok(
    mockState.stdoutWrites
      .join('')
      .includes('[redacted npm authentication grant]'),
  )
})

test('runNativeNpmOperation handles approval disconnect tolerance and fatal approval failure killing child', async () => {
  resetState()
  mockState.buildPtyInvocationImpl = () => undefined

  // 1. Disconnected browser with unknown effect logs info and does not fail.
  mockState.openNativeNpmGrantUrlImpl = async () => {
    const err = new Error('disconnected') as Error & {
      code?: string
      effect?: string
    }
    err.code = 'BROWSER_DISCONNECTED'
    err.effect = 'unknown'
    throw err
  }
  mockState.spawnHandler = () =>
    createScriptedChild({
      closeDelayMs: 40,
      exitCode: 0,
      steps: [
        {
          delayMs: 0,
          stream: 'stdout',
          text: 'https://www.npmjs.com/auth/cli/disc\n',
        },
      ],
    })
  const okRes = await trustMod.runNativeNpmOperation(
    '/mock/npm',
    ['trust'],
    '/tmp',
  )
  assert.equal(okRes.code, 0)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'info' && l.message.includes('Browser connection closed'),
    ),
  )

  // 2. Other approval error kills child (even if kill throws) and rethrows.
  resetState()
  mockState.buildPtyInvocationImpl = () => undefined
  let killed = false
  mockState.openNativeNpmGrantUrlImpl = async () => {
    throw new Error('approval boom')
  }
  mockState.spawnHandler = () =>
    createScriptedChild({
      closeDelayMs: 40,
      exitCode: null,
      killImpl: () => {
        killed = true
        throw new Error('already exited')
      },
      steps: [
        {
          delayMs: 0,
          stream: 'stdout',
          text: 'https://www.npmjs.com/auth/cli/fail\n',
        },
      ],
    })
  await assert.rejects(
    () => trustMod.runNativeNpmOperation('/mock/npm', ['trust'], '/tmp'),
    /approval boom/,
  )
  assert.equal(killed, true)
})

test('runNativeNpmOperation falls back from script(1) to expect(1) to plain spawn', async () => {
  // 1. script fails PTY allocation, expect succeeds.
  resetState()
  mockState.existsSyncImpl = p => p === trustMod.EXPECT_PATH
  mockState.spawnHandler = command => {
    if (command === 'script') {
      return createScriptedChild({
        exitCode: 1,
        steps: [{ stream: 'stderr', text: 'script: tcgetattr failed\n' }],
      })
    }
    return createScriptedChild({
      exitCode: 0,
      steps: [{ stream: 'stdout', text: 'npm ok' }],
    })
  }
  const expectRes = await trustMod.runTrustWriteInteractive(
    '/bin/npm',
    ['trust'],
    '/tmp',
  )
  assert.equal(expectRes, 0)
  assert.deepEqual(
    mockState.spawnCalls.map(c => c.command),
    ['script', trustMod.EXPECT_PATH],
  )

  // 2. script and expect both fail PTY allocation -> plain spawn.
  resetState()
  mockState.existsSyncImpl = p => p === trustMod.EXPECT_PATH
  mockState.spawnHandler = command => {
    if (command === 'script' || command === trustMod.EXPECT_PATH) {
      return createScriptedChild({ exitCode: 1 })
    }
    return createScriptedChild({
      exitCode: 0,
      steps: [{ stream: 'stdout', text: 'npm plain ok\n' }],
    })
  }
  const plainFromExpect = await trustMod.runNativeNpmOperation(
    '/bin/npm',
    ['trust'],
    '/tmp',
  )
  assert.equal(plainFromExpect.code, 0)
  assert.deepEqual(
    mockState.spawnCalls.map(c => c.command),
    ['script', trustMod.EXPECT_PATH, '/bin/npm'],
  )

  // 3. expect missing -> skips expect directly to plain spawn.
  resetState()
  mockState.existsSyncImpl = () => false
  mockState.spawnHandler = command => {
    if (command === 'script') {
      return createScriptedChild({ exitCode: 1 })
    }
    return createScriptedChild({
      exitCode: 2,
      steps: [{ stream: 'stderr', text: 'npm err\n' }],
    })
  }
  const plainDirect = await trustMod.runNativeNpmOperation(
    '/bin/npm',
    ['trust'],
    '/tmp',
  )
  assert.equal(plainDirect.code, 2)
  assert.deepEqual(
    mockState.spawnCalls.map(c => c.command),
    ['script', '/bin/npm'],
  )

  // 4. script succeeds (or npm spoke) -> returns first attempt directly.
  resetState()
  mockState.spawnHandler = () =>
    createScriptedChild({
      exitCode: 1,
      steps: [{ stream: 'stderr', text: 'npm error code EOTP\n' }],
    })
  const scriptOk = await trustMod.runNativeNpmOperation(
    '/bin/npm',
    ['trust'],
    '/tmp',
  )
  assert.equal(scriptOk.code, 1)
  assert.equal(mockState.spawnCalls.length, 1)
})

test('main executes runTrust and always closes approval session in finally', async () => {
  resetState()
  const closed: string[] = []
  mockState.openNativeNpmGrantUrlImpl = async () => ({
    close: async () => {
      closed.push('closed')
    },
  })
  await trustMod.openApprovalUrl('https://www.npmjs.com/auth/cli/sess')

  // Trigger early exit (no packages) through runMain's captured fn.
  mockState.resolveNpmWorkspaceLayoutImpl = () => ({
    packages: [],
    subject: undefined,
  })
  const entry = mockState.runMainCalls[0]!
  await (entry.fn as () => Promise<void>)()
  assert.deepEqual(closed, ['closed'])
  assert.equal(process.exitCode, 1)

  // Even when runTrust throws (foreign --repo without packages), finally closes session.
  resetState()
  mockState.openNativeNpmGrantUrlImpl = async () => ({
    close: async () => {
      closed.push('closed')
    },
  })
  await trustMod.openApprovalUrl('https://www.npmjs.com/auth/cli/sess')
  mockState.scriptArgs = ['--repo', 'other/repo']
  await assert.rejects(() => trustMod.main(), /Package selection is required/)
  assert.deepEqual(closed, ['closed', 'closed'])
})

test('runTrust guards missing packages, missing pinned npm, and old npm versions', async () => {
  // 1. Missing pinned npm (with refusal and without refusal).
  resetState()
  mockState.scriptArgs = ['pkg-a']
  mockState.resolvePinnedNpmImpl = () => ({ refusal: 'not installed' })
  await trustMod.main()
  assert.equal(process.exitCode, 1)
  assert.ok(mockState.logs.some(l => l.message.includes('not installed')))

  resetState()
  mockState.scriptArgs = ['pkg-a']
  mockState.resolvePinnedNpmImpl = () => ({})
  await trustMod.main()
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(l =>
      l.message.includes('cannot resolve the pinned npm'),
    ),
  )

  // 2. Too-old npm version and empty npm version.
  resetState()
  mockState.scriptArgs = ['pkg-a']
  mockState.runCaptureImpl = async () => ({ stdout: '11.9.0\n' })
  await trustMod.main()
  assert.equal(process.exitCode, 1)
  assert.ok(mockState.logs.some(l => l.message.includes('11.9.0')))

  resetState()
  mockState.scriptArgs = ['pkg-a']
  mockState.runCaptureImpl = async () => ({ stdout: '' })
  await trustMod.main()
  assert.equal(process.exitCode, 1)
  assert.ok(mockState.logs.some(l => l.message.includes('(unknown)')))
})

test('runTrust dry-run plans packages, derives repo, caches platforms, retries rate limits, and logs table', async () => {
  resetState()
  // No explicit packages -> uses localPackages + localRepository, except we pass explicit packages to test derive + cache + unreadable + all labels.
  mockState.scriptArgs = [
    'pkg-conform',
    'pkg-add',
    'pkg-stale',
    'pkg-repair',
    'pkg-unreadable',
    'pkg-noderive',
  ]
  mockState.currentPublisherRepositoryImpl = () => undefined
  mockState.runCaptureImpl = async (_cmd, args) => {
    if (args[0] === '--version') {
      return { stdout: '11.10.0\n' }
    }
    const pkg = args[1]
    if (pkg === 'pkg-noderive') {
      return { stdout: '' }
    }
    return { stdout: JSON.stringify('github:example-org/vowen') }
  }

  let staleAttempts = 0
  mockState.spawnHandler = (_cmd, args) => {
    const pkg = args[2]
    if (pkg === 'pkg-conform') {
      return createScriptedChild({
        exitCode: 0,
        steps: [
          { stream: 'stdout', text: JSON.stringify([makeBindingJson()]) },
        ],
      })
    }
    if (pkg === 'pkg-add') {
      return createScriptedChild({
        exitCode: 0,
        steps: [
          {
            stream: 'stdout',
            text: JSON.stringify([
              makeBindingJson({
                claims: {
                  environment: 'npm-publish',
                  repository: 'example-org/vowen',
                  workflow_ref: { file: 'npm-publish.yml' },
                },
                id: 'legacy-1',
              }),
            ]),
          },
        ],
      })
    }
    if (pkg === 'pkg-stale') {
      staleAttempts += 1
      if (staleAttempts === 1) {
        // Rate limit on first attempt -> triggers sleep + retry!
        return createScriptedChild({
          exitCode: 1,
          steps: [{ stream: 'stderr', text: 'npm error code E429 rate limit' }],
        })
      }
      return createScriptedChild({
        exitCode: 0,
        steps: [
          {
            stream: 'stdout',
            text: JSON.stringify([
              makeBindingJson({ id: 'canon-1' }),
              makeBindingJson({
                claims: {
                  environment: 'npm-publish',
                  repository: 'example-org/vowen',
                  workflow_ref: { file: 'npm-publish.yml' },
                },
                id: 'legacy-2',
              }),
            ]),
          },
        ],
      })
    }
    if (pkg === 'pkg-repair') {
      // Two canonical bindings -> canonicalPresent = true, matches = false, staleIds = [] -> "would repair canonical"
      return createScriptedChild({
        exitCode: 0,
        steps: [
          {
            stream: 'stdout',
            text: JSON.stringify([
              makeBindingJson({ id: 'c1' }),
              makeBindingJson({ id: 'c2' }),
            ]),
          },
        ],
      })
    }
    // pkg-unreadable -> unparseable output triggers parse catch -> unreadable
    return createScriptedChild({
      exitCode: 0,
      steps: [{ stream: 'stdout', text: 'unparseable response' }],
    })
  }

  await trustMod.main()

  assert.equal(process.exitCode, 1)
  assert.deepEqual(mockState.sleepCalls, [trustMod.WRITE_SPACING_MS])
  // readPublisherNapiPlatforms cached across packages in the same repo.
  assert.deepEqual(mockState.readPublisherNapiPlatformsCalls, [
    'example-org/vowen',
  ])
  const allLogs = mockState.logs.map(l => l.message).join('\n')
  assert.match(allLogs, /cannot derive a repository for pkg-noderive/)
  assert.match(allLogs, /pkg-conform: conforms/)
  assert.match(allLogs, /pkg-add: would add canonical and remove 1 superseded/)
  assert.match(allLogs, /pkg-stale: would remove 1 superseded/)
  assert.match(allLogs, /pkg-repair: would repair canonical/)
  assert.match(allLogs, /pkg-unreadable: unreadable/)
  assert.match(allLogs, /Re-run with --apply/)
})

test('runTrust --apply handles all-conforming, unreadable-only, and full write/verify/revoke lifecycle', async () => {
  // 1. All local packages already conform under --apply.
  resetState()
  mockState.scriptArgs = ['--apply']
  mockState.buildPtyInvocationImpl = () => undefined
  mockState.resolveNpmWorkspaceLayoutImpl = () => ({
    packages: [{ name: 'pkg-a' }],
    subject: undefined,
  })
  mockState.spawnHandler = () =>
    createScriptedChild({
      exitCode: 0,
      steps: [{ stream: 'stdout', text: makeHumanBinding() }],
    })
  await trustMod.main()
  assert.equal(process.exitCode, undefined)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'success' &&
        l.message.includes('every named package already conforms'),
    ),
  )

  // 2. Unreadable only under --apply (no pending writes).
  resetState()
  mockState.scriptArgs = ['pkg-a', '--repo', 'example-org/vowen', '--apply']
  mockState.buildPtyInvocationImpl = () => undefined
  mockState.spawnHandler = () =>
    createScriptedChild({
      exitCode: 1,
      steps: [{ stream: 'stderr', text: 'npm error code E403' }],
    })
  await trustMod.main()
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(l =>
      l.message.includes('unreadable package(s) above remain unproven'),
    ),
  )

  // 3. Apply batch covering:
  //   - pkg-ok: missing canonical, applyOne succeeds, verify succeeds, no stale -> configured
  //   - pkg-revoke-ok: canonical present + stale with id, revoke succeeds, re-verify succeeds -> configured
  //   - pkg-unverified: verify read hits EOTP -> unverified
  //   - pkg-apply-fail: applyOne returns failed status, verify fails -> failed
  //   - pkg-missing-id: stale without id -> revokeFailed -> failed
  //   - pkg-revoke-fail: revoke returns exit 1 -> revokeFailed -> failed
  //   - pkg-reverify-fail: revoke succeeds, re-verify still shows stale -> failed
  resetState()
  mockState.scriptArgs = [
    'pkg-ok',
    'pkg-revoke-ok',
    'pkg-unverified',
    'pkg-apply-fail',
    'pkg-missing-id',
    'pkg-revoke-fail',
    'pkg-reverify-fail',
    '--repo',
    'example-org/vowen',
    '--apply',
  ]
  mockState.buildPtyInvocationImpl = () => undefined
  mockState.applyOneImpl = async pkg => ({
    status: pkg === 'pkg-apply-fail' ? 'failed' : 'conforms',
  })

  const listReads = new Map<string, number>()
  mockState.spawnHandler = (_cmd, args) => {
    const sub = args[1]
    const pkg = args[2]!
    if (sub === 'revoke') {
      return createScriptedChild({
        exitCode: pkg === 'pkg-revoke-fail' ? 1 : 0,
      })
    }
    const attempt = (listReads.get(pkg) ?? 0) + 1
    listReads.set(pkg, attempt)

    if (pkg === 'pkg-ok') {
      return createScriptedChild({
        exitCode: 0,
        steps: [
          {
            stream: 'stdout',
            text: attempt === 1 ? '' : makeHumanBinding(),
          },
        ],
      })
    }
    if (pkg === 'pkg-revoke-ok') {
      return createScriptedChild({
        exitCode: 0,
        steps: [
          {
            stream: 'stdout',
            text:
              attempt <= 2
                ? `${makeHumanBinding({ id: 'canon' })}\n${makeHumanBinding({
                    environment: 'npm-publish',
                    file: 'npm-publish.yml',
                    id: 'old-1',
                  })}`
                : makeHumanBinding({ id: 'canon' }),
          },
        ],
      })
    }
    if (pkg === 'pkg-unverified') {
      return createScriptedChild({
        exitCode: attempt === 1 ? 0 : 1,
        steps: [
          {
            stream: 'stdout',
            text: attempt === 1 ? '' : 'npm error code EOTP',
          },
        ],
      })
    }
    if (pkg === 'pkg-apply-fail') {
      return createScriptedChild({
        exitCode: 0,
        steps: [{ stream: 'stdout', text: '' }],
      })
    }
    if (pkg === 'pkg-missing-id') {
      // Read 1 (plan) & Read 2 (verify): canonical + legacy WITHOUT id.
      return createScriptedChild({
        exitCode: 0,
        steps: [
          {
            stream: 'stdout',
            text: [
              makeHumanBinding({ id: 'canon' }),
              'type: github',
              'repository: example-org/vowen',
              'file: npm-publish.yml',
              'environment: npm-publish',
              'permissions: npm stage publish, npm dist-tag',
            ].join('\n'),
          },
        ],
      })
    }
    if (pkg === 'pkg-revoke-fail') {
      return createScriptedChild({
        exitCode: 0,
        steps: [
          {
            stream: 'stdout',
            text: `${makeHumanBinding({ id: 'canon' })}\n${makeHumanBinding({
              environment: 'npm-publish',
              file: 'npm-publish.yml',
              id: 'old-2',
            })}`,
          },
        ],
      })
    }
    // pkg-reverify-fail: stale remains on attempt 3
    return createScriptedChild({
      exitCode: 0,
      steps: [
        {
          stream: 'stdout',
          text: `${makeHumanBinding({ id: 'canon' })}\n${makeHumanBinding({
            environment: 'npm-publish',
            file: 'npm-publish.yml',
            id: 'old-3',
          })}`,
        },
      ],
    })
  }

  await trustMod.main()

  assert.equal(process.exitCode, 1)
  // 6 sleeps for 7 pending packages (i > 0).
  assert.equal(mockState.sleepCalls.length, 6)
  const summary = mockState.logs.find(l =>
    l.message.startsWith('Trusted-publisher summary:'),
  )?.message
  assert.equal(
    summary,
    'Trusted-publisher summary: 2 configured, 0 already conforming, 0 unreadable, 1 unverifiable, 4 failed.',
  )

  // 4. Clean green apply run keeps exitCode undefined.
  resetState()
  mockState.scriptArgs = ['pkg-green', '--repo', 'example-org/vowen', '--apply']
  mockState.buildPtyInvocationImpl = () => undefined
  let greenReads = 0
  mockState.spawnHandler = () => {
    greenReads += 1
    return createScriptedChild({
      exitCode: 0,
      steps: [
        { stream: 'stdout', text: greenReads === 1 ? '' : makeHumanBinding() },
      ],
    })
  }
  await trustMod.main()
  assert.equal(process.exitCode, undefined)
})
