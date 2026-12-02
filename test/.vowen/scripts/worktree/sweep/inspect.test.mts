import assert from 'node:assert/strict'
import {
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

import type { WorktreeEntry } from '../../../../../.vowen/scripts/worktree/policy.mts'
import type {
  WorktreeCommand,
  WorktreeSafetyConfig,
} from '../../../../../.vowen/scripts/worktree/safety.mts'
import {
  inspectWorktree,
  type WorktreeInspection,
} from '../../../../../.vowen/scripts/worktree/sweep/inspect.mts'

const SHA_HEAD = '1111111111111111111111111111111111111111'
const SHA_TARGET = '2222222222222222222222222222222222222222'
const SHA_BLOB = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'

function createTempDirs(t: test.TestContext): {
  candidatePath: string
  primaryPath: string
  repoRoot: string
  root: string
} {
  const root = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-worktree-inspect-')),
  )
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const primaryPath = path.join(root, 'primary')
  const candidatePath = path.join(root, 'candidate')
  mkdirSync(primaryPath, { recursive: true })
  mkdirSync(candidatePath, { recursive: true })
  return { candidatePath, primaryPath, repoRoot: primaryPath, root }
}

function makeConfig(
  dirs: { candidatePath: string; primaryPath: string; repoRoot: string },
  overrides: Partial<WorktreeInspection> = {},
): WorktreeInspection {
  const entry: WorktreeEntry = overrides.entry ?? {
    branch: 'feat',
    head: SHA_HEAD,
    locked: false,
    path: dirs.candidatePath,
    prunable: false,
  }
  const run: WorktreeCommand =
    overrides.run ??
    (async args => {
      if (args[0] === 'status') {
        return { code: 0, stderr: '', stdout: '' }
      }
      if (args[0] === 'rev-parse' && args[2] === 'HEAD') {
        return { code: 0, stderr: '', stdout: `${SHA_HEAD}\n` }
      }
      if (args[0] === 'merge-base' && args[1] === '--is-ancestor') {
        return { code: 0, stderr: '', stdout: '' }
      }
      if (args[0] === 'log') {
        return { code: 0, stderr: '', stdout: '1\n' }
      }
      return { code: 1, stderr: '', stdout: '' }
    })

  return {
    deadline: Date.now() + 60_000,
    entry,
    inspect: async () => undefined,
    inspectSafety: false,
    primaryPath: dirs.primaryPath,
    remove: async () => ({ removed: false, reason: 'unused' }),
    repoRoot: dirs.repoRoot,
    retainedPaths: [],
    run,
    staleDays: 0,
    targetRef: 'refs/heads/main',
    ...overrides,
  }
}

test('inspectWorktree keeps protected target, primary, locked, prunable, and current worktrees', async t => {
  const dirs = createTempDirs(t)

  assert.deepEqual(
    await inspectWorktree(
      makeConfig(dirs, {
        entry: {
          branch: 'main',
          head: SHA_HEAD,
          locked: false,
          path: dirs.candidatePath,
          prunable: false,
        },
      }),
    ),
    {
      entry: {
        branch: 'main',
        head: SHA_HEAD,
        locked: false,
        path: dirs.candidatePath,
        prunable: false,
      },
      keep: 'target',
    },
  )

  const primaryEntry: WorktreeEntry = {
    branch: 'main',
    head: SHA_HEAD,
    locked: false,
    path: dirs.primaryPath,
    prunable: false,
  }
  assert.equal(
    (await inspectWorktree(makeConfig(dirs, { entry: primaryEntry }))).keep,
    'primary',
  )

  const lockedEntry: WorktreeEntry = {
    branch: 'feat',
    head: SHA_HEAD,
    locked: true,
    path: dirs.candidatePath,
    prunable: false,
  }
  assert.equal(
    (await inspectWorktree(makeConfig(dirs, { entry: lockedEntry }))).keep,
    'locked',
  )

  const prunableEntry: WorktreeEntry = {
    branch: 'feat',
    head: SHA_HEAD,
    locked: false,
    path: dirs.candidatePath,
    prunable: true,
  }
  assert.equal(
    (await inspectWorktree(makeConfig(dirs, { entry: prunableEntry }))).keep,
    'prunable',
  )

  t.mock.method(process, 'cwd', () => dirs.candidatePath)
  assert.equal((await inspectWorktree(makeConfig(dirs))).keep, 'current')
})

