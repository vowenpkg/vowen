import { buildCategorySteps, parseCheckCategory } from './checks/categories.mts'
/**
 * @file Unified check runner — type, path hygiene, and registered checks. Lint
 *   and formatting are advisory quality reports. `pnpm type` does not accept
 *   scope flags, so type checking is always full. CI runs the full critical
 *   check set with `pnpm run check --all --release`. Byte-identical across
 *   every vowen repo. Sync-scaffolding flags drift. The step list itself lives
 *   in _shared/check-steps.mts (+ its domain-split siblings) — this file owns
 *   CLI scope parsing and the run loop.
 */

import { getScriptArgs } from './process/script-output.mts'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

import { isCI } from './env/ci.mts'
import { debugNs } from './debug/output.mts'
import { getScriptLogger } from './process/script-output.mts'

import { gitSync } from './git/exec.mts'
import { buildSteps, run } from './checks/steps.mts'
import { discoverRepoChecks } from './checks/repo.mts'
import { captureRepoSnapshot } from './checks/repo-snapshot.mts'
import { tryRunViaCheckDaemon } from './checks/daemon-client.mts'
import {
  filterStepsAffectedByDirty,
  runWatchLoop,
} from './checks/watch-mode.mts'
import {
  loadCheckEngineCache,
  saveCheckEngineCache,
  sortStepsLpt,
} from './checks/verdict-cache.mts'
import {
  createCheckExecutionSession,
  resolveWorkerConcurrency,
  setActiveCheckSession,
} from './checks/worker-runner.mts'
import { isScopeFlag } from './lint/scope-flags.mts'
import { COMPILE_CACHE_DIR, REPO_ROOT } from './paths.mts'
import { isMainModule } from './process/is-main-module.mts'
import { runMain } from './process/main/run.mts'

import type { CheckStep, StepResult } from './checks/steps.mts'
import type { ScriptMeta } from './process/main/run.mts'
import { getEnvValue } from './env/rewire.mts'

export { buildSteps, run }

const logger = getScriptLogger()

// The `git status --porcelain` snapshot of the working tree, or undefined when
// git is unavailable / this isn't a repo (the guard then fails open — a
// non-git checkout can't be diffed, so it's un-guardable, not a violation).
// --porcelain omits gitignored paths, so a check that rebuilds a gitignored
// artifact (the _shared/*.cjs bundles, coverage/) is NOT a false positive;
// only TRACKED-file mutations count.
function gitPorcelain(): string | undefined {
  const r = gitSync(['status', '--porcelain'])
  return r.status === 0 ? String(r.stdout ?? '') : undefined
}

/**
 * The porcelain lines present AFTER a check run that weren't there BEFORE — the
 * tree mutations a read-only check run introduced. Pure; exported for tests.
 * Pre-existing dirt appears in both snapshots and is excluded.
 */
export function treeMutationDelta(before: string, after: string): string[] {
  const seen = new Set(before.split(/\r?\n/).filter(Boolean))
  return after
    .split(/\r?\n/)
    .filter(Boolean)
    .filter(line => !seen.has(line))
}

// True when `arg` is one of the flags check.mts forwards to lint.mts — --fix,
// --quiet, or a scope flag (--all/--staged/…).
export function isForwardedArg(arg: string): boolean {
  return (
    arg === '--fix' ||
    arg === '--quiet' ||
    isScopeFlag(arg) ||
    arg.startsWith('--range=') ||
    !arg.startsWith('-')
  )
}

export function computeForwardedArgs(argv: string[]): string[] {
  return argv.filter(isForwardedArg)
}

// Parallel width for the read-only check pool: use both cores on small CI
// runners and cap larger hosts at four, overridable via VOWEN_CHECK_CONCURRENCY (=1 is
// the honest serial baseline when measuring the pool's win). Each check is its
// own subprocess, so this caps CONCURRENT spawns, not the total check count.
// Pure — exported for tests.
export function resolveConcurrency(
  envValue: string | undefined,
  cores: number,
): number {
  const parsed = Number.parseInt(envValue ?? '', 10)
  if (Number.isFinite(parsed) && parsed > 0) {
    return parsed
  }
  return cores <= 1 ? 1 : Math.min(4, Math.max(2, cores - 1))
}

