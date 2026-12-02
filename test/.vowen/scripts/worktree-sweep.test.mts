import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  createWorktreeCommand,
  DEFAULT_WORKTREE_SWEEP_BUDGET_MS,
  describeKeep,
  listSweepWorktreePaths,
  parseWorktreeList,
  resolveDefaultBranch,
  sweepWorktrees,
  verdictFor,
} from '../../../.vowen/scripts/worktree-sweep.mts'

import type { WorktreeCommand } from '../../../.vowen/scripts/worktree/safety.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../.vowen/scripts/worktree-sweep.mts', import.meta.url),
)

const SHA_MAIN = '1111111111111111111111111111111111111111'
const SHA_CAND = '2222222222222222222222222222222222222222'
const SHA_CAND_2 = '3333333333333333333333333333333333333333'
const BLOB_A = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const BLOB_B = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

function makePorcelain(
  entries: Array<{
    branch?: string | undefined
    head?: string | undefined
    locked?: boolean | undefined
    path: string
    prunable?: boolean | undefined
  }>,
): string {
  return entries
    .map(entry => {
      const lines = [`worktree ${entry.path}`]
      if (entry.head) {
        lines.push(`HEAD ${entry.head}`)
      }
      if (entry.branch) {
        lines.push(`branch refs/heads/${entry.branch}`)
      }
      if (entry.locked) {
        lines.push('locked')
      }
      if (entry.prunable) {
        lines.push('prunable')
      }
      return `${lines.join('\0')}\0`
    })
    .join('\0')
}

function createTempLayout(t: test.TestContext) {
  const dir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-worktree-sweep-')),
  )
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const primary = path.join(dir, 'primary')
  const candidate = path.join(dir, 'candidate')
  const candidate2 = path.join(dir, 'candidate-2')
  const primaryGit = path.join(primary, '.git')
  const candidateGit = path.join(candidate, '.git')
  mkdirSync(primaryGit, { recursive: true })
  mkdirSync(candidateGit, { recursive: true })
  mkdirSync(candidate2, { recursive: true })
  return { candidate, candidate2, candidateGit, dir, primary, primaryGit }
}

test('re-exports worktree sweep helpers and defaults', () => {
  assert.equal(typeof DEFAULT_WORKTREE_SWEEP_BUDGET_MS, 'number')
  assert.equal(typeof createWorktreeCommand, 'function')
  assert.equal(typeof describeKeep, 'function')
  assert.equal(typeof verdictFor, 'function')
})

test('parseWorktreeList parses porcelain worktree entries', () => {
  const stdout = makePorcelain([
    { branch: 'main', head: SHA_MAIN, path: '/tmp/repo-main' },
    { branch: 'feat', head: SHA_CAND, locked: true, path: '/tmp/repo-feat' },
  ])
  const parsed = parseWorktreeList(stdout)
  assert.equal(parsed.length, 2)
  assert.equal(parsed[0]?.branch, 'main')
  assert.equal(parsed[1]?.locked, true)
})

test('resolveDefaultBranch resolves target ref or falls back to empty string', async () => {
  const runFound: WorktreeCommand = async args => {
    if (args[0] === 'symbolic-ref') {
      return { code: 0, stderr: '', stdout: 'origin/main\n' }
    }
    if (args[0] === 'rev-parse') {
      return { code: 0, stderr: '', stdout: `${SHA_MAIN}\n` }
    }
    if (args[0] === 'check-ref-format') {
      return { code: 0, stderr: '', stdout: 'main\n' }
    }
    return { code: 1, stderr: '', stdout: '' }
  }
  assert.equal(
    await resolveDefaultBranch('/tmp/repo', { run: runFound }),
    'refs/heads/main',
  )

  const runMissing: WorktreeCommand = async () => ({
    code: 1,
    stderr: '',
    stdout: '',
  })
  assert.equal(await resolveDefaultBranch('/tmp/repo', { run: runMissing }), '')
})

