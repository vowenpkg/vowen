import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { WorktreeEntry } from '../../../../../.vowen/scripts/worktree/policy.mts'
import type {
  WorktreeCommand,
  WorktreeCommandResult,
} from '../../../../../.vowen/scripts/worktree/safety.mts'
import type { LocalWorktreeTarget } from '../../../../../.vowen/scripts/worktree/target.mts'
import type { LandPlan } from '../../../../../packages/ai/catalog/skills/vowen/managing-worktrees/lib/land.mts'

interface LandingMockState {
  executeLandHandler:
    | ((
        repoDir: string,
        plan: LandPlan,
        options?: {
          onPrepared?: (candidate: {
            baseSha: string
            tip: string
          }) => void | Promise<void>
        },
      ) => Promise<string>)
    | undefined
  fastForwardHandler:
    | ((
        repoDir: string,
        tip: string,
        guard?: {
          expectedBranch?: string | undefined
          expectedHead?: string | undefined
        },
      ) => Promise<void>)
    | undefined
  planLandHandler:
    | ((
        repoDir: string,
        commits: string[],
        options?: { base?: string | undefined },
      ) => Promise<LandPlan>)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.worktree.sweep.landing.mocks')
const mockState: LandingMockState = {
  executeLandHandler: undefined,
  fastForwardHandler: undefined,
  planLandHandler: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const LANDING_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../.vowen/scripts/worktree/sweep/landing.mts',
      import.meta.url,
    ),
  ),
).href
const FAST_FORWARD_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../.vowen/scripts/git/fast-forward.mts',
      import.meta.url,
    ),
  ),
).href
const LAND_LIB_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../packages/ai/catalog/skills/vowen/managing-worktrees/lib/land.mts',
      import.meta.url,
    ),
  ),
).href

const FAST_FORWARD_MOCK_URL = `data:text/javascript,${encodeURIComponent(`
const state = globalThis[Symbol.for('vowen.test.worktree.sweep.landing.mocks')]
export async function fastForwardPreservingEdits(repoDir, tip, guard) {
  if (state.fastForwardHandler) {
    return state.fastForwardHandler(repoDir, tip, guard)
  }
}
`)}`

const LAND_LIB_MOCK_URL = `data:text/javascript,${encodeURIComponent(`
export { LandConflictError } from ${JSON.stringify(LAND_LIB_URL)}
const state = globalThis[Symbol.for('vowen.test.worktree.sweep.landing.mocks')]
export async function planLand(repoDir, commits, options) {
  if (state.planLandHandler) {
    return state.planLandHandler(repoDir, commits, options)
  }
  const tip = commits.at(-1).slice(0, 8)
  return {
    base: options?.base ?? 'main',
    commits: [...commits],
    landBranch: 'land/fast-' + tip,
    worktreeLabel: 'land-' + tip,
  }
}
export async function executeLand(repoDir, plan, options) {
  if (state.executeLandHandler) {
    return state.executeLandHandler(repoDir, plan, options)
  }
  const baseSha = plan.expectedBaseSha ?? ''
  const tip = plan.commits.at(-1) ?? ''
  await options?.onPrepared?.({ baseSha, tip })
  return tip
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === LANDING_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === FAST_FORWARD_URL) {
        return { shortCircuit: true, url: FAST_FORWARD_MOCK_URL }
      }
      if (resolved.url === LAND_LIB_URL) {
        return { shortCircuit: true, url: LAND_LIB_MOCK_URL }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

const { landWorktreeQueue } =
  await import('../../../../../.vowen/scripts/worktree/sweep/landing.mts')
const { LandConflictError } =
  await import('../../../../../packages/ai/catalog/skills/vowen/managing-worktrees/lib/land.mts')

const SHA_BASE = 'a'.repeat(40)
const SHA_C1 = 'b'.repeat(40)
const SHA_C2 = 'c'.repeat(40)
const SHA_TIP = 'd'.repeat(40)
const SHA_TREE_BASE = '1'.repeat(40)
const SHA_TREE_LAND = '2'.repeat(40)

function ok(stdout = ''): WorktreeCommandResult {
  return { code: 0, stderr: '', stdout }
}

function fail(code = 1, stderr = '', stdout = ''): WorktreeCommandResult {
  return { code, stderr, stdout }
}

interface FixtureDirs {
  candidate: string
  candidateGit: string
  primary: string
  primaryGit: string
  root: string
}

function createFixtureDirs(t: test.TestContext): FixtureDirs {
  const root = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-sweep-landing-')),
  )
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const primary = path.join(root, 'primary')
  const primaryGit = path.join(root, 'primary-git')
  const candidate = path.join(root, 'candidate')
  const candidateGit = path.join(root, 'candidate-git')
  mkdirSync(primary)
  mkdirSync(primaryGit)
  mkdirSync(candidate)
  mkdirSync(candidateGit)
  return { candidate, candidateGit, primary, primaryGit, root }
}

function makeTarget(sha = SHA_BASE): LocalWorktreeTarget {
  return { branch: 'main', ref: 'refs/heads/main', sha }
}

function makeEntry(
  entryPath: string,
  overrides: Partial<WorktreeEntry> = {},
): WorktreeEntry {
  return {
    branch: 'feat/test',
    head: SHA_C1,
    locked: false,
    path: entryPath,
    prunable: false,
    ...overrides,
  }
}

function porcelainList(
  entries: Array<{ branch?: string; head?: string; path: string }>,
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
      lines.push('')
      return lines.join('\0')
    })
    .join('\0')
}

