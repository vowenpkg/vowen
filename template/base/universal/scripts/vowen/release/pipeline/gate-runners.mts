/**
 * @file Readiness-gate stage runners (pre-bump): preflight, the optional coverage +
 *   badge-refresh gate, exports gate, files gate, and the commit-fixes + CI
 *   gate. Each defers to its owning keel script — the pipeline orchestrates,
 *   it never re-implements a step a script owns. Spawns go through the
 *   injectable dependencies in deps.mts.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import {
  coverageScriptName,
  readmeBadgeForm,
} from '../../lib/coverage-badge.mts'
import { resolveDeps } from './deps.mts'
import {
  classifyReleaseCiJobs,
  requiredReleaseCiJobs,
  selectReleaseCiRun,
} from './ci-binding.mts'
import type { ReleaseCiJob, ReleaseCiRun } from './ci-binding.mts'

import type { ResolvedDeps, RunnerDeps, StageOutcome } from './deps.mts'

// ── stage 1: preflight ─────────────────────────────────────────────────────

/**
 * The preflight step list. Preparation updates dependencies and generated
 * artifacts before the full-tree check verifies the bytes that can ship.
 *
 * The reason is not taste. `pnpm run fix` runs `lint --fix`, `zizmor --fix`,
 * `agentshield --fix`, `doctor --fix`, and an AI-assisted pass that edits
 * source through a headless model — non-deterministic writes, on the agent's
 * behalf, to the exact bytes the gates above just inspected. A tree that is
 * mutated after it is gated has not been gated. When `check` finds something,
 * the honest outcome is a failed preflight a human resolves, not a silent
 * rewrite that lands inside the release.
 *
 * Pure — exported for tests.
 */
export function preflightSteps(): ReadonlyArray<
  readonly [string, readonly string[]]
> {
  return [
    ['pnpm', ['run', 'update']],
    ['pnpm', ['install']],
    // AFTER install, BEFORE check. `pnpm install` runs prepare, which re-places
    // the keel payload and so rewrites `keel-pack.snapshot.generated.cjs`. The snapshot
    // blob and the launcher are keyed to that file's CONTENT, and nothing in
    // the placement path rebuilds them - the fetcher is dep-0 and cannot run a
    // bundler. So `check` then read artifacts pinned to the pre-install
    // snapshot and dispatch-artifacts-are-rebuilt failed every run, while
    // passing when run by hand afterwards. A member could not reach a green
    // preflight at all.
    ['node', ['scripts/vowen/build/hook-bundle.mts']],
    ['node', ['scripts/vowen/build/hook-snapshot.mts']],
    ['node', ['scripts/vowen/build/snapshot-launcher.mts']],
    ['pnpm', ['run', 'check', '--all']],
    // LAST, and before the bump: the staged publish path is the one leg no
    // other gate exercises, and a break in it during a real release is a burn
    // rather than a report. Dry-run previews the release and validates the tree as it stands
    // — a dry run must never derive a version, and this runs before the
    // version + CHANGELOG commit exists.
    ['node', ['scripts/vowen/npm/publish/run-cli.mts', '--dry-run']],
  ]
}

/**
 * Index of the one preflight step that mutates nothing - the only one a dry run
 * executes.
 *
 * DERIVED, not a literal. It was a hard-coded 3, and inserting the dispatch
 * rebuild ahead of `check` silently pointed it at a step that writes.
 */
export function preflightCheckStep(
  steps: ReadonlyArray<readonly [string, readonly string[]]>,
): number {
  return steps.findIndex(([, args]) => args.includes('check'))
}

/**
 * `pnpm run update` → `pnpm i` → dispatch rebuild → `check --all`, fail-loud
 * with the exact failing step. Dry runs execute only the non-mutating check.
 */