test('inspectWorktree handles status failures, dirty status, and HEAD verification', async t => {
  const dirs = createTempDirs(t)

  const statusFailed = await inspectWorktree(
    makeConfig(dirs, {
      run: async () => ({ code: 1, stderr: 'err', stdout: '' }),
    }),
  )
  assert.equal(statusFailed.keep, 'unverified')

  const dirty = await inspectWorktree(
    makeConfig(dirs, {
      run: async args =>
        args[0] === 'status'
          ? { code: 0, stderr: '', stdout: ' M file.txt\0' }
          : { code: 0, stderr: '', stdout: `${SHA_HEAD}\n` },
    }),
  )
  assert.equal(dirty.keep, 'dirty')

  const headFailed = await inspectWorktree(
    makeConfig(dirs, {
      run: async args =>
        args[0] === 'status'
          ? { code: 0, stderr: '', stdout: '' }
          : { code: 1, stderr: '', stdout: '' },
    }),
  )
  assert.equal(headFailed.keep, 'unverified')

  const headMismatch = await inspectWorktree(
    makeConfig(dirs, {
      run: async args =>
        args[0] === 'status'
          ? { code: 0, stderr: '', stdout: '' }
          : { code: 0, stderr: '', stdout: `${SHA_TARGET}\n` },
    }),
  )
  assert.equal(headMismatch.keep, 'unverified')

  const missingEntryHead = await inspectWorktree(
    makeConfig(dirs, {
      entry: {
        branch: 'feat',
        head: undefined,
        locked: false,
        path: dirs.candidatePath,
        prunable: false,
      },
      run: async args =>
        args[0] === 'status'
          ? { code: 0, stderr: '', stdout: '' }
          : { code: 0, stderr: '', stdout: `${SHA_HEAD}\n` },
    }),
  )
  assert.equal(missingEntryHead.keep, 'unverified')
})