function resolveGitDir(dirs: FixtureDirs, cwd: string): WorktreeCommandResult {
  if (cwd === dirs.primary) {
    return ok(dirs.primaryGit)
  }
  if (cwd === dirs.candidate) {
    return ok(dirs.candidateGit)
  }
  return ok(path.join(cwd, '.git'))
}

function resolveVerifyRev(
  dirs: FixtureDirs,
  rev: string | undefined,
  cwd: string,
): WorktreeCommandResult {
  const targetRef = makeTarget().ref
  if (rev === 'HEAD') {
    return ok(cwd === dirs.primary ? SHA_BASE : SHA_C1)
  }
  if (rev === `${SHA_BASE}^{tree}`) {
    return ok(SHA_TREE_BASE)
  }
  if (rev === `${SHA_TIP}^{tree}` || rev === `${targetRef}^{tree}`) {
    return ok(SHA_TREE_LAND)
  }
  return ok(SHA_BASE)
}

function resolveBaseGitCommand(
  dirs: FixtureDirs,
  args: readonly string[],
  cwd: string,
): WorktreeCommandResult | undefined {
  const [sub, arg1] = args
  if (sub === 'worktree' && arg1 === 'list') {
    return ok(
      porcelainList([
        { branch: 'main', head: SHA_BASE, path: dirs.primary },
        { branch: 'feat/test', head: SHA_C1, path: dirs.candidate },
      ]),
    )
  }
  if (sub === 'rev-parse') {
    return arg1 === '--absolute-git-dir'
      ? resolveGitDir(dirs, cwd)
      : arg1 === '--verify'
        ? resolveVerifyRev(dirs, args[2], cwd)
        : undefined
  }
  if (sub === 'status' || (sub === 'merge-base' && arg1 === '--is-ancestor')) {
    return ok('')
  }
  if (sub === 'config' && args[2] === '.gitmodules') {
    return fail(1)
  }
  if (sub === 'rev-list') {
    return ok(`${SHA_C1} ${SHA_BASE}\n`)
  }
  if (sub === 'merge-tree') {
    return ok(`${SHA_TREE_LAND}\n`)
  }
  return undefined
}

function createBaseRunner(
  dirs: FixtureDirs,
  overrides: (
    args: readonly string[],
    cwd: string,
    command?: string,
  ) => WorktreeCommandResult | undefined = () => undefined,
): WorktreeCommand {
  return async (args, cwd, command = 'git') => {
    const custom = overrides(args, cwd, command)
    if (custom !== undefined) {
      return custom
    }
    if (command === 'lsof') {
      return fail(1)
    }
    return (
      resolveBaseGitCommand(dirs, args, cwd) ??
      fail(1, `unexpected command: ${command} ${args.join(' ')}`)
    )
  }
}

beforeEach(() => {
  mockState.executeLandHandler = undefined
  mockState.fastForwardHandler = undefined
  mockState.planLandHandler = undefined
})

test('stops immediately when initial target holder inspection reports problems', async t => {
  const dirs = createFixtureDirs(t)
  const target = makeTarget()

  // 1. worktree list fails
  const listFailed = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: false,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, args =>
      args[0] === 'worktree' ? fail(1) : undefined,
    ),
    target,
  })
  assert.equal(listFailed.cleanupAllowed, false)
  assert.deepEqual(listFailed.errors, [
    'target checkout list could not be verified',
  ])

  // 2. target checkout status fails
  const statusFailed = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: false,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, (args, cwd) =>
      args[0] === 'status' && cwd === dirs.primary ? fail(1) : undefined,
    ),
    target,
  })
  assert.equal(statusFailed.cleanupAllowed, false)
  assert.match(
    statusFailed.errors[0]!,
    /target checkout status could not be verified/,
  )

  // 3. target checkout moved
  const moved = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: false,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, (args, cwd) =>
      args[0] === 'rev-parse' && args[2] === 'HEAD' && cwd === dirs.primary
        ? ok(SHA_C2)
        : undefined,
    ),
    target,
  })
  assert.equal(moved.cleanupAllowed, false)
  assert.match(moved.errors[0]!, /target checkout moved during landing/)

  // 4. target git dir cannot be verified (non-zero, empty stdout, and non-ENOENT lstat)
  const gitDirEmpty = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: false,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, (args, cwd) =>
      args[0] === 'rev-parse' &&
      args[1] === '--absolute-git-dir' &&
      cwd === dirs.primary
        ? ok('   \n')
        : undefined,
    ),
    target,
  })
  assert.match(
    gitDirEmpty.errors[0]!,
    /target Git operation state could not be verified/,
  )

  const notADirFile = path.join(dirs.root, 'not-a-dir')
  writeFileSync(notADirFile, 'file')
  const gitDirNotDir = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: false,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, (args, cwd) =>
      args[0] === 'rev-parse' &&
      args[1] === '--absolute-git-dir' &&
      cwd === dirs.primary
        ? ok(notADirFile)
        : undefined,
    ),
    target,
  })
  assert.match(
    gitDirNotDir.errors[0]!,
    /target Git operation state could not be verified/,
  )

  // 5. target has active Git operation
  writeFileSync(path.join(dirs.primaryGit, 'MERGE_HEAD'), SHA_C1)
  const activeOp = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: false,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs),
    target,
  })
  assert.match(
    activeOp.errors[0]!,
    /target checkout has an active Git operation/,
  )
})

