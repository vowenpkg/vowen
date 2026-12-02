import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import { resolveCoverageBudgets } from '../../../../.vowen/scripts/cover/budget-allowances.mts'
import type { LaneResult } from '../../../../.vowen/scripts/cover/lane-contract.mts'
import type { ActiveLane } from '../../../../.vowen/scripts/cover/lanes.mts'
import type { NativeLanesOutcome } from '../../../../.vowen/scripts/cover/native-lanes.mts'

interface SpawnInterceptor {
  (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ): EventEmitter & {
    pid?: number
    stdout: EventEmitter
    stderr: EventEmitter
  }
}

const SPAWN_MOCK_KEY = Symbol.for('vowen.test.nativeLanesSpawnMock')
const spawnMockState: {
  calls: Array<{
    command: string
    args: readonly string[]
    options: Record<string, unknown>
  }>
  interceptor: SpawnInterceptor | undefined
} = {
  calls: [],
  interceptor: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[SPAWN_MOCK_KEY] = spawnMockState

const cpHooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:native-lanes-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realCp from 'node:child_process'
          const state = globalThis[Symbol.for('vowen.test.nativeLanesSpawnMock')]
          export function spawn(command, args = [], options = {}) {
            state.calls.push({ command, args, options })
            if (state.interceptor) {
              return state.interceptor(command, args, options)
            }
            return realCp.spawn(command, args, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/cover/native-lanes.mts') &&
      specifier === 'node:child_process'
    ) {
      return { shortCircuit: true, url: 'mock:native-lanes-child-process' }
    }
    return nextResolve(specifier, ctxOrUndefined(context))
  },
})

function ctxOrUndefined<T>(context: T): T {
  return context
}

const {
  defaultLaneCommandRunner,
  laneBreakdownLines,
  laneLineCounts,
  nativeLineTotals,
  persistLaneSummary,
  runLanesSequentially,
  runNativeLanes,
  terminateNativeTree,
} = await import('../../../../.vowen/scripts/cover/native-lanes.mts')

test.after(() => {
  cpHooks.deregister()
})

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-native-lanes-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function makeLogger() {
  const entries: Array<{ level: 'error' | 'warn' | 'log'; message: string }> =
    []
  return {
    entries,
    logger: {
      error: (message: string) => entries.push({ level: 'error', message }),
      warn: (message: string) => entries.push({ level: 'warn', message }),
      log: (message: string) => entries.push({ level: 'log', message }),
    },
  }
}

function makeMeasuredResult(
  overrides: Partial<LaneResult> & Pick<LaneResult, 'laneId' | 'capability'>,
): LaneResult {
  return {
    measured: true,
    skippedReason: undefined,
    summary: { covered: 8, total: 10, pct: '80.00' },
    detailPath: undefined,
    exitCode: 0,
    ...overrides,
  }
}

function withPlatform(platform: NodeJS.Platform, fn: () => void): void {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', {
    value: platform,
    configurable: true,
  })
  try {
    fn()
  } finally {
    if (descriptor) {
      Object.defineProperty(process, 'platform', descriptor)
    }
  }
}

test('terminateNativeTree ignores invalid/init pids, handles ESRCH, rethrows other kill errors, and uses taskkill on win32', t => {
  const killCalls: Array<{
    pid: number
    signal: string | number | undefined
  }> = []

  terminateNativeTree(0, {
    kill: ((pid: number, signal?: string | number) => {
      killCalls.push({ pid, signal })
      return true
    }) as typeof process.kill,
  })
  terminateNativeTree(1, {
    kill: ((pid: number, signal?: string | number) => {
      killCalls.push({ pid, signal })
      return true
    }) as typeof process.kill,
  })
  terminateNativeTree(1.5, {
    kill: ((pid: number, signal?: string | number) => {
      killCalls.push({ pid, signal })
      return true
    }) as typeof process.kill,
  })
  assert.equal(killCalls.length, 0)

  withPlatform('darwin', () => {
    terminateNativeTree(4321, {
      kill: ((pid: number, signal?: string | number) => {
        killCalls.push({ pid, signal })
        return true
      }) as typeof process.kill,
    })
    assert.deepEqual(killCalls, [{ pid: -4321, signal: 'SIGTERM' }])

    // ESRCH is swallowed silently.
    terminateNativeTree(4321, {
      signal: 'SIGKILL',
      kill: (() => {
        const err = new Error('no such process') as NodeJS.ErrnoException
        err.code = 'ESRCH'
        throw err
      }) as typeof process.kill,
    })

    // Non-ESRCH errors are rethrown.
    assert.throws(
      () =>
        terminateNativeTree(4321, {
          kill: (() => {
            const err = new Error('permission denied') as NodeJS.ErrnoException
            err.code = 'EPERM'
            throw err
          }) as typeof process.kill,
        }),
      { message: 'permission denied' },
    )
  })

  // Windows path invokes taskkill /pid <pid> /T /F.
  spawnMockState.calls = []
  spawnMockState.interceptor = () => {
    const child = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter
      stderr: EventEmitter
    }
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    return child
  }
  t.after(() => {
    spawnMockState.interceptor = undefined
  })

  withPlatform('win32', () => {
    terminateNativeTree(9876)
  })
  assert.equal(spawnMockState.calls.length, 1)
  assert.equal(spawnMockState.calls[0]?.command, 'taskkill')
  assert.deepEqual(spawnMockState.calls[0]?.args, ['/pid', '9876', '/T', '/F'])
  assert.deepEqual(spawnMockState.calls[0]?.options, {
    stdio: 'ignore',
    timeout: 5000,
  })
})