test('sweepWorktrees reports config, listing, candidate, primary, and target resolution errors', async t => {
  const { candidate, dir, primary } = createTempLayout(t)

  const invalidConfig = await sweepWorktrees({
    budgetMs: 0,
    repoRoot: primary,
  })
  assert.deepEqual(invalidConfig.errors, [
    'invalid worktree sweep budget or age',
  ])

  const listFailed = await sweepWorktrees(
    { repoRoot: primary },
    {
      run: async () => ({ code: 1, stderr: 'git failed', stdout: '' }),
    },
  )
  assert.deepEqual(listFailed.errors, ['worktree listing failed'])

  const missingCandidate = await sweepWorktrees(
    { candidatePath: path.join(dir, 'unregistered'), repoRoot: primary },
    {
      run: async args =>
        args[0] === 'worktree'
          ? {
              code: 0,
              stderr: '',
              stdout: makePorcelain([
                { branch: 'main', head: SHA_MAIN, path: primary },
              ]),
            }
          : { code: 1, stderr: '', stdout: '' },
    },
  )
  assert.deepEqual(missingCandidate.errors, [
    'candidate is not a registered worktree',
  ])

  const noPrimary = await sweepWorktrees(
    { repoRoot: primary },
    {
      run: async () => ({ code: 0, stderr: '', stdout: '\n\n' }),
    },
  )
  assert.deepEqual(noPrimary.errors, ['primary worktree is unavailable'])

  const missingDefaultTarget = await sweepWorktrees(
    { repoRoot: primary },
    {
      run: async args =>
        args[0] === 'worktree'
          ? {
              code: 0,
              stderr: '',
              stdout: makePorcelain([
                { branch: 'main', head: SHA_MAIN, path: primary },
              ]),
            }
          : { code: 1, stderr: '', stdout: '' },
    },
  )
  assert.deepEqual(missingDefaultTarget.errors, [
    'local target branch is unavailable',
  ])
  assert.equal(missingDefaultTarget.targetMissing, undefined)

  const missingNamedTarget = await sweepWorktrees(
    { repoRoot: primary, targetRef: 'missing-branch' },
    {
      run: async args => {
        if (args[0] === 'worktree') {
          return {
            code: 0,
            stderr: '',
            stdout: makePorcelain([
              { branch: 'main', head: SHA_MAIN, path: primary },
            ]),
          }
        }
        return { code: 1, stderr: '', stdout: '' }
      },
    },
  )
  assert.equal(missingNamedTarget.targetMissing, true)
  assert.deepEqual(missingNamedTarget.errors, [
    'local target branch is unavailable',
  ])

  const invalidQualifiedTarget = await sweepWorktrees(
    { repoRoot: primary, targetRef: 'refs/heads/non-commit' },
    {
      run: async args => {
        if (args[0] === 'worktree') {
          return {
            code: 0,
            stderr: '',
            stdout: makePorcelain([
              { branch: 'main', head: SHA_MAIN, path: primary },
              { branch: 'feat', head: SHA_CAND, path: candidate },
            ]),
          }
        }
        if (args[0] === 'show-ref') {
          return { code: 0, stderr: '', stdout: '' }
        }
        return { code: 1, stderr: '', stdout: '' }
      },
    },
  )
  assert.equal(invalidQualifiedTarget.targetMissing, false)
  assert.deepEqual(invalidQualifiedTarget.errors, [
    'local target branch is unavailable',
  ])
})

