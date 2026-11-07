/**
 * @file One commit attempt is a transaction over the index: stage the named
 *   paths, commit them, and leave the index exactly as it was found. A commit
 *   that fails its gate must never strand its paths staged — that residue is
 *   what a peer session reads as "someone is mid-commit", and what the
 *   author's own next edit trips over once the ledger entry ages out.
 *   The retry loop is the deterministic executor for the lint case. A gate
 *   failure that a targeted `lint --fix` can clear is not a reason to hand the
 *   commit back to a human: unstage, fix ONLY the requested paths, restage the
 *   same set, and retry with the SAME cached message. The caller writes the
 *   message once.
 *   Multi-agent: the whole stage → commit → retry cycle runs under the repo's
 *   land mutex, so a peer never observes a half-staged index, and every git
 *   invocation names its paths explicitly. Nothing here can touch a path the
 *   caller did not ask for.
 *   Which step strands the path is worth knowing, because it is not the one it
 *   looks like: `git commit -o` builds a TEMPORARY index, so a rejected `-o`
 *   commit leaves the real index untouched. The `git add` before it is what
 *   survives the failure. The add is still required — `-o` cannot see an
 *   untracked path — so the cleanup pairs with the add, not with the commit.
 */

import process from 'node:process'
import { performance } from 'node:perf_hooks'

import { getDefaultLogger } from '@fleet/lib-stable/logger/default'
import { debugNs } from '@fleet/lib-stable/debug/output'
import { spawnSync } from '@fleet/lib-stable/process/spawn/child'

import { acquireGitMutex } from './mutex.mts'
import { isGitObjectId } from './object-id.mts'
import { commitFailureSummary } from './commit/failure.mts'
import { gitSync, stderrText } from './exec.mts'

export { commitFailureSummary } from './commit/failure.mts'

function commitFailureMetadata(committed: ReturnType<typeof gitSync>): string {
  const metadata = [
    committed.status === null ? 'Git commit timed out.' : '',
    committed.signal ? `signal: ${committed.signal}` : '',
    committed.error ? `spawn error: ${committed.error.message}` : '',
  ]
    .filter(Boolean)
    .join('\n')
  return metadata
}

const logger = getDefaultLogger()

/**
 * The debug scope for this module. Scoped so `DEBUG=keel:commit` follows one
 * commit cycle without the rest of the keel's output, and `DEBUG=keel:*`
 * still picks it up.
 */
const DEBUG_NS = 'keel:commit'

/**
 * How many commit attempts one request gets. The first attempt plus one retry
 * after a fix pass. A second retry has never been the difference: if a `--fix`
 * pass could clear the gate it clears it in one, and looping past that spends
 * a full gate run to re-learn the same verdict.
 */
export const MAX_COMMIT_ATTEMPTS = 2

/**
 * Failure shapes no lint fix can clear, so the fix pass is skipped and the
 * request fails on its first attempt. Each names a condition about the commit
 * ITSELF (signing config, an empty or dangerous index) rather than about the
 * content of a file, which is the line between "retry can help" and "cannot".
 */
const UNFIXABLE_FAILURE_RE =
  // - `gpgsign` / `signingkey`: signing config, fixed by `git config`.
  // - `staged index is empty`: nothing to commit; a fix pass cannot add.
  // - `mass deletion`: the refuse-to-commit tripwire, needs a human.
  // - `not a git repository`: wrong cwd entirely.
  /gpgsign|signingkey|staged index is empty|mass deletion|not a git repository/i

/**
 * True when `output` names a failure a targeted lint fix cannot clear.
 */
export function isUnfixableFailure(output: string): boolean {
  return UNFIXABLE_FAILURE_RE.test(output)
}