export async function runPreflight(config: {
  cwd: string
  dryRun: boolean
  deps?: RunnerDeps | undefined
}): Promise<StageOutcome> {
  const cfg = { __proto__: null, ...config } as typeof config
  const deps = resolveDeps(cfg.deps)
  const steps = preflightSteps()
  const checkStep = preflightCheckStep(steps)
  for (let i = 0; i < steps.length; i += 1) {
    if (cfg.dryRun && i !== checkStep) {
      continue
    }
    const { 0: cmd, 1: args } = steps[i]!
    const code = await deps.runInherit(cmd, [...args], cfg.cwd)
    if (code !== 0) {
      return {
        detail:
          `preflight failed at \`${cmd} ${args.join(' ')}\` (exit ${code}).\n` +
          `  Where: step ${i + 1}/${steps.length} in ${cfg.cwd}\n` +
          `  Fix: run that command directly, resolve its findings, re-run the pipeline (it resumes here).`,
        status: 'failed',
      }
    }
  }
  return {
    detail: cfg.dryRun
      ? 'check --all green (dry-run skipped update/install because they mutate)'
      : 'update, install, and check --all green',
    status: 'passed',
  }
}

// ── stage 2: coverage + badge refresh ──────────────────────────────────────

/**
 * Cover gate: run the repo's coverage script (`pnpm run cover` — or whichever
 * of cover/coverage/test:cover the repo declares), then ACTIVELY regenerate
 * the coverage badge via gen/coverage-badge.mts. `check --all` (preflight)
 * only runs coverage-badge-is-current — a CHECK, not an UPDATE — so this stage
 * is where the badge actually refreshes; the refreshed
 * assets/coverage.svg is a modified tracked file the ci stage
 * commits surgically, so it rides ahead of the bump commit and ships with the
 * release. Skips (passes) when the repo declares no coverage script or its
 * README carries no coverage badge (the same opt-outs
 * coverage-badge-is-current fails open on). Dry runs skip both steps — the
 * coverage run and the badge write mutate.
 */
export async function runCoverGate(config: {
  cwd: string
  dryRun: boolean
  deps?: RunnerDeps | undefined
}): Promise<StageOutcome> {
  const cfg = { __proto__: null, ...config } as typeof config
  const deps = resolveDeps(cfg.deps)
  const script = coverageScriptName(cfg.cwd)
  if (script === undefined) {
    return {
      detail:
        'no coverage script (cover/coverage/test:cover) declared — coverage + badge refresh skipped',
      status: 'passed',
    }
  }
  if (cfg.dryRun) {
    return {
      detail: `[dry-run] skipped \`pnpm run ${script}\` + badge refresh (both mutate — coverage cache + badge asset)`,
      status: 'passed',
    }
  }
  const cover = await deps.runInherit('pnpm', ['run', script], cfg.cwd)
  if (cover !== 0) {
    return {
      detail:
        `\`pnpm run ${script}\` exited ${cover}.\n` +
        `  Fix: get the coverage run green (failing tests? thresholds?), then re-run the pipeline (it resumes here).`,
      status: 'failed',
    }
  }
  // Rebuild PLAIN before anything else can exit the stage. The coverage run
  // rebuilds dist with COVERAGE=true, and those instrumented bytes are what a
  // later local pack ships to the pre-approve verify — which then reports
  // divergence from the CI-staged tarball. That false mismatch fired three
  // times (keel-lib, keel-sdk-js twice) with the same manual fix each
  // time: `pnpm run build`, re-run verify. The stage now leaves the tree the
  // way every later pack expects it, on every passed path.
  if (hasBuildScript(cfg.cwd)) {
    const rebuild = await deps.runInherit('pnpm', ['run', 'build'], cfg.cwd)
    if (rebuild !== 0) {
      return {
        detail:
          `plain rebuild after coverage exited ${rebuild}.\n` +
          `  Why: the coverage run leaves instrumented dist bytes; a later pack of them fails the pre-approve verify.\n` +
          `  Fix: get \`pnpm run build\` green, then re-run the pipeline (it resumes here).`,
        status: 'failed',
      }
    }
  }
  const readmePath = path.join(cfg.cwd, 'README.md')
  const badgeForm = existsSync(readmePath)
    ? readmeBadgeForm(readFileSync(readmePath, 'utf8'))
    : undefined
  if (badgeForm === undefined) {
    return {
      detail: `\`pnpm run ${script}\` green; README carries no coverage badge — badge refresh skipped`,
      status: 'passed',
    }
  }
  const badge = await deps.runInherit(
    'node',
    ['scripts/vowen/gen/coverage-badge.mts'],
    cfg.cwd,
  )
  if (badge !== 0) {
    return {
      detail:
        `gen/coverage-badge.mts exited ${badge}.\n` +
        `  Fix: run \`node scripts/vowen/gen/coverage-badge.mts\` directly and resolve its error, then re-run.`,
      status: 'failed',
    }
  }
  return {
    detail: `\`pnpm run ${script}\` green + coverage badge refreshed (assets/coverage.svg; the ci stage commits any change before bump) + dist rebuilt plain (coverage taint cleared)`,
    status: 'passed',
  }
}