export async function ensureCheckCommandMetadata(
  options: { repoRoot?: string | undefined } = {},
): Promise<void> {
  const repoRoot = options.repoRoot ?? REPO_ROOT
  const generator = path.join(repoRoot, 'scripts/repo/gen/command-groups.mts')
  if (!existsSync(generator)) {
    return
  }
  const module = (await import(pathToFileURL(generator).href)) as {
    writeGeneratedCommandGroups: (
      options?:
        | {
            root?: string | undefined
          }
        | undefined,
    ) => number
  }
  const exitCode = module.writeGeneratedCommandGroups({ root: repoRoot })
  if (exitCode !== 0) {
    throw new Error(
      `Command metadata generation failed. Where: ${generator}. Saw exit ${exitCode}; wanted exit 0. Fix: run pnpm run gen:command-groups and repair the generator failure.`,
    )
  }
}

/**
 * Render the per-check wall-time summary, slowest first, with the pool's
 * aggregate, sum of subprocess time, vs implied wall win. Timing regressions
 * in an individual check are visible run over run instead of hiding inside
 * the pool's overlap. Pure — exported for tests.
 */
export function renderTimingSummary(
  timings: ReadonlyArray<{ label: string; ms: number }>,
): string {
  const sorted = timings.toSorted((a, b) => b.ms - a.ms)
  const lines = [`[check] per-check wall time (slowest first):`]
  for (let i = 0, { length } = sorted; i < length; i += 1) {
    const t = sorted[i]!
    lines.push(`  ${String(Math.round(t.ms)).padStart(6)}ms ${t.label}`)
  }
  const totalMs = timings.reduce((sum, t) => sum + t.ms, 0)
  lines.push(
    `[check] ${timings.length} check(s), ${(totalMs / 1000).toFixed(1)}s of subprocess time`,
  )
  return lines.join('\n')
}

// Repo-tier (auto-discovered) checks that are RELEASE/CI-only — the heavy
// wall-clock long poles a dev's inner loop shouldn't pay: dogfood-is-current
// (nested node→sync full-manifest tree-hash, ~12s) + the github-settings
// network audit. Skipped on the interactive tier; run under --release / CI. The
// vowen-tier counterparts use releaseStep() in check-steps-release.mts.
/**
 * Which tier of the check suite a run belongs to. The interactive tier runs the
 * fast set only; the release tier adds the long poles that `--release` and CI
 * opt into.
 */
type CheckTier = 'interactive' | 'release'

const RELEASE_TIER_REPO_CHECKS: ReadonlySet<string> = new Set([
  'dogfood-is-current.mts',
  'github-settings-are-conformant.mts',
  // Vowen dogfood law: dispatch must be on the snapshot fast path. Held to
  // the release tier (pre-push / --release) rather than the interactive inner
  // loop because the per-host launcher binary is gitignored + can be reaped
  // between runs (a sync/dogfood quarantine of untracked _shared files), so
  // a hard interactive gate would flap. Enforced where it's stable: before a push.
  'hook-snapshot-is-active.mts',
])

const ADVISORY_REPO_CHECKS: ReadonlySet<string> = new Set([
  'dogfood-is-current.mts',
  'dogfood-lint-has-no-new-violations.mts',
  'scripts-have-unit-tests.mts',
  'template-is-format-clean.mts',
])

const EXCLUSIVE_REPO_CHECKS: ReadonlySet<string> = new Set([
  'dogfood-is-current.mts',
])

export function isAdvisoryCheck(step: CheckStep): boolean {
  return step.advisory === true
}

/**
 * Drain `items` through `worker` with at most `limit` in flight. Each lane
 * pulls the next index until the queue empties; resolves when every lane
 * finishes. Exported for tests.
 */
