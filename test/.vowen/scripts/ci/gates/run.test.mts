import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire, registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import type { PendingPush } from '../../../../../packages/ai/catalog/hooks/vowen/_shared/push/green.mts'
import type { CiRunProgress } from '../../../../../.vowen/scripts/ci/fix/wait.mts'
import type { CiGatePhase } from '../../../../../.vowen/scripts/ci/gates/run.mts'

interface SpawnCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface SpawnResult {
  code: number | null
  signal?: string | null | undefined
  stdout?: string | undefined
  stderr?: string | undefined
}

interface GitSpawnCall {
  args: readonly string[]
  options: Record<string, unknown>
}

interface ClearPendingPushCall {
  repoDir: string
  sha: string
  branch: string
}

interface WaitForExactCiRunConfig {
  branch: string
  repo: string
  policy: unknown
  requiredJobs?: readonly string[] | undefined
  sha: string
  onProgress?: ((progress: CiRunProgress) => void) | undefined
}

interface CiGatesMockState {
  clearPendingPushCalls: ClearPendingPushCall[]
  gitSpawnCalls: GitSpawnCall[]
  gitSpawnHandler: (
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<SpawnResult>
  installChildTeardownCalls: number
  pendingPush: PendingPush | undefined
  readPendingPushCalls: string[]
  readWorkflowPolicyCalls: Array<{
    repository: { owner: string; repo: string }
    baseSha: string
  }>
  readWorkflowPolicyHandler: (
    repository: { owner: string; repo: string },
    baseSha: string,
  ) => { workflow: string; jobs: unknown[] }
  resolvePnpmCalls: Array<readonly string[]>
  runMainCalls: Array<{
    fn: () => Promise<unknown>
    meta: { describe: string; help: string; json: string }
  }>
  scriptArgs: string[]
  spawnCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<SpawnResult>
  stdoutWrites: string[]
  tempRepoRoot: string
  waitForExactCiRunCalls: WaitForExactCiRunConfig[]
  waitForExactCiRunHandler: (config: WaitForExactCiRunConfig) => Promise<number>
}

const tempRepoRoot = realpathSync(
  mkdtempSync(path.join(os.tmpdir(), 'ci-gates-run-test-')),
)
const requireFromTest = createRequire(import.meta.url)

function writeTempPackageJson(scripts?: Record<string, string>): void {
  const pkgPath = path.join(tempRepoRoot, 'package.json')
  writeFileSync(
    pkgPath,
    JSON.stringify(scripts === undefined ? { name: 'test' } : { scripts }),
    'utf8',
  )
  delete requireFromTest.cache[requireFromTest.resolve(pkgPath)]
}

writeTempPackageJson({
  build: 'echo build',
  check: 'echo check',
  'check:dogfood-lint': 'echo dogfood',
  'check:scripts-tested': 'echo scripts-tested',
  'format:check': 'echo format',
  lint: 'echo lint',
  'template:check': 'echo template',
  'template:check:format': 'echo template-format',
})

const MOCK_KEY = Symbol.for('vowen.test.ciGatesRunMocks')
const SHA_1 = '1111111111111111111111111111111111111111'
const SHA_2 = '2222222222222222222222222222222222222222'
const SHA_3 = '3333333333333333333333333333333333333333'

const mockState: CiGatesMockState = {
  clearPendingPushCalls: [],
  gitSpawnCalls: [],
  gitSpawnHandler: async () => ({ code: 0, stdout: '' }),
  installChildTeardownCalls: 0,
  pendingPush: undefined,
  readPendingPushCalls: [],
  readWorkflowPolicyCalls: [],
  readWorkflowPolicyHandler: () => ({ workflow: 'ci-gates.yml', jobs: [] }),
  resolvePnpmCalls: [],
  runMainCalls: [],
  scriptArgs: [],
  spawnCalls: [],
  spawnHandler: async () => ({ code: 0, stdout: '' }),
  stdoutWrites: [],
  tempRepoRoot,
  waitForExactCiRunCalls: [],
  waitForExactCiRunHandler: async () => 101,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:ci-gates-git-exec') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ciGatesRunMocks')]
          export function gitSpawn(args, options = {}) {
            state.gitSpawnCalls.push({ args, options })
            return state.gitSpawnHandler(args, options)
          }
        `,
      }
    }
    if (url === 'mock:ci-gates-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ciGatesRunMocks')]
          export function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:ci-gates-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ciGatesRunMocks')]
          export const REPO_ROOT = state.tempRepoRoot
        `,
      }
    }
    if (url === 'mock:ci-gates-push-green') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ciGatesRunMocks')]
          export function readPendingPush(repoDir) {
            state.readPendingPushCalls.push(repoDir)
            return state.pendingPush
          }
          export function clearPendingPush(repoDir, sha, branch) {
            state.clearPendingPushCalls.push({ repoDir, sha, branch })
          }
        `,
      }
    }
    if (url === 'mock:ci-gates-delivery') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ciGatesRunMocks')]
          export function waitForExactCiRun(config) {
            state.waitForExactCiRunCalls.push(config)
            return state.waitForExactCiRunHandler(config)
          }
        `,
      }
    }
    if (url === 'mock:ci-gates-workflow-source') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ciGatesRunMocks')]
          export function readCiWorkflowPolicy(repository, baseSha) {
            state.readWorkflowPolicyCalls.push({ repository, baseSha })
            return state.readWorkflowPolicyHandler(repository, baseSha)
          }
        `,
      }
    }
    if (url === 'mock:ci-gates-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:ci-gates-lifecycle') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ciGatesRunMocks')]
          export function installChildTeardown() {
            state.installChildTeardownCalls += 1
          }
        `,
      }
    }
    if (url === 'mock:ci-gates-pnpm-command') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ciGatesRunMocks')]
          export function resolvePnpmCommand(args) {
            state.resolvePnpmCalls.push(args)
            return { command: 'pnpm-resolved', args }
          }
        `,
      }
    }
    if (url === 'mock:ci-gates-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ciGatesRunMocks')]
          export function getScriptArgs() {
            return state.scriptArgs
          }
          export function scriptStdio(mode) {
            return mode
          }
          export function writeScriptStdout(text) {
            state.stdoutWrites.push(text)
          }
        `,
      }
    }
    if (url === 'mock:ci-gates-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ciGatesRunMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/ci/gates/run.mts')) {
      if (specifier === '../../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:ci-gates-git-exec' }
      }
      if (specifier === '../../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:ci-gates-child-process' }
      }
      if (specifier === '../../paths.mts') {
        return { shortCircuit: true, url: 'mock:ci-gates-paths' }
      }
      if (
        specifier ===
        '../../../../packages/ai/catalog/hooks/vowen/_shared/push/green.mts'
      ) {
        return { shortCircuit: true, url: 'mock:ci-gates-push-green' }
      }
      if (specifier === '../fix/delivery.mts') {
        return { shortCircuit: true, url: 'mock:ci-gates-delivery' }
      }
      if (specifier === '../workflow-source.mts') {
        return { shortCircuit: true, url: 'mock:ci-gates-workflow-source' }
      }
      if (specifier === '../../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:ci-gates-is-main' }
      }
      if (specifier === '../../process/lifecycle.mts') {
        return { shortCircuit: true, url: 'mock:ci-gates-lifecycle' }
      }
      if (specifier === '../../process/pnpm-command.mts') {
        return { shortCircuit: true, url: 'mock:ci-gates-pnpm-command' }
      }
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:ci-gates-script-output' }
      }
      if (specifier === '../../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:ci-gates-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  buildCiGatePlan,
  main,
  parseCiGateArgs,
  runCiGatePlan,
  validateCiGateInvocation,
} = await import('../../../../../.vowen/scripts/ci/gates/run.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRepoRoot, { recursive: true, force: true })
})