test('sweepWorktrees filters candidatePath, handles budget exhaustion, and reports unverified worktrees', async t => {
  const { candidate, candidate2, primary } = createTempLayout(t)
  const porcelain = makePorcelain([
    { branch: 'main', head: SHA_MAIN, path: primary },
    { branch: 'feat-1', head: SHA_CAND, path: candidate },
    { branch: 'feat-2', head: SHA_CAND_2, path: candidate2 },
  ])

  const baseRun: WorktreeCommand = async (args, cwd) => {
    if (args[0] === 'worktree') {
      return { code: 0, stderr: '', stdout: porcelain }
    }
    if (args[0] === 'symbolic-ref') {
      return { code: 0, stderr: '', stdout: 'origin/main\n' }
    }
    if (args[0] === 'check-ref-format') {
      return { code: 0, stderr: '', stdout: 'main\n' }
    }
    if (args[0] === 'rev-parse') {
      const ref = args.at(-1)
      if (ref === 'HEAD') {
        return {
          code: 0,
          stderr: '',
          stdout: `${cwd === candidate2 ? SHA_CAND_2 : SHA_CAND}\n`,
        }
      }
      return { code: 0, stderr: '', stdout: `${SHA_MAIN}\n` }
    }
    if (args[0] === 'status') {
      return { code: 0, stderr: '', stdout: '' }
    }
    if (args[0] === 'merge-base') {
      return { code: 0, stderr: '', stdout: '' }
    }
    return { code: 1, stderr: '', stdout: '' }
  }

  // candidatePath skips non-matching entries and inspect returning 'unverified' records error.
  const filteredResult = await sweepWorktrees(
    { candidatePath: candidate2, repoRoot: primary },
    {
      inspect: async () => 'unverified',
      run: baseRun,
    },
  )
  assert.equal(filteredResult.verdicts.length, 1)
  assert.equal(filteredResult.verdicts[0]?.entry.path, candidate2)
  assert.equal(filteredResult.verdicts[0]?.keep, 'unverified')
  assert.deepEqual(filteredResult.errors, [
    `Worktree safety could not be verified: ${candidate2}`,
  ])

  // Budget exhaustion mid-loop breaks with error.
  let clock = 1000
  t.mock.method(Date, 'now', () => clock)
  const budgetResult = await sweepWorktrees(
    { budgetMs: 500, repoRoot: primary },
    {
      inspect: async () => {
        clock = 2000
        return undefined
      },
      run: baseRun,
    },
  )
  assert.deepEqual(budgetResult.errors, ['worktree sweep budget exhausted'])
  assert.equal(budgetResult.verdicts.length, 2)
})