test('defaultLaneCommandRunner captures stdout/stderr, merges env, handles exit codes, signals, errors, and timeouts', async t => {
  const dir = makeTempDir(t)
  spawnMockState.interceptor = undefined

  // Successful process with stdout, stderr, and custom env.
  const ok = await defaultLaneCommandRunner(
    process.execPath,
    [
      '-e',
      'process.stdout.write("out:" + process.env.VOWEN_TEST_VAR); process.stderr.write("err");',
    ],
    {
      cwd: dir,
      env: { VOWEN_TEST_VAR: 'hello' },
    },
  )
  assert.deepEqual(ok, {
    exitCode: 0,
    stdout: 'out:hello',
    stderr: 'err',
    timedOut: false,
  })

  // Non-zero exit code.
  const failed = await defaultLaneCommandRunner(
    process.execPath,
    ['-e', 'process.exit(7)'],
    { cwd: dir },
  )
  assert.equal(failed.exitCode, 7)
  assert.equal(failed.timedOut, false)

  // Killed by signal -> code is null -> falls back to exitCode 1.
  const signaled = await defaultLaneCommandRunner(
    process.execPath,
    ['-e', 'process.kill(process.pid, "SIGKILL")'],
    { cwd: dir },
  )
  assert.equal(signaled.exitCode, 1)
  assert.equal(signaled.timedOut, false)

  // Spawn error -> rejects.
  await assert.rejects(() =>
    defaultLaneCommandRunner(path.join(dir, 'nonexistent-binary'), [], {
      cwd: dir,
    }),
  )

  // Timeout triggers terminateNativeTree and escalates with SIGKILL when SIGTERM is ignored.
  const timedOut = await defaultLaneCommandRunner(
    process.execPath,
    ['-e', 'process.on("SIGTERM", () => {}); setTimeout(() => {}, 10000);'],
    { cwd: dir, timeoutMs: 30 },
  )
  assert.equal(timedOut.exitCode, 124)
  assert.equal(timedOut.timedOut, true)
})

test('laneLineCounts returns summary counts or 0/0 when summary is absent', () => {
  assert.deepEqual(
    laneLineCounts(
      makeMeasuredResult({
        laneId: 'rust',
        capability: 'cargo',
        summary: { covered: 15, total: 20, pct: '75.00' },
      }),
    ),
    { covered: 15, total: 20 },
  )
  assert.deepEqual(
    laneLineCounts({
      laneId: 'go',
      capability: 'go',
      measured: false,
      skippedReason: 'no go',
      summary: undefined,
      detailPath: undefined,
      exitCode: 0,
    }),
    { covered: 0, total: 0 },
  )
})

test('laneBreakdownLines formats measured and skipped lanes with alignment and normalized relative paths', t => {
  const repoRoot = makeTempDir(t)
  const detailFile = path.join(repoRoot, 'coverage', 'lanes', 'rust.lcov')
  const lines = laneBreakdownLines(repoRoot, [
    makeMeasuredResult({
      laneId: 'rust',
      capability: 'cargo',
      summary: { covered: 8, total: 10, pct: '80.00' },
      detailPath: detailFile,
    }),
    makeMeasuredResult({
      laneId: 'go',
      capability: 'go',
      summary: { covered: 5, total: 10, pct: '50.00' },
      detailPath: undefined,
    }),
    {
      laneId: 'cpp',
      capability: 'cpp',
      measured: false,
      skippedReason: 'gcov missing',
      summary: undefined,
      detailPath: undefined,
      exitCode: 0,
    },
    {
      laneId: 'go',
      capability: 'go',
      measured: false,
      skippedReason: undefined,
      summary: undefined,
      detailPath: undefined,
      exitCode: 1,
    },
  ])

  assert.deepEqual(lines, [
    '  rust  lines: 80.00% (8/10)  detail: coverage/lanes/rust.lcov',
    '  go    statements: 50.00% (5/10)',
    '  cpp   SKIPPED — gcov missing',
    '  go    SKIPPED — no reason reported',
  ])
  assert.deepEqual(laneBreakdownLines(repoRoot, []), [])
})

