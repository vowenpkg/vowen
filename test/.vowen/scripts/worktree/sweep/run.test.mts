import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { WorktreeSweepLifecycleResult } from '../../../../../.vowen/scripts/worktree/sweep/lifecycle.mts'

interface RunMockState {
  afterMerge: (
    repoRoot: string,
  ) => Promise<WorktreeSweepLifecycleResult | undefined>
  afterMergeCalls: string[]
  errors: string[]
  installChildTeardownCalls: number
  isMainModule: boolean
  onLifecycle: (
    config: Record<string, unknown>,
  ) => Promise<WorktreeSweepLifecycleResult | undefined>
  onLifecycleCalls: Array<Record<string, unknown>>
  repoRoot: string
  runMainCalls: Array<{ fn: () => Promise<unknown>; meta: unknown }>
  scriptArgs: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.worktreeSweepRunMocks')
const mockState: RunMockState = {
  afterMerge: async () => ({
    complete: true,
    errors: [],
    removed: 0,
    retrySoon: false,
  }),
  afterMergeCalls: [],
  errors: [],
  installChildTeardownCalls: 0,
  isMainModule: true,
  onLifecycle: async () => ({
    complete: true,
    errors: [],
    removed: 0,
    retrySoon: false,
  }),
  onLifecycleCalls: [],
  repoRoot: '/fake/repo/root',
  runMainCalls: [],
  scriptArgs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const RUN_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/worktree/sweep/run.mts',
    import.meta.url,
  ),
)
const RUN_URL = pathToFileURL(RUN_PATH).href
const resolveUrl = (rel: string) =>
  pathToFileURL(fileURLToPath(new URL(rel, import.meta.url))).href