test('sweepWorktrees exercises fix removal paths: prepare failures, keep verdict, deadline, failed removal, and success', async t => {
  const { candidate, primary } = createTempLayout(t)
  const porcelain = makePorcelain([
    { branch: 'main', head: SHA_MAIN, path: primary },
    { branch: 'feat', head: SHA_CAND, path: candidate },
  ])

  const makeRun =
    (
      override?: (
        args: readonly string[],
        cwd: string,
        listCall: number,
      ) => { code: number; stderr: string; stdout: string } | undefined,
    ): WorktreeCommand =>
    async (args, cwd) => {
      if (args[0] === 'worktree') {
        worktreeCalls += 1
        const custom = override?.(args, cwd, worktreeCalls)
        if (custom) {
          return custom
        }
        return { code: 0, stderr: '', stdout: porcelain }
      }
      if (args[0] === 'symbolic-ref') {
        return { code: 0, stderr: '', stdout: 'origin/main\n' }
      }
      if (args[0] === 'check-ref-format') {
        return { code: 0, stderr: '', stdout: 'main\n' }
      }
      if (args[0] === 'rev-parse') {
        if (args.at(-1) === 'HEAD') {
          return { code: 0, stderr: '', stdout: `${SHA_CAND}\n` }
        }
        return { code: 0, stderr: '', stdout: `${SHA_MAIN}\n` }
      }
      if (args[0] === 'status') {
        return { code: 0, stderr: '', stdout: '' }
      }
      if (args[0] === 'merge-base') {
        return { code: 0, stderr: '', stdout: '' }
      }
      return { code: 1, stderr: '', stdout: '' }
    }

  // 1. Fresh worktree list fails in prepareSweepCandidate -> unverified
  let worktreeCalls = 0
  const freshFail = await sweepWorktrees(
    { candidatePath: candidate, fix: true, repoRoot: primary },
    {
      run: makeRun((_args, _cwd, call) =>
        call === 2 ? { code: 1, stderr: 'list err', stdout: '' } : undefined,
      ),
    },
  )
  assert.equal(freshFail.verdicts[0]?.keep, 'unverified')
  assert.deepEqual(freshFail.errors, [
    `Worktree safety could not be verified: ${candidate}`,
  ])

  // 2. Fresh head changed in prepareSweepCandidate -> unverified
  worktreeCalls = 0
  const headMoved = await sweepWorktrees(
    { candidatePath: candidate, fix: true, repoRoot: primary },
    {
      run: makeRun((_args, _cwd, call) =>
        call === 2
          ? {
              code: 0,
              stderr: '',
              stdout: makePorcelain([
                { branch: 'main', head: SHA_MAIN, path: primary },
                { branch: 'feat', head: SHA_CAND_2, path: candidate },
              ]),
            }
          : undefined,
      ),
    },
  )
  assert.equal(headMoved.verdicts[0]?.keep, 'unverified')

  // 3. Verified safety check keeps candidate (verdict.keep truthy in removeVerifiedCandidate)
  worktreeCalls = 0
  const keptOnVerify = await sweepWorktrees(
    { candidatePath: candidate, fix: true, repoRoot: primary },
    {
      inspect: async () => 'active',
      run: makeRun(),
    },
  )
  assert.equal(keptOnVerify.verdicts[0]?.keep, 'active')
  assert.deepEqual(keptOnVerify.removed, [])

  // 4. Deadline exhausted right before removeVerifiedCandidate removes worktree
  worktreeCalls = 0
  let clock = 1000
  t.mock.method(Date, 'now', () => clock)
  const removeBudgetExhausted = await sweepWorktrees(
    { budgetMs: 500, candidatePath: candidate, fix: true, repoRoot: primary },
    {
      inspect: async () => {
        clock = 2000
        return undefined
      },
      run: makeRun(),
    },
  )
  assert.deepEqual(removeBudgetExhausted.errors, [
    'worktree sweep budget exhausted',
    `Worktree safety could not be verified: ${candidate}`,
  ])
  t.mock.restoreAll()

  // 5. remove returns non-'removed' status -> error truncated and unverified
  worktreeCalls = 0
  const removeFailed = await sweepWorktrees(
    { candidatePath: candidate, fix: true, repoRoot: primary },
    {
      inspect: async () => undefined,
      remove: async () => ({
        detail: 'cannot remove worktree',
        status: 'failed',
      }),
      run: makeRun(),
    },
  )
  assert.equal(removeFailed.verdicts[0]?.keep, 'unverified')
  assert.deepEqual(removeFailed.errors, [
    `cannot remove worktree: ${candidate}`,
    `Worktree safety could not be verified: ${candidate}`,
  ])

  // 6. remove returns 'removed' -> candidate recorded in result.removed
  worktreeCalls = 0
  const removeSuccess = await sweepWorktrees(
    { candidatePath: candidate, fix: true, repoRoot: primary },
    {
      inspect: async () => undefined,
      remove: async () => ({ detail: 'removed', status: 'removed' }),
      run: makeRun(),
    },
  )
  assert.deepEqual(removeSuccess.errors, [])
  assert.deepEqual(removeSuccess.removed, [candidate])
  assert.equal(removeSuccess.verdicts[0]?.keep, undefined)
})