test('nativeLineTotals tallies measured lanes, returns undefined when none measured, and rejects duplicates', () => {
  assert.equal(
    nativeLineTotals([
      {
        laneId: 'rust',
        capability: 'cargo',
        measured: false,
        skippedReason: 'skipped',
        summary: undefined,
        detailPath: undefined,
        exitCode: 0,
      },
    ]),
    undefined,
  )

  const totals = nativeLineTotals([
    makeMeasuredResult({
      laneId: 'rust',
      capability: 'cargo',
      summary: { covered: 8, total: 10, pct: '80.00' },
    }),
    makeMeasuredResult({
      laneId: 'go',
      capability: 'go',
      summary: { covered: 7, total: 10, pct: '70.00' },
    }),
    {
      laneId: 'cpp',
      capability: 'cpp',
      measured: false,
      skippedReason: 'skipped',
      summary: undefined,
      detailPath: undefined,
      exitCode: 0,
    },
  ])
  assert.deepEqual(totals, {
    components: [
      { lane: 'rust', unit: 'lines', covered: 8, total: 10 },
      { lane: 'go', unit: 'statements', covered: 7, total: 10 },
    ],
    covered: 15,
    total: 20,
    pct: '75.00',
  })

  assert.throws(
    () =>
      nativeLineTotals([
        makeMeasuredResult({ laneId: 'rust', capability: 'cargo' }),
        makeMeasuredResult({ laneId: 'rust', capability: 'cargo' }),
      ]),
    { message: 'Duplicate coverage lane: rust' },
  )
})

test('persistLaneSummary writes lane-summary.json through mirror lock and creates directory', t => {
  const dir = makeTempDir(t)
  const coverageDir = path.join(dir, 'nested', 'coverage')
  const outcome: NativeLanesOutcome = {
    breakdownLines: ['  rust  lines: 50.00% (1/2)'],
    combined: {
      components: [{ lane: 'rust', unit: 'lines', covered: 1, total: 2 }],
      covered: 1,
      total: 2,
      pct: '50.00',
    },
    exitCode: 0,
    results: [
      makeMeasuredResult({
        laneId: 'rust',
        capability: 'cargo',
        summary: { covered: 1, total: 2, pct: '50.00' },
        detailPath: path.join(coverageDir, 'lanes', 'rust.lcov'),
        timing: {
          preparationWallMs: 10,
          reportWallMs: 5,
          executions: [],
          roots: [],
        },
      }),
      {
        laneId: 'go',
        capability: 'go',
        measured: false,
        skippedReason: 'missing go',
        summary: undefined,
        detailPath: undefined,
        exitCode: 1,
      },
    ],
  }

  const summaryPath = persistLaneSummary(coverageDir, outcome)
  assert.equal(summaryPath, path.join(coverageDir, 'lane-summary.json'))
  assert.equal(existsSync(summaryPath), true)
  const parsed = JSON.parse(readFileSync(summaryPath, 'utf8')) as {
    generatedAt: string
    lanes: Record<string, Record<string, unknown>>
  }
  assert.equal(typeof parsed.generatedAt, 'string')
  assert.equal(parsed.lanes['rust']?.['unit'], 'lines')
  assert.equal(parsed.lanes['rust']?.['pct'], '50.00')
  assert.equal(parsed.lanes['go']?.['unit'], 'statements')
  assert.equal(parsed.lanes['go']?.['skippedReason'], 'missing go')

  // Overwriting a read-only lane-summary.json succeeds via writeThroughMirrorLock.
  chmodSync(summaryPath, 0o444)
  t.after(() => {
    if (existsSync(summaryPath)) {
      chmodSync(summaryPath, 0o644)
    }
  })
  persistLaneSummary(coverageDir, outcome)
  assert.equal(statSync(summaryPath).mode & 0o777, 0o444)
})

