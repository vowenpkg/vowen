import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type {
  FixContext,
  FixReceipt,
  FixStep,
} from '../../../../../.vowen/scripts/fix/plan.mts'
import type { CiFixSnapshot } from '../../../../../.vowen/scripts/ci/fix/delivery.mts'
import type { CiRunProgress } from '../../../../../.vowen/scripts/ci/fix/wait.mts'
import type {
  CiFixPhaseResult,
  CiFixReceipt,
  CiFixRunner,
} from '../../../../../.vowen/scripts/ci/fix/run.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../../.vowen/scripts/ci/fix/run.mts', import.meta.url),
)

interface RunMockState {
  buildFixSteps: (context: FixContext) => FixStep[]
  ciFixDeliveryConfig: (branch: string) => { branch: string }
  deliverCiFix: (
    config: unknown,
    receipt: CiFixReceipt,
    options?: {
      onProgress?: ((progress: CiRunProgress) => void) | undefined
    },
  ) => Promise<{
    changedFiles: readonly string[]
    revision: string
    runId?: number | undefined
  }>
  installTeardownCount: number
  includeBuildPhase: boolean
  readCiFixSnapshot: (options?: {
    generatedArtifacts?: readonly string[] | undefined
  }) => Promise<CiFixSnapshot>
  readResumableCiFix: (
    branch: string,
    diagnosticsPath: string,
  ) => Promise<CiFixReceipt | undefined>
  repoRoot: string
  runCiGatePlan: (
    phases: ReadonlyArray<{ id: string }>,
  ) => Promise<{ data: { phases: CiFixPhaseResult[] } }>
  runFix: (
    command: string,
    args: readonly string[],
    options?: { steps?: ((context: FixContext) => FixStep[]) | undefined },
  ) => Promise<FixReceipt>
  runMainCalls: Array<{
    fn: () => Promise<unknown>
    meta: { describe: string; help: string; json: string }
  }>
  scriptArgs: string[]
  spawn: (
    command: string,
    args: readonly string[],
    options?: Record<string, unknown>,
  ) => Promise<{ code: number; stdout?: string | undefined }>
  stdout: string[]
}

const TEMP_ROOT = mkdtempSync(path.join(os.tmpdir(), 'vowen-ci-fix-run-'))
const MOCK_KEY = Symbol.for('vowen.test.ciFixRunMocks')

function makeCleanFixReceipt(overrides: Partial<FixReceipt> = {}): FixReceipt {
  return {
    domain: 'fix',
    dryRun: false,
    exitCode: 0,
    files: ['src/a.ts'],
    planned: ['fmt'],
    scope: 'all',
    steps: [],
    ...overrides,
  }
}

function makeSnapshot(id: string, changedFiles = ['src/a.ts']): CiFixSnapshot {
  return {
    changedFiles,
    deliverableFiles: changedFiles,
    entries: changedFiles.map(file => ({
      hash: `hash-${id}`,
      mode: '100644',
      path: file,
    })),
    id,
    startingHead: '1111111111111111111111111111111111111111',
  }
}