function resetMocks(): void {
  mockState.clearPendingPushCalls = []
  mockState.gitSpawnCalls = []
  mockState.gitSpawnHandler = async () => ({ code: 0, stdout: '' })
  mockState.pendingPush = undefined
  mockState.readPendingPushCalls = []
  mockState.readWorkflowPolicyCalls = []
  mockState.readWorkflowPolicyHandler = () => ({
    workflow: 'ci-gates.yml',
    jobs: [],
  })
  mockState.resolvePnpmCalls = []
  mockState.scriptArgs = []
  mockState.spawnCalls = []
  mockState.spawnHandler = async () => ({ code: 0, stdout: '' })
  mockState.stdoutWrites = []
  mockState.waitForExactCiRunCalls = []
  mockState.waitForExactCiRunHandler = async () => 101
}

function setupRemoteGitMocks(options: {
  branch?: string
  localSha?: string
  originUrl?: string
  remoteLine?: string
  mergeBaseCode?: number
  gitCode?: number
}): void {
  const branch = options.branch ?? 'main'
  const localSha = options.localSha ?? SHA_1
  const originUrl = options.originUrl ?? 'https://github.com/acme/vowen.git'
  const remoteLine = options.remoteLine ?? `${localSha}\trefs/heads/${branch}\n`
  mockState.gitSpawnHandler = async args => {
    if (options.gitCode !== undefined && options.gitCode !== 0) {
      return { code: options.gitCode, stdout: undefined }
    }
    if (args[0] === 'symbolic-ref') {
      return { code: 0, stdout: `${branch}\n` }
    }
    if (args[0] === 'rev-parse') {
      return { code: 0, stdout: `${localSha}\n` }
    }
    if (args[0] === 'remote') {
      return { code: 0, stdout: `${originUrl}\n` }
    }
    return { code: 1, stdout: '' }
  }
  mockState.spawnHandler = async (_cmd, args) => {
    if (args[0] === 'ls-remote') {
      return { code: 0, stdout: remoteLine }
    }
    if (args[0] === 'merge-base') {
      return { code: options.mergeBaseCode ?? 0, stdout: '' }
    }
    return { code: 0, stdout: '' }
  }
}

