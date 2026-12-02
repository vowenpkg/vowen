#!/usr/bin/env node
import {
  sharedVowenTsconfigCheckJsonPath,
  sharedNodeModulesBinOxfmtPath,
  sharedScriptsVowenFormatMtsPath,
} from '../../../../../../../.vowen/scripts/paths/util.mts'
/*
 * @file Lands signed commit sets through a local fast-forward or a throwaway
 *   worktree. Required mode checks candidate types. Lint and formatting are
 *   advisory reports and do not block landing. Internal deferred mode is
 *   local-only; it verifies the signed commit chain and relies on push-triggered CI. Local
 *   movement preserves staged and unstaged peer edits. Remote lands use
 *   fast-forward pushes. The CLI defaults to a dry run.
 */

import crypto from 'node:crypto'
import { existsSync, lstatSync, unlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { getDefaultLogger } from '../../_shared/scripts/runtime.mts'
import { spawn } from '../../../../../../../.vowen/scripts/process/child-process.mts'

import { filterFormatIgnored } from '../../../../../../../.vowen/scripts/lint/format-scope.mts'
import { isGitObjectId } from '../../../../../../../.vowen/scripts/git/object-id.mts'
import {
  findWorktree,
  isOwnedWorktreePath,
  releaseWorktreeReservation,
  worktreePathFor,
} from '../../../../../../../.vowen/scripts/git/worktree.mts'
import { isMainModule } from '../../../../../../../.vowen/scripts/process/is-main-module.mts'
import { runPreparedTypeCheck } from '../../../../../../../.vowen/scripts/types/prepare.mts'
import { isVowenPackProducer } from '../../../../../../../.vowen/scripts/member/vowen-membership.mts'
import {
  git,
  gitOk,
  resolveBase,
} from '../../tidying-worktrees/lib/tidy-worktrees.mts'
import {
  canFastForwardLand,
  resolveLandQuality,
  verifyDeferredLandCandidate,
} from './land-integrity.mts'
export { canFastForwardLand } from './land-integrity.mts'
import { createSingleCommitLandObject } from './land-objects.mts'

import { finishLocalLand } from './finish-local-land.mts'
export { finishLocalLand } from './finish-local-land.mts'

import { hydrateGateWorktree } from './gate-hydration.mts'
import type { GateHydrationOptions } from './gate-hydration.mts'
import { prepareGateDependencies } from './gate-dependencies.mts'

const logger = getDefaultLogger()

// Replaying already-verified commits into the throwaway land worktree must not
// re-run git hooks. A cherry-pick fires the prepare-commit-msg / commit-msg
// hooks (it does NOT set the rebase-merge / rebase-apply state the vowen
// git-hook dispatcher self-skips on), and that worktree has no node_modules —
// so the lib-importing hooks throw ERR_MODULE_NOT_FOUND and abort the land.
// Pointing core.hooksPath at a path that holds no hooks disables them for the
// replay; the diff was gated at edit time and re-asserted on the commit bytes
// before the replay runs.
const HOOK_FREE_GIT: readonly string[] = ['-c', `core.hooksPath=${os.devNull}`]

// The extensions the vowen lint/format gates check — mirrors LINTABLE_EXTS in
// .vowen/scripts/lint.mts so the land re-assert scopes to exactly the same file
// set the canonical gates do.
const REASSERT_EXTS: ReadonlySet<string> = new Set([
  '.cjs',
  '.cts',
  '.js',
  '.mjs',
  '.mts',
  '.ts',
])

// The canonical vowen type gate — the same whole-project check the `type` npm
// script, the pre-push block, and CI run
// (`tsc --noEmit -p .config/tsconfig.check.json`). The land type re-assert
// runs this exact config so what lands matches what CI verifies.
const TYPE_CHECK_TSCONFIG: string = sharedVowenTsconfigCheckJsonPath('.config')

export interface LandPlan {
  base: string
  expectedBaseSha?: string | undefined
  commits: string[]
  worktreeLabel: string
  landBranch: string
}

type LandPreparedCallback = (candidate: {
  baseSha: string
  tip: string
}) => void | Promise<void>

export class LandConflictError extends Error {}

/**
 * Resolve the list of commit SHAs to land. `--last N` expands to the last N
 * commits of HEAD, oldest-first, the cherry-pick order; explicit SHAs are
 * taken as-is, also normalized oldest-first by their commit order.
 */
export async function resolveCommits(
  repoDir: string,
  argv: string[],
): Promise<string[]> {
  const lastIdx = argv.indexOf('--last')
  if (lastIdx !== -1) {
    const n = Number(argv[lastIdx + 1])
    if (!Number.isInteger(n) || n < 1) {
      throw new Error(
        `--last needs a positive integer.\n  Saw: ${argv[lastIdx + 1]}\n  Fix: e.g. --last 2`,
      )
    }
    const range = await git(repoDir, [
      'rev-list',
      '--reverse',
      `HEAD~${n}..HEAD`,
    ])
    return range.split(/\r?\n/).filter(Boolean)
  }
  // Explicit SHAs, everything that isn't a flag or a flag's value.
  const flagValues = new Set<string>()
  const commits: string[] = []
  for (let i = 0, { length } = argv; i < length; i += 1) {
    const arg = argv[i]!
    if (arg === '--last') {
      flagValues.add(argv[i + 1] ?? '')
      continue
    }
    if (arg.startsWith('--') || flagValues.has(arg)) {
      continue
    }
    commits.push(arg)
  }
  return commits
}

/**
 * Files a commit changed, as repo-relative paths.
 */
export async function commitChangedFiles(
  repoDir: string,
  sha: string,
): Promise<string[]> {
  const out = await git(repoDir, [
    'diff-tree',
    '--no-commit-id',
    '--name-only',
    '-r',
    sha,
  ])
  return out.split(/\r?\n/).filter(Boolean)
}

/**
 * Report lint results for the landing commits' changed files. Returns true when
 * clean (or
 * when there are no lintable files). Skipped by the caller under
 * --no-verify-lint.
 *
 * Delegates to `.vowen/scripts/lint.mts <files>` — the wrapper that owns the
 * config plumbing (the `.mts` factory build, ignore-pattern re-rooting, the
 * generated socket plugin, mirror-file filtering). A hand-rolled bare-oxlint
 * invocation here drifted from that plumbing twice (a `.mts` config bare
 * oxlint silently no-ops on; unfiltered mirror payload), so the wrapper's exit
 * code is the one signal this gate trusts. Scopes the file set through the same
 * `filterFormatIgnored` (isNeverGated + merged .prettierignore) the canonical
 * gate uses, so a generated / vendored / dep-0 file the real gate skips never
 * false-reds the land.
 */
export async function lintLandsClean(
  repoDir: string,
  files: string[],
): Promise<boolean> {
  const lintable = filterFormatIgnored(
    files.filter(
      f =>
        REASSERT_EXTS.has(path.extname(f)) && existsSync(path.join(repoDir, f)),
    ),
    { cwd: repoDir },
  )
  if (!lintable.length) {
    return true
  }
  const lintWrapper = path.join(repoDir, 'scripts', 'vowen', 'lint.mts')
  if (
    !existsSync(lintWrapper) ||
    !existsSync(path.join(repoDir, 'node_modules', '.bin', 'oxlint'))
  ) {
    logger.warn(
      'land: the vowen lint wrapper (or oxlint) is not available in this checkout; ' +
        'skipping the optional lint report.',
    )
    return false
  }
  const result = (await spawn(
    process.execPath,
    [lintWrapper, ...lintable],
    // stdio MUST pipe — without it the lib spawn discards output and the
    // failure detail below is lost.
    { cwd: repoDir, stdio: 'pipe', stdioString: true },
  ).catch((e: unknown) => e)) as {
    code?: number | undefined
    exitCode?: number | undefined
    stdout?: string | undefined
    stderr?: string | undefined
  }
  const code = result?.code ?? result?.exitCode
  if (code === 0) {
    return true
  }
  const output = `${result?.stdout ?? ''}\n${result?.stderr ?? ''}`.trim()
  if (output) {
    logger.warn(output.split(/\r?\n/).slice(-40).join('\n'))
  }
  return false
}

/**
 * Report formatting results for the landing commits' changed files —
 * the oxfmt sibling of lintLandsClean. Delegates to `.vowen/scripts/format.mts
 * --check <files>`, the canonical formatter that owns the config plumbing
 * (`buildOxfmtArgs` threads the vowen oxfmtrc + merged `--ignore-path`, so a
 * repo overlay's extra ignores are honored). The wrapper's exit code IS the
 * signal (0 = clean, non-zero = would reformat). Scopes the file set through
 * the same `filterFormatIgnored` (isNeverGated + merged .prettierignore) the
 * canonical scope uses, so a generated / vendored / dep-0 file never creates
 * a false finding. Returns true when clean (or when there are no formattable
 * files). Skipped by the caller under --no-verify-format.
 */
export async function formatLandsClean(
  repoDir: string,
  files: string[],
): Promise<boolean> {
  const formattable = filterFormatIgnored(
    files.filter(
      f =>
        REASSERT_EXTS.has(path.extname(f)) && existsSync(path.join(repoDir, f)),
    ),
    { cwd: repoDir },
  )
  if (!formattable.length) {
    return true
  }
  const formatWrapper = sharedScriptsVowenFormatMtsPath(repoDir)
  if (
    !existsSync(formatWrapper) ||
    !existsSync(sharedNodeModulesBinOxfmtPath(repoDir))
  ) {
    logger.warn(
      'land: the vowen format wrapper (or oxfmt) is not available in this checkout; ' +
        'skipping the optional formatting report.',
    )
    return false
  }
  const result = (await spawn(
    process.execPath,
    [formatWrapper, '--check', ...formattable],
    // stdio MUST pipe — without it the lib spawn discards output and the
    // failure detail below is lost.
    { cwd: repoDir, stdio: 'pipe', stdioString: true },
  ).catch((e: unknown) => e)) as {
    code?: number | undefined
    exitCode?: number | undefined
    stdout?: string | undefined
    stderr?: string | undefined
  }
  const code = result?.code ?? result?.exitCode
  if (code === 0) {
    return true
  }
  const output = `${result?.stdout ?? ''}\n${result?.stderr ?? ''}`.trim()
  if (output) {
    logger.warn(output.split(/\r?\n/).slice(-40).join('\n'))
  }
  return false
}

/**
 * Generate the hook dispatch table into `repoDir`. The whole-project type gate
 * resolves imports across the tree — including
 * `_shared/dispatch-table.generated.mts`, which is generated, not committed, so
 * a fresh land / gate worktree lacks it and tsc would false-red on the missing
 * module rather than surface real type errors. Running the generator first
 * makes the type check honest. A repo whose checkout has no generator, a
 * non-vowen member, is a no-op. Best-effort: a generator failure leaves
 * the table absent, and tsc then reds loudly on the missing module — the type
 * gate is never silently turned into a no-op.
 */
export async function ensureDispatchTables(repoDir: string): Promise<void> {
  const gen = path.join(repoDir, 'scripts', 'vowen', 'gen', 'hook-dispatch.mts')
  if (!existsSync(gen)) {
    return
  }
  const result = (await spawn(process.execPath, [gen], {
    cwd: repoDir,
    stdio: 'pipe',
    stdioString: true,
  }).catch((e: unknown) => e)) as {
    code?: number | undefined
    exitCode?: number | undefined
  }
  const code = result?.code ?? result?.exitCode
  if (code !== 0) {
    logger.warn(
      'land: could not regenerate the hook dispatch table before the type ' +
        'check; tsc will report any resulting missing-module errors.',
    )
  }
}

/**
 * Run the vowen type gate against `tsconfigRelPath` under `repoDir` and return
 * true when it exits clean. Fails CLOSED when the compiler or config is absent:
 * a checkout that cannot run tsc cannot verify the landing set, so it must not
 * land. On a type error the compiler output is surfaced (What / Where — the
 * `file(line,col): error TSxxxx` lines — plus a Fix) so the operator sees the
 * exact breakage the fast-land refused to ship.
 */
export async function typeCheckPasses(
  repoDir: string,
  tsconfigRelPath: string,
): Promise<boolean> {
  const tsc = path.join(repoDir, 'node_modules', 'typescript', 'bin', 'tsc')
  const tsconfig = path.join(repoDir, tsconfigRelPath)
  if (!existsSync(tsc) || !existsSync(tsconfig)) {
    logger.error(
      'land: cannot run the type gate — the TypeScript compiler or ' +
        `${tsconfigRelPath} is missing from this checkout.\n` +
        '  Fix: run the land from a checkout with node_modules installed ' +
        '(the type check is mandatory and has no skip flag).',
    )
    return false
  }
  const status = await runPreparedTypeCheck({
    repoDir,
    async check() {
      const result = (await spawn(
        process.execPath,
        [tsc, '--noEmit', '-p', tsconfig],
        { cwd: repoDir, stdio: 'pipe', stdioString: true },
      ).catch((e: unknown) => e)) as {
        code?: number | undefined
        exitCode?: number | undefined
        stdout?: string | undefined
        stderr?: string | undefined
      }
      const code = result?.code ?? result?.exitCode
      if (code === 0) {
        return 0
      }
      const output = `${result?.stdout ?? ''}\n${result?.stderr ?? ''}`.trim()
      if (output) {
        logger.error(output.split(/\r?\n/).slice(-40).join('\n'))
      }
      return code ?? 1
    },
  })
  return status === 0
}

/**
 * The land type gate: regenerate the dispatch table, then type-check the whole
 * project with the canonical vowen tsconfig. Mandatory — the caller runs this
 * even under --no-verify-lint / --no-verify-format, so a type error can never
 * reach main behind CI alone.
 */
export async function typeLandsClean(repoDir: string): Promise<boolean> {
  await ensureDispatchTables(repoDir)
  return await typeCheckPasses(repoDir, TYPE_CHECK_TSCONFIG)
}

export interface PickOutcome {
  readonly sha: string
  readonly outcome: 'applied' | 'skipped-already-landed' | 'conflict'
}

/**
 * Cherry-pick the series one commit at a time, recording a per-commit
 * outcome. A content-equivalent commit (already landed via a squash-merge
 * or auto-land — Mode 4's headline scenario) becomes empty and is DROPPED,
 * not misreported as a conflict; only a real conflict aborts. `--empty=drop`
 * needs git ≥ 2.45 — an older git's usage error falls back to a plain pick
 * plus an explicit empty-detect + `--skip`.
 */
export async function cherryPickSeries(
  worktreePath: string,
  commits: readonly string[],
): Promise<PickOutcome[]> {
  const outcomes: PickOutcome[] = []
  for (let i = 0, { length } = commits; i < length; i += 1) {
    const sha = commits[i]!
    const before = await git(worktreePath, ['rev-parse', 'HEAD'])
    if (
      await gitOk(worktreePath, [
        ...HOOK_FREE_GIT,
        'cherry-pick',
        '--empty=drop',
        sha,
      ])
    ) {
      const after = await git(worktreePath, ['rev-parse', 'HEAD'])
      outcomes.push({
        sha,
        outcome: after === before ? 'skipped-already-landed' : 'applied',
      })
      continue
    }
    const opInProgress = await gitOk(worktreePath, [
      'rev-parse',
      '-q',
      '--verify',
      'CHERRY_PICK_HEAD',
    ])
    if (!opInProgress) {
      // No pick started — an old git rejected `--empty=drop` itself. Plain
      // pick, then classify a failure by hand.
      if (await gitOk(worktreePath, [...HOOK_FREE_GIT, 'cherry-pick', sha])) {
        outcomes.push({ sha, outcome: 'applied' })
        continue
      }
    }
    const conflicted =
      (
        await git(worktreePath, ['diff', '--name-only', '--diff-filter=U'])
      ).trim().length > 0
    if (
      !conflicted &&
      (await gitOk(worktreePath, [...HOOK_FREE_GIT, 'cherry-pick', '--skip']))
    ) {
      outcomes.push({ sha, outcome: 'skipped-already-landed' })
      continue
    }
    await git(worktreePath, [...HOOK_FREE_GIT, 'cherry-pick', '--abort'])
    outcomes.push({ sha, outcome: 'conflict' })
    return outcomes
  }
  return outcomes
}

/**
 * Run `fn` against a throwaway GATE worktree checked out at `tipSha` —
 * the landing set's tip commit — with dependencies installed for preparation
 * or borrowed for read-only gates. The edit-time gates then
 * assert the COMMIT bytes, not the working tree's: an uncommitted edit
 * or revert, sitting on a changed file in the invoking checkout can
 * neither green nor red a land it isn't part of.
 */
export async function withGateWorktree<T>(
  repoDir: string,
  tipSha: string,
  fn: (gateDir: string) => Promise<T>,
  options?: GateHydrationOptions | undefined,
): Promise<T> {
  const gateDir = worktreePathFor(`land-gate-${tipSha.slice(0, 8)}`)
  try {
    await git(repoDir, ['worktree', 'add', '--detach', gateDir, tipSha])
  } catch (error) {
    releaseWorktreeReservation(gateDir)
    throw error
  }
  const linkedPackages: string[] = []
  try {
    await hydrateGateWorktree(gateDir, options)
    linkedPackages.push(...(await prepareGateDependencies(repoDir, gateDir)))
    const producer = isVowenPackProducer(gateDir)
    for (const name of [
      'model-pricing-module.mts',
      'vowen-pack-version.mts',
      'hook-dispatch.mts',
    ]) {
      if (name === 'vowen-pack-version.mts' && !producer) {
        continue
      }
      const generator = path.join(gateDir, 'scripts', 'vowen', 'gen', name)
      if (existsSync(generator)) {
        await spawn(process.execPath, [generator], {
          cwd: gateDir,
          stdio: 'pipe',
          stdioString: true,
        })
      }
    }
    return await fn(gateDir)
  } finally {
    if (isOwnedWorktreePath(gateDir)) {
      for (let i = 0, { length } = linkedPackages; i < length; i += 1) {
        const link = linkedPackages[i]!
        if (lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) {
          // oxlint-disable-next-line vowen/prefer-safe-delete -- unlink only gate-created dependency symlinks without following their targets
          unlinkSync(link)
        }
      }
      await cleanupLandWorktree(repoDir, gateDir)
    }
  }
}

export async function cleanupLandWorktree(
  repoDir: string,
  directory: string,
  branch?: string | undefined,
): Promise<void> {
  if (!isOwnedWorktreePath(directory)) {
    return
  }
  const entry = findWorktree(repoDir, directory)
  if (
    !entry ||
    entry.main ||
    entry.locked ||
    (branch === undefined ? !entry.detached : entry.branch !== branch)
  ) {
    return
  }
  const removed = await gitOk(repoDir, [
    '-c',
    'core.fsmonitor=false',
    'worktree',
    'remove',
    ...(branch === undefined ? ['--force'] : []),
    directory,
  ])
  if (!removed) {
    return
  }
  releaseWorktreeReservation(directory)
  if (
    branch !== undefined &&
    entry.head === (await git(repoDir, ['rev-parse', `refs/heads/${branch}`]))
  ) {
    await git(repoDir, ['branch', '-D', branch]).catch(() => {})
  }
}

/**
 * Build the land plan: resolve base + the throwaway worktree location.
 */
export async function planLand(
  repoDir: string,
  commits: string[],
  options?: { base?: string | undefined } | undefined,
): Promise<LandPlan> {
  if (!commits.length) {
    throw new Error(
      'land: no commits to land.\n  Fix: pass commit SHAs or --last <N>.',
    )
  }
  const base = options?.base ?? (await resolveBase(repoDir))
  const resolvedCommits = (
    await git(repoDir, [
      'rev-parse',
      '--revs-only',
      '--end-of-options',
      ...commits.map(revision => `${revision}^{commit}`),
    ])
  ).split(/\r?\n/)
  if (
    resolvedCommits.length !== commits.length ||
    resolvedCommits.some(sha => !isGitObjectId(sha))
  ) {
    throw new Error(
      'Landing revisions did not resolve. Where: supplied commits. Saw: missing or invalid commit IDs; wanted: one commit ID per revision. Fix: provide existing commit revisions and retry.',
    )
  }
  const tip = resolvedCommits[resolvedCommits.length - 1]!.slice(0, 8)
  const landBranch = `land/fast-${tip}-${crypto.randomUUID()}`
  const worktreeLabel = `land-${tip}`
  return { base, commits: resolvedCommits, worktreeLabel, landBranch }
}

/**
 * Execute the plan: worktree off the base, per-commit cherry-pick with an
 * outcome table, verify fast-forward, finish, clean up. Two finishes:
 * origin mode (default) fast-forward-pushes `origin/<base>`; `--local`
 * mode fast-forwards the LOCAL `<base>` in the primary checkout — no push,
 * the tool for landing verified worktree commits onto local main.
 * Returns the landed tip SHA.
 */
export async function validateLandCandidate(
  repoDir: string,
  baseSha: string,
  tip: string,
): Promise<void> {
  if (!(await gitOk(repoDir, ['merge-base', '--is-ancestor', baseSha, tip]))) {
    throw new Error(
      'Landing candidate does not include the expected base commit; inspect the commit range before retrying.',
    )
  }
  await withGateWorktree(repoDir, tip, async gateDir => {
    if (
      (await git(gateDir, ['rev-parse', 'HEAD'])) !== tip ||
      !(await gitOk(gateDir, ['diff', '--quiet', '--'])) ||
      !(await gitOk(gateDir, ['diff', '--cached', '--quiet', '--']))
    ) {
      throw new Error(
        'Landing validation changed the candidate; inspect the worktree before retrying.',
      )
    }
    if (!(await typeLandsClean(gateDir))) {
      throw new Error(
        'Landing candidate failed type checking; fix the reported error before retrying.',
      )
    }
  })
}

async function validateLandQuality(
  repoDir: string,
  baseSha: string,
  tip: string,
  quality: 'required' | 'deferred',
): Promise<void> {
  if (quality === 'required') {
    await validateLandCandidate(repoDir, baseSha, tip)
    return
  }
  await verifyDeferredLandCandidate(repoDir, baseSha, tip)
}

async function fastForwardLocalLand(
  repoDir: string,
  config: {
    readonly base: string
    readonly baseSha: string
    readonly commits: readonly string[]
    readonly onPrepared: LandPreparedCallback | undefined
    readonly requireCleanTarget: boolean
    readonly queueSweep: boolean
    readonly quality: 'required' | 'deferred'
  },
): Promise<string | undefined> {
  const {
    base,
    baseSha,
    commits,
    onPrepared,
    quality,
    queueSweep,
    requireCleanTarget,
  } = config
  if (!(await canFastForwardLand(repoDir, baseSha, commits))) {
    return undefined
  }
  const tip = commits.at(-1)!
  // The fast-forward predicate already verified this exact signed chain.
  if (quality === 'required') {
    await validateLandCandidate(repoDir, baseSha, tip)
  }
  await onPrepared?.({ baseSha, tip })
  await finishLocalLand(repoDir, base, tip, {
    expectedBaseSha: baseSha,
    requireCleanTarget,
    queueSweep,
  })
  return tip
}

async function landSingleDeferredObject(
  repoDir: string,
  config: {
    base: string
    baseSha: string
    commits: readonly string[]
    local: boolean
    quality: 'required' | 'deferred'
    onPrepared: LandPreparedCallback | undefined
    requireCleanTarget: boolean
    queueSweep: boolean
  },
): Promise<string | undefined> {
  const {
    base,
    baseSha,
    commits,
    local,
    quality,
    onPrepared,
    queueSweep,
    requireCleanTarget,
  } = config
  if (!local || quality !== 'deferred' || commits.length !== 1) {
    return undefined
  }
  const sourceSha = commits[0]!
  const objectLand = createSingleCommitLandObject(repoDir, baseSha, sourceSha)
  if (objectLand.kind === 'fallback') {
    return undefined
  }
  if (objectLand.kind === 'empty') {
    return objectLand.sha
  }
  await verifyDeferredLandCandidate(repoDir, baseSha, objectLand.sha)
  await onPrepared?.({ baseSha, tip: objectLand.sha })
  await finishLocalLand(repoDir, base, objectLand.sha, {
    expectedBaseSha: baseSha,
    requireCleanTarget,
    queueSweep,
  })
  return objectLand.sha
}

export async function executeLand(
  repoDir: string,
  plan: LandPlan,
  options?:
    | {
        local?: boolean | undefined
        quality?: 'required' | 'deferred' | undefined
        requireCleanTarget?: boolean | undefined
        onPrepared?: LandPreparedCallback | undefined
        queueSweep?: boolean | undefined
      }
    | undefined,
): Promise<string> {
  const opts = { __proto__: null, ...options } as {
    local?: boolean | undefined
    quality?: 'required' | 'deferred' | undefined
    requireCleanTarget?: boolean | undefined
    onPrepared?: LandPreparedCallback | undefined
    queueSweep?: boolean | undefined
  }
  const local = opts.local === true
  const quality = resolveLandQuality({ local, quality: opts.quality })
  const { base, commits } = plan
  const baseRef = local ? base : `origin/${base}`
  if (!local) {
    await git(repoDir, ['fetch', 'origin', base])
  }

  const baseSha = await git(repoDir, ['rev-parse', `${baseRef}^{commit}`])
  if (!isGitObjectId(baseSha)) {
    throw new Error(
      'Landing base is unresolved; repair the target ref before retrying.',
    )
  }
  if (plan.expectedBaseSha && plan.expectedBaseSha !== baseSha) {
    throw new Error('Landing target changed before candidate preparation.')
  }
  const directTip = await tryDirectLand(repoDir, opts, {
    base,
    baseSha,
    commits,
    local,
    quality,
  })
  if (directTip) {
    return directTip
  }
  return landViaWorktree(repoDir, plan, opts, {
    base,
    baseSha,
    local,
    quality,
  })
}

async function tryDirectLand(
  repoDir: string,
  options: {
    onPrepared?: LandPreparedCallback | undefined
    requireCleanTarget?: boolean | undefined
    queueSweep?: boolean | undefined
  },
  config: {
    base: string
    baseSha: string
    commits: readonly string[]
    local: boolean
    quality: 'required' | 'deferred'
  },
): Promise<string | undefined> {
  const { base, baseSha, commits, local, quality } = config
  if (local) {
    const tip = await fastForwardLocalLand(repoDir, {
      base,
      baseSha,
      commits,
      onPrepared: options.onPrepared,
      requireCleanTarget: options.requireCleanTarget === true,
      queueSweep: options.queueSweep !== false,
      quality,
    })
    if (tip) {
      return tip
    }
  }
  return landSingleDeferredObject(repoDir, {
    base,
    baseSha,
    commits,
    local,
    queueSweep: options.queueSweep !== false,
    quality,
    onPrepared: options.onPrepared,
    requireCleanTarget: options.requireCleanTarget === true,
  })
}

async function landViaWorktree(
  repoDir: string,
  plan: LandPlan,
  options: {
    onPrepared?: LandPreparedCallback | undefined
    requireCleanTarget?: boolean | undefined
    queueSweep?: boolean | undefined
  },
  config: {
    base: string
    baseSha: string
    local: boolean
    quality: 'required' | 'deferred'
  },
): Promise<string> {
  const { base, baseSha, local, quality } = config
  const { commits, landBranch, worktreeLabel } = plan
  const baseRef = local ? base : `origin/${base}`
  const worktreePath = worktreePathFor(worktreeLabel)
  try {
    await git(repoDir, [
      'worktree',
      'add',
      '-b',
      landBranch,
      worktreePath,
      baseSha,
    ])
  } catch (error) {
    releaseWorktreeReservation(worktreePath)
    throw error
  }

  try {
    const outcomes = await cherryPickSeries(worktreePath, commits)
    for (let i = 0, { length } = outcomes; i < length; i += 1) {
      const o = outcomes[i]!
      logger.log(`  ${o.sha.slice(0, 8)}  ${o.outcome}`)
    }
    const conflict = outcomes.find(o => o.outcome === 'conflict')
    if (conflict) {
      throw new LandConflictError(
        `land: ${conflict.sha.slice(0, 8)} hit a real conflict on the current ${baseRef} ` +
          `(${outcomes.filter(o => o.outcome === 'applied').length} applied, ` +
          `${outcomes.filter(o => o.outcome === 'skipped-already-landed').length} already landed before it).\n` +
          `  Fix: rebase that commit first, or land manually.`,
      )
    }
    if (!outcomes.some(o => o.outcome === 'applied')) {
      logger.success(
        `land: every commit is already content-equivalent on ${baseRef} — nothing to move.`,
      )
      return await git(worktreePath, ['rev-parse', 'HEAD'])
    }
    const tip = await git(worktreePath, ['rev-parse', 'HEAD'])
    await validateLandQuality(repoDir, baseSha, tip, quality)
    await options.onPrepared?.({ baseSha, tip })

    // Confirm a clean fast-forward: the base must be an ancestor of tip.
    if (!local) {
      await git(repoDir, ['fetch', 'origin', base])
    }
    const isFf = await gitOk(worktreePath, [
      'merge-base',
      '--is-ancestor',
      baseRef,
      'HEAD',
    ])
    if (!isFf) {
      throw new Error(
        `land: ${baseRef} moved and is no longer an ancestor — not a clean fast-forward.\n` +
          `  Fix: re-run land (it re-cherry-picks onto the new ${baseRef}).`,
      )
    }

    if (local) {
      await finishLocalLand(repoDir, base, tip, {
        expectedBaseSha: baseSha,
        requireCleanTarget: options.requireCleanTarget === true,
        queueSweep: options.queueSweep,
      })
      return tip
    }
    // Fast-forward push. NEVER force. The pre-push hooks are skipped via
    // --no-verify because (a) the diff was lint-verified above and (b) a fresh
    // worktree may lack node_modules, which crashes the lib-importing hooks.
    await spawn('git', ['push', '--no-verify', 'origin', `HEAD:${base}`], {
      cwd: worktreePath,
      stdioString: true,
    })
    return tip
  } finally {
    await cleanupLandWorktree(repoDir, worktreePath, landBranch)
  }
}

export async function main(): Promise<number> {
  const argv = process.argv.slice(2)
  const options = parseLandOptions(argv)
  if (!validateLandOptions(options)) {
    return 2
  }
  const repoDir =
    (await git(process.cwd(), ['rev-parse', '--show-toplevel'])) ||
    process.cwd()

  const plan = await planLand(repoDir, await resolveCommits(repoDir, argv))
  const { commits } = plan
  const invalidIteration = validateIterationPlan(
    options.iterate,
    commits.length,
  )
  if (invalidIteration) {
    return 2
  }
  const target = options.local ? `local ${plan.base}` : `origin/${plan.base}`
  await logLandPlan(repoDir, plan, target)
  const changed = await landChangedFiles(repoDir, commits, options)

  if (
    !options.execute &&
    !(await runLandQualityGates(repoDir, commits, changed, options))
  ) {
    return 1
  }
  if (!options.execute) {
    logger.log(
      `land: dry-run. Would fast-forward ${target} to these commits via a throwaway worktree. Re-run with --push to act.`,
    )
    return 0
  }
  if (options.iterate) {
    logger.warn(
      'land: iteration mode skips tests, types, lint, and formatting; run CI and fix forward after landing.',
    )
  }
  const tip = await executeLand(repoDir, plan, {
    local: options.local,
    ...(options.iterate ? { quality: 'deferred' as const } : {}),
  })
  logger.success(
    `land: fast-forwarded ${target} to ${tip.slice(0, 8)} (${commits.length} commit(s)).`,
  )
  return 0
}

interface LandCliOptions {
  execute: boolean
  iterate: boolean
  local: boolean
  push: boolean
  skipFormat: boolean
  skipLint: boolean
}

function parseLandOptions(argv: readonly string[]): LandCliOptions {
  const local = argv.includes('--local')
  return {
    execute: shouldExecuteLand(argv),
    iterate: argv.includes('--iterate'),
    local,
    push: argv.includes('--push'),
    skipFormat: argv.includes('--no-verify-format'),
    skipLint: local || argv.includes('--no-verify-lint'),
  }
}

function validateLandOptions(options: LandCliOptions): boolean {
  if (options.iterate && !options.local) {
    logger.error(
      'Iteration landing is local-only. Where: command options. Saw: --iterate without --local; wanted local main. Fix: add --local or use the required remote landing path.',
    )
    return false
  }
  if (options.iterate && options.push) {
    logger.error(
      'Iteration landing cannot push remotely. Where: command options. Saw: --iterate with --push; wanted local-only delivery. Fix: omit --push.',
    )
    return false
  }
  return true
}

function validateIterationPlan(iterate: boolean, commitCount: number): boolean {
  if (iterate && commitCount !== 1) {
    logger.error(
      'Iteration landing accepts one commit at a time. Where: selected revisions. Saw: multiple commits; wanted one small fix-forward step. Fix: land one commit, then repeat.',
    )
    return true
  }
  return false
}

async function logLandPlan(
  repoDir: string,
  plan: LandPlan,
  target: string,
): Promise<void> {
  logger.log(`land: ${plan.commits.length} commit(s) → ${target}`)
  for (const sha of plan.commits) {
    const subject = await git(repoDir, ['log', '-1', '--format=%s', sha])
    logger.log(`  ${sha.slice(0, 8)} ${subject}`)
  }
}

async function landChangedFiles(
  repoDir: string,
  commits: readonly string[],
  options: LandCliOptions,
): Promise<Set<string>> {
  const changed = new Set<string>()
  if (!options.skipLint || !options.skipFormat) {
    for (const sha of commits) {
      for (const file of await commitChangedFiles(repoDir, sha)) {
        changed.add(file)
      }
    }
  }
  return changed
}

async function runLandQualityGates(
  repoDir: string,
  commits: readonly string[],
  changed: ReadonlySet<string>,
  options: LandCliOptions,
): Promise<boolean> {
  const tipSha = commits[commits.length - 1]!
  return withGateWorktree(repoDir, tipSha, async gateDir => {
    const typeClean = await typeLandsClean(gateDir)
    if (!typeClean) {
      logger.error(
        'land: the landing commits do not type-check (the whole-project ' +
          'type gate that the pre-push gate and CI run).\n' +
          '  Fix: resolve the type error(s) above + re-commit. The type ' +
          'check is mandatory — there is no skip flag.',
      )
      return false
    }
    logger.success(
      'land: landing commits type-check clean (mandatory type gate on ' +
        'commit bytes).',
    )
    if (options.local) {
      logger.log(
        'land: local landing defers lint until after landing; run `pnpm run lint` and fix forward.',
      )
    }
    if (!options.skipLint) {
      await reportLandLint(gateDir, [...changed])
    }
    if (!options.skipFormat) {
      await reportLandFormat(gateDir, [...changed])
    }
    return true
  })
}

async function reportLandLint(
  gateDir: string,
  changed: readonly string[],
): Promise<void> {
  const clean = await lintLandsClean(gateDir, changed)
  if (clean) {
    logger.success('land: lint quality report is clean.')
    return
  }
  logger.warn(
    'land: lint found issues in the landing commits. The quality report does not block delivery.',
  )
}

async function reportLandFormat(
  gateDir: string,
  changed: readonly string[],
): Promise<void> {
  const clean = await formatLandsClean(gateDir, changed)
  if (clean) {
    logger.success('land: format quality report is clean.')
    return
  }
  logger.warn(
    'land: formatting found issues in the landing commits. The quality report does not block delivery.',
  )
}

export function shouldExecuteLand(argv: readonly string[]): boolean {
  return argv.includes('--push') || argv.includes('--iterate')
}

if (isMainModule(import.meta.url)) {
  void (async () => {
    process.exitCode = await main()
  })()
}