test('inspectWorktree checks retained files and validates matching vs mismatched status', async t => {
  const dirs = createTempDirs(t)
  writeFileSync(path.join(dirs.candidatePath, 'keep.txt'), 'kept\n')

  const retainedFailure = makeConfig(dirs, {
    reconcileRetainedPaths: ['keep.txt'],
    run: async () => ({ code: 1, stderr: 'boom', stdout: '' }),
  })
  assert.equal((await inspectWorktree(retainedFailure)).keep, 'unverified')
  assert.equal(
    retainedFailure.retainedReason,
    'worktree HEAD or retained branch could not be pinned',
  )

  const makeRetainedRunner = (secondStatusStdout: string): WorktreeCommand => {
    let statusCalls = 0
    return async args => {
      if (args[0] === 'rev-parse' && args[2] === 'HEAD^{commit}') {
        return { code: 0, stderr: '', stdout: `${SHA_HEAD}\n` }
      }
      if (args[0] === 'rev-parse' && args[2] === '--quiet') {
        return { code: 0, stderr: '', stdout: `${SHA_TARGET}\n` }
      }
      if (args[0] === 'status') {
        statusCalls += 1
        return {
          code: 0,
          stderr: '',
          stdout: statusCalls === 1 ? '?? keep.txt\0' : secondStatusStdout,
        }
      }
      if (args.includes('ls-tree')) {
        return {
          code: 0,
          stderr: '',
          stdout: `100644 blob ${SHA_BLOB}\tkeep.txt\0`,
        }
      }
      if (args[0] === 'hash-object') {
        return { code: 0, stderr: '', stdout: `${SHA_BLOB}\n` }
      }
      if (args.includes('check-attr')) {
        return {
          code: 0,
          stderr: '',
          stdout: 'keep.txt\0filter\0unspecified\0',
        }
      }
      if (args[0] === 'rev-parse' && args[2] === 'HEAD') {
        return { code: 0, stderr: '', stdout: `${SHA_HEAD}\n` }
      }
      if (args[0] === 'merge-base') {
        return { code: 0, stderr: '', stdout: '' }
      }
      return { code: 1, stderr: '', stdout: '' }
    }
  }

  const mismatchedStatusConfig = makeConfig(dirs, {
    reconcileRetainedPaths: ['keep.txt'],
    run: makeRetainedRunner('?? keep.txt\0?? extra.txt\0'),
  })
  assert.equal(
    (await inspectWorktree(mismatchedStatusConfig)).keep,
    'unverified',
  )
  assert.equal(
    mismatchedStatusConfig.retainedReason,
    'tracked dirt or unselected untracked content is present',
  )

  const trackedDirtStatusConfig = makeConfig(dirs, {
    reconcileRetainedPaths: ['keep.txt'],
    run: makeRetainedRunner(' M keep.txt\0'),
  })
  assert.equal(
    (await inspectWorktree(trackedDirtStatusConfig)).keep,
    'unverified',
  )

  let capturedSafetyConfig: WorktreeSafetyConfig | undefined
  const matchedConfig = makeConfig(dirs, {
    inspect: async safetyConfig => {
      capturedSafetyConfig = safetyConfig
      return undefined
    },
    inspectSafety: true,
    reconcileRetainedPaths: ['keep.txt'],
    retainedPaths: ['keep.txt'],
    run: makeRetainedRunner('?? keep.txt\0'),
  })
  const matchedVerdict = await inspectWorktree(matchedConfig)
  assert.equal(matchedVerdict.keep, undefined)
  assert.deepEqual(capturedSafetyConfig?.pendingUntrackedPaths, ['keep.txt'])
})