export async function runPool<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0
  const lanes = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (next < items.length) {
        const idx = next
        next += 1
        // A pool lane drains its queue serially by design.
        // eslint-disable-next-line no-await-in-loop -- a pool lane drains
        await worker(items[idx]!)
      }
    },
  )
  await Promise.all(lanes)
}

/**
 * Append the repo-owned checks to `steps` and return how many were held back.
 * A member extends `check --all` by dropping assertion-named scripts into
 * scripts/repo/check/ (vowen/repo segmentation — a one-repo concern never
 * enters the vowen tier). Vacuous when the dir is absent. On the interactive
 * tier the RELEASE_TIER_REPO_CHECKS long poles are held back.
 */
function appendRepoCheckSteps(
  steps: CheckStep[],
  exclusiveSteps: CheckStep[],
  tier: CheckTier,
): number {
  let skipped = 0
  for (const rel of discoverRepoChecks(REPO_ROOT)) {
    if (isCI() && path.basename(rel) === 'github-settings-are-conformant.mts') {
      skipped += 1
      continue
    }
    if (
      tier === 'interactive' &&
      RELEASE_TIER_REPO_CHECKS.has(path.basename(rel))
    ) {
      skipped += 1
      continue
    }
    const basename = path.basename(rel)
    const checkStep = () => run('node', [rel])
    const classifiedStep = ADVISORY_REPO_CHECKS.has(basename)
      ? Object.assign(checkStep, { advisory: true })
      : checkStep
    const destination = EXCLUSIVE_REPO_CHECKS.has(basename)
      ? exclusiveSteps
      : steps
    destination.push(classifiedStep)
  }
  return skipped
}

/**
 * The --fix tier. Fixer steps MUTATE (lint --fix, generators), so they run
 * serially and fail-fast: writes never race and dependent order holds.
 */
async function runFixerStepsSerially(
  steps: readonly CheckStep[],
  emit: (r: StepResult) => void,
): Promise<void> {
  for (let i = 0, { length } = steps; i < length; i += 1) {
    // Order matters + no write races.
    // eslint-disable-next-line no-await-in-loop -- serial fixer chain
    const r = await steps[i]!()
    emit(r)
    if (!r.ok && !isAdvisoryCheck(steps[i]!)) {
      process.exitCode = 1
      break
    }
  }
}

/**
 * The read-only invariant's verdict. `before` is the porcelain snapshot taken
 * ahead of the run; anything new in the tree afterwards means a check wrote on
 * its argless path, which silently drifts a TRACKED file and hard-fails a
 * later gate. Names the offending paths and sets a failing exit code.
 */
function reportTreeMutation(before: string): void {
  const after = gitPorcelain()
  const mutated = after === undefined ? [] : treeMutationDelta(before, after)
  if (!mutated.length) {
    return
  }
  logger.error(
    '[check] a check mutated the working tree during a read-only run —',
  )
  logger.error(
    '  a check must be read-only unless --fix. Gate every write behind a',
  )
  logger.error('  --fix/--write/--update flag. Paths touched:')
  for (let i = 0, { length } = mutated; i < length; i += 1) {
    logger.error(`    ${mutated[i]!}`)
  }
  process.exitCode = 1
}

// Matches `.mts` script literal inside an anonymous step wrapper for LPT sort.
const STEP_SCRIPT_LABEL_RE = /['"]([^'"]+\.mts)['"]/

function inferStepLabel(step: CheckStep): string | undefined {
  if (step.label) {
    return step.label
  }
  const match = STEP_SCRIPT_LABEL_RE.exec(String(step))
  if (!match) {
    return undefined
  }
  const script = match[1]!
  return script.slice(script.lastIndexOf('/') + 1)
}

function isVerdictCacheDisabled(): boolean {
  const raw = getEnvValue('VOWEN_NO_CACHE')
  return raw === '1' || raw === 'true'
}

interface ReadOnlyRunSummary {
  failedLabels: string[]
  advisoryFailures: string[]
  advisorySkipped: string[]
  skippedReleaseChecks: number
  allStepsFromCache: boolean
  timings: Array<{ label: string; ms: number }>
}