test('sweepWorktrees handles retained-file proofs, proof changes, and reconciliation', async t => {
  const { candidate, primary } = createTempLayout(t)
  const retainedFile = path.join(candidate, 'retained.txt')
  writeFileSync(retainedFile, 'retained payload\n')

  const porcelain = makePorcelain([
    { branch: 'main', head: SHA_MAIN, path: primary },
    { branch: 'feat', head: SHA_CAND, path: candidate },
  ])

  function createRetainedRun(opts: {
    hashOnCall?: (call: number) => string
    lsTreeOnCall?: (call: number) => string
    statusByDisk?: boolean
    statusOnCall?: (call: number) => { code: number; stdout: string }
  }): WorktreeCommand {
    let hashCalls = 0
    let lsTreeCalls = 0
    let statusCalls = 0
    const staticResponses: Record<
      string,
      { code: number; stderr: string; stdout: string }
    > = {
      'check-ref-format': { code: 0, stderr: '', stdout: 'main\n' },
      'merge-base': { code: 0, stderr: '', stdout: '' },
      'symbolic-ref': { code: 0, stderr: '', stdout: 'origin/main\n' },
      worktree: { code: 0, stderr: '', stdout: porcelain },
    }
    const handleStatus = () => {
      statusCalls += 1
      if (opts.statusOnCall) {
        const override = opts.statusOnCall(statusCalls)
        return { code: override.code, stderr: '', stdout: override.stdout }
      }
      const stdout =
        opts.statusByDisk && !existsSync(retainedFile)
          ? ''
          : '?? retained.txt\0'
      return { code: 0, stderr: '', stdout }
    }
    return async args => {
      const cmd = args[0] ?? ''
      if (cmd in staticResponses) {
        return staticResponses[cmd]!
      }
      if (cmd === 'rev-parse') {
        const ref = args.at(-1)
        const sha =
          ref === 'HEAD' || ref === 'HEAD^{commit}' ? SHA_CAND : SHA_MAIN
        return { code: 0, stderr: '', stdout: `${sha}\n` }
      }
      if (cmd === 'status') {
        return handleStatus()
      }
      if (args.includes('ls-tree')) {
        lsTreeCalls += 1
        const blob = opts.lsTreeOnCall?.(lsTreeCalls) ?? BLOB_A
        return {
          code: 0,
          stderr: '',
          stdout: `100644 blob ${blob}\tretained.txt\0`,
        }
      }
      if (cmd === 'hash-object') {
        hashCalls += 1
        const blob = opts.hashOnCall?.(hashCalls) ?? BLOB_A
        return { code: 0, stderr: '', stdout: `${blob}\n` }
      }
      if (args.includes('check-attr')) {
        return {
          code: 0,
          stderr: '',
          stdout: 'retained.txt\0filter\0unspecified\0',
        }
      }
      return { code: 1, stderr: '', stdout: '' }
    }
  }

  // 1. Initial inspection fails retained proof -> inspection.retainedReason pushed
  const initialReason = await sweepWorktrees(
    {
      candidatePath: candidate,
      reconcileRetainedPaths: ['retained.txt'],
      repoRoot: primary,
    },
    {
      inspect: async () => undefined,
      run: createRetainedRun({
        statusOnCall: () => ({ code: 0, stdout: ' M tracked.txt\0' }),
      }),
    },
  )
  assert.ok(
    initialReason.errors.includes(
      'tracked dirt or unselected untracked content is present',
    ),
  )

  // 2. Dry-run succeeds -> records retainedFiles entry
  const dryRun = await sweepWorktrees(
    {
      candidatePath: candidate,
      reconcileRetainedPaths: ['retained.txt'],
      repoRoot: primary,
    },
    {
      inspect: async () => undefined,
      run: createRetainedRun({}),
    },
  )
  assert.deepEqual(dryRun.errors, [])
  assert.equal(dryRun.retainedFiles?.length, 1)
  assert.equal(dryRun.retainedFiles?.[0]?.retainedCommit, SHA_MAIN)

  // 3. Re-inspection during fix fails retained proof -> verifiedInspection.retainedReason & proof mismatch
  const verifyFail = await sweepWorktrees(
    {
      candidatePath: candidate,
      fix: true,
      reconcileRetainedPaths: ['retained.txt'],
      repoRoot: primary,
    },
    {
      inspect: async () => undefined,
      run: createRetainedRun({
        statusOnCall: call =>
          call >= 3
            ? { code: 0, stdout: ' M dirty.txt\0' }
            : { code: 0, stdout: '?? retained.txt\0' },
      }),
    },
  )
  assert.ok(
    verifyFail.errors.includes(
      'tracked dirt or unselected untracked content is present',
    ),
  )

  // 4. Proof changes between initial inspection and prepareSweepCandidate -> proof mismatch
  const proofChanged = await sweepWorktrees(
    {
      candidatePath: candidate,
      fix: true,
      reconcileRetainedPaths: ['retained.txt'],
      repoRoot: primary,
    },
    {
      inspect: async () => undefined,
      run: createRetainedRun({
        hashOnCall: call => (call === 1 ? BLOB_A : BLOB_B),
        lsTreeOnCall: call => (call === 1 ? BLOB_A : BLOB_B),
      }),
    },
  )
  assert.ok(
    proofChanged.errors.includes(
      'retained-file proof changed before reconciliation',
    ),
  )

  // 5. Proof changes inside reconcileRetainedFiles -> reconciled.reason pushed
  const reconcileFails = await sweepWorktrees(
    {
      candidatePath: candidate,
      fix: true,
      reconcileRetainedPaths: ['retained.txt'],
      repoRoot: primary,
    },
    {
      inspect: async () => undefined,
      run: createRetainedRun({
        lsTreeOnCall: call => (call <= 2 ? BLOB_A : BLOB_B),
      }),
    },
  )
  assert.ok(
    reconcileFails.errors.includes('retained-file proof failed: retained.txt'),
  )

  // 6. Full reconciliation unlinks retained file in tmpdir and removes candidate
  const reconcileSuccess = await sweepWorktrees(
    {
      candidatePath: candidate,
      fix: true,
      reconcileRetainedPaths: ['retained.txt'],
      repoRoot: primary,
    },
    {
      inspect: async () => undefined,
      remove: async () => ({ detail: 'removed', status: 'removed' }),
      run: createRetainedRun({ statusByDisk: true }),
    },
  )
  assert.deepEqual(reconcileSuccess.errors, [])
  assert.deepEqual(reconcileSuccess.removed, [candidate])
  assert.deepEqual(reconcileSuccess.retainedFiles?.[0]?.removedPaths, [
    'retained.txt',
  ])
})