const mockState: RunMockState = {
  buildFixSteps: () => [
    { command: { args: [], command: 'pnpm' }, id: 'fmt', order: 1 },
    { command: { args: [], command: 'pnpm' }, id: 'sweep:repair', order: 2 },
  ],
  ciFixDeliveryConfig: branch => ({ branch }),
  deliverCiFix: async () => ({
    changedFiles: ['src/a.ts'],
    revision: 'rev-1',
    runId: 101,
  }),
  installTeardownCount: 0,
  includeBuildPhase: false,
  readCiFixSnapshot: async () => makeSnapshot('snap-1'),
  readResumableCiFix: async () => undefined,
  repoRoot: TEMP_ROOT,
  runCiGatePlan: async phases => ({
    data: {
      phases: phases.map(phase => ({ exitCode: 0, id: phase.id })),
    },
  }),
  runFix: async () => makeCleanFixReceipt(),
  runMainCalls: [],
  scriptArgs: [],
  spawn: async () => ({ code: 0, stdout: '' }),
  stdout: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const RUN_URL = pathToFileURL(SCRIPT_PATH).href
const GATES_RUN_URL = pathToFileURL(
  path.resolve(path.dirname(SCRIPT_PATH), '../gates/run.mts'),
).href
const CHILD_PROCESS_URL = pathToFileURL(
  path.resolve(path.dirname(SCRIPT_PATH), '../../process/child-process.mts'),
).href
const FIX_RUN_URL = pathToFileURL(
  path.resolve(path.dirname(SCRIPT_PATH), '../../fix/run.mts'),
).href
const FIX_STEPS_URL = pathToFileURL(
  path.resolve(path.dirname(SCRIPT_PATH), '../../fix/steps.mts'),
).href
const PATHS_URL = pathToFileURL(
  path.resolve(path.dirname(SCRIPT_PATH), '../../paths.mts'),
).href
const IS_MAIN_URL = pathToFileURL(
  path.resolve(path.dirname(SCRIPT_PATH), '../../process/is-main-module.mts'),
).href
const LIFECYCLE_URL = pathToFileURL(
  path.resolve(path.dirname(SCRIPT_PATH), '../../process/lifecycle.mts'),
).href
const SCRIPT_OUTPUT_URL = pathToFileURL(
  path.resolve(path.dirname(SCRIPT_PATH), '../../process/script-output.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.resolve(path.dirname(SCRIPT_PATH), '../../process/main/run.mts'),
).href
const RESUME_URL = pathToFileURL(
  path.resolve(path.dirname(SCRIPT_PATH), './resume.mts'),
).href
const DELIVERY_URL = pathToFileURL(
  path.resolve(path.dirname(SCRIPT_PATH), './delivery.mts'),
).href

const MOCK_MAP = new Map<string, string>([
  [CHILD_PROCESS_URL, 'mock:ci-fix-child-process'],
  [DELIVERY_URL, 'mock:ci-fix-delivery'],
  [FIX_RUN_URL, 'mock:ci-fix-fix-run'],
  [FIX_STEPS_URL, 'mock:ci-fix-fix-steps'],
  [IS_MAIN_URL, 'mock:ci-fix-is-main'],
  [LIFECYCLE_URL, 'mock:ci-fix-lifecycle'],
  [PATHS_URL, 'mock:ci-fix-paths'],
  [RESUME_URL, 'mock:ci-fix-resume'],
  [RUN_MAIN_URL, 'mock:ci-fix-run-main'],
  [SCRIPT_OUTPUT_URL, 'mock:ci-fix-script-output'],
])

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:ci-fix-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ciFixRunMocks')]
          export function spawn(command, args, options) {
            return state.spawn(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:ci-fix-gates-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ciFixRunMocks')]
          export function buildCiGatePlan({ hasScript, hasTemplate }) {
            const phases = []
            if (hasScript('build') && state.includeBuildPhase) {
              phases.push({ args: ['run', 'build'], command: 'pnpm', id: 'build' })
            }
            phases.push({ args: ['run', 'check'], command: 'pnpm', id: 'check' })
            if (hasTemplate && hasScript('template:check')) {
              phases.push({ args: ['run', 'template:check'], command: 'pnpm', id: 'template:check' })
            }
            return phases
          }
          export function runCiGatePlan(phases) {
            return state.runCiGatePlan(phases)
          }
        `,
      }
    }
    if (url === 'mock:ci-fix-fix-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ciFixRunMocks')]
          export function runFix(command, args, options) {
            return state.runFix(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:ci-fix-fix-steps') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ciFixRunMocks')]
          export function buildFixSteps(context) {
            return state.buildFixSteps(context)
          }
        `,
      }
    }
    if (url === 'mock:ci-fix-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ciFixRunMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:ci-fix-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:ci-fix-lifecycle') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ciFixRunMocks')]
          export function installChildTeardown() {
            state.installTeardownCount += 1
          }
        `,
      }
    }
    if (url === 'mock:ci-fix-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ciFixRunMocks')]
          export function getScriptArgs() {
            return state.scriptArgs
          }
          export function writeScriptStdout(text) {
            state.stdout.push(text)
          }
        `,
      }
    }
    if (url === 'mock:ci-fix-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ciFixRunMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:ci-fix-resume') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ciFixRunMocks')]
          export function readResumableCiFix(branch, diagnosticsPath) {
            return state.readResumableCiFix(branch, diagnosticsPath)
          }
        `,
      }
    }
    if (url === 'mock:ci-fix-delivery') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ciFixRunMocks')]
          export function ciFixDeliveryConfig(branch) {
            return state.ciFixDeliveryConfig(branch)
          }
          export function deliverCiFix(config, receipt, options) {
            return state.deliverCiFix(config, receipt, options)
          }
          export function readCiFixSnapshot(options) {
            return state.readCiFixSnapshot(options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === RUN_URL) {
      const resolved = new URL(specifier, context.parentURL).href
      if (resolved === GATES_RUN_URL) {
        return { shortCircuit: true, url: 'mock:ci-fix-gates-run' }
      }
      const mockUrl = MOCK_MAP.get(resolved)
      if (mockUrl) {
        return { shortCircuit: true, url: mockUrl }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  buildCiFixRepairSteps,
  ciFixDiagnosticsPath,
  main,
  parseCiFixArgs,
  runCiFix,
} = await import('../../../../../.vowen/scripts/ci/fix/run.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(TEMP_ROOT, { recursive: true, force: true })
})

function resetMocks(): void {
  mockState.buildFixSteps = () => [
    { command: { args: [], command: 'pnpm' }, id: 'fmt', order: 1 },
    { command: { args: [], command: 'pnpm' }, id: 'sweep:repair', order: 2 },
  ]
  mockState.ciFixDeliveryConfig = branch => ({ branch })
  mockState.deliverCiFix = async () => ({
    changedFiles: ['src/a.ts'],
    revision: 'rev-1',
    runId: 101,
  })
  mockState.includeBuildPhase = false
  mockState.readCiFixSnapshot = async () => makeSnapshot('snap-1')
  mockState.readResumableCiFix = async () => undefined
  mockState.repoRoot = TEMP_ROOT
  mockState.runCiGatePlan = async phases => ({
    data: {
      phases: phases.map(phase => ({ exitCode: 0, id: phase.id })),
    },
  })
  mockState.runFix = async () => makeCleanFixReceipt()
  mockState.scriptArgs = []
  mockState.spawn = async () => ({ code: 0, stdout: '' })
  mockState.stdout = []
}

test('entrypoint guard installs teardown, registers runMain, and invokes main()', async () => {
  resetMocks()
  assert.equal(mockState.installTeardownCount, 1)
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /repairs CI failures/)
  assert.match(entry.meta.help, /pnpm run ci:fix/)

  mkdirSync(path.join(TEMP_ROOT, 'template'), { recursive: true })
  writeFileSync(
    path.join(TEMP_ROOT, 'package.json'),
    JSON.stringify({
      scripts: { build: 'echo build', 'template:check': 'echo tpl' },
    }),
  )
  mockState.scriptArgs = []
  const result = (await entry.fn()) as {
    data: CiFixReceipt
    exitCode: number
  }
  assert.equal(result.exitCode, 0)
  assert.equal(result.data.exitCode, 0)
})

test('parseCiFixArgs parses options and rejects invalid branch or delivery combinations', () => {
  assert.deepEqual(parseCiFixArgs([]), { deliver: false })
  assert.deepEqual(
    parseCiFixArgs(['--branch', 'feat/x', '--deliver', '--json']),
    {
      branch: 'feat/x',
      deliver: true,
    },
  )
  assert.throws(() => parseCiFixArgs(['--branch', '   ']), /empty branch/)
  assert.throws(
    () => parseCiFixArgs(['--deliver']),
    /--deliver without --branch/,
  )
  assert.throws(() => parseCiFixArgs(['--unknown']))
})

test('buildCiFixRepairSteps removes sweep:repair and ciFixDiagnosticsPath resolves root', () => {
  resetMocks()
  const steps = buildCiFixRepairSteps({
    domain: 'fix',
    dryRun: false,
    files: [],
    root: '/repo',
    scope: 'all',
  })
  assert.deepEqual(
    steps.map(step => step.id),
    ['fmt'],
  )
  assert.equal(
    ciFixDiagnosticsPath(),
    path.join(TEMP_ROOT, '.cache', 'vowen', 'ci', 'fix'),
  )
  assert.equal(
    ciFixDiagnosticsPath({ root: '/custom-root' }),
    path.join('/custom-root', '.cache', 'vowen', 'ci', 'fix'),
  )
})

test('runCiFix exercises defaultRunner, gate groups, progress logging, receipt persistence, and GITHUB_OUTPUT', async t => {
  resetMocks()
  const prevGithubOutput = process.env['GITHUB_OUTPUT']
  t.after(() => {
    if (prevGithubOutput === undefined) {
      delete process.env['GITHUB_OUTPUT']
    } else {
      process.env['GITHUB_OUTPUT'] = prevGithubOutput
    }
  })

  const ghOutputPath = path.join(TEMP_ROOT, 'github-output.txt')
  process.env['GITHUB_OUTPUT'] = ghOutputPath
  mockState.includeBuildPhase = true

  const seenFixStepIds: string[] = []
  mockState.runFix = async (_cmd, _args, options) => {
    const steps = options?.steps?.({
      domain: 'fix',
      dryRun: false,
      files: [],
      root: TEMP_ROOT,
      scope: 'all',
    })
    seenFixStepIds.push(...(steps ?? []).map(step => step.id))
    return makeCleanFixReceipt({ generatedArtifacts: ['dist/app.js'] })
  }
  mockState.deliverCiFix = async (_config, _receipt, options) => {
    options?.onProgress?.({
      branch: 'main',
      phase: 'start',
      sha: 'abc123',
    })
    options?.onProgress?.({
      attempt: 1,
      attempts: 3,
      phase: 'discover',
      sha: 'abc123',
    })
    options?.onProgress?.({
      phase: 'status',
      runId: 99,
      status: 'completed',
    })
    return { changedFiles: ['src/a.ts'], revision: 'rev-main', runId: 99 }
  }

  const delivered = await runCiFix({ branch: 'main', deliver: true })
  assert.equal(delivered.exitCode, 0)
  assert.equal(delivered.delivered, true)
  assert.equal(delivered.remoteVerified, true)
  assert.equal(delivered.revision, 'rev-main')
  assert.equal(delivered.runId, 99)
  assert.deepEqual(seenFixStepIds, ['fmt'])
  assert.deepEqual(
    delivered.phases.map(phase => phase.id),
    ['check-repair', 'build', 'check', 'template:check'],
  )
  assert.equal(mockState.stdout.length, 3)
  assert.match(
    mockState.stdout[0]!,
    /Waiting for Actions run for abc123 on main/,
  )
  assert.match(
    mockState.stdout[1]!,
    /No Actions run found for abc123 yet \(1\/3\)/,
  )
  assert.match(mockState.stdout[2]!, /Actions run 99: completed/)

  const savedReceipt = JSON.parse(
    readFileSync(path.join(delivered.diagnosticsPath, 'receipt.json'), 'utf8'),
  ) as CiFixReceipt
  assert.equal(savedReceipt.revision, 'rev-main')
  assert.match(
    readFileSync(ghOutputPath, 'utf8'),
    new RegExp(`diagnostics-path=${delivered.diagnosticsPath}`),
  )

  // Clean up GITHUB_OUTPUT and verify defaultRunner.assertClean failure modes
  delete process.env['GITHUB_OUTPUT']
  mockState.spawn = async () => ({ code: 0, stdout: ' M dirty.ts\n' })
  const dirtyReceipt = await runCiFix({ branch: 'main', deliver: true })
  assert.equal(dirtyReceipt.exitCode, 1)
  assert.match(dirtyReceipt.deliveryError ?? '', /clean source checkout/)

  mockState.spawn = async () => ({ code: 1, stdout: undefined })
  const unreadableReceipt = await runCiFix({ branch: 'main', deliver: true })
  assert.equal(unreadableReceipt.exitCode, 1)
  assert.match(unreadableReceipt.deliveryError ?? '', /unreadable status/)
})

test('runCiFix handles resume, preflight errors, local repair loops, gate validation, and delivery failures', async () => {
  resetMocks()
  const diagnosticsPath = path.join(TEMP_ROOT, 'diag')
  const saved: CiFixReceipt[] = []
  const save = (receipt: CiFixReceipt) => {
    saved.push(receipt)
  }

  // 1. Resume succeeds with and without runId
  const pendingReceipt: CiFixReceipt = {
    branch: 'feat/x',
    changedFiles: ['a.ts'],
    delivered: false,
    diagnosticsPath,
    exitCode: 0,
    phases: [{ exitCode: 0, id: 'test' }],
    remoteVerified: false,
    repair: makeCleanFixReceipt(),
    verifiedSnapshot: 'snap-1',
  }
  const resumed = await runCiFix({
    branch: 'feat/x',
    deliver: true,
    diagnosticsPath,
    runner: {
      assertClean: async () => {},
      deliver: async () => ({
        changedFiles: ['a.ts'],
        revision: 'sha-resumed',
      }),
      repair: async () => makeCleanFixReceipt(),
      resume: async () => pendingReceipt,
      snapshot: async () => makeSnapshot('snap-1'),
      test: async () => 0,
    },
    save,
  })
  assert.equal(resumed.delivered, true)
  assert.equal(resumed.revision, 'sha-resumed')
  assert.equal('runId' in resumed, false)

  // 2. Resume returns undefined, preflight throws non-Error without branch
  const preflightNonError = await runCiFix({
    deliver: true,
    diagnosticsPath,
    runner: {
      assertClean: async () => {
        throw 'string-dirty-error'
      },
      repair: async () => makeCleanFixReceipt(),
      resume: async () => undefined,
      snapshot: async () => makeSnapshot('snap-1'),
      test: async () => 0,
    },
    save,
  })
  assert.equal(preflightNonError.exitCode, 1)
  assert.equal(preflightNonError.deliveryError, 'string-dirty-error')
  assert.equal('branch' in preflightNonError, false)

  // 3. Repair missingHandlers -> exitCode 1
  const missingHandlerReceipt = await runCiFix({
    deliver: false,
    diagnosticsPath,
    runner: {
      assertClean: async () => {},
      repair: async () =>
        makeCleanFixReceipt({
          missingHandlers: [{ id: 'fmt', reason: 'missing' }],
        }),
      snapshot: async () => makeSnapshot('snap-1'),
      test: async () => 0,
    },
    save,
  })
  assert.equal(missingHandlerReceipt.exitCode, 1)
  assert.deepEqual(missingHandlerReceipt.phases, [
    { exitCode: 1, id: 'check-repair' },
  ])

  // 4. Repair non-zero exitCode on second attempt
  let repairAttempt = 0
  const secondRepairFail = await runCiFix({
    deliver: false,
    diagnosticsPath,
    runner: {
      assertClean: async () => {},
      gates: async () => [{ exitCode: 1, id: 'check' }],
      repair: async () => {
        repairAttempt += 1
        return makeCleanFixReceipt({ exitCode: repairAttempt === 1 ? 0 : 2 })
      },
      snapshot: async () => makeSnapshot(`snap-${repairAttempt}`),
      test: async () => 0,
    },
    save,
  })
  assert.equal(secondRepairFail.exitCode, 2)
  assert.equal(secondRepairFail.phases.at(-1)?.id, 'check-repair:2')

  // 5. Prepare phase fails
  const prepareFail = await runCiFix({
    deliver: false,
    diagnosticsPath,
    runner: {
      assertClean: async () => {},
      prepare: async () => [{ exitCode: 3, id: 'build' }],
      repair: async () => makeCleanFixReceipt(),
      snapshot: async () => makeSnapshot('snap-1'),
      test: async () => 0,
    },
    save,
  })
  assert.equal(prepareFail.exitCode, 3)
  assert.equal(prepareFail.phases.at(-1)?.id, 'build')

  // 6. No-progress snapshot across attempts
  const noProgress = await runCiFix({
    deliver: false,
    diagnosticsPath,
    runner: {
      assertClean: async () => {},
      gates: async () => [{ exitCode: 1, id: 'test' }],
      repair: async () => makeCleanFixReceipt(),
      snapshot: async () => makeSnapshot('same-snap'),
      test: async () => 0,
    },
    save,
  })
  assert.equal(noProgress.phases.at(-1)?.id, 'no-progress')

  // 7. Invalid gate results
  const invalidGateCases: CiFixPhaseResult[][] = [
    [],
    [{ exitCode: 0, id: '' }],
    [{ exitCode: -1, id: 'test' }],
    [{ exitCode: 256, id: 'test' }],
    [{ exitCode: 1.5, id: 'test' }],
  ]
  for (const invalidGates of invalidGateCases) {
    const invalidRes = await runCiFix({
      deliver: false,
      diagnosticsPath,
      runner: {
        assertClean: async () => {},
        gates: async () => invalidGates,
        repair: async () => makeCleanFixReceipt(),
        snapshot: async () => makeSnapshot('snap-1'),
        test: async () => 0,
      },
      save,
    })
    assert.equal(invalidRes.phases.at(-1)?.id, 'invalid-gate-result')
  }

  // 8. Verified tree mutates after gates pass
  let snapCall = 0
  const mutatedTree = await runCiFix({
    deliver: false,
    diagnosticsPath,
    runner: {
      assertClean: async () => {},
      gates: async () => [{ exitCode: 0, id: 'test' }],
      repair: async () => makeCleanFixReceipt(),
      snapshot: async () => {
        snapCall += 1
        return makeSnapshot(`snap-${snapCall}`)
      },
      test: async () => 0,
    },
    save,
  })
  assert.equal(mutatedTree.phases.at(-1)?.id, 'verified-tree')

  // 9. Attempt limit exhausted across 3 distinct failing attempts
  let limitAttempt = 0
  const attemptLimit = await runCiFix({
    deliver: false,
    diagnosticsPath,
    runner: {
      assertClean: async () => {},
      gates: async () => [{ exitCode: 1, id: 'test' }],
      repair: async () => {
        limitAttempt += 1
        return makeCleanFixReceipt()
      },
      snapshot: async () => makeSnapshot(`snap-limit-${limitAttempt}`),
      test: async () => 0,
    },
    save,
  })
  assert.equal(attemptLimit.exitCode, 1)
  assert.equal(attemptLimit.phases.at(-1)?.id, 'attempt-limit')

  // 10. Omitted gates falls back to runner.test(), and omitting both yields invalid-gate-result
  const noGatesOrTest = await runCiFix({
    deliver: false,
    diagnosticsPath,
    runner: {
      assertClean: async () => {},
      repair: async () => makeCleanFixReceipt(),
      snapshot: async () => makeSnapshot('snap-no-gates'),
    },
    save,
  })
  assert.equal(noGatesOrTest.phases.at(-1)?.id, 'invalid-gate-result')

  const makeDeliverRunner = (deliverError: unknown): CiFixRunner => ({
    assertClean: async () => {},
    deliver: async () => {
      throw deliverError
    },
    repair: async () => makeCleanFixReceipt(),
    snapshot: async () => makeSnapshot('snap-ok'),
    test: async () => 0,
  })
  const errDelivery = await runCiFix({
    branch: 'feat/y',
    deliver: true,
    diagnosticsPath,
    runner: makeDeliverRunner(new Error('network blip')),
    save,
  })
  assert.equal(errDelivery.exitCode, 1)
  assert.equal(errDelivery.deliveryError, 'network blip')

  const strDelivery = await runCiFix({
    branch: 'feat/y',
    deliver: true,
    diagnosticsPath,
    runner: makeDeliverRunner('raw delivery error'),
    save,
  })
  assert.equal(strDelivery.exitCode, 1)
  assert.equal(strDelivery.deliveryError, 'raw delivery error')
})

test('main formats failure messages for failed phases and empty phase preflight failures', async () => {
  resetMocks()

  // Failed phase -> uses last phase id in error
  mockState.runFix = async () => makeCleanFixReceipt({ exitCode: 2 })
  const failedPhaseRes = await main({ argv: [] })
  assert.equal(failedPhaseRes.exitCode, 2)
  assert.match(failedPhaseRes.error ?? '', /Where: check-repair\./)

  // Empty phases (preflight failure) -> falls back to 'repair'
  mockState.spawn = async () => ({ code: 1, stdout: 'dirty' })
  const preflightRes = await main({ argv: ['--branch', 'main', '--deliver'] })
  assert.equal(preflightRes.exitCode, 1)
  assert.match(preflightRes.error ?? '', /Where: repair\./)
})

test('CLI entrypoint handles --describe --json in isolated subprocess', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ci-fix-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cli-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export const REPO_ROOT = ' + JSON.stringify(${JSON.stringify(dir)}),
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === ${JSON.stringify(RUN_URL)} && specifier === '../../paths.mts') {
      return { shortCircuit: true, url: 'mock:cli-paths' }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const describeRun = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const manifest = JSON.parse(describeRun.stdout) as { name: string }
  assert.equal(manifest.name, 'run.mts')
})