async function runReadOnlySteps(config: {
  readonly steps: readonly CheckStep[]
  readonly exclusiveSteps: readonly CheckStep[]
  readonly tier: CheckTier
  readonly before: string | undefined
  readonly affectedOnly?: boolean | undefined
  readonly initialSkippedReleaseChecks: number
  readonly emit: (r: { output: string }) => void
}): Promise<ReadOnlyRunSummary> {
  const { affectedOnly = false, before, emit, tier } = config
  const failedLabels: string[] = []
  const advisoryFailures: string[] = []
  const advisorySkipped: string[] = []
  const timings: Array<{ label: string; ms: number }> = []
  let skippedReleaseChecks = config.initialSkippedReleaseChecks
  const workerConcurrency = resolveWorkerConcurrency(
    getEnvValue('VOWEN_CHECK_CONCURRENCY'),
    os.availableParallelism?.() ?? 4,
  )
  const cache = loadCheckEngineCache(REPO_ROOT)
  const snapshot =
    before !== undefined ? captureRepoSnapshot(REPO_ROOT, before) : undefined
  let activeSteps = config.steps
  let activeExclusiveSteps = config.exclusiveSteps
  if (affectedOnly && snapshot) {
    const dirtyFiles = Object.keys(snapshot.dirtyOids)
    if (dirtyFiles.length === 0) {
      logger.log('[check] --affected: working tree is clean (0 checks to run).')
      return {
        failedLabels,
        advisoryFailures,
        advisorySkipped,
        skippedReleaseChecks,
        allStepsFromCache: true,
        timings,
      }
    }
    activeSteps = filterStepsAffectedByDirty(activeSteps, dirtyFiles, cache)
    activeExclusiveSteps = []
  }
  const orderedSteps = sortStepsLpt(activeSteps, inferStepLabel, cache.timings)
  const session = createCheckExecutionSession({
    repoRoot: REPO_ROOT,
    snapshot,
    cache,
    allowVerdictCache: tier !== 'release' && !isVerdictCacheDisabled(),
    maxWorkers: Math.min(
      workerConcurrency,
      Math.max(1, Math.ceil(orderedSteps.length / 2)),
    ),
    enableWorkers: getEnvValue('VOWEN_CHECK_NO_WORKERS') !== '1',
    enableNativeTriggerScan: !affectedOnly && orderedSteps.length >= 20,
  })
  setActiveCheckSession(session)
  try {
    await runPool(orderedSteps, workerConcurrency, async step => {
      const r = await step()
      emit(r)
      if (r.skipped) {
        if (r.advisorySkipped) {
          advisorySkipped.push(r.label)
        } else {
          skippedReleaseChecks += 1
        }
      } else {
        timings.push({ label: r.label, ms: r.ms })
      }
      if (!r.ok) {
        const failures = isAdvisoryCheck(step) ? advisoryFailures : failedLabels
        failures.push(r.label)
      }
    })
    session.setExclusiveMode(true)
    await runPool(activeExclusiveSteps, 1, async step => {
      const r = await step()
      emit(r)
      timings.push({ label: r.label, ms: r.ms })
      if (!r.ok) {
        const failures = isAdvisoryCheck(step) ? advisoryFailures : failedLabels
        failures.push(r.label)
      }
    })
  } finally {
    setActiveCheckSession(undefined)
    await session.close()
    saveCheckEngineCache(REPO_ROOT, cache)
  }
  const totalNonSkipped = timings.length
  const allStepsFromCache =
    totalNonSkipped > 0 &&
    session.executedCount === 0 &&
    session.cacheHits === totalNonSkipped
  return {
    failedLabels,
    advisoryFailures,
    advisorySkipped,
    skippedReleaseChecks,
    allStepsFromCache,
    timings,
  }
}