test('sweepWorktrees supports land mode in dry-run, blocked cleanup, and allowed cleanup', async t => {
  const { candidate, candidateGit, primary, primaryGit } = createTempLayout(t)
  const porcelain = makePorcelain([
    { branch: 'main', head: SHA_MAIN, path: primary },
    { branch: 'feat', head: SHA_CAND, path: candidate },
  ])

  const makeLandRun = (opts: {
    candidateStatus?: string
    holderErr?: boolean
  }): WorktreeCommand => {
    const staticResponses: Record<
      string,
      { code: number; stderr: string; stdout: string }
    > = {
      'check-ref-format': { code: 0, stderr: '', stdout: 'main\n' },
      'merge-base': { code: 0, stderr: '', stdout: '' },
      'rev-list': { code: 0, stderr: '', stdout: '' },
      'symbolic-ref': { code: 0, stderr: '', stdout: 'origin/main\n' },
      worktree: { code: 0, stderr: '', stdout: porcelain },
    }
    const handleRevParse = (args: readonly string[], cwd: string) => {
      if (args[1] === '--absolute-git-dir') {
        const gitDir = cwd === primary ? primaryGit : candidateGit
        return { code: 0, stderr: '', stdout: `${gitDir}\n` }
      }
      const sha =
        args.at(-1) === 'HEAD' && cwd !== primary ? SHA_CAND : SHA_MAIN
      return { code: 0, stderr: '', stdout: `${sha}\n` }
    }
    const handleStatus = (cwd: string) => {
      if (cwd === primary) {
        return opts.holderErr
          ? { code: 1, stderr: 'status fail', stdout: '' }
          : { code: 0, stderr: '', stdout: ' M dirty-on-primary\0' }
      }
      return { code: 0, stderr: '', stdout: opts.candidateStatus ?? '' }
    }
    return async (args, cwd) => {
      const cmd = args[0] ?? ''
      if (cmd in staticResponses) {
        return staticResponses[cmd]!
      }
      if (cmd === 'rev-parse') {
        return handleRevParse(args, cwd)
      }
      if (cmd === 'status') {
        return handleStatus(cwd)
      }
      return { code: 1, stderr: '', stdout: '' }
    }
  }

  // 1. land: true, fix: false -> returns plans without sweeping
  const landDryRun = await sweepWorktrees(
    { candidatePath: candidate, fix: false, land: true, repoRoot: primary },
    {
      inspect: async () => undefined,
      run: makeLandRun({}),
    },
  )
  assert.equal(landDryRun.landings?.[0]?.status, 'already-contained')
  assert.equal(landDryRun.verdicts.length, 0)
  assert.ok((landDryRun.warnings?.length ?? 0) > 0)

  // 2. land: true, fix: true, cleanupAllowed: false -> returns landing error without sweeping
  const landBlocked = await sweepWorktrees(
    { candidatePath: candidate, fix: true, land: true, repoRoot: primary },
    {
      inspect: async () => undefined,
      run: makeLandRun({ holderErr: true }),
    },
  )
  assert.ok(landBlocked.errors.length > 0)
  assert.equal(landBlocked.verdicts.length, 0)

  // 3. land: true, fix: true, cleanupAllowed: true -> sweeps allowedPaths
  const landCleanup = await sweepWorktrees(
    { fix: true, land: true, repoRoot: primary },
    {
      inspect: async () => undefined,
      remove: async () => ({ detail: 'removed', status: 'removed' }),
      run: makeLandRun({}),
    },
  )
  assert.deepEqual(landCleanup.errors, [])
  assert.deepEqual(landCleanup.removed, [candidate])
  assert.equal(landCleanup.verdicts.length, 1)
  assert.equal(landCleanup.verdicts[0]?.entry.path, candidate)
})