test('emits warning when target checkout is dirty, skips non-candidates, and handles missing target holder', async t => {
  const dirs = createFixtureDirs(t)
  const target = makeTarget()
  const otherCandidate = path.join(dirs.root, 'other')
  mkdirSync(otherCandidate)

  // Target holder dirty + skipping primary, cwd, target branch, non-matching candidatePath
  const result = await landWorktreeQueue({
    candidatePath: dirs.candidate,
    deadline: Date.now() + 10_000,
    entries: [
      makeEntry(dirs.primary),
      makeEntry(process.cwd()),
      makeEntry(otherCandidate, { branch: 'main' }),
      makeEntry(otherCandidate, { branch: 'feat/other' }),
      makeEntry(dirs.candidate),
    ],
    fix: false,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, (args, cwd) => {
      if (args[0] === 'status' && cwd === dirs.primary) {
        return ok(' M dirty.ts\0')
      }
      return undefined
    }),
    target,
  })
  assert.equal(result.warnings.length, 1)
  assert.match(result.warnings[0]!, /target checkout has uncommitted edits/)
  assert.equal(result.plans.length, 1)
  assert.equal(result.plans[0]!.status, 'planned')
  assert.deepEqual(result.plans[0]!.commits, [SHA_C1])

  // Target branch not checked out in any worktree -> inspectTargetHolder returns {}
  const noHolder = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: false,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, args =>
      args[0] === 'worktree'
        ? ok(
            porcelainList([
              { branch: 'other', head: SHA_BASE, path: dirs.primary },
            ]),
          )
        : undefined,
    ),
    target,
  })
  assert.equal(noHolder.warnings.length, 0)
  assert.equal(noHolder.plans[0]!.status, 'planned')
})

test('handles already-contained, held sources, and budget exhaustion in queue loop', async t => {
  const dirs = createFixtureDirs(t)
  const target = makeTarget()

  // Budget exhausted before processing entry
  let now = 1000
  t.mock.method(Date, 'now', () => now)
  const exhausted = await landWorktreeQueue({
    deadline: 1000,
    entries: [makeEntry(dirs.candidate)],
    fix: false,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs),
    target,
  })
  assert.equal(exhausted.cleanupAllowed, false)
  assert.deepEqual(exhausted.errors, ['worktree landing budget exhausted'])
  assert.equal(exhausted.plans.length, 0)

  // Already-contained under fix: false vs fix: true
  now = 1000
  const containedNoFix = await landWorktreeQueue({
    deadline: 5000,
    entries: [makeEntry(dirs.candidate)],
    fix: false,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, args =>
      args[0] === 'rev-list' ? ok('') : undefined,
    ),
    target,
  })
  assert.equal(containedNoFix.plans[0]!.status, 'already-contained')
  assert.deepEqual(containedNoFix.cleanupPaths, [])

  const containedFix = await landWorktreeQueue({
    deadline: 5000,
    entries: [makeEntry(dirs.candidate)],
    fix: true,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, args =>
      args[0] === 'rev-list' ? ok('') : undefined,
    ),
    target,
  })
  assert.equal(containedFix.plans[0]!.status, 'already-contained')
  assert.deepEqual(containedFix.cleanupPaths, [dirs.candidate])
})

test('inspectSource holds locked, dirty/moved/active, safety-blocked, and uncommitted sources', async t => {
  const dirs = createFixtureDirs(t)
  const target = makeTarget()

  // 1. locked / prunable / missing head
  const lockedRes = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate, { locked: true })],
    fix: false,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs),
    target,
  })
  assert.equal(lockedRes.plans[0]!.status, 'held')
  assert.equal(
    lockedRes.plans[0]!.reason,
    'worktree is locked, missing, or unverified',
  )

  // 2. source status fail / head mismatch / git op active
  const statusFail = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: false,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, (args, cwd) =>
      args[0] === 'status' && cwd === dirs.candidate ? fail(1) : undefined,
    ),
    target,
  })
  assert.equal(
    statusFail.plans[0]!.reason,
    'worktree is dirty, in an operation, or moved',
  )

  // 3. initial inspectSafety fails
  const safety1 = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: false,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, (_args, _cwd, command) =>
      command === 'lsof' ? ok(`n${dirs.candidate}\0`) : undefined,
    ),
    target,
  })
  assert.equal(safety1.plans[0]!.reason, 'worktree safety reports active')

  // 4. second inspectSafety fails on clean worktree
  let lsofCount = 0
  const safety2 = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: false,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, (_args, _cwd, command) => {
      if (command === 'lsof') {
        lsofCount += 1
        return lsofCount === 2 ? ok(`n${dirs.candidate}\0`) : fail(1)
      }
      return undefined
    }),
    target,
  })
  assert.equal(safety2.plans[0]!.reason, 'worktree safety reports active')

  // 5. uncommitted changes when fix: false
  const dirtyNoFix = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: false,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, (args, cwd) =>
      args[0] === 'status' && cwd === dirs.candidate
        ? ok(' M a.ts\0')
        : undefined,
    ),
    target,
  })
  assert.equal(dirtyNoFix.plans[0]!.reason, 'worktree has uncommitted changes')
})