test('entrypoint guard installs teardown and registers main with SCRIPT_META', async () => {
  assert.equal(mockState.installChildTeardownCalls, 1)
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(
    entry.meta.describe,
    /structured local and remote CI gate stages/,
  )
  assert.match(entry.meta.help, /pnpm run ci:gates/)

  resetMocks()
  mockState.scriptArgs = ['--stage=test', '--json']
  const prevCi = process.env['CI']
  delete process.env['CI']
  try {
    const res = (await entry.fn()) as { exitCode: number }
    assert.equal(res.exitCode, 0)
    assert.equal(mockState.resolvePnpmCalls.length, 1)
    assert.deepEqual(mockState.resolvePnpmCalls[0], ['test', '--ci'])
    assert.equal(mockState.spawnCalls.length, 1)
    assert.equal(mockState.spawnCalls[0]?.command, 'pnpm-resolved')
    assert.ok(
      mockState.stdoutWrites.some(line => line.includes('test: passed')),
    )
  } finally {
    if (prevCi !== undefined) {
      process.env['CI'] = prevCi
    }
  }
})

test('parseCiGateArgs handles all valid options and rejects invalid combinations', () => {
  assert.deepEqual(parseCiGateArgs([]), { remote: false })
  assert.deepEqual(parseCiGateArgs(['--json', '--stage=check']), {
    stage: 'check',
    remote: false,
  })
  assert.deepEqual(parseCiGateArgs(['--stage=quality']), {
    stage: 'quality',
    remote: false,
  })
  assert.deepEqual(parseCiGateArgs(['--stage=template']), {
    stage: 'template',
    remote: false,
  })
  assert.deepEqual(parseCiGateArgs(['--stage=cover-shard', '--shard=1/4']), {
    stage: 'cover-shard',
    shard: '1/4',
    remote: false,
  })
  assert.deepEqual(parseCiGateArgs(['--stage=cover-aggregate', '--shards=4']), {
    stage: 'cover-aggregate',
    shards: '4',
    remote: false,
  })
  assert.deepEqual(parseCiGateArgs(['--remote']), { remote: true })
  assert.deepEqual(parseCiGateArgs(['--remote', '--branch=feat/ci']), {
    branch: 'feat/ci',
    remote: true,
  })

  // Stage errors
  assert.throws(() => parseCiGateArgs(['--stage=']), /Saw: empty/)
  assert.throws(() => parseCiGateArgs(['--stage=bogus']), /Saw: bogus/)
  assert.throws(
    () => parseCiGateArgs(['--stage=check', '--stage=test']),
    /Where: --stage/,
  )

  // Branch errors
  assert.throws(
    () => parseCiGateArgs(['--remote', '--branch=a', '--branch=b']),
    /Where: --branch/,
  )
  assert.throws(
    () => parseCiGateArgs(['--remote', '--branch=']),
    /Where: remote options/,
  )
  assert.throws(
    () => parseCiGateArgs(['--branch=main']),
    /Where: remote options/,
  )

  // Remote conflicts & errors
  assert.throws(() => parseCiGateArgs(['--verify-remote']), /--verify-remote/)
  assert.throws(
    () => parseCiGateArgs(['--remote', '--remote']),
    /repeated --remote/,
  )
  assert.throws(
    () => parseCiGateArgs(['--remote', '--stage=check']),
    /Where: remote options/,
  )

  // Coverage errors
  assert.throws(
    () =>
      parseCiGateArgs(['--stage=cover-shard', '--shard=1/2', '--shard=2/2']),
    /repeated option/,
  )
  assert.throws(
    () =>
      parseCiGateArgs(['--stage=cover-aggregate', '--shards=2', '--shards=3']),
    /repeated option/,
  )
  assert.throws(
    () => parseCiGateArgs(['--shard=1/2']),
    /Where: coverage options/,
  )
  assert.throws(
    () => parseCiGateArgs(['--shards=2']),
    /Where: coverage options/,
  )
  assert.throws(
    () => parseCiGateArgs(['--stage=check', '--shard=1/2']),
    /Where: --shard/,
  )
  assert.throws(
    () => parseCiGateArgs(['--stage=cover-shard', '--shard=bad']),
    /Where: --shard/,
  )
  assert.throws(
    () => parseCiGateArgs(['--stage=cover-shard', '--shard=3/2']),
    /Where: --shard/,
  )
  assert.throws(
    () =>
      parseCiGateArgs([
        '--stage=cover-shard',
        '--shard=99999999999999999/99999999999999999',
      ]),
    /Where: --shard/,
  )
  assert.throws(
    () => parseCiGateArgs(['--stage=check', '--shards=2']),
    /Where: --shards/,
  )
  assert.throws(
    () => parseCiGateArgs(['--stage=cover-aggregate', '--shards=0']),
    /Where: --shards/,
  )
  assert.throws(
    () =>
      parseCiGateArgs([
        '--stage=cover-aggregate',
        '--shards=99999999999999999',
      ]),
    /Where: --shards/,
  )
  assert.throws(
    () => parseCiGateArgs(['--stage=cover-shard']),
    /Where: cover-shard stage/,
  )
  assert.throws(
    () => parseCiGateArgs(['--stage=cover-aggregate']),
    /Where: cover-aggregate stage/,
  )

  // Unknown argument
  assert.throws(
    () => parseCiGateArgs(['--unknown']),
    /Where: command arguments/,
  )
})