export interface StagedCommitRequest {
  /**
   * The exact paths to stage and commit, repo-relative. This set is
   * remembered across retries — a fix pass may rewrite these files, but it
   * never changes WHICH files the commit carries.
   */
  paths: readonly string[]
  /**
   * The commit subject. Cached, so a retry reuses it verbatim.
   */
  message: string
  /**
   * The commit body. Cached alongside the subject.
   */
  body?: string | undefined
  /**
   * Sign the commit. Default true — `main` requires signed commits.
   */
  sign?: boolean | undefined
  /**
   * Set when the CALLER already holds the repo's land mutex, so this request
   * must not take it again.
   *
   * The mutex is not reentrant: a second acquire from inside the holder waits
   * out its own lock for the full timeout, then reports the holder as a busy
   * peer. A caller landing several groups under one lock (`land-work`) sets
   * this; a caller making a single commit leaves it off and lets the
   * transaction serialize itself.
   */
  mutexHeldByCaller?: boolean | undefined
  verifyCandidate?: (() => void) | undefined
}

export interface StagedCommitResult {
  /**
   * How many commit attempts ran, 1 when the first one landed.
   */
  attempts: number
  committed: boolean
  committedSha?: string | undefined
  committedTree?: string | undefined
  durationMs: number
  timings: StagedCommitTimings
  verification: 'unknown'
  /**
   * The paths a retry's fix pass rewrote, empty when no fix ran.
   */
  fixedPaths: readonly string[]
  /**
   * Why the commit did not land. Absent on success.
   */
  reason?: string | undefined
}

export interface StagedCommitTimings {
  candidate: number
  cleanup: number
  commitCommand: number
  identity: number
  lockWait: number
  staging: number
}

/**
 * Build the `git commit` argv for a request. Pure, so the flag contract is
 * pinned by a spec rather than by reading a spawn call.
 *
 * `-o` (`--only`) commits exactly the named paths regardless of what else sits
 * in the index, which is what keeps a peer's staged path out of this commit.
 */
export function commitArgs(request: StagedCommitRequest): string[] {
  const args = ['commit']
  if (request.sign !== false) {
    args.push('-S')
  }
  args.push('-m', request.message)
  if (request.body) {
    args.push('-m', request.body)
  }
  args.push('-o', '--', ...request.paths)
  return args
}

/**
 * Read the blob hashes git currently records for `paths`. Used to detect
 * whether a fix pass actually changed anything, which is far cheaper than
 * re-running the linter to ask.
 *
 * `hash-object` reads the working tree, so this reflects the fix pass's
 * writes. A path the fix deleted (or that never existed) hashes to undefined
 * rather than throwing, so a vanished file reads as "changed".
 */
export function hashPaths(
  repoDir: string,
  paths: readonly string[],
): Map<string, string> {
  const hashes = new Map<string, string>()
  if (paths.length === 0) {
    return hashes
  }
  // One invocation for the whole set, not one per file. On a 100-path commit
  // that is the difference between one process spawn and a hundred.
  const result = gitSync(['hash-object', '--', ...paths], { cwd: repoDir })
  if (result.status !== 0) {
    return hashes
  }
  const lines = String(result.stdout).trim().split(/\r?\n/)
  for (let i = 0, { length } = paths; i < length; i += 1) {
    const line = lines[i]
    if (line) {
      hashes.set(paths[i]!, line)
    }
  }
  return hashes
}

/**
 * The paths whose content differs between two hash readings.
 */
export function changedPaths(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): string[] {
  const changed: string[] = []
  for (const [p, hash] of before) {
    if (after.get(p) !== hash) {
      changed.push(p)
    }
  }
  return changed
}

/**
 * Stage exactly `paths`.
 *
 * `-A` scoped to the pathspec, never a pathless `git add -A`: the pathspec is
 * what keeps a peer's edits out of this commit, while `-A` is what lets a
 * DELETED path stage as a deletion. A plain `git add -- <paths>` errors
 * "pathspec did not match" on a removed file (a cascade tombstone, a pruned
 * hook) and strands the whole group.
 *
 * The add's own exit code is advisory. When a path's deletion is ALREADY
 * staged, nothing on disk matches the pathspec and the add fails spuriously,
 * yet `git commit -o` still commits the named paths correctly. A real problem
 * surfaces as the commit failure, which is the verdict this module acts on.
 */