test('inspectSource handles dirty checkpointing failures and commitFailureReason variants', async t => {
  const dirs = createFixtureDirs(t)
  const target = makeTarget()

  // 1. fastForwardPreservingEdits throws
  mockState.fastForwardHandler = async () => {
    throw new Error('ff conflict')
  }
  const ffError = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: true,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, (args, cwd) =>
      args[0] === 'status' && cwd === dirs.candidate
        ? ok(' M a.ts\0')
        : undefined,
    ),
    target,
  })
  assert.match(
    ffError.plans[0]!.reason!,
    /could not update source worktree to target: ff conflict/,
  )

  // 2. updatedHead does not reach target
  mockState.fastForwardHandler = async () => {}
  let headCalls = 0
  const wrongUpdatedHead = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: true,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, (args, cwd) => {
      if (args[0] === 'status' && cwd === dirs.candidate) {
        return ok(' M a.ts\0')
      }
      if (
        args[0] === 'rev-parse' &&
        args[2] === 'HEAD' &&
        cwd === dirs.candidate
      ) {
        headCalls += 1
        return ok(headCalls === 1 ? SHA_C1 : SHA_C2)
      }
      return undefined
    }),
    target,
  })
  assert.equal(
    wrongUpdatedHead.plans[0]!.reason,
    'source worktree did not reach the verified target',
  )

  // 3. safety fails after fast-forward
  headCalls = 0
  let lsofCalls = 0
  const ffSafetyFail = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: true,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, (args, cwd, command) => {
      if (args[0] === 'status' && cwd === dirs.candidate) {
        return ok(' M a.ts\0')
      }
      if (
        args[0] === 'rev-parse' &&
        args[2] === 'HEAD' &&
        cwd === dirs.candidate
      ) {
        headCalls += 1
        return ok(headCalls === 1 ? SHA_C1 : SHA_BASE)
      }
      if (command === 'lsof') {
        lsofCalls += 1
        return lsofCalls === 2 ? ok(`n${dirs.candidate}\0`) : fail(1)
      }
      return undefined
    }),
    target,
  })
  assert.equal(ffSafetyFail.plans[0]!.reason, 'worktree safety reports active')

  // 4. ancestry check fails with code 2
  const ancestryFail = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: true,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, (args, cwd) => {
      if (args[0] === 'status' && cwd === dirs.candidate) {
        return ok(' M a.ts\0')
      }
      if (args[0] === 'merge-base') {
        return fail(2)
      }
      return undefined
    }),
    target,
  })
  assert.equal(
    ancestryFail.plans[0]!.reason,
    'source ancestry against the target could not be verified',
  )

  // 5. priorCommits undefined (not behind target, rev-list fails)
  const priorCommitsFail = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: true,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, (args, cwd) => {
      if (args[0] === 'status' && cwd === dirs.candidate) {
        return ok(' M a.ts\0')
      }
      if (args[0] === 'merge-base') {
        return fail(1)
      }
      if (args[0] === 'rev-list') {
        return fail(1)
      }
      return undefined
    }),
    target,
  })
  assert.equal(
    priorCommitsFail.plans[0]!.reason,
    'source is not a bounded linear series from the target',
  )

  // 6. git add --all fails
  const addFail = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: true,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, (args, cwd) => {
      if (args[0] === 'status' && cwd === dirs.candidate) {
        return ok(' M a.ts\0')
      }
      if (args[0] === 'merge-base' && args[2] === SHA_C1) {
        return fail(1)
      }
      if (args[0] === 'add') {
        return fail(1)
      }
      return undefined
    }),
    target,
  })
  assert.equal(addFail.plans[0]!.reason, 'could not stage source changes')

  // 7. commit fails: keyword match + secret redaction + truncation, fallback line[0], and empty stderr
  const commitKeyword = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: true,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, (args, cwd) => {
      if (args[0] === 'status' && cwd === dirs.candidate) {
        return ok(' M a.ts\0')
      }
      if (args[0] === 'merge-base' && args[2] === SHA_C1) {
        return fail(1)
      }
      if (args[0] === 'add') {
        return ok()
      }
      if (args[0] === 'commit') {
        return fail(
          2,
          `noise\nError: ghp_1234567890abcdef1234 Bearer my-secret\nfailed: ${'x'.repeat(400)}`,
        )
      }
      return undefined
    }),
    target,
  })
  assert.match(commitKeyword.plans[0]!.reason!, /\[redacted\]/)
  assert.ok(!commitKeyword.plans[0]!.reason!.includes('ghp_'))
  assert.ok(!commitKeyword.plans[0]!.reason!.includes('my-secret'))

  const commitFirstLine = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: true,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, (args, cwd) => {
      if (args[0] === 'status' && cwd === dirs.candidate) {
        return ok(' M a.ts\0')
      }
      if (args[0] === 'merge-base' && args[2] === SHA_C1) {
        return fail(1)
      }
      if (args[0] === 'add') {
        return ok()
      }
      if (args[0] === 'commit') {
        return fail(3, 'gpg signing exited non-zero\nsecond line')
      }
      return undefined
    }),
    target,
  })
  assert.equal(
    commitFirstLine.plans[0]!.reason,
    'could not commit source changes (Git exit 3): gpg signing exited non-zero',
  )

  const commitEmptyStderr = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: true,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, (args, cwd) => {
      if (args[0] === 'status' && cwd === dirs.candidate) {
        return ok(' M a.ts\0')
      }
      if (args[0] === 'merge-base' && args[2] === SHA_C1) {
        return fail(1)
      }
      if (args[0] === 'add') {
        return ok()
      }
      if (args[0] === 'commit') {
        return fail(4, '')
      }
      return undefined
    }),
    target,
  })
  assert.equal(
    commitEmptyStderr.plans[0]!.reason,
    'could not commit source changes (Git exit 4)',
  )

  // 8. post-commit verification fails (remains dirty)
  let statusCalls = 0
  const postCommitDirty = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: true,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, (args, cwd) => {
      if (args[0] === 'status' && cwd === dirs.candidate) {
        statusCalls += 1
        return ok(statusCalls <= 2 ? ' M a.ts\0' : ' M still-dirty.ts\0')
      }
      if (args[0] === 'merge-base' && args[2] === SHA_C1) {
        return fail(1)
      }
      if (args[0] === 'add' || args[0] === 'commit') {
        return ok()
      }
      return undefined
    }),
    target,
  })
  assert.equal(
    postCommitDirty.plans[0]!.reason,
    'source changed or remained dirty after checkpoint commit',
  )

  // 9. safety fails after checkpoint commit
  statusCalls = 0
  headCalls = 0
  lsofCalls = 0
  const postCommitSafety = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate, { head: SHA_BASE })],
    fix: true,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, (args, cwd, command) => {
      if (args[0] === 'status' && cwd === dirs.candidate) {
        statusCalls += 1
        return statusCalls === 1 ? ok(' M a.ts\0') : ok('')
      }
      if (
        args[0] === 'rev-parse' &&
        args[2] === 'HEAD' &&
        cwd === dirs.candidate
      ) {
        headCalls += 1
        return ok(headCalls === 1 ? SHA_BASE : SHA_C1)
      }
      if (args[0] === 'rev-list' && args[4] === `${SHA_BASE}..${SHA_BASE}`) {
        return ok('')
      }
      if (args[0] === 'add' || args[0] === 'commit') {
        return ok()
      }
      if (command === 'lsof') {
        lsofCalls += 1
        return lsofCalls === 2 ? ok(`n${dirs.candidate}\0`) : fail(1)
      }
      return undefined
    }),
    target,
  })
  assert.equal(
    postCommitSafety.plans[0]!.reason,
    'worktree safety reports active',
  )

  // 10. dirty checkpoint + fast-forward succeeds and lands!
  statusCalls = 0
  let revHeadCount = 0
  let dirtyLandTargetSha = SHA_BASE
  const dirtyCandidateHeads = [SHA_C1, SHA_BASE]
  mockState.executeLandHandler = async (_repoDir, plan, options) => {
    const tip = plan.commits.at(-1) ?? ''
    await options?.onPrepared?.({ baseSha: plan.expectedBaseSha ?? '', tip })
    dirtyLandTargetSha = tip
    return tip
  }
  const dirtyRevParse = (rev: string | undefined, cwd: string) => {
    if (rev === 'HEAD' && cwd === dirs.candidate) {
      const nextHead = dirtyCandidateHeads[revHeadCount] ?? SHA_C2
      revHeadCount += 1
      return ok(nextHead)
    }
    if (rev === `${target.ref}^{commit}`) {
      return ok(dirtyLandTargetSha)
    }
    return rev === `${SHA_C2}^{tree}` ? ok(SHA_TREE_LAND) : undefined
  }
  const dirtyLandOverride = (args: readonly string[], cwd: string) => {
    const [sub, , rev] = args
    if (sub === 'status' && cwd === dirs.candidate) {
      statusCalls += 1
      return ok(statusCalls === 1 ? ' M a.ts\0' : '')
    }
    if (sub === 'rev-parse') {
      return dirtyRevParse(rev, cwd)
    }
    if (sub === 'rev-list') {
      return ok(revHeadCount <= 2 ? '' : `${SHA_C2} ${SHA_BASE}\n`)
    }
    return sub === 'add' || sub === 'commit' ? ok() : undefined
  }
  const landedDirty = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: true,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, dirtyLandOverride),
    target,
  })
  assert.equal(landedDirty.plans[0]!.status, 'landed')
  assert.deepEqual(landedDirty.cleanupPaths, [dirs.candidate])
})