test('inspectWorktree evaluates ancestry, landed fallback, unmerged, unverified, and discardReviewed', async t => {
  const dirs = createTempDirs(t)

  const mergeBaseError = await inspectWorktree(
    makeConfig(dirs, {
      run: async args => {
        if (args[0] === 'status') {
          return { code: 0, stderr: '', stdout: '' }
        }
        if (args[0] === 'rev-parse' && args[2] === 'HEAD') {
          return { code: 0, stderr: '', stdout: `${SHA_HEAD}\n` }
        }
        if (args[0] === 'merge-base') {
          return { code: 2, stderr: 'bad ref', stdout: '' }
        }
        return { code: 1, stderr: '', stdout: '' }
      },
    }),
  )
  assert.equal(mergeBaseError.keep, 'unverified')

  const landedUnverified = await inspectWorktree(
    makeConfig(dirs, {
      run: async args => {
        if (args[0] === 'status') {
          return { code: 0, stderr: '', stdout: '' }
        }
        if (args[0] === 'rev-parse' && args[2] === 'HEAD') {
          return { code: 0, stderr: '', stdout: `${SHA_HEAD}\n` }
        }
        if (args[0] === 'merge-base') {
          return {
            code: args[2] === SHA_HEAD ? 1 : 0,
            stderr: '',
            stdout: '',
          }
        }
        return { code: 1, stderr: 'cannot resolve target', stdout: '' }
      },
    }),
  )
  assert.equal(landedUnverified.keep, 'unverified')

  const unlanded = await inspectWorktree(
    makeConfig(dirs, {
      run: async args => {
        if (args[0] === 'status') {
          return { code: 0, stderr: '', stdout: '' }
        }
        if (args[0] === 'rev-parse' && args[2] === 'HEAD') {
          return { code: 0, stderr: '', stdout: `${SHA_HEAD}\n` }
        }
        if (args[0] === 'merge-base') {
          return {
            code: args[2] === SHA_HEAD ? 1 : 0,
            stderr: '',
            stdout: '',
          }
        }
        if (args[0] === 'rev-parse' && args[2] === 'refs/heads/main^{commit}') {
          return { code: 0, stderr: '', stdout: `${SHA_TARGET}\n` }
        }
        if (args[0] === 'rev-parse' && args[1] === '--is-shallow-repository') {
          return { code: 0, stderr: '', stdout: 'false\n' }
        }
        if (args[0] === 'rev-list') {
          return {
            code: 0,
            stderr: '',
            stdout: `${SHA_HEAD} ${SHA_TARGET}\n`,
          }
        }
        if (args[0] === 'rev-parse' && args[2] === `${SHA_TARGET}^{tree}`) {
          return { code: 0, stderr: '', stdout: `${SHA_BLOB}\n` }
        }
        if (args[0] === 'merge-tree') {
          return {
            code: 0,
            stderr: '',
            stdout: 'cccccccccccccccccccccccccccccccccccccccc\n',
          }
        }
        return { code: 1, stderr: '', stdout: '' }
      },
    }),
  )
  assert.equal(unlanded.keep, 'unmerged')

  let capturedSafety: WorktreeSafetyConfig | undefined
  const discardReviewed = await inspectWorktree(
    makeConfig(dirs, {
      discardReviewed: true,
      inspect: async safetyConfig => {
        capturedSafety = safetyConfig
        return 'active'
      },
      inspectSafety: true,
      run: async args => {
        if (args[0] === 'status') {
          return { code: 0, stderr: '', stdout: ' M dirty.txt\0' }
        }
        if (args[0] === 'rev-parse' && args[2] === 'HEAD') {
          return { code: 0, stderr: '', stdout: `${SHA_HEAD}\n` }
        }
        return { code: 1, stderr: '', stdout: '' }
      },
    }),
  )
  assert.equal(discardReviewed.keep, 'active')
  assert.equal(capturedSafety?.allowReviewedDiscard, true)
  assert.equal(capturedSafety?.allowUnclassifiedIgnoredContent, true)
  assert.equal(capturedSafety?.pendingUntrackedPaths, undefined)
})

test('inspectWorktree enforces staleDays age threshold and safety toggle', async t => {
  const dirs = createTempDirs(t)
  const nowSeconds = Math.floor(Date.now() / 1000)

  const tooFresh = await inspectWorktree(
    makeConfig(dirs, {
      run: async args => {
        if (args[0] === 'status') {
          return { code: 0, stderr: '', stdout: '' }
        }
        if (args[0] === 'rev-parse' && args[2] === 'HEAD') {
          return { code: 0, stderr: '', stdout: `${SHA_HEAD}\n` }
        }
        if (args[0] === 'merge-base') {
          return { code: 0, stderr: '', stdout: '' }
        }
        if (args[0] === 'log') {
          return { code: 0, stderr: '', stdout: `${nowSeconds - 60}\n` }
        }
        return { code: 1, stderr: '', stdout: '' }
      },
      staleDays: 5,
    }),
  )
  assert.equal(tooFresh.keep, 'too-fresh')

  const staleAndSafe = await inspectWorktree(
    makeConfig(dirs, {
      inspectSafety: false,
      run: async args => {
        if (args[0] === 'status') {
          return { code: 0, stderr: '', stdout: '' }
        }
        if (args[0] === 'rev-parse' && args[2] === 'HEAD') {
          return { code: 0, stderr: '', stdout: `${SHA_HEAD}\n` }
        }
        if (args[0] === 'merge-base') {
          return { code: 0, stderr: '', stdout: '' }
        }
        if (args[0] === 'log') {
          return {
            code: 0,
            stderr: '',
            stdout: `${nowSeconds - 10 * 86_400}\n`,
          }
        }
        return { code: 1, stderr: '', stdout: '' }
      },
      staleDays: 5,
    }),
  )
  assert.equal(staleAndSafe.keep, undefined)
})