/**
 * Whether the repo declares a `build` script — the opt-in for the cover
 * gate's plain rebuild. Repos without one have no dist to de-taint.
 */
function hasBuildScript(repoRoot: string): boolean {
  const pkgPath = path.join(repoRoot, 'package.json')
  if (!existsSync(pkgPath)) {
    return false
  }
  try {
    const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
      scripts?: Record<string, unknown> | undefined
    }
    return typeof parsed.scripts?.['build'] === 'string'
  } catch {
    return false
  }
}

// ── stage 3: exports gate ──────────────────────────────────────────────────

/**
 * Exports gate: regenerate the exports map when the repo opts in
 * (gen/package-exports.mts, write skipped under --dry-run), then run the
 * canonical map ↔ files check (public-files-are-exported).
 */
export async function runExportsGate(config: {
  cwd: string
  dryRun: boolean
  deps?: RunnerDeps | undefined
}): Promise<StageOutcome> {
  const cfg = { __proto__: null, ...config } as typeof config
  const deps = resolveDeps(cfg.deps)
  const optedIn = existsSync(
    path.join(cfg.cwd, 'scripts/repo/package-exports.config.mts'),
  )
  let generated = false
  if (optedIn && !cfg.dryRun) {
    const gen = await deps.runInherit(
      'node',
      ['scripts/vowen/gen/package-exports.mts'],
      cfg.cwd,
    )
    if (gen !== 0) {
      return {
        detail:
          `gen/package-exports.mts exited ${gen}.\n` +
          `  Fix: run \`node scripts/vowen/gen/package-exports.mts\` directly and resolve its error.`,
        status: 'failed',
      }
    }
    generated = true
  }
  const check = await deps.runInherit(
    'node',
    ['scripts/vowen/check/public-files-are-exported.mts', '--quiet'],
    cfg.cwd,
  )
  if (check !== 0) {
    return {
      detail:
        `public-files-are-exported check failed (exit ${check}).\n` +
        `  Fix: export the orphaned files (or mark them private), then re-run.`,
      status: 'failed',
    }
  }
  return {
    detail: generated
      ? 'exports regenerated + map ↔ public files agree'
      : 'exports map ↔ public files agree',
    status: 'passed',
  }
}

// ── stage 4: files gate ────────────────────────────────────────────────────

/**
 * Files gate: pack the real tarball and inspect its entry list via the
 * owning check (pack-contents-are-clean). Non-mutating (packs to a temp
 * dir), so it runs under --dry-run too.
 */
export async function runFilesGate(config: {
  cwd: string
  dryRun: boolean
  deps?: RunnerDeps | undefined
}): Promise<StageOutcome> {
  const cfg = { __proto__: null, ...config } as typeof config
  const deps = resolveDeps(cfg.deps)
  const code = await deps.runInherit(
    'node',
    ['scripts/vowen/check/pack-contents-are-clean.mts'],
    cfg.cwd,
  )
  if (code !== 0) {
    return {
      detail:
        `pack-contents-are-clean failed (exit ${code}).\n` +
        `  Fix: tighten package.json \`files\` per the check output, then re-run.`,
      status: 'failed',
    }
  }
  return {
    detail: 'pnpm pack tarball inspected — entries clean',
    status: 'passed',
  }
}

// ── stage 5: commit fixes + CI ─────────────────────────────────────────────

export interface DirtyFiles {
  modified: string[]
  unmerged: string[]
}

/**
 * Parse `git status --porcelain` into modified-tracked vs unmerged paths.
 * Untracked (`??`) and ignored (`!!`) files are left alone — never swept into
 * a release commit. Unmerged = X or Y is `U`, or the `AA`/`DD` conflict
 * pairs. Pure — exported for tests.
 */