function stagePaths(repoDir: string, paths: readonly string[]): void {
  gitSync(['add', '-A', '--', ...paths], { cwd: repoDir })
}

/**
 * Unstage exactly `paths`, leaving their working-tree content alone.
 *
 * This is the half that was missing. `git restore --staged` reverts the INDEX
 * entry to HEAD and does not touch the file, so the edits survive for the fix
 * pass and for the retry. A `git reset` with no pathspec would clear a peer's
 * staged paths too.
 */
export function unstagePaths(repoDir: string, paths: readonly string[]): void {
  if (paths.length === 0) {
    return
  }
  gitSync(['restore', '--staged', '--', ...paths], { cwd: repoDir })
}

/**
 * Run the repo's lint fixer over ONLY `paths`.
 *
 * Targeted by construction: `lint.mts --fix <paths>` formats and lints exactly
 * the named files. A whole-tree `pnpm run fix` here would spend minutes and
 * rewrite files outside the commit, which in a shared checkout means rewriting
 * a peer's in-flight edits.
 */
function runTargetedFix(repoDir: string, paths: readonly string[]): boolean {
  const result = spawnSync(
    process.execPath,
    ['scripts/vowen/lint.mts', '--fix', ...paths],
    { cwd: repoDir, stdioString: true },
  )
  return result.status === 0
}

/**
 * Stage, commit, and on a fixable gate failure fix-and-retry — leaving the
 * index clean either way.
 *
 * The contract the caller can rely on: when this returns, none of `paths` is
 * staged unless the commit landed. There is no path through this function that
 * exits with the request's files sitting in the index.
 */