test('listSweepWorktreePaths lists unlocked non-prunable worktrees and throws outside git repos', async t => {
  const dir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-sweep-git-')),
  )
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const nonRepo = path.join(dir, 'non-repo')
  mkdirSync(nonRepo, { recursive: true })
  await assert.rejects(
    () => listSweepWorktreePaths(nonRepo),
    /Worktree listing failed/,
  )

  const repo = path.join(dir, 'repo')
  mkdirSync(repo, { recursive: true })
  const runGit = (args: string[], cwd = repo) => {
    const res = spawnSync('git', args, { cwd, encoding: 'utf8' })
    assert.equal(res.status, 0, res.stderr)
  }
  runGit(['init', '-b', 'main'])
  runGit(['config', 'user.email', 'test@example.com'])
  runGit(['config', 'user.name', 'Test User'])
  runGit(['config', 'commit.gpgsign', 'false'])
  runGit(['commit', '--allow-empty', '-m', 'init'])

  const normalWt = path.join(dir, 'wt-normal')
  const lockedWt = path.join(dir, 'wt-locked')
  const prunableWt = path.join(dir, 'wt-prunable')
  runGit(['worktree', 'add', '-b', 'wt-normal', normalWt])
  runGit(['worktree', 'add', '-b', 'wt-locked', lockedWt])
  runGit(['worktree', 'lock', lockedWt])
  runGit(['worktree', 'add', '-b', 'wt-prunable', prunableWt])
  rmSync(prunableWt, { force: true, recursive: true })

  const paths = await listSweepWorktreePaths(repo)
  assert.deepEqual(paths, [normalWt])
})