test('sourceCommits rejects invalid history shapes and respects deadline', async t => {
  const dirs = createFixtureDirs(t)
  const target = makeTarget()

  // 1. > MAX_LANDING_COMMITS (201 lines)
  const tooMany = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: false,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, args =>
      args[0] === 'rev-list'
        ? ok(`${SHA_C1} ${SHA_BASE}\n`.repeat(201))
        : undefined,
    ),
    target,
  })
  assert.equal(
    tooMany.plans[0]!.reason,
    'source is not a bounded linear series from the target',
  )

  // 2. merge commit / invalid oid / non-linear chain / base not ancestor / wrong tip
  for (const revListOut of [
    `${SHA_C1} ${SHA_BASE} ${SHA_C2}\n`,
    'not-an-oid also-bad\n',
    `${SHA_C2} ${SHA_BASE}\n${SHA_C1} ${SHA_BASE}\n`,
    `${SHA_C2} ${SHA_BASE}\n`,
  ]) {
    const res = await landWorktreeQueue({
      deadline: Date.now() + 10_000,
      entries: [makeEntry(dirs.candidate)],
      fix: false,
      primaryPath: dirs.primary,
      repoRoot: dirs.primary,
      run: createBaseRunner(dirs, args =>
        args[0] === 'rev-list' ? ok(revListOut) : undefined,
      ),
      target,
    })
    assert.equal(
      res.plans[0]!.reason,
      'source is not a bounded linear series from the target',
    )
  }

  // 3. first commit parent is not an ancestor of target
  const notAncestor = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: false,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, args =>
      args[0] === 'merge-base' ? fail(1) : undefined,
    ),
    target,
  })
  assert.equal(
    notAncestor.plans[0]!.reason,
    'source is not a bounded linear series from the target',
  )

  // 4. empty rev-list and merge-base fails -> not contained
  const uncontainedEmpty = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: false,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, args => {
      if (args[0] === 'rev-list') {
        return ok('')
      }
      if (args[0] === 'merge-base') {
        return fail(1)
      }
      return undefined
    }),
    target,
  })
  assert.equal(
    uncontainedEmpty.plans[0]!.reason,
    'source is not a bounded linear series from the target',
  )

  // 5. deadline exceeded right before sourceCommits
  let now = 1000
  t.mock.method(Date, 'now', () => now)
  const deadlineInSourceCommits = await landWorktreeQueue({
    deadline: 2000,
    entries: [makeEntry(dirs.candidate)],
    fix: false,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, (_args, _cwd, command) => {
      if (command === 'lsof') {
        now = 2500
      }
      return undefined
    }),
    target,
  })
  assert.equal(
    deadlineInSourceCommits.plans[0]!.reason,
    'source is not a bounded linear series from the target',
  )

  // 6. multi-commit linear chain succeeds and skips hasAlreadyAppliedVowenRenames
  now = 1000
  const twoCommits = await landWorktreeQueue({
    deadline: 5000,
    entries: [makeEntry(dirs.candidate, { head: SHA_C2 })],
    fix: false,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, (args, cwd) => {
      if (
        args[0] === 'rev-parse' &&
        args[2] === 'HEAD' &&
        cwd === dirs.candidate
      ) {
        return ok(SHA_C2)
      }
      if (args[0] === 'rev-list') {
        return ok(`${SHA_C1} ${SHA_BASE}\n${SHA_C2} ${SHA_C1}\n`)
      }
      return undefined
    }),
    target,
  })
  assert.equal(twoCommits.plans[0]!.status, 'planned')
  assert.deepEqual(twoCommits.plans[0]!.commits, [SHA_C1, SHA_C2])
})