export async function commitPaths(
  repoDir: string,
  request: StagedCommitRequest,
): Promise<StagedCommitResult> {
  const started = performance.now()
  const timings: StagedCommitTimings = {
    candidate: 0,
    cleanup: 0,
    commitCommand: 0,
    identity: 0,
    lockWait: 0,
    staging: 0,
  }
  let outcome: StagedCommitResult | undefined
  function result(
    value: Omit<StagedCommitResult, 'durationMs' | 'timings' | 'verification'>,
  ): StagedCommitResult {
    outcome = {
      ...value,
      durationMs: performance.now() - started,
      timings: { ...timings },
      verification: 'unknown',
    }
    return outcome
  }
  const { paths } = request
  if (paths.length === 0) {
    return result({
      attempts: 0,
      committed: false,
      fixedPaths: [],
      reason: 'no paths',
    })
  }
  // Serialize against peer sessions for the whole cycle. A peer that lands
  // between our stage and our commit would otherwise move HEAD under us.
  const lockStarted = performance.now()
  const release = request.mutexHeldByCaller
    ? async () => {}
    : await acquireGitMutex(repoDir)
  timings.lockWait += performance.now() - lockStarted
  if (!release) {
    return result({
      attempts: 0,
      committed: false,
      fixedPaths: [],
      reason: 'git mutex busy - a peer is landing; retry',
    })
  }
  const fixedPaths: string[] = []
  let ownsIndexPaths = false
  let attempts = 0
  let reason = ''
  try {
    for (let attempt = 1; attempt <= MAX_COMMIT_ATTEMPTS; attempt += 1) {
      attempts = attempt
      let phaseStarted = performance.now()
      try {
        request.verifyCandidate?.()
      } finally {
        timings.candidate += performance.now() - phaseStarted
      }
      ownsIndexPaths = true
      phaseStarted = performance.now()
      try {
        stagePaths(repoDir, paths)
      } finally {
        timings.staging += performance.now() - phaseStarted
      }
      const parentResult = gitSync(['rev-parse', '--verify', 'HEAD'], {
        cwd: repoDir,
      })
      const parent =
        parentResult.status === 0 ? String(parentResult.stdout).trim() : ''
      phaseStarted = performance.now()
      let committed: ReturnType<typeof gitSync>
      try {
        committed = gitSync(commitArgs(request), { cwd: repoDir })
      } finally {
        timings.commitCommand += performance.now() - phaseStarted
      }
      if (committed.status === 0) {
        debugNs(
          DEBUG_NS,
          `landed ${paths.length} path(s) on attempt ${attempt}`,
        )
        phaseStarted = performance.now()
        let identity: ReturnType<typeof readStagedCommitIdentity>
        try {
          identity = safelyReadStagedCommitIdentity(repoDir, parent)
        } finally {
          timings.identity += performance.now() - phaseStarted
        }
        return result({
          attempts,
          committed: true,
          fixedPaths,
          ...identity,
          reason: identity
            ? undefined
            : 'Commit succeeded but identity is unresolved; inspect history before retrying.',
        })
      }
      const output = `${String(committed.stdout)}\n${stderrText(committed.stderr)}`
      reason = commitFailureSummary(output, {
        metadata: commitFailureMetadata(committed),
      })
      // The index must not carry the failed set into the fix pass, into a
      // peer's view of the repo, or into the caller's next turn.
      phaseStarted = performance.now()
      unstagePaths(repoDir, paths)
      timings.cleanup += performance.now() - phaseStarted
      if (request.verifyCandidate) {
        break
      }
      if (attempt === MAX_COMMIT_ATTEMPTS) {
        break
      }
      if (isUnfixableFailure(output)) {
        debugNs(DEBUG_NS, 'failure is not lint-fixable; not retrying')
        break
      }
      const before = hashPaths(repoDir, paths)
      runTargetedFix(repoDir, paths)
      const after = hashPaths(repoDir, paths)
      const changed = changedPaths(before, after)
      if (changed.length === 0) {
        // The fix pass is deterministic: it changed nothing now, so it will
        // change nothing next time. Retrying would re-run the whole gate to
        // learn the verdict already in hand.
        debugNs(DEBUG_NS, 'fix pass changed nothing; not retrying')
        break
      }
      fixedPaths.push(...changed)
      debugNs(DEBUG_NS, `fix pass rewrote ${changed.length} path(s); retrying`)
    }
  } finally {
    // Belt and braces. Every break above unstages first, but a throw from the
    // fix pass or a hash read must not leave the index holding the set.
    if (ownsIndexPaths) {
      const cleanupStarted = performance.now()
      unstagePaths(repoDir, paths)
      timings.cleanup += performance.now() - cleanupStarted
    }
    await release()
    if (outcome) {
      outcome.durationMs = performance.now() - started
      outcome.timings = { ...timings }
    }
  }
  return result({ attempts, committed: false, fixedPaths, reason })
}

export function safelyReadStagedCommitIdentity(
  repoDir: string,
  parent: string,
): ReturnType<typeof readStagedCommitIdentity> {
  try {
    return readStagedCommitIdentity(repoDir, parent)
  } catch {
    return undefined
  }
}

export function readStagedCommitIdentity(
  repoDir: string,
  parent: string,
): { committedSha: string; committedTree: string } | undefined {
  const identity = gitSync(['log', '-1', '--format=%H%n%T%n%P', 'HEAD'], {
    cwd: repoDir,
  })
  if (identity.status !== 0) {
    return undefined
  }
  // Git emits one field per line; accept LF and CRLF.
  const {
    0: committedSha = '',
    1: committedTree = '',
    2: parents = '',
  } = String(identity.stdout).trim().split(/\r?\n/u)
  if (
    !isGitObjectId(committedSha) ||
    !isGitObjectId(committedTree) ||
    parents !== parent
  ) {
    return undefined
  }
  return { committedSha, committedTree }
}

/**
 * Report a failed request at the call site's own log level.
 */
export function reportCommitFailure(
  result: StagedCommitResult,
  paths: readonly string[],
): void {
  if (result.committed) {
    logger.fail(result.reason ?? 'Commit identity is unresolved.')
    return
  }
  logger.fail(
    `commit failed after ${result.attempts} attempt(s) — ${paths.length} path(s) left unstaged, edits intact.`,
  )
  if (result.reason) {
    logger.error(result.reason)
  }
}