export function parsePorcelainStatus(stdout: string): DirtyFiles {
  const modified: string[] = []
  const unmerged: string[] = []
  const lines = stdout.split(/\r?\n/)
  for (let i = 0, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    if (line.length < 4) {
      continue
    }
    const xy = line.slice(0, 2)
    const rest = line.slice(3)
    // Rename lines are `R  old -> new`; the working-tree path is `new`.
    const filePath = rest.includes(' -> ') ? rest.split(' -> ')[1]! : rest
    if (xy === '!!' || xy === '??') {
      continue
    }
    if (xy.includes('U') || xy === 'AA' || xy === 'DD') {
      unmerged.push(filePath)
      continue
    }
    modified.push(filePath)
  }
  return { modified, unmerged }
}

/**
 * Stage 4: surgically commit any staged fixes the earlier gates produced
 * (modified TRACKED files only; untracked files stay put; unmerged paths
 * fail loud), then require green CI on the current head — but ONLY when the
 * head is already pushed. An unpushed head blocks because no remote CI result
 * can verify that revision. The pipeline never pushes.
 */
export async function runCiGate(config: {
  ciTimeoutMs: number
  cwd: string
  dryRun: boolean
  deps?: RunnerDeps | undefined
}): Promise<StageOutcome> {
  const cfg = { __proto__: null, ...config } as typeof config
  const deps = resolveDeps(cfg.deps)
  const status = await deps.runCapture(
    'git',
    ['status', '--porcelain'],
    cfg.cwd,
  )
  if (status.code !== 0) {
    return { detail: `git status exited ${status.code}`, status: 'failed' }
  }
  const { modified, unmerged } = parsePorcelainStatus(status.stdout)
  if (unmerged.length) {
    return {
      detail:
        `unmerged paths present (${unmerged.join(', ')}).\n` +
        `  Fix: finish the merge/rebase, then re-run the pipeline.`,
      status: 'failed',
    }
  }
  let committed = ''
  if (modified.length) {
    if (cfg.dryRun) {
      committed = `[dry-run] would commit ${modified.length} fixed file(s): ${modified.join(', ')}; `
    } else {
      await deps.runCapture('git', ['add', '--', ...modified], cfg.cwd)
      const commit = await deps.runCapture(
        'git',
        [
          'commit',
          '-o',
          ...modified,
          '-m',
          'chore: apply release readiness fixes',
        ],
        cfg.cwd,
      )
      if (commit.code !== 0) {
        return {
          detail:
            `surgical commit of release fixes failed (exit ${commit.code}).\n` +
            `  Saw: ${commit.stdout.trim()}\n` +
            `  Fix: resolve the pre-commit failure, commit the files, re-run.`,
          status: 'failed',
        }
      }
      committed = `committed ${modified.length} fixed file(s); `
    }
  }
  const head = await deps.runCapture('git', ['rev-parse', 'HEAD'], cfg.cwd)
  const sha = head.stdout.trim()
  const onOrigin = await headIsOnOrigin(sha, cfg.cwd, deps)
  if (!onOrigin) {
    return {
      detail:
        `${committed}HEAD ${sha.slice(0, 12)} is not on the origin default branch.\n` +
        '  Saw: no remote revision that CI can verify.\n' +
        '  Fix: push this commit, then re-run the pipeline.',
      status: 'blocked',
    }
  }
  return await pollCi(sha, cfg, deps, committed)
}

/**
 * True when `sha` is an ancestor of the origin default branch. Exported for
 * the stage-publish runner: a workflow dispatch stages from the ORIGIN default
 * branch, so an unpushed bump commit would stage the wrong version.
 */
export async function headIsOnOrigin(
  sha: string,
  cwd: string,
  deps: ResolvedDeps,
): Promise<boolean> {
  // Never hard-code main: resolve origin/HEAD, fall back main → master.
  const symref = await deps.runCapture(
    'git',
    ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'],
    cwd,
  )
  const candidates =
    symref.code === 0 && symref.stdout.trim()
      ? [symref.stdout.trim().replace('refs/remotes/', '')]
      : ['origin/main', 'origin/master']
  for (const ref of candidates) {
    // eslint-disable-next-line no-await-in-loop
    const check = await deps.runCapture(
      'git',
      ['merge-base', '--is-ancestor', sha, ref],
      cwd,
    )
    if (check.code === 0) {
      return true
    }
  }
  return false
}

