import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../.vowen/scripts/sweep.mts', import.meta.url),
)

interface SweepMockState {
  parseResourceCalls: Array<readonly string[]>
  parseResourceResult: {
    budgetMs?: number | undefined
    fix: boolean
  }
  resourceLaneCalls: unknown[]
  resourceLaneHandler: (context: unknown) => Promise<{
    errors: readonly string[]
    lane: 'resources'
    ok: boolean
  }>
  runMainCalls: Array<{
    fn: () => Promise<unknown>
    meta: { describe: string; help: string; json: string }
  }>
  scriptArgs: string[]
  worktreeLaneCalls: unknown[]
  worktreeLaneHandler: (context: unknown) => Promise<{
    errors: readonly string[]
    lane: 'worktrees'
    ok: boolean
  }>
}

const MOCK_KEY = Symbol.for('vowen.test.sweepMocks')
const mockState: SweepMockState = {
  parseResourceCalls: [],
  parseResourceResult: { budgetMs: 30_000, fix: true },
  resourceLaneCalls: [],
  resourceLaneHandler: async () => ({
    errors: [],
    lane: 'resources',
    ok: true,
  }),
  runMainCalls: [],
  scriptArgs: [],
  worktreeLaneCalls: [],
  worktreeLaneHandler: async () => ({
    errors: [],
    lane: 'worktrees',
    ok: true,
  }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:sweep-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:sweep-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.sweepMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:sweep-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.sweepMocks')]
          export function getScriptArgs(options = {}) {
            const argv = options.argv ?? state.scriptArgs
            return argv.filter(arg => arg !== '--json')
          }
        `,
      }
    }
    if (url === 'mock:sweep-resource-parse') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.sweepMocks')]
          export function parseResourceSweepArgs(args) {
            state.parseResourceCalls.push(args)
            return state.parseResourceResult
          }
        `,
      }
    }
    if (url === 'mock:sweep-resource-lane') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.sweepMocks')]
          export function runResourceSweepLane(ctx) {
            state.resourceLaneCalls.push(ctx)
            return state.resourceLaneHandler(ctx)
          }
        `,
      }
    }
    if (url === 'mock:sweep-worktree-lane') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.sweepMocks')]
          export function runWorktreeSweepLane(ctx) {
            state.worktreeLaneCalls.push(ctx)
            return state.worktreeLaneHandler(ctx)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/sweep.mts')) {
      if (specifier === './process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:sweep-is-main' }
      }
      if (specifier === './process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:sweep-run-main' }
      }
      if (specifier === './process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:sweep-script-output' }
      }
      if (specifier === './process/resource-sweep.mts') {
        return { shortCircuit: true, url: 'mock:sweep-resource-parse' }
      }
      if (specifier === './sweep/resources.mts') {
        return { shortCircuit: true, url: 'mock:sweep-resource-lane' }
      }
      if (specifier === './sweep/worktree.mts') {
        return { shortCircuit: true, url: 'mock:sweep-worktree-lane' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  DEFAULT_SWEEP_BUDGET_MS,
  RESOURCE_SWEEP_LANES,
  SWEEP_LANES,
  main,
  runSweep,
} = await import('../../../.vowen/scripts/sweep.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.parseResourceCalls = []
  mockState.parseResourceResult = { budgetMs: 30_000, fix: true }
  mockState.resourceLaneCalls = []
  mockState.resourceLaneHandler = async () => ({
    errors: [],
    lane: 'resources',
    ok: true,
  })
  mockState.scriptArgs = []
  mockState.worktreeLaneCalls = []
  mockState.worktreeLaneHandler = async () => ({
    errors: [],
    lane: 'worktrees',
    ok: true,
  })
}

test('entrypoint guard registers main with SCRIPT_META and executes callback', async () => {
  resetMocks()
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /cleanup lanes/)
  mockState.scriptArgs = ['--budget-ms', '5000', '--json']
  const res = (await entry.fn()) as {
    data: { budgetMs: number }
    exitCode: number
  }
  assert.equal(res.exitCode, 0)
  assert.equal(res.data.budgetMs, 5000)
})

test('sweep constants define default budget and lane lists', () => {
  assert.equal(DEFAULT_SWEEP_BUDGET_MS, 120_000)
  assert.deepEqual(
    SWEEP_LANES.map(lane => lane.id),
    ['worktrees'],
  )
  assert.deepEqual(
    RESOURCE_SWEEP_LANES.map(lane => lane.id),
    ['resources'],
  )
})

test('runSweep rejects invalid budgets before running any lane', async () => {
  resetMocks()
  for (const budgetMs of [0, -10, 1.5, 900_001]) {
    const res = await runSweep({ budgetMs })
    assert.deepEqual(res, {
      budgetMs,
      errors: ['invalid sweep budget'],
      fix: true,
      lanes: [],
    })
  }
  const withResources = await runSweep({
    budgetMs: 0,
    resources: { fix: false },
  })
  assert.equal(withResources.fix, false)
  assert.deepEqual(withResources.errors, ['invalid sweep budget'])
  assert.equal(mockState.worktreeLaneCalls.length, 0)
})

test('runSweep executes default worktree lane, resource lane, custom lanes, deadline checks, and catches throws', async t => {
  resetMocks()
  const defaultRes = await runSweep()
  assert.equal(defaultRes.budgetMs, DEFAULT_SWEEP_BUDGET_MS)
  assert.equal(defaultRes.fix, true)
  assert.deepEqual(defaultRes.errors, [])
  assert.equal(mockState.worktreeLaneCalls.length, 1)

  resetMocks()
  const resourceRes = await runSweep({
    repoRoot: '/tmp/custom-root',
    resources: { fix: false },
  })
  assert.equal(resourceRes.fix, false)
  assert.equal(mockState.resourceLaneCalls.length, 1)
  const resourceCtx = mockState.resourceLaneCalls[0] as {
    repoRoot: string
    resources: { fix: boolean }
  }
  assert.equal(resourceCtx.repoRoot, '/tmp/custom-root')
  assert.deepEqual(resourceCtx.resources, { fix: false })

  // Custom lanes: one throws Error, one returns error, and deadline runs out before third
  let now = 10_000
  t.mock.method(Date, 'now', () => now)
  const thirdCalls: number[] = []
  const customRes = await runSweep({
    budgetMs: 100,
    lanes: [
      {
        id: 'worktrees',
        run: async () => {
          now = 10_050
          throw new Error('lane crashed')
        },
      },
      {
        id: 'resources',
        run: async () => {
          now = 10_100
          return { errors: ['minor issue'], lane: 'resources', ok: false }
        },
      },
      {
        id: 'worktrees',
        run: async () => {
          thirdCalls.push(1)
          return { errors: [], lane: 'worktrees', ok: true }
        },
      },
    ],
  })
  assert.deepEqual(thirdCalls, [])
  assert.deepEqual(customRes.errors, [
    'sweep lane worktrees failed: lane crashed',
    'minor issue',
    'sweep budget exhausted before lane worktrees',
  ])
  assert.equal(customRes.lanes.length, 3)
  assert.equal(customRes.lanes[2]?.ok, false)
})

test('main parses worktree and resource CLI flags and maps errors to exitCode 1', async () => {
  resetMocks()
  const worktreeRes = await main([
    '--budget-ms',
    '10000',
    '--candidate',
    '/tmp/wt',
    '--target',
    'main',
    '--stale-days',
    '7',
    '--',
  ])
  assert.equal(worktreeRes.exitCode, 0)
  const wtCtx = mockState.worktreeLaneCalls[0] as {
    worktree: { candidatePath: string; staleDays: number; targetRef: string }
  }
  assert.deepEqual(wtCtx.worktree, {
    candidatePath: '/tmp/wt',
    staleDays: 7,
    targetRef: 'main',
  })

  resetMocks()
  mockState.parseResourceResult = { budgetMs: 25_000, fix: false }
  mockState.resourceLaneHandler = async () => ({
    errors: ['protected process alive'],
    lane: 'resources',
    ok: false,
  })
  const resourceRes = await main([
    '--resources',
    '--dry-run',
    '--budget-ms',
    '25000',
  ])
  assert.equal(resourceRes.exitCode, 1)
  assert.equal(mockState.parseResourceCalls.length, 1)
  assert.deepEqual((resourceRes.data as { errors: string[] }).errors, [
    'protected process alive',
  ])
})

test('main rejects duplicate flags, invalid budgets, orphan --dry-run, and invalid --stale-days', async () => {
  resetMocks()
  await assert.rejects(() => main(['--target', 'a', '--target', 'b']), {
    message: 'Duplicate sweep option: --target',
    name: 'TypeError',
  })
  await assert.rejects(() => main(['--budget-ms', '0']), {
    message: 'Invalid sweep budget. Supply milliseconds from 1 through 900000.',
    name: 'TypeError',
  })
  await assert.rejects(() => main(['--budget-ms', '900001']), {
    name: 'TypeError',
  })
  await assert.rejects(() => main(['--budget-ms', '12.5']), {
    name: 'TypeError',
  })
  await assert.rejects(() => main(['--dry-run']), {
    message: 'Sweep --dry-run requires --resources.',
    name: 'TypeError',
  })
  await assert.rejects(() => main(['--stale-days=-1']), {
    message: 'Invalid stale age. Supply zero or a positive number.',
    name: 'TypeError',
  })
  await assert.rejects(() => main(['--stale-days', 'not-a-number']), {
    name: 'TypeError',
  })
})

test('CLI entrypoint runs --describe --json in isolated subprocess', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sweep-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const preloadPath = path.join(dir, 'preload.mjs')
  const scriptUrl = pathToFileURL(SCRIPT_PATH).href
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const target = ${JSON.stringify(scriptUrl)}
registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:sweep-cli-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export const REPO_ROOT = ' + JSON.stringify(${JSON.stringify(dir)}),
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === target && specifier === './paths.mts') {
      return { shortCircuit: true, url: 'mock:sweep-cli-paths' }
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
  const parsed = JSON.parse(describeRun.stdout) as { name: string }
  assert.equal(parsed.name, 'sweep.mts')
})