test('validateCiGateInvocation enforces explicit stage in CI for local runs', () => {
  assert.doesNotThrow(() =>
    validateCiGateInvocation({ remote: false }, 'local'),
  )
  assert.doesNotThrow(() =>
    validateCiGateInvocation({ remote: false, stage: 'check' }, 'ci'),
  )
  assert.doesNotThrow(() => validateCiGateInvocation({ remote: true }, 'ci'))
  assert.throws(
    () => validateCiGateInvocation({ remote: false }, 'ci'),
    /Where: local invocation in CI/,
  )
})

test('buildCiGatePlan generates phases for all stages and optional scripts', () => {
  const allScripts = new Set([
    'build',
    'check',
    'lint',
    'format:check',
    'check:dogfood-lint',
    'template:check',
    'template:check:format',
    'check:scripts-tested',
  ])
  const hasAll = (name: string) => allScripts.has(name)
  const hasNone = () => false

  assert.deepEqual(
    buildCiGatePlan({ hasScript: hasNone, hasTemplate: false, stage: 'check' }),
    [
      {
        args: ['run', 'check', '--all', '--release'],
        command: 'pnpm',
        id: 'check',
      },
    ],
  )
  assert.deepEqual(
    buildCiGatePlan({ hasScript: hasNone, hasTemplate: false, stage: 'test' }),
    [{ args: ['test', '--ci'], command: 'pnpm', id: 'test' }],
  )
  assert.deepEqual(
    buildCiGatePlan({
      hasScript: hasAll,
      hasTemplate: false,
      stage: 'quality',
    }).map(p => [p.id, p.args, p.disposition]),
    [
      ['check:quality', ['run', 'check', '--category=quality'], 'advisory'],
      ['lint', ['run', 'lint', '--all'], 'advisory'],
      ['format:check', ['run', 'format:check'], 'advisory'],
      ['check:dogfood-lint', ['run', 'check:dogfood-lint'], 'advisory'],
      ['template:check:format', ['run', 'template:check:format'], 'advisory'],
      ['check:scripts-tested', ['run', 'check:scripts-tested'], 'advisory'],
    ],
  )
  assert.deepEqual(
    buildCiGatePlan({
      hasScript: hasNone,
      hasTemplate: false,
      stage: 'quality',
    }),
    [],
  )
  assert.deepEqual(
    buildCiGatePlan({
      hasScript: hasNone,
      hasTemplate: false,
      stage: 'cover-shard',
      shard: '2/3',
    }),
    [
      {
        args: ['run', 'cover:shard', '--shard=2/3'],
        command: 'pnpm',
        id: 'cover-shard',
      },
    ],
  )
  assert.deepEqual(
    buildCiGatePlan({
      hasScript: hasNone,
      hasTemplate: false,
      stage: 'cover-shard',
    }),
    [{ args: ['run', 'cover:shard'], command: 'pnpm', id: 'cover-shard' }],
  )
  assert.deepEqual(
    buildCiGatePlan({
      hasScript: hasNone,
      hasTemplate: false,
      stage: 'cover-aggregate',
      shards: '3',
    }),
    [
      {
        args: ['run', 'cover:aggregate', '--shards=3'],
        command: 'pnpm',
        id: 'cover-aggregate',
      },
    ],
  )
  assert.deepEqual(
    buildCiGatePlan({
      hasScript: hasNone,
      hasTemplate: false,
      stage: 'cover-aggregate',
    }),
    [
      {
        args: ['run', 'cover:aggregate'],
        command: 'pnpm',
        id: 'cover-aggregate',
      },
    ],
  )
  assert.deepEqual(
    buildCiGatePlan({
      hasScript: hasAll,
      hasTemplate: true,
      stage: 'template',
    }),
    [
      { args: ['run', 'build'], command: 'pnpm', id: 'build' },
      {
        args: ['run', 'template:check'],
        command: 'pnpm',
        id: 'template:check',
      },
    ],
  )
  assert.deepEqual(
    buildCiGatePlan({
      hasScript: hasNone,
      hasTemplate: true,
      stage: 'template',
    }),
    [],
  )
  assert.deepEqual(
    buildCiGatePlan({ hasScript: hasAll, hasTemplate: true }).map(p => p.id),
    [
      'build',
      'check',
      'test',
      'template:check',
      'check:quality',
      'lint',
      'format:check',
      'check:dogfood-lint',
      'template:check:format',
      'check:scripts-tested',
    ],
  )
  assert.deepEqual(
    buildCiGatePlan({ hasScript: hasNone, hasTemplate: false }).map(p => p.id),
    ['check', 'test'],
  )
})