test('hasAlreadyAppliedVowenRenames handles matching renames and all rejection paths', async t => {
  const dirs = createFixtureDirs(t)
  const target = makeTarget()

  // 1. Valid hook rename + non-hook rename -> already-contained
  const validHookRename = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: true,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, args => {
      if (args[0] === '-c' && args[2] === 'diff-tree') {
        return ok(
          [
            'R100\ttemplate/base/universal/.claude/hooks/vowen/old-hook/index.mts\ttemplate/base/universal/.claude/hooks/vowen/new-hook/index.mts',
            'R100\tsrc/old.mts\tsrc/new.mts',
            'M\tpnpm-lock.yaml',
          ].join('\n'),
        )
      }
      if (args[0] === 'show') {
        return ok('importers:\n  .claude/hooks/vowen/new-hook:\n')
      }
      if (args[0] === 'cat-file' && args[1] === '-e') {
        const spec = args[2]!
        return spec.endsWith('new-hook/index.mts') ||
          spec.endsWith('src/new.mts')
          ? ok('')
          : fail(1)
      }
      return undefined
    }),
    target,
  })
  assert.equal(validHookRename.plans[0]!.status, 'already-contained')
  assert.deepEqual(validHookRename.cleanupPaths, [dirs.candidate])

  // 2. Rejection paths in hasAlreadyAppliedVowenRenames -> falls back to planned
  const rejectionCases: Array<{
    name: string
    override: (args: readonly string[]) => WorktreeCommandResult | undefined
  }> = [
    {
      name: 'parent rev-parse fails',
      override: args =>
        args[0] === 'rev-parse' && args[2] === `${SHA_C1}^`
          ? fail(1)
          : undefined,
    },
    {
      name: 'diff-tree fails',
      override: args =>
        args[0] === '-c' && args[2] === 'diff-tree' ? fail(1) : undefined,
    },
    {
      name: 'missing pnpm-lock.yaml modification',
      override: args =>
        args[0] === '-c' && args[2] === 'diff-tree'
          ? ok('R100\tsrc/a.mts\tsrc/b.mts\nM\tother.txt\n')
          : undefined,
    },
    {
      name: 'show pnpm-lock.yaml fails',
      override: args =>
        args[0] === '-c' && args[2] === 'diff-tree'
          ? ok('R100\tsrc/a.mts\tsrc/b.mts\nM\tpnpm-lock.yaml\n')
          : args[0] === 'show'
            ? fail(1)
            : undefined,
    },
    {
      name: 'empty rename field',
      override: args =>
        args[0] === '-c' && args[2] === 'diff-tree'
          ? ok('R100\t\tsrc/b.mts\nM\tpnpm-lock.yaml\n')
          : args[0] === 'show'
            ? ok('importers:\n')
            : undefined,
    },
    {
      name: 'hook target without hook source',
      override: args =>
        args[0] === '-c' && args[2] === 'diff-tree'
          ? ok(
              'R100\tsrc/a.mts\t.claude/hooks/vowen/new-hook/index.mts\nM\tpnpm-lock.yaml\n',
            )
          : args[0] === 'show'
            ? ok('importers:\n  .claude/hooks/vowen/new-hook:\n')
            : args[0] === 'cat-file'
              ? fail(1)
              : undefined,
    },
    {
      name: 'old file still exists or lock still has old importer',
      override: args =>
        args[0] === '-c' && args[2] === 'diff-tree'
          ? ok(
              'R100\t.claude/hooks/vowen/old-hook/index.mts\t.claude/hooks/vowen/new-hook/index.mts\nM\tpnpm-lock.yaml\n',
            )
          : args[0] === 'show'
            ? ok(
                'importers:\n  .claude/hooks/vowen/old-hook:\n  .claude/hooks/vowen/new-hook:\n',
              )
            : args[0] === 'cat-file'
              ? ok('')
              : undefined,
    },
  ]

  for (const item of rejectionCases) {
    const res = await landWorktreeQueue({
      deadline: Date.now() + 10_000,
      entries: [makeEntry(dirs.candidate)],
      fix: false,
      primaryPath: dirs.primary,
      repoRoot: dirs.primary,
      run: createBaseRunner(dirs, args => item.override(args)),
      target,
    })
    assert.equal(res.plans[0]!.status, 'planned', item.name)
  }

  // 3. Deadline triggers mid-hasAlreadyAppliedVowenRenames (after diff-tree and after show)
  let now = 1000
  t.mock.method(Date, 'now', () => now)
  const deadlineAfterDiffTree = await landWorktreeQueue({
    deadline: 5000,
    entries: [makeEntry(dirs.candidate)],
    fix: false,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, args => {
      if (args[0] === '-c' && args[2] === 'diff-tree') {
        now = 6000
        return ok('R100\tsrc/a.mts\tsrc/b.mts\nM\tpnpm-lock.yaml\n')
      }
      return undefined
    }),
    target,
  })
  assert.equal(deadlineAfterDiffTree.plans[0]!.status, 'planned')

  now = 1000
  const deadlineAfterShow = await landWorktreeQueue({
    deadline: 5000,
    entries: [makeEntry(dirs.candidate)],
    fix: false,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, args => {
      if (args[0] === '-c' && args[2] === 'diff-tree') {
        return ok('R100\tsrc/a.mts\tsrc/b.mts\nM\tpnpm-lock.yaml\n')
      }
      if (args[0] === 'show') {
        now = 6000
        return ok('importers:\n')
      }
      return undefined
    }),
    target,
  })
  assert.equal(deadlineAfterShow.plans[0]!.status, 'planned')
})