function reportReadOnlySummary(summary: ReadOnlyRunSummary): void {
  debugNs('vowen:check', renderTimingSummary(summary.timings))
  if (summary.failedLabels.length) {
    logger.error('')
    logger.error(
      `[check] ${summary.failedLabels.length} check(s) failed: ${summary.failedLabels.join(', ')}`,
    )
    process.exitCode = 1
  } else {
    debugNs('vowen:check', `[check] ${summary.timings.length} checks passed`)
  }
  if (summary.advisoryFailures.length) {
    logger.log(
      `[check] ${summary.advisoryFailures.length} advisory check(s) need attention: ${summary.advisoryFailures.join(', ')}`,
    )
  }
  if (summary.advisorySkipped.length) {
    logger.log(
      `[check] ${summary.advisorySkipped.length} downstream advisory check(s) skipped in CI: ${summary.advisorySkipped.join(', ')}`,
    )
  }
  if (summary.skippedReleaseChecks > 0) {
    logger.log(
      `[check] ${summary.skippedReleaseChecks} release/CI-only check(s) skipped on the interactive tier — ` +
        'run `pnpm run check --all --release` (or CI) for the full set.',
    )
  }
}

async function tryDelegateToDaemon(
  tier: CheckTier,
  rawScriptArgs: readonly string[],
): Promise<boolean> {
  if (
    tier === 'release' ||
    isCI() ||
    rawScriptArgs.includes('--fix') ||
    rawScriptArgs.includes('--no-daemon') ||
    getEnvValue('VOWEN_CHECK_NO_DAEMON') === '1'
  ) {
    return false
  }
  const autoStart =
    rawScriptArgs.includes('--daemon') ||
    getEnvValue('VOWEN_CHECK_DAEMON') === '1'
  const daemonRes = await tryRunViaCheckDaemon({
    repoRoot: REPO_ROOT,
    argv: rawScriptArgs.filter(a => a !== '--daemon'),
    autoStart,
    noCache: isVerdictCacheDisabled(),
    debug: getEnvValue('DEBUG'),
    vowenDebug: getEnvValue('VOWEN_DEBUG'),
  })
  if (!daemonRes) {
    return false
  }
  if (daemonRes.stdout) {
    logger.write(daemonRes.stdout)
  }
  if (daemonRes.stderr) {
    process.stderr.write(daemonRes.stderr)
  }
  process.exitCode = daemonRes.exitCode
  return true
}