test('runCiGatePlan executes defaultRunner, handles advisory findings, and stops on required failure', async () => {
  resetMocks()
  const nonPnpmPhase: CiGatePhase = {
    args: ['--version'],
    command: 'node',
    id: 'node-check',
  }
  const defaultRes = await runCiGatePlan([nonPnpmPhase])
  assert.equal(defaultRes.exitCode, 0)
  assert.equal(mockState.resolvePnpmCalls.length, 0)
  assert.equal(mockState.spawnCalls.length, 1)
  assert.equal(mockState.spawnCalls[0]?.command, 'node')

  resetMocks()
  const statuses: string[] = []
  const advisoryAndFailPlan: CiGatePhase[] = [
    {
      args: ['run', 'lint'],
      command: 'pnpm',
      id: 'lint',
      disposition: 'advisory',
    },
    { args: ['run', 'check'], command: 'pnpm', id: 'check' },
    { args: ['test'], command: 'pnpm', id: 'test' },
  ]
  const res = await runCiGatePlan(advisoryAndFailPlan, {
    onStatus: s => statuses.push(s),
    runner: {
      async run(phase) {
        if (phase.id === 'lint') {
          return 1
        }
        if (phase.id === 'check') {
          return 2
        }
        return 0
      },
    },
  })
  assert.equal(res.exitCode, 2)
  assert.match(res.error ?? '', /Where: check\. Saw: exit 2/)
  assert.deepEqual(statuses, [
    '[ci:gates] 1/3 lint: started.\n',
    '[ci:gates] 1/3 lint: advisory findings.\n',
    '[ci:gates] 2/3 check: started.\n',
    '[ci:gates] 2/3 check: failed.\n',
  ])
})