test('landSource handles success, target-tree-equal no-op, conflicts, invariants, and post-land errors', async t => {
  const dirs = createFixtureDirs(t)
  const target = makeTarget()

  // 1. Successful land updates target sha for subsequent entries
  const cand2 = path.join(dirs.root, 'candidate2')
  mkdirSync(cand2)
  let currentTargetSha = SHA_BASE
  mockState.executeLandHandler = async (_repoDir, plan, options) => {
    const tip = SHA_TIP
    await options?.onPrepared?.({ baseSha: plan.expectedBaseSha!, tip })
    currentTargetSha = tip
    return tip
  }
  const landed = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.primary), makeEntry(dirs.candidate)],
    fix: true,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, args => {
      if (args[0] === 'rev-parse' && args[2] === `${target.ref}^{commit}`) {
        return ok(currentTargetSha)
      }
      return undefined
    }),
    target,
  })
  assert.equal(landed.cleanupAllowed, true)
  assert.equal(landed.target.sha, SHA_TIP)
  assert.equal(landed.plans[0]!.status, 'landed')
  assert.equal(landed.plans[0]!.tip, SHA_TIP)

  // 2. targetTree === expectedTree returns target.sha without calling executeLand
  let executeCalled = false
  mockState.executeLandHandler = async () => {
    executeCalled = true
    return SHA_TIP
  }
  const sameTree = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: true,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, args =>
      args[0] === 'rev-parse' && args[2] === `${SHA_BASE}^{tree}`
        ? ok(SHA_TREE_LAND)
        : undefined,
    ),
    target,
  })
  assert.equal(executeCalled, false)
  assert.equal(sameTree.plans[0]!.status, 'landed')
  assert.equal(sameTree.plans[0]!.tip, SHA_BASE)

  // 3. expectedTree conflict -> WorktreeLandingConflict keeps cleanupAllowed true & continues
  const conflictRes = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate), makeEntry(cand2, { head: SHA_C1 })],
    fix: true,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, (args, cwd) => {
      if (args[0] === 'merge-tree' && cwd === dirs.primary) {
        return fail(1)
      }
      if (args[0] === 'rev-parse' && args[2] === 'HEAD' && cwd === cand2) {
        return ok(SHA_C1)
      }
      return undefined
    }),
    target,
  })
  assert.equal(conflictRes.cleanupAllowed, true)
  assert.equal(conflictRes.plans.length, 2)
  assert.match(
    conflictRes.errors[0]!,
    /source changes conflict with the target/,
  )

  // 4. LandConflictError from executeLand -> keeps cleanupAllowed true & continues
  mockState.executeLandHandler = async () => {
    throw new LandConflictError('cherry-pick conflict')
  }
  const landConflictRes = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate), makeEntry(cand2, { head: SHA_C1 })],
    fix: true,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, (args, cwd) => {
      if (args[0] === 'rev-parse' && args[2] === 'HEAD' && cwd === cand2) {
        return ok(SHA_C1)
      }
      return undefined
    }),
    target,
  })
  assert.equal(landConflictRes.cleanupAllowed, true)
  assert.equal(landConflictRes.plans.length, 2)

  // 5. expectedTree unverified (firstParent fails, merge-tree code 2, and deadline)
  for (const override of [
    (args: readonly string[]) =>
      args[0] === 'rev-parse' && args[2] === `${SHA_C1}^` ? fail(1) : undefined,
    (args: readonly string[]) =>
      args[0] === 'merge-tree' ? fail(2) : undefined,
  ]) {
    const unverified = await landWorktreeQueue({
      deadline: Date.now() + 10_000,
      entries: [makeEntry(dirs.candidate)],
      fix: true,
      primaryPath: dirs.primary,
      repoRoot: dirs.primary,
      run: createBaseRunner(dirs, override),
      target,
    })
    assert.equal(unverified.cleanupAllowed, false)
    assert.match(
      unverified.errors[0]!,
      /landing tree could not be independently prepared/,
    )
  }

  let now = 1000
  t.mock.method(Date, 'now', () => now)
  const expectedTreeDeadline = await landWorktreeQueue({
    deadline: 5000,
    entries: [makeEntry(dirs.candidate)],
    fix: true,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, args => {
      if (args[0] === 'rev-parse' && args[2] === `${SHA_C1}^`) {
        // inspectSource calls hasAlreadyAppliedVowenRenames first, then landSource calls expectedTree
        return ok(SHA_BASE)
      }
      if (args[0] === 'show') {
        return fail(1)
      }
      if (args[0] === 'rev-parse' && args[2] === `${target.ref}^{commit}`) {
        // Bumps clock after readTargetSha in landSource so expectedTree sees deadline
        now = 6000
        return ok(SHA_BASE)
      }
      return undefined
    }),
    target,
  })
  assert.equal(expectedTreeDeadline.cleanupAllowed, false)
  assert.match(
    expectedTreeDeadline.errors[0]!,
    /landing tree could not be independently prepared/,
  )
})