test('worktree-sweep CLI entrypoint and main() handle --help, success, and error exit codes', t => {
  const dir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-sweep-cli-')),
  )
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const repo = path.join(dir, 'repo')
  mkdirSync(repo, { recursive: true })
  const initRes = spawnSync('git', ['init', '-b', 'main'], {
    cwd: repo,
    encoding: 'utf8',
  })
  assert.equal(initRes.status, 0, initRes.stderr)
  const emailRes = spawnSync(
    'git',
    ['config', 'user.email', 'test@example.com'],
    { cwd: repo, encoding: 'utf8' },
  )
  assert.equal(emailRes.status, 0, emailRes.stderr)
  const nameRes = spawnSync('git', ['config', 'user.name', 'Test User'], {
    cwd: repo,
    encoding: 'utf8',
  })
  assert.equal(nameRes.status, 0, nameRes.stderr)
  const gpgRes = spawnSync('git', ['config', 'commit.gpgsign', 'false'], {
    cwd: repo,
    encoding: 'utf8',
  })
  assert.equal(gpgRes.status, 0, gpgRes.stderr)
  const commitRes = spawnSync(
    'git',
    ['commit', '--allow-empty', '-m', 'init'],
    { cwd: repo, encoding: 'utf8' },
  )
  assert.equal(commitRes.status, 0, commitRes.stderr)

  const pathsMock = path.join(dir, 'paths-mock.mjs')
  writeFileSync(
    pathsMock,
    `import process from 'node:process'
export const REPO_ROOT = process.env.TEST_REPO_ROOT
export const SETTINGS_LOCAL_RELATIVE_PATH = '.claude/settings.local.json'
`,
  )
  const preload = path.join(dir, 'preload.mjs')
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
const pathsUrl = ${JSON.stringify(pathToFileURL(pathsMock).href)}
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      (ctx.parentURL?.endsWith('/.vowen/scripts/worktree/sweep/args.mts') ||
        ctx.parentURL?.endsWith('/.vowen/scripts/worktree/retained-files.mts') ||
        ctx.parentURL?.endsWith('/.vowen/scripts/worktree/safety.mts')) &&
      specifier.endsWith('/paths.mts')
    ) {
      return { shortCircuit: true, url: pathsUrl }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const runCli = (args: string[]) =>
    spawnSync(process.execPath, ['--import', preload, SCRIPT_PATH, ...args], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...process.env, TEST_REPO_ROOT: repo },
    })

  const helpRes = runCli(['--help'])
  assert.equal(helpRes.status, 0, helpRes.stderr)
  assert.match(helpRes.stdout, /Usage: pnpm run sweep:worktrees/)

  const okRes = runCli(['--target', 'main'])
  assert.equal(okRes.status, 0, okRes.stderr)

  const errRes = runCli(['--target', 'nonexistent-branch'])
  assert.equal(errRes.status, 1)
  assert.match(errRes.stderr, /local target branch is unavailable/)

  // Also test main({ args }) directly with explicit options in child process
  const scriptUrl = pathToFileURL(SCRIPT_PATH).href
  const mainCallRes = spawnSync(
    process.execPath,
    [
      '--import',
      preload,
      '--input-type=module',
      '-e',
      `import assert from 'node:assert/strict'
import { main } from ${JSON.stringify(scriptUrl)}
const codeOk = await main({ args: ['--target', 'main'] })
assert.equal(codeOk, 0)
const codeErr = await main({ args: ['--target', 'missing-branch'] })
assert.equal(codeErr, 1)
`,
    ],
    {
      cwd: repo,
      encoding: 'utf8',
      env: { ...process.env, TEST_REPO_ROOT: repo },
    },
  )
  assert.equal(mainCallRes.status, 0, mainCallRes.stderr)
})