test('runLanesSequentially returns empty outcome for zero lanes and folds sequential lanes otherwise', async t => {
  const dir = makeTempDir(t)
  const { logger } = makeLogger()
  const runner = async () => ({
    exitCode: 0,
    stdout: '',
    stderr: '',
    timedOut: false,
  })

  const emptyDetail = path.join(dir, 'empty-detail')
  const emptyScratch = path.join(dir, 'empty-scratch')
  const emptyOutcome = await runLanesSequentially([], {
    detailDir: emptyDetail,
    logger,
    repoRoot: dir,
    runner,
    scratchDir: emptyScratch,
  })
  assert.deepEqual(emptyOutcome, {
    breakdownLines: [],
    combined: undefined,
    exitCode: 0,
    results: [],
  })
  assert.equal(existsSync(emptyDetail), false)
  assert.equal(existsSync(emptyScratch), false)

  // Sequential run preserves first non-zero exit code and forces exitCode=1 for unmeasured lanes without speedLane.
  const order: string[] = []
  const lanes: ActiveLane[] = [
    {
      paths: ['crates/a'],
      lane: {
        id: 'rust',
        capability: 'cargo',
        appliesTo: () => ['crates/a'],
        run: async ctx => {
          order.push(`rust:${ctx.paths.join(',')}`)
          ctx.spentMs!['fast'] = (ctx.spentMs!['fast'] ?? 0) + 15
          return makeMeasuredResult({
            laneId: 'rust',
            capability: 'cargo',
            summary: { covered: 4, total: 5, pct: '80.00' },
            exitCode: 0,
          })
        },
      },
    },
    {
      paths: ['cmd/a'],
      lane: {
        id: 'go',
        capability: 'go',
        appliesTo: () => ['cmd/a'],
        run: async ctx => {
          order.push(`go:${ctx.paths.join(',')}`)
          return {
            laneId: 'go',
            capability: 'go',
            measured: false,
            skippedReason: 'no go',
            summary: undefined,
            detailPath: undefined,
            exitCode: 0,
          }
        },
      },
    },
    {
      paths: ['native/a'],
      lane: {
        id: 'cpp',
        capability: 'cpp',
        appliesTo: () => ['native/a'],
        run: async ctx => {
          order.push(`cpp:${ctx.paths.join(',')}`)
          return {
            laneId: 'cpp',
            capability: 'cpp',
            measured: false,
            skippedReason: 'failed',
            summary: undefined,
            detailPath: undefined,
            exitCode: 3,
          }
        },
      },
    },
  ]

  const detailDir = path.join(dir, 'detail')
  const scratchDir = path.join(dir, 'scratch')
  const outcome = await runLanesSequentially(lanes, {
    detailDir,
    logger,
    repoRoot: dir,
    runner,
    scratchDir,
  })
  assert.deepEqual(order, ['rust:crates/a', 'go:cmd/a', 'cpp:native/a'])
  assert.equal(existsSync(detailDir), true)
  assert.equal(existsSync(scratchDir), true)
  // go was unmeasured with exitCode 0 -> coerced to 1; cpp's exitCode 3 does not overwrite 1.
  assert.equal(outcome.exitCode, 1)
  assert.deepEqual(outcome.spentMs, { fast: 15 })
  assert.equal(outcome.combined?.covered, 4)
  assert.equal(outcome.combined?.total, 5)

  // With speedLane set, unmeasured exitCode 0 is preserved, and first non-zero exitCode wins.
  const speedOutcome = await runLanesSequentially([lanes[1]!, lanes[2]!], {
    detailDir,
    logger,
    repoRoot: dir,
    runner,
    scratchDir,
    speedLane: 'fast',
  })
  assert.equal(speedOutcome.exitCode, 3)
})

test('runNativeLanes resolves lanes from repoConfig or disk without mutating input spentMs', async t => {
  const dir = makeTempDir(t)
  const { logger } = makeLogger()
  const runner = async () => ({
    exitCode: 1,
    stdout: '',
    stderr: 'not installed',
    timedOut: false,
  })
  const inputSpent = { fast: 25 }

  // No repoConfig on disk -> empty outcome.
  const noConfigOutcome = await runNativeLanes({
    detailDir: path.join(dir, 'd1'),
    logger,
    repoRoot: dir,
    runner,
    scratchDir: path.join(dir, 's1'),
    spentMs: inputSpent,
  })
  assert.equal(noConfigOutcome.exitCode, 0)
  assert.deepEqual(noConfigOutcome.results, [])

  // Injected repoConfig with cargo capability exercises resolveActiveLanes + rustLane.
  mkdirSync(path.join(dir, 'crates', 'pkg'), { recursive: true })
  const withCargoOutcome = await runNativeLanes({
    budgetPolicy: resolveCoverageBudgets({ today: '2026-01-01' }),
    detailDir: path.join(dir, 'd2'),
    logger,
    repoConfig: { capabilities: { cargo: ['crates/pkg'] } },
    repoRoot: dir,
    runner,
    scratchDir: path.join(dir, 's2'),
    spentMs: inputSpent,
  })
  assert.equal(withCargoOutcome.results.length, 1)
  assert.equal(withCargoOutcome.results[0]?.laneId, 'rust')
  assert.equal(withCargoOutcome.exitCode, 1)
  assert.deepEqual(inputSpent, { fast: 25 })
})