test('main reads temp package.json scripts including missing scripts object and CI env guard', async () => {
  resetMocks()
  writeTempPackageJson(undefined)
  const statuses: string[] = []
  const prevCi = process.env['CI']
  delete process.env['CI']
  try {
    const res = await main({ argv: [], onStatus: s => statuses.push(s) })
    assert.equal(res.exitCode, 0)
    assert.equal(mockState.spawnCalls.length, 2)
    assert.ok(statuses.some(s => s.includes('1/2 check: passed.')))
    assert.ok(statuses.some(s => s.includes('2/2 test: passed.')))

    process.env['CI'] = 'true'
    await assert.rejects(
      () => main({ argv: [], onStatus: s => statuses.push(s) }),
      /Where: local invocation in CI/,
    )
  } finally {
    if (prevCi === undefined) {
      delete process.env['CI']
    } else {
      process.env['CI'] = prevCi
    }
    writeTempPackageJson({
      build: 'echo build',
      check: 'echo check',
      'template:check': 'echo template',
    })
  }
})

test('main --remote verifies exact remote revision, reports progress, and clears focused-tests pending push', async () => {
  resetMocks()
  setupRemoteGitMocks({ branch: 'main', localSha: SHA_1 })
  mockState.pendingPush = {
    branch: 'main',
    delivery: 'delivered',
    protectionsRestored: true,
    sha: SHA_1,
    verificationPolicy: 'focused-tests',
  }
  mockState.waitForExactCiRunHandler = async config => {
    config.onProgress?.({
      phase: 'start',
      branch: config.branch,
      sha: config.sha,
    })
    config.onProgress?.({
      phase: 'discover',
      attempt: 1,
      attempts: 24,
      sha: config.sha,
    })
    config.onProgress?.({ phase: 'run', runId: 555, status: 'in_progress' })
    return 555
  }

  const statuses: string[] = []
  const res = await main({
    argv: ['--remote', '--branch=main'],
    onStatus: s => statuses.push(s),
  })
  assert.deepEqual(res, {
    exitCode: 0,
    data: { branch: 'main', remoteVerified: true, revision: SHA_1 },
  })
  assert.deepEqual(mockState.waitForExactCiRunCalls[0]?.requiredJobs, ['Check'])
  assert.deepEqual(mockState.readWorkflowPolicyCalls, [
    { repository: { owner: 'acme', repo: 'vowen' }, baseSha: SHA_1 },
  ])
  assert.deepEqual(mockState.clearPendingPushCalls, [
    { repoDir: tempRepoRoot, sha: SHA_1, branch: 'main' },
  ])
  assert.deepEqual(statuses, [
    `[ci:gates] Waiting for Actions run for ${SHA_1} on main.\n`,
    `[ci:gates] No Actions run found for ${SHA_1} yet (1/24).\n`,
    '[ci:gates] Actions run 555: in_progress.\n',
    '[ci:gates] Actions run 555 passed the required checks.\n',
  ])
})

