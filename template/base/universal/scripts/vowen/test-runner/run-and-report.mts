import type { CapacityBudget } from '../test/runtime/budget.mts'
/**
 * @file The "spawn vitest, interpret the result" half of test.mts — split
 *   out to keep test.mts (scope resolution + CLI orchestration) under the
 *   keel's soft file-size cap. `createVitestRunner(ctx)` closes over the
 *   caller's repo-specific paths/flags and returns the same `runVitest(args,
 *   label, options)` function test.mts's call sites already use.
 */
import { existsSync, mkdtempSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { MILLISECONDS_PER_SECOND } from '@fleet/lib-stable/constants/time'
import { debugNs } from '@fleet/lib-stable/debug/output'
import { isAgent } from '@fleet/lib-stable/env/agents'
import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'
import type { SpawnSyncOptions } from '@fleet/lib-stable/process/spawn/types'

import {
  clearFailingScope,
  recordFailingScope,
  scopeKey,
} from '../../../.claude/hooks/vowen/_shared/failing-tests-ledger.mts'
import { COVER_BUDGET_MS, coverBudgetMs } from '../constants/test-budget.mts'
import { readTestBudgets } from '../test/budget/allowances.mts'
import { readTestSummaryCounts } from './read-summary.mts'
import {
  allSkippedNotice,
  decideTestOutcome,
  noTestsMatchedNotice,
  uncollectedTestFilesNotice,
} from './summary-decision.mts'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'

export interface VitestRunnerContext {
  readonly capacityBudget?: ((baseMs: number) => CapacityBudget) | undefined
  readonly passthroughArgs?: readonly string[] | undefined
  readonly log: (msg: string) => void
  readonly rerunHint: string
  readonly rootVitestConfig: string
  readonly runVitestScript: string
  readonly stdio: SpawnSyncOptions['stdio']
  readonly useShell: boolean
  readonly warn: (msg: string) => void
}

export interface VitestRunOptions {
  readonly env?: Record<string, string> | undefined
  // Test files the caller named that exist on disk. When the run collects
  // nothing anyway, the zero-match warning becomes a failure: an excluded spec
  // is dark everywhere, so a green here would certify a file that never ran.
  readonly namedTestFiles?: readonly string[] | undefined
}

export type VitestRunner = (
  vitestArgs: string[],
  label: string,
  options?: VitestRunOptions | undefined,
) => number

function resolveVitestRunBudget(ctx: VitestRunnerContext): number | undefined {
  const lane = getEnvValue('KEEL_LANE')
  const repoRoot = path.dirname(
    path.dirname(path.dirname(ctx.rootVitestConfig)),
  )
  const targetBudgetMs = getEnvValue('KEEL_TEST_MEASURE')
    ? COVER_BUDGET_MS.ci
    : lane === 'fast' || lane === 'mid' || lane === 'slow'
      ? readTestBudgets(repoRoot).effectiveMs[lane]
      : coverBudgetMs()
  const capacity = ctx.capacityBudget?.(targetBudgetMs)
  if (capacity?.refused) {
    ctx.warn(
      'Test execution refused: critical-battery; connect AC power before running tests.',
    )
    return undefined
  }
  const budgetMs = capacity?.effectiveMs ?? targetBudgetMs
  if (capacity && capacity.reason !== 'ci') {
    debugNs(
      'keel:test',
      `Test capacity: ${capacity.reason}; target ${targetBudgetMs}ms, effective ${budgetMs}ms, measured ratio ${capacity.multiplier.toFixed(3)}.`,
    )
  }
  return budgetMs
}

function formatVitestTermination(config: {
  status: number | null
  signal: string | null
  error: { code?: string | undefined } | undefined
  label: string
  elapsedMs: number
  budgetMs: number
}): string {
  return `Test process stopped (${config.label}): status=${config.status ?? 'none'}; signal=${config.signal ?? 'none'}; error=${config.error?.code ?? 'none'}; elapsed=${config.elapsedMs}ms; budget=${config.budgetMs}ms.`
}

function interruptedVitestExitCode(result: {
  status: number | null
  signal: NodeJS.Signals | null
  error?: { code?: string | undefined } | undefined
}): number | undefined {
  if (result.error?.code === 'ETIMEDOUT') {
    return undefined
  }
  if (result.signal) {
    const signalNumber = os.constants.signals[result.signal]
    return typeof signalNumber === 'number' ? 128 + signalNumber : 1
  }
  return result.status === 137 || result.status === 143
    ? result.status
    : undefined
}

export function createVitestRunner(ctx: VitestRunnerContext): VitestRunner {
  const passthroughArgs = ctx.passthroughArgs ?? []
  // Resolve the child env for a vitest spawn, always dropping COVERAGE.
  // Coverage is owned by cover/run.mts, which spawns the outer vitest DIRECTLY
  // (never via test.mts), so any COVERAGE reaching test.mts belongs to a
  // NESTED run — a subprocess-spawning test re-entered test.mts (via `pnpm
  // test` / a git hook) while the outer coverage run is live. A nested
  // vitest with coverage on would clean the shared coverage/.tmp and ENOENT
  // the outer forks' reports. test.mts never collects coverage itself, so
  // strip it and let the suite run parallel without the clobber.
  function resolveVitestEnv(
    optsEnv: Record<string, string> | undefined,
  ): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env, ...optsEnv }
    delete env['COVERAGE']
    return env
  }

  return function runVitest(
    vitestArgs: string[],
    label: string,
    options?: VitestRunOptions | undefined,
  ): number {
    const opts = { __proto__: null, ...options } as VitestRunOptions
    // The budget this scope answers to. A single lane gets its own ceiling;
    // anything wider (explicit files, --all, a scope flag) can span lanes, so
    // it gets the run-wide one. Read from the constants rather than restated,
    // so the log and the timeout can never disagree with the schema.
    const budgetMs = resolveVitestRunBudget(ctx)
    if (budgetMs === undefined) {
      return 1
    }
    // Announce the effective budget so a CI log answers "which timeout was in
    // force?" without a probe commit.
    debugNs(
      'keel:test',
      `Test scope: ${label} (CI=${getEnvValue('CI') ? 'yes' : 'no'}, budget: ${(budgetMs / MILLISECONDS_PER_SECOND).toFixed(0)}s)`,
    )
    const configArgs = existsSync(ctx.rootVitestConfig)
      ? ['--config', ctx.rootVitestConfig]
      : []
    const summaryDir = mkdtempSync(
      path.join(os.tmpdir(), 'keel-test-summary-'),
    )
    const summaryPath = path.join(summaryDir, 'summary.json')
    const startedAt = performance.now()
    const r = spawnSync(
      process.execPath,
      [ctx.runVitestScript, ...vitestArgs, ...passthroughArgs, ...configArgs],
      // Windows shell-shim rationale: see useShell at the call site.
      {
        shell: ctx.useShell,
        stdio: ctx.stdio,
        // Over budget is over budget. A synchronous spawn blocks the event
        // loop, so a JS timer cannot fire during the run — the kill has to be
        // the spawn's own timeout or a stuck suite runs unbounded.
        timeout: budgetMs,
        env: resolveVitestEnv({
          ...opts.env,
          KEEL_TEST_SUMMARY_PATH: summaryPath,
        }),
      },
    )
    const key = scopeKey(vitestArgs)
    if (r.status !== 0) {
      // ETIMEDOUT identifies this runner's timeout; signals also come from
      // the enclosing pre-commit process-group budget.
      const spawnError = r.error as
        | (Error & { code?: string | undefined })
        | undefined
      const elapsedMs = Math.round(performance.now() - startedAt)
      ctx.warn(
        formatVitestTermination({
          status: r.status,
          signal: r.signal,
          error: spawnError,
          label,
          elapsedMs,
          budgetMs,
        }),
      )
      const interruptedCode = interruptedVitestExitCode({
        status: r.status,
        signal: r.signal,
        error: spawnError,
      })
      if (interruptedCode !== undefined) {
        ctx.log('Test execution was interrupted; no test verdict was recorded.')
        safeDeleteSync(summaryDir)
        return interruptedCode
      }
      if (spawnError?.code === 'ETIMEDOUT') {
        ctx.log(
          `Tests OVER BUDGET: ${label} exceeded ${(budgetMs / MILLISECONDS_PER_SECOND).toFixed(0)}s and was killed.`,
        )
        ctx.log(
          '  A run over budget is not good, whether it hung or is honestly heavy.',
        )
        ctx.log(
          '  Move the suite to a slower lane (vitest.lanes) or make it fast:',
        )
        ctx.log(
          '  see the writing-fast-tests skill. The budget cannot be raised.',
        )
      }
      ctx.log('Tests failed')
      // Remember the red so a later commit in a DIFFERENT scope cannot walk
      // past it: the pre-commit gate only re-runs what is staged.
      recordFailingScope(path.dirname(ctx.rootVitestConfig), { key, label })
      safeDeleteSync(summaryDir)
      return 1
    }
    // Green for this exact scope is the only thing that clears it.
    clearFailingScope(path.dirname(ctx.rootVitestConfig), key)
    const counts = readTestSummaryCounts(summaryPath)
    safeDeleteSync(summaryDir)
    if (!counts) {
      if (!isAgent()) {
        ctx.log('All tests passed')
      }
      return 0
    }
    // `ctx.warn`, not `ctx.log`, so `--quiet` can't swallow the verdict —
    // mirrors lint.mts's zeroScopeNotice.
    const outcome = decideTestOutcome(counts)
    if (outcome === 'noTestsMatched') {
      const named = opts.namedTestFiles ?? []
      if (named.length) {
        ctx.log(uncollectedTestFilesNotice(named, ctx.rootVitestConfig))
        recordFailingScope(path.dirname(ctx.rootVitestConfig), { key, label })
        return 1
      }
      ctx.warn(noTestsMatchedNotice(label))
      return 0
    }
    if (outcome === 'allSkipped') {
      ctx.warn(allSkippedNotice(counts, ctx.rerunHint))
      return 0
    }
    if (!isAgent()) {
      ctx.log('All tests passed')
    }
    return 0
  }
}