const PATHS_URL = resolveUrl('../../../../../.vowen/scripts/paths.mts')
const IS_MAIN_URL = resolveUrl(
  '../../../../../.vowen/scripts/process/is-main-module.mts',
)
const LIFECYCLE_PROC_URL = resolveUrl(
  '../../../../../.vowen/scripts/process/lifecycle.mts',
)
const RUN_MAIN_URL = resolveUrl(
  '../../../../../.vowen/scripts/process/main/run.mts',
)
const SCRIPT_OUT_URL = resolveUrl(
  '../../../../../.vowen/scripts/process/script-output.mts',
)
const SWEEP_LIFECYCLE_URL = resolveUrl(
  '../../../../../.vowen/scripts/worktree/sweep/lifecycle.mts',
)

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === RUN_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === PATHS_URL) {
        return { shortCircuit: true, url: 'mock:run-paths' }
      }
      if (resolved.url === IS_MAIN_URL) {
        return { shortCircuit: true, url: 'mock:run-is-main' }
      }
      if (resolved.url === LIFECYCLE_PROC_URL) {
        return { shortCircuit: true, url: 'mock:run-proc-lifecycle' }
      }
      if (resolved.url === RUN_MAIN_URL) {
        return { shortCircuit: true, url: 'mock:run-main' }
      }
      if (resolved.url === SCRIPT_OUT_URL) {
        return { shortCircuit: true, url: 'mock:run-script-output' }
      }
      if (resolved.url === SWEEP_LIFECYCLE_URL) {
        return { shortCircuit: true, url: 'mock:run-sweep-lifecycle' }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:run-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.worktreeSweepRunMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:run-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.worktreeSweepRunMocks')]
          export function isMainModule() { return state.isMainModule }
        `,
      }
    }
    if (url === 'mock:run-proc-lifecycle') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.worktreeSweepRunMocks')]
          export function installChildTeardown() {
            state.installChildTeardownCalls += 1
          }
        `,
      }
    }
    if (url === 'mock:run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.worktreeSweepRunMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:run-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.worktreeSweepRunMocks')]
          export function getScriptArgs() { return state.scriptArgs }
          export function getScriptLogger() {
            return {
              error(message) { state.errors.push(message) },
              fail(message) { state.errors.push(message) },
              info() {},
              log() {},
              warn() {},
            }
          }
        `,
      }
    }
    if (url === 'mock:run-sweep-lifecycle') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.worktreeSweepRunMocks')]
          export async function sweepWorktreesAfterMerge(repoRoot) {
            state.afterMergeCalls.push(repoRoot)
            return await state.afterMerge(repoRoot)
          }
          export async function sweepWorktreesOnLifecycle(config) {
            state.onLifecycleCalls.push(config)
            return await state.onLifecycle(config)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { main, startWorktreeSweepWatchdog, WORKTREE_SWEEP_WATCHDOG_MS } =
  await import('../../../../../.vowen/scripts/worktree/sweep/run.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.afterMerge = async () => ({
    complete: true,
    errors: [],
    removed: 0,
    retrySoon: false,
  })
  mockState.afterMergeCalls.length = 0
  mockState.errors.length = 0
  mockState.installChildTeardownCalls = 0
  mockState.onLifecycle = async () => ({
    complete: true,
    errors: [],
    removed: 0,
    retrySoon: false,
  })
  mockState.onLifecycleCalls.length = 0
  mockState.scriptArgs = []
}

test('module entrypoint registers runMain callback when isMainModule is true', async () => {
  assert.equal(mockState.runMainCalls.length, 1)
  const captured = mockState.runMainCalls[0]!
  assert.deepEqual(captured.meta, {
    describe:
      'run bounded worktree maintenance with shared locking and visit cadence',
    help: 'Usage: pnpm run sweep:worktrees:visit [--repo path] [--reason visit|land] [--target local-branch] [--candidate path]',
    json: 'result',
  })

  resetMocks()
  const result = await captured.fn()
  assert.deepEqual(result, {
    exitCode: 0,
    data: {
      complete: true,
      errors: [],
      removed: 0,
      retrySoon: false,
    },
  })
})

test('main handles visit defaults, undefined result, land merge, and land target', async () => {
  resetMocks()
  mockState.scriptArgs = []
  mockState.onLifecycle = async () => undefined
  const visitUndefined = await main()
  assert.equal(mockState.installChildTeardownCalls, 1)
  assert.deepEqual(mockState.onLifecycleCalls, [
    {
      candidatePath: undefined,
      reason: 'visit',
      repoRoot: '/fake/repo/root',
      targetRef: undefined,
    },
  ])
  assert.deepEqual(visitUndefined, { exitCode: 0, data: undefined })

  resetMocks()
  mockState.scriptArgs = ['--reason', 'land', '--repo', '/tmp/r1']
  mockState.afterMerge = async () => ({
    complete: false,
    errors: [],
    removed: 1,
    retrySoon: true,
  })
  const landIncompleteNoErr = await main()
  assert.deepEqual(mockState.afterMergeCalls, ['/tmp/r1'])
  assert.equal(landIncompleteNoErr.exitCode, 1)
  assert.deepEqual(landIncompleteNoErr.data, {
    complete: false,
    errors: ['The maintenance budget ended before the queue completed.'],
    removed: 1,
    retrySoon: true,
  })
  assert.match(
    landIncompleteNoErr.error ?? '',
    /The maintenance budget ended before the queue completed\./,
  )

  resetMocks()
  mockState.scriptArgs = [
    '--reason',
    'land',
    '--repo',
    '/tmp/r2',
    '--target',
    'refs/heads/main',
    '--candidate',
    '/tmp/wt',
  ]
  mockState.onLifecycle = async () => ({
    complete: false,
    errors: ['boom-err'],
    removed: 0,
    retrySoon: false,
  })
  const landTargetIncomplete = await main()
  assert.deepEqual(mockState.onLifecycleCalls, [
    {
      candidatePath: '/tmp/wt',
      reason: 'land',
      repoRoot: '/tmp/r2',
      targetRef: 'refs/heads/main',
    },
  ])
  assert.equal(landTargetIncomplete.exitCode, 1)
  assert.match(landTargetIncomplete.error ?? '', /Saw: boom-err;/)
})

test('main rejects invalid --reason values', async () => {
  resetMocks()
  mockState.scriptArgs = ['--reason', 'invalid']
  await assert.rejects(
    () => main(),
    /Invalid worktree sweep reason\. Expected land or visit\./,
  )
})

test('startWorktreeSweepWatchdog logs timeout details and exits with code 124', t => {
  resetMocks()
  t.mock.timers.enable({ apis: ['setTimeout'] })

  const exitCodes: number[] = []
  const timer = startWorktreeSweepWatchdog({
    exit: code => {
      exitCodes.push(code)
    },
  })
  t.mock.timers.tick(WORKTREE_SWEEP_WATCHDOG_MS)
  clearTimeout(timer)

  assert.deepEqual(exitCodes, [124])
  assert.equal(mockState.errors.length, 3)
  assert.equal(mockState.errors[0], 'Worktree sweep timed out.')

  // Also test default process.exit fallback.
  resetMocks()
  const procExits: Array<number | string | null | undefined> = []
  t.mock.method(
    process,
    'exit',
    (code?: number | string | null | undefined) => {
      procExits.push(code)
      return undefined as never
    },
  )
  const defaultTimer = startWorktreeSweepWatchdog()
  t.mock.timers.tick(WORKTREE_SWEEP_WATCHDOG_MS)
  clearTimeout(defaultTimer)
  assert.deepEqual(procExits, [124])
})

test('CLI entrypoint responds to --describe --json in isolated child process', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sweep-run-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const preloadPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    preloadPath,
    `
import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(specifier, context)
  },
})
`,
    'utf8',
  )

  const cliRun = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, RUN_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(cliRun.status, 0, cliRun.stderr)
  const manifest = JSON.parse(cliRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(manifest.name, 'run.mts')
  assert.equal(
    manifest.description,
    'run bounded worktree maintenance with shared locking and visit cadence',
  )
})