test('main --remote handles pending push ancestor checks, retargeting, and unverified errors', async () => {
  // Pending push is ancestor of newer remote SHA -> succeeds without requiredJobs? Wait: pendingSha is still set!
  resetMocks()
  setupRemoteGitMocks({ branch: 'main', localSha: SHA_2, mergeBaseCode: 0 })
  mockState.pendingPush = {
    branch: 'main',
    delivery: 'delivered',
    protectionsRestored: true,
    sha: SHA_1,
    verificationPolicy: 'focused-tests',
  }
  const ancestorRes = await main({ argv: ['--remote'], onStatus: () => {} })
  assert.equal(ancestorRes.exitCode, 0)
  assert.deepEqual(mockState.clearPendingPushCalls, [
    { repoDir: tempRepoRoot, sha: SHA_1, branch: 'main' },
  ])

  // Pending push is NOT ancestor (replaced history) -> merge-base returns 1, succeeds with delivery=delivered & protectionsRestored=true
  resetMocks()
  setupRemoteGitMocks({ branch: 'main', localSha: SHA_2, mergeBaseCode: 1 })
  mockState.pendingPush = {
    branch: 'main',
    delivery: 'delivered',
    protectionsRestored: true,
    sha: SHA_1,
    verificationPolicy: 'focused-tests',
  }
  const replacedRes = await main({ argv: ['--remote'], onStatus: () => {} })
  assert.equal(replacedRes.exitCode, 0)

  // No pending push -> no requiredJobs and no clearPendingPush
  resetMocks()
  setupRemoteGitMocks({ branch: 'main', localSha: SHA_1 })
  const noPendingRes = await main({ argv: ['--remote'], onStatus: () => {} })
  assert.equal(noPendingRes.exitCode, 0)
  assert.equal(mockState.waitForExactCiRunCalls[0]?.requiredJobs, undefined)
  assert.equal(mockState.clearPendingPushCalls.length, 0)

  // Target changes mid-verification, then succeeds on retargeted revision
  resetMocks()
  let currentRemoteRev = SHA_1
  mockState.gitSpawnHandler = async args => {
    if (args[0] === 'symbolic-ref') {
      return { code: 0, stdout: 'main\n' }
    }
    if (args[0] === 'rev-parse') {
      return { code: 0, stdout: `${currentRemoteRev}\n` }
    }
    return { code: 0, stdout: 'git@github.com:acme/vowen.git\n' }
  }
  mockState.spawnHandler = async (_cmd, args) => {
    if (args[0] === 'ls-remote') {
      return { code: 0, stdout: `${currentRemoteRev}\trefs/heads/main\n` }
    }
    return { code: 0, stdout: '' }
  }
  mockState.waitForExactCiRunHandler = async () => {
    currentRemoteRev = SHA_2
    return 202
  }
  const retargetRes = await main({ argv: ['--remote'], onStatus: () => {} })
  assert.deepEqual(retargetRes, {
    exitCode: 0,
    data: { branch: 'main', remoteVerified: true, revision: SHA_2 },
  })
  assert.equal(mockState.waitForExactCiRunCalls.length, 2)
})

test('main --remote fails cleanly on invalid origin, bad pending policy, unchanged retarget error, and exhausted attempts', async () => {
  // Missing/non-GitHub origin push URL
  resetMocks()
  setupRemoteGitMocks({
    originUrl: 'https://example.com/acme/vowen.git',
    gitCode: 1,
  })
  await assert.rejects(
    () => main({ argv: ['--remote'], onStatus: () => {} }),
    /Where: repository identity/,
  )

  // ls-remote output not matching refs/heads/<branch> -> empty remoteSha
  resetMocks()
  setupRemoteGitMocks({ remoteLine: `${SHA_1}\trefs/heads/other\n` })
  await assert.rejects(
    () => main({ argv: ['--remote'], onStatus: () => {} }),
    /Where: remote revision proof/,
  )

  // Pending push without focused-tests verificationPolicy -> hits previousRevision === target.revision and rethrows
  resetMocks()
  setupRemoteGitMocks({ branch: 'main', localSha: SHA_1 })
  mockState.pendingPush = {
    branch: 'main',
    delivery: 'delivered',
    protectionsRestored: true,
    sha: SHA_1,
    verificationPolicy: 'other-policy',
  }
  await assert.rejects(
    () => main({ argv: ['--remote'], onStatus: () => {} }),
    /Saw: no focused-tests verification policy/,
  )

  // Five distinct failing revisions exhaust VERIFY_REMOTE_RETARGET_ATTEMPTS and throw lastError
  resetMocks()
  const shas = [
    SHA_1,
    SHA_2,
    SHA_3,
    '4444444444444444444444444444444444444444',
    '5555555555555555555555555555555555555555',
  ]
  let attemptIndex = 0
  mockState.gitSpawnHandler = async args => {
    const rev = shas[attemptIndex] ?? SHA_1
    if (args[0] === 'symbolic-ref') {
      return { code: 0, stdout: 'main\n' }
    }
    if (args[0] === 'rev-parse') {
      return { code: 0, stdout: `${rev}\n` }
    }
    return { code: 0, stdout: 'https://github.com/acme/vowen.git\n' }
  }
  mockState.spawnHandler = async (_cmd, args) => {
    if (args[0] === 'ls-remote') {
      const rev = shas[attemptIndex] ?? SHA_1
      return { code: 0, stdout: `${rev}\trefs/heads/main\n` }
    }
    return { code: 0, stdout: '' }
  }
  mockState.waitForExactCiRunHandler = async () => {
    attemptIndex += 1
    throw new Error(`wait failed attempt ${attemptIndex}`)
  }
  await assert.rejects(
    () => main({ argv: ['--remote'], onStatus: () => {} }),
    /wait failed attempt 5/,
  )
})