export async function main(): Promise<void> {
  await ensureCheckCommandMetadata()
  // Warm ONE shared V8 compile cache across every spawned check subprocess. The
  // lib spawn spreads process.env into children, so setting the env var here
  // (NOT enableCompileCache(), which would cache only this parent's modules)
  // means each `node .vowen/scripts/check/<x>.mts` reuses cached bytecode for the
  // shared import graph (local errors/message + logger/default + paths.mts
  // + is-main-module.mts) and the tsc step reuses compiled typescript.js. Env
  // var — not the API call — because only the var propagates to children (Node
  // >= 22.8). Pure perf: uncached is correct, so a sandbox that forbids the dir
  // just prints a warning and runs cold.
  if (!getEnvValue('NODE_COMPILE_CACHE')) {
    process.env['NODE_COMPILE_CACHE'] = COMPILE_CACHE_DIR
  }

  // Release/CI tier: --release, pre-push-gate passes it, or CI (GitHub Actions
  // sets CI=true) opts into the heavy long poles + network/release-verification
  // checks. The interactive default runs the FAST tier only (~seconds) — the
  // long poles are still enforced before every push/merge, never silently
  // dropped. releaseStep() reads this env var in the vowen registries.
  const tier: CheckTier =
    process.argv.includes('--release') || isCI() ? 'release' : 'interactive'
  if (tier === 'release') {
    process.env['VOWEN_CHECK_RELEASE'] = '1'
  }

  const rawScriptArgs = getScriptArgs()
  if (rawScriptArgs.includes('--watch')) {
    process.exitCode = await runWatchLoop({
      repoRoot: REPO_ROOT,
      argv: rawScriptArgs,
      runOnce: async extraArgs => {
        const prev = process.exitCode
        process.exitCode = 0
        const beforeWatch = gitPorcelain()
        const selected = buildSteps([])
        const watchSummary = await runReadOnlySteps({
          steps: selected.filter(s => !s.exclusive),
          exclusiveSteps: [],
          tier: 'interactive',
          before: beforeWatch,
          affectedOnly: extraArgs.includes('--affected'),
          initialSkippedReleaseChecks: 0,
          emit: r => {
            if (r.output) {
              logger.write(r.output.endsWith('\n') ? r.output : `${r.output}\n`)
            }
          },
        })
        reportReadOnlySummary(watchSummary)
        const code = Number(process.exitCode ?? 0)
        process.exitCode = prev
        return code
      },
    })
    return
  }
  if (await tryDelegateToDaemon(tier, rawScriptArgs)) {
    return
  }

  const affectedOnly = rawScriptArgs.includes('--affected')
  const forwardedArgs = computeForwardedArgs(
    rawScriptArgs.filter(
      a => a !== '--daemon' && a !== '--no-daemon' && a !== '--affected',
    ),
  )
  const category = parseCheckCategory(rawScriptArgs)
  const selectedSteps = category
    ? buildCategorySteps(category)
    : buildSteps(forwardedArgs)
  const steps = selectedSteps.filter(step => !step.exclusive)
  const exclusiveSteps = selectedSteps.filter(step => step.exclusive)

  // Repo-owned checks are appended after the vowen steps.
  const skippedReleaseChecks = category
    ? 0
    : appendRepoCheckSteps(steps, exclusiveSteps, tier)

  // Read-only invariant: a check run WITHOUT --fix must not mutate the tree. A
  // check that writes on its argless path (the runner invokes every check
  // argless) silently drifts a TRACKED file and hard-fails a later gate — past
  // incident: template-vowen-oxlint-ignore-is-current re-spliced oxlintrc.json
  // during `check --all`, which then tripped dogfood-is-current on the next
  // run. Snapshot around the run and fail naming the offending paths. Skipped
  // in --fix mode, fixers are meant to write, and fail-open outside git.
  const isFix = forwardedArgs.includes('--fix')
  const before = isFix ? undefined : gitPorcelain()

  // Write a check's captured block atomically, newline-terminated so adjacent
  // blocks never run together, some checks don't trail a newline.
  const emit = (r: { output: string }): void => {
    if (r.output) {
      logger.write(r.output.endsWith('\n') ? r.output : `${r.output}\n`)
    }
  }

  let skipTreeMutationCheck = false
  if (isFix) {
    await runFixerStepsSerially([...steps, ...exclusiveSteps], emit)
  } else {
    // Read-only checks run CONCURRENTLY (the read-only-tree guard proves they
    // don't write, so there's no race). NO fail-fast — every step runs, so one
    // pass surfaces EVERY failure instead of one-per-rerun. Each check's block
    // is captured + written atomically on completion, progress, never interleaved.
    const summary = await runReadOnlySteps({
      steps,
      exclusiveSteps,
      tier,
      before,
      affectedOnly,
      initialSkippedReleaseChecks: skippedReleaseChecks,
      emit,
    })
    skipTreeMutationCheck = summary.allStepsFromCache
    reportReadOnlySummary(summary)
  }

  if (before !== undefined && !skipTreeMutationCheck) {
    reportTreeMutation(before)
  }
}

const SCRIPT_META: ScriptMeta = {
  describe:
    'runs the unified vowen correctness and integrity checks; lint and formatting are advisory',
  help: `Usage: pnpm run check [--all | --staged | --changed | --modified] [--fix] [--quiet] [--release]

  --all | --staged | --changed | --modified  advisory lint scope for local release-tier runs
  --category=coverage|deps|hooks|quality|types  run one check category
  --fix      run the mutating fixer steps serially instead of the read-only pool
  --quiet    quiet check output
  --release  include the release/CI-only checks (CI sets this implicitly)

  VOWEN_DEBUG=1 DEBUG=vowen:check enables per-check timing details.`,
  json: 'result',
}

/* c8 ignore start - entrypoint guard; exercised via subprocess */
if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
/* c8 ignore stop */