const CI_POLL_INTERVAL_MS = 15_000

async function pollCi(
  sha: string,
  config: { ciTimeoutMs: number; cwd: string; dryRun: boolean },
  deps: ResolvedDeps,
  prefix: string,
): Promise<StageOutcome> {
  const cfg = { __proto__: null, ...config } as typeof config
  const deadline = Date.now() + cfg.ciTimeoutMs
  const source = await deps.runCapture(
    'git',
    ['show', `${sha}:.github/workflows/ci-gates.yml`],
    cfg.cwd,
  )
  let requiredNames: string[]
  try {
    if (source.code !== 0) {
      throw new Error('Cannot read trusted workflow')
    }
    requiredNames = requiredReleaseCiJobs(source.stdout)
  } catch {
    return {
      detail:
        'CI workflow correctness job mapping is unavailable. Fix: restore the canonical ci-gates.yml workflow.',
      status: 'failed',
    }
  }
  for (;;) {
    // Recurring gh loop: re-stamp the token-freshness heartbeat each tick.
    // eslint-disable-next-line no-await-in-loop
    await deps.runCapture(
      'node',
      ['scripts/vowen/gh-heartbeat.mts', '--quiet'],
      cfg.cwd,
    )
    // eslint-disable-next-line no-await-in-loop
    const list = await deps.runCapture(
      'gh',
      [
        'run',
        'list',
        '--commit',
        sha,
        '--event',
        'push',
        '--workflow',
        'ci-gates.yml',
        '--json',
        'status,workflowName,event,headSha,databaseId,attempt',
        '--limit',
        '50',
      ],
      cfg.cwd,
    )
    if (list.code !== 0) {
      return {
        detail:
          `gh run list exited ${list.code} while polling CI for ${sha.slice(0, 12)}.\n` +
          `  Fix: check \`gh auth status\`, then re-run (the pipeline resumes here).`,
        status: 'failed',
      }
    }
    let runs: ReleaseCiRun[] = []
    try {
      runs = JSON.parse(list.stdout || '[]') as ReleaseCiRun[]
    } catch {
      runs = []
    }
    const selected = selectReleaseCiRun(runs, sha)
    if (selected && selected.status === 'completed') {
      const evidence = await deps.runCapture(
        'gh',
        [
          'run',
          'view',
          String(selected.databaseId),
          '--attempt',
          String(selected.attempt),
          '--json',
          'jobs',
        ],
        cfg.cwd,
      )
      let verdict: 'green' | 'pending' | 'red'
      try {
        if (
          evidence.code !== 0 ||
          !Number.isSafeInteger(selected.attempt) ||
          selected.attempt < 1
        ) {
          throw new Error('Invalid run evidence')
        }
        const result = JSON.parse(evidence.stdout) as { jobs: ReleaseCiJob[] }
        verdict = classifyReleaseCiJobs(result.jobs, requiredNames)
      } catch {
        return {
          detail:
            'Required CI job evidence could not be read. Fix: check GitHub authorization and retry.',
          status: 'failed',
        }
      }
      if (verdict === 'green') {
        return {
          detail: `${prefix}CI green on ${sha.slice(0, 12)} (${runs.length} run(s))`,
          headSha: sha,
          status: 'passed',
        }
      }
      if (verdict === 'red') {
        return {
          detail:
            `CI red on ${sha.slice(0, 12)} — ci: gates: required correctness jobs failed.\n` +
            `  Fix: get CI green on this head, then re-run the pipeline.`,
          status: 'failed',
        }
      }
    }
    if (Date.now() >= deadline) {
      return {
        detail:
          `${prefix}CI still ${runs.length ? 'pending' : 'absent'} for ${sha.slice(0, 12)} after ${Math.round(cfg.ciTimeoutMs / 1000)}s.\n` +
          '  Fix: wait for CI to finish, then re-run `pnpm run release`.',
        status: 'failed',
      }
    }
    // eslint-disable-next-line no-await-in-loop
    await deps.sleep(CI_POLL_INTERVAL_MS)
  }
}