test('landSource invariant errors, onPrepared checks, and post-landing verification', async t => {
  const dirs = createFixtureDirs(t)
  const target = makeTarget()

  // 1. holderInspection.problem inside landSource (primary status fails on 2nd call)
  let primaryStatusCalls = 0
  const holderFailInLand = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: true,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, (args, cwd) => {
      if (args[0] === 'status' && cwd === dirs.primary) {
        primaryStatusCalls += 1
        return primaryStatusCalls === 1 ? ok('') : fail(1)
      }
      return undefined
    }),
    target,
  })
  assert.equal(holderFailInLand.cleanupAllowed, false)
  assert.match(
    holderFailInLand.errors[0]!,
    /target checkout status could not be verified/,
  )

  // 2. target moved before landing, then restored when catch checks readTargetSha
  let targetRefCalls = 0
  const targetMovedBefore = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: true,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, args => {
      if (args[0] === 'rev-parse' && args[2] === `${target.ref}^{commit}`) {
        targetRefCalls += 1
        return ok(targetRefCalls === 1 ? SHA_C2 : SHA_BASE)
      }
      return undefined
    }),
    target,
  })
  assert.equal(targetMovedBefore.cleanupAllowed, false)
  assert.match(
    targetMovedBefore.errors[0]!,
    /local target moved before landing/,
  )

  // 3. target changed after unsuccessful landing -> extra error + break
  mockState.executeLandHandler = async () => {
    throw new LandConflictError('conflict')
  }
  const targetChangedAfter = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: true,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, args => {
      if (args[0] === 'rev-parse' && args[2] === `${target.ref}^{commit}`) {
        targetRefCalls += 1
        return ok(targetRefCalls === 1 ? SHA_BASE : SHA_C2)
      }
      return undefined
    }),
    target,
  })
  assert.equal(targetChangedAfter.cleanupAllowed, false)
  assert.match(
    targetChangedAfter.errors[1]!,
    /local target changed after an unsuccessful landing/,
  )

  // 4. onPrepared checks: baseSha mismatch and sourceSafety failure
  mockState.executeLandHandler = async (_repoDir, _plan, options) => {
    await options?.onPrepared?.({ baseSha: SHA_C2, tip: SHA_TIP })
    return SHA_TIP
  }
  const badBase = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: true,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs),
    target,
  })
  assert.equal(badBase.cleanupAllowed, false)
  assert.match(
    badBase.errors[0]!,
    /prepared landing failed its target, tree, or source checks/,
  )

  let lsofCount = 0
  mockState.executeLandHandler = async (_repoDir, plan, options) => {
    await options?.onPrepared?.({
      baseSha: plan.expectedBaseSha!,
      tip: SHA_TIP,
    })
    return SHA_TIP
  }
  const onPreparedSafety = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: true,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs, (_args, _cwd, command) => {
      if (command === 'lsof') {
        lsofCount += 1
        return lsofCount === 3 ? ok(`n${dirs.candidate}\0`) : fail(1)
      }
      return undefined
    }),
    target,
  })
  assert.equal(onPreparedSafety.cleanupAllowed, false)
  assert.match(
    onPreparedSafety.errors[0]!,
    /prepared landing failed its target, tree, or source checks/,
  )

  // 5. post-landing verification fails -> generic Error -> integrity check failed
  mockState.executeLandHandler = async (_repoDir, plan, options) => {
    await options?.onPrepared?.({
      baseSha: plan.expectedBaseSha!,
      tip: SHA_TIP,
    })
    // Notice target ref in runner still returns SHA_BASE instead of SHA_TIP!
    return SHA_TIP
  }
  const postLandFail = await landWorktreeQueue({
    deadline: Date.now() + 10_000,
    entries: [makeEntry(dirs.candidate)],
    fix: true,
    primaryPath: dirs.primary,
    repoRoot: dirs.primary,
    run: createBaseRunner(dirs),
    target,
  })
  assert.equal(postLandFail.cleanupAllowed, false)
  assert.match(
    postLandFail.errors[0]!,
    /post-landing target, tree, or source verification failed/,
  )
  assert.equal(
    postLandFail.errors[1],
    'landing integrity check failed; stopping writes',
  )
})
