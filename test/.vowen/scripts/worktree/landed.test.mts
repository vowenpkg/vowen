import assert from 'node:assert/strict'
import test from 'node:test'

import {
  hasShallowCommitAncestry,
  inspectLandedWorktree,
} from '../../../../.vowen/scripts/worktree/landed.mts'
import type { LandedWorktreeConfig } from '../../../../.vowen/scripts/worktree/landed.mts'
import type {
  WorktreeCommand,
  WorktreeCommandResult,
} from '../../../../.vowen/scripts/worktree/safety.mts'

const HEAD = '1111111111111111111111111111111111111111'
const PARENT_1 = '2222222222222222222222222222222222222222'
const TARGET_COMMIT = '3333333333333333333333333333333333333333'
const TARGET_TREE = '4444444444444444444444444444444444444444'
const OTHER_TREE = '5555555555555555555555555555555555555555'
const ROOT_1 = '6666666666666666666666666666666666666666'
const ROOT_2 = '7777777777777777777777777777777777777777'
const SHALLOW_PARENT_1 = '8888888888888888888888888888888888888888'
const SHALLOW_PARENT_2 = '9999999999999999999999999999999999999999'
const TARGET_CHILD = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const BLOB_A = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
const BLOB_B = 'cccccccccccccccccccccccccccccccccccccccc'
const BLOB_C = 'dddddddddddddddddddddddddddddddddddddddd'
const COMMIT_2 = 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'

const SOURCE_DIFF_1 = `:100644 100644 ${BLOB_A} ${BLOB_B} M\tsrc/a.ts\n`
const SOURCE_DIFF_2 = `:100644 100644 ${BLOB_B} ${BLOB_C} M\tsrc/b.ts\n`
const REVERT_DIFF_1 = `:100644 100644 ${BLOB_B} ${BLOB_A} M\tsrc/a.ts\n`

function hexId(index: number): string {
  return index.toString(16).padStart(40, '0')
}

function makeConfig(
  run: WorktreeCommand,
  deadline = Date.now() + 60_000,
): LandedWorktreeConfig {
  return {
    deadline,
    head: HEAD,
    repoRoot: '/tmp/repo',
    run,
    targetRef: 'refs/heads/main',
  }
}

function ok(stdout = ''): WorktreeCommandResult {
  return { code: 0, stderr: '', stdout }
}

function fail(code = 1, stderr = 'fail', stdout = ''): WorktreeCommandResult {
  return { code, stderr, stdout }
}

function makeShallowConfig(
  handlers: {
    onCommit?: (root: string) => WorktreeCommandResult
    onMergeBase?: (parent: string) => WorktreeCommandResult
    onRevList?: () => WorktreeCommandResult
    onRevParse?: () => WorktreeCommandResult
    onSize?: () => WorktreeCommandResult
  },
  deadline = 10_000,
): LandedWorktreeConfig {
  return makeConfig(async args => {
    if (args[0] === 'rev-parse') {
      return handlers.onRevParse ? handlers.onRevParse() : ok('true')
    }
    if (args[0] === 'rev-list') {
      return handlers.onRevList ? handlers.onRevList() : ok(`${ROOT_1}\n`)
    }
    if (args[0] === 'cat-file' && args[1] === '-s') {
      return handlers.onSize ? handlers.onSize() : ok('128\n')
    }
    if (args[0] === 'cat-file' && args[1] === 'commit') {
      return handlers.onCommit ? handlers.onCommit(args[2]!) : ok('')
    }
    if (args[0] === 'merge-base') {
      return handlers.onMergeBase ? handlers.onMergeBase(args[3]!) : fail()
    }
    return fail()
  }, deadline)
}

function makeTargetTreeConfig(
  handlers: {
    isShallow?: () => WorktreeCommandResult
    onMergeBase?: () => WorktreeCommandResult
    onMergeTree?: (args: readonly string[]) => WorktreeCommandResult
    onRevList?: () => WorktreeCommandResult
    onTargetTree?: () => WorktreeCommandResult
  },
  deadline?: number,
): LandedWorktreeConfig {
  return makeConfig(async args => {
    if (args[0] === 'rev-parse' && args[2] === 'refs/heads/main^{commit}') {
      return ok(`${TARGET_COMMIT}\n`)
    }
    if (args[0] === 'rev-parse' && args[1] === '--is-shallow-repository') {
      return handlers.isShallow ? handlers.isShallow() : ok('false')
    }
    if (args[0] === 'rev-list') {
      return handlers.onRevList
        ? handlers.onRevList()
        : ok(`${HEAD} ${PARENT_1}\n`)
    }
    if (args[0] === 'rev-parse' && args[2] === `${TARGET_COMMIT}^{tree}`) {
      return handlers.onTargetTree
        ? handlers.onTargetTree()
        : ok(`${TARGET_TREE}\n`)
    }
    if (args[0] === 'merge-base') {
      return handlers.onMergeBase ? handlers.onMergeBase() : fail()
    }
    if (args[0] === 'merge-tree') {
      return handlers.onMergeTree ? handlers.onMergeTree(args) : fail()
    }
    return fail()
  }, deadline)
}

function defaultHistoricalDiff(sha: string): WorktreeCommandResult {
  if (sha === HEAD || sha === TARGET_COMMIT) {
    return ok(SOURCE_DIFF_1)
  }
  if (sha === COMMIT_2 || sha === TARGET_CHILD) {
    return ok(SOURCE_DIFF_2)
  }
  return fail()
}

function makeHistoricalConfig(
  options: {
    deadline?: number
    onDiff?: (parent: string, sha: string) => WorktreeCommandResult
    targetHistory?: WorktreeCommandResult
  } = {},
): LandedWorktreeConfig {
  return makeConfig(async args => {
    if (args[0] === 'rev-parse' && args[2] === 'refs/heads/main^{commit}') {
      return ok(`${TARGET_COMMIT}\n`)
    }
    if (args[0] === 'rev-parse' && args[1] === '--is-shallow-repository') {
      return ok('false')
    }
    if (args[0] === 'rev-parse' && args[2] === `${TARGET_COMMIT}^{tree}`) {
      return ok(`${TARGET_TREE}\n`)
    }
    if (args[0] === 'merge-base') {
      return fail()
    }
    if (args[0] === 'merge-tree') {
      return fail(1, 'CONFLICT')
    }
    if (args[0] === 'rev-list') {
      if (args.includes('--first-parent')) {
        return (
          options.targetHistory ??
          ok(`${TARGET_COMMIT} ${TARGET_CHILD}\n${TARGET_CHILD} ${PARENT_1}\n`)
        )
      }
      return ok(`${HEAD} ${COMMIT_2}\n${COMMIT_2} ${PARENT_1}\n`)
    }
    if (args.includes('diff-tree')) {
      const parent = args.at(-3)!
      const sha = args.at(-2)!
      return options.onDiff
        ? options.onDiff(parent, sha)
        : defaultHistoricalDiff(sha)
    }
    return fail()
  }, options.deadline)
}

test('hasShallowCommitAncestry handles deadlines, non-shallow repos, root limits, and commit size checks', async t => {
  let now = 1000
  t.mock.method(Date, 'now', () => now)

  assert.equal(
    await hasShallowCommitAncestry(makeConfig(async () => ok('true'), 1000)),
    false,
  )

  assert.equal(
    await hasShallowCommitAncestry(makeConfig(async () => fail(), 10_000)),
    false,
  )
  assert.equal(
    await hasShallowCommitAncestry(makeConfig(async () => ok('false'), 10_000)),
    false,
  )

  const expiresOnShallow = makeShallowConfig({
    onRevParse: () => {
      now = 20_000
      return ok('true')
    },
  })
  assert.equal(await hasShallowCommitAncestry(expiresOnShallow), false)
  now = 1000

  const revListFails = makeShallowConfig({
    onRevList: () => fail(),
  })
  assert.equal(await hasShallowCommitAncestry(revListFails), false)

  const tooManyRoots = makeShallowConfig({
    onRevList: () =>
      ok(`${Array.from({ length: 201 }, (_, i) => hexId(i + 1)).join('\n')}\n`),
  })
  assert.equal(await hasShallowCommitAncestry(tooManyRoots), false)

  const expiresInRootLoop = makeShallowConfig({
    onRevList: () => {
      now = 20_000
      return ok(`${ROOT_1}\n`)
    },
  })
  assert.equal(await hasShallowCommitAncestry(expiresInRootLoop), false)
  now = 1000

  for (const badSize of [
    fail(),
    ok(''),
    ok('1.5'),
    ok('0'),
    ok(String(1024 * 1024 + 1)),
  ]) {
    const config = makeShallowConfig({
      onSize: () => badSize,
    })
    assert.equal(await hasShallowCommitAncestry(config), false)
  }

  const catFileCommitFails = makeShallowConfig({
    onCommit: () => fail(),
  })
  assert.equal(await hasShallowCommitAncestry(catFileCommitFails), false)

  // Commit body contains a spoofed `parent` line after the header separator, which must be ignored.
  const bodyParentIgnored = makeShallowConfig({
    onCommit: () => ok(`tree ${TARGET_TREE}\n\nparent ${SHALLOW_PARENT_1}\n`),
    onMergeBase: parent => {
      throw new Error(`unexpected merge-base for ${parent}`)
    },
  })
  assert.equal(await hasShallowCommitAncestry(bodyParentIgnored), false)
})

test('hasShallowCommitAncestry inspects unique parents, detects ancestors, and enforces caps', async t => {
  let now = 1000
  t.mock.method(Date, 'now', () => now)

  const mergeBaseCalls: string[] = []
  const foundConfig = makeShallowConfig({
    onCommit: root => {
      if (root === ROOT_1) {
        return ok(`tree ${TARGET_TREE}\nparent ${SHALLOW_PARENT_1}\n`)
      }
      return ok(
        `tree ${TARGET_TREE}\nparent ${SHALLOW_PARENT_1}\nparent ${SHALLOW_PARENT_2}`,
      )
    },
    onMergeBase: parent => {
      mergeBaseCalls.push(parent)
      return parent === SHALLOW_PARENT_2 ? ok('') : fail()
    },
    onRevList: () => ok(`${ROOT_1}\n${ROOT_2}\n`),
    onSize: () => ok('256\n'),
  })
  assert.equal(await hasShallowCommitAncestry(foundConfig), true)
  assert.deepEqual(mergeBaseCalls, [SHALLOW_PARENT_1, SHALLOW_PARENT_2])

  const expiresInParentLoop = makeShallowConfig({
    onCommit: () => {
      now = 20_000
      return ok(`tree ${TARGET_TREE}\nparent ${SHALLOW_PARENT_1}\n`)
    },
  })
  assert.equal(await hasShallowCommitAncestry(expiresInParentLoop), false)
  now = 1000

  const expiresAfterMergeBase = makeShallowConfig({
    onCommit: () => ok(`tree ${TARGET_TREE}\nparent ${SHALLOW_PARENT_1}\n`),
    onMergeBase: () => {
      now = 20_000
      return ok('')
    },
  })
  assert.equal(await hasShallowCommitAncestry(expiresAfterMergeBase), false)
  now = 1000

  const tooManyParents = makeShallowConfig({
    onCommit: () => {
      const parentHeaders = Array.from(
        { length: 201 },
        (_, i) => `parent ${hexId(i + 10)}`,
      ).join('\n')
      return ok(`tree ${TARGET_TREE}\n${parentHeaders}\n`)
    },
  })
  assert.equal(await hasShallowCommitAncestry(tooManyParents), false)
})

test('inspectLandedWorktree covers preflight, shallow ancestry, target tree, and aggregate proofs', async () => {
  assert.equal(
    await inspectLandedWorktree(makeConfig(async () => ok(''), Date.now() - 1)),
    'unverified',
  )

  assert.equal(
    await inspectLandedWorktree(makeConfig(async () => fail())),
    'unverified',
  )
  assert.equal(
    await inspectLandedWorktree(makeConfig(async () => ok('not-a-sha'))),
    'unverified',
  )

  const expiresOnTargetResolve = makeConfig(async () => {
    ;(expiresOnTargetResolve as { deadline: number }).deadline = Date.now() - 1
    return ok(`${TARGET_COMMIT}\n`)
  })
  assert.equal(
    await inspectLandedWorktree(expiresOnTargetResolve),
    'unverified',
  )

  const shallowLanded = makeConfig(async args => {
    if (args[0] === 'rev-parse' && args[2] === 'refs/heads/main^{commit}') {
      return ok(`${TARGET_COMMIT}\n`)
    }
    if (args[0] === 'rev-parse' && args[1] === '--is-shallow-repository') {
      return ok('true')
    }
    if (args[0] === 'rev-list') {
      return ok(`${ROOT_1}\n`)
    }
    if (args[0] === 'cat-file' && args[1] === '-s') {
      return ok('128\n')
    }
    if (args[0] === 'cat-file' && args[1] === 'commit') {
      return ok(`tree ${TARGET_TREE}\nparent ${SHALLOW_PARENT_1}\n`)
    }
    if (args[0] === 'merge-base') {
      return ok('')
    }
    return fail()
  })
  assert.equal(await inspectLandedWorktree(shallowLanded), 'landed')

  const expiresAfterShallow = makeTargetTreeConfig({
    isShallow: () => {
      ;(expiresAfterShallow as { deadline: number }).deadline = Date.now() - 1
      return ok('false')
    },
  })
  assert.equal(await inspectLandedWorktree(expiresAfterShallow), 'unverified')

  const emptyHistory = makeTargetTreeConfig({
    onRevList: () => ok(''),
  })
  assert.equal(await inspectLandedWorktree(emptyHistory), 'unverified')

  const badTargetTree = makeTargetTreeConfig({
    onTargetTree: () => ok('   '),
  })
  assert.equal(await inspectLandedWorktree(badTargetTree), 'unverified')

  const aggregateLanded = makeTargetTreeConfig({
    onMergeBase: () => ok(''),
    onMergeTree: () => ok(`${TARGET_TREE}\n`),
    onRevList: () => ok(`${HEAD} ${COMMIT_2}\n${COMMIT_2} ${PARENT_1}\n`),
  })
  assert.equal(await inspectLandedWorktree(aggregateLanded), 'landed')

  const aggregateUnlanded = makeTargetTreeConfig({
    onMergeBase: () => ok(''),
    onMergeTree: () => ok(`${OTHER_TREE}\n`),
  })
  assert.equal(await inspectLandedWorktree(aggregateUnlanded), 'unlanded')
})

test('inspectLandedWorktree covers per-commit target tree fallback and error cases', async () => {
  // Aggregate merge-base fails -> falls back to inspectCurrentTargetTree
  const mergeTreeError = makeTargetTreeConfig({
    onMergeBase: () => fail(),
    onMergeTree: () => fail(2),
  })
  assert.equal(await inspectLandedWorktree(mergeTreeError), 'unverified')

  // Aggregate merge-tree fails -> falls back to inspectCurrentTargetTree returning unlanded
  let mergeTreeCount = 0
  const fallbackUnlanded = makeTargetTreeConfig({
    onMergeBase: () => ok(''),
    onMergeTree: () => {
      mergeTreeCount += 1
      return mergeTreeCount === 1 ? fail(2) : ok(`${OTHER_TREE}\n`)
    },
  })
  assert.equal(await inspectLandedWorktree(fallbackUnlanded), 'unlanded')

  // Non-linear commits (root commit with 0 parents) -> aggregate skips, per-commit sees !parent -> unverified
  const rootCommitHistory = makeTargetTreeConfig({
    onRevList: () => ok(`${HEAD}\n`),
  })
  assert.equal(await inspectLandedWorktree(rootCommitHistory), 'unverified')

  // Non-linear (merge commit) where per-commit merge-tree matches TARGET_TREE returns unverified
  const nonLinearTreeMatches = makeTargetTreeConfig({
    onMergeTree: () => ok(`${TARGET_TREE}\n`),
    onRevList: () => ok(`${HEAD} ${PARENT_1} ${COMMIT_2}\n`),
  })
  assert.equal(await inspectLandedWorktree(nonLinearTreeMatches), 'unverified')

  // Deadline expires before inspectCurrentTargetTree loop iteration
  const expiresBeforePerCommit = makeTargetTreeConfig({
    onMergeBase: () => {
      ;(expiresBeforePerCommit as { deadline: number }).deadline =
        Date.now() - 1
      return fail()
    },
  })
  assert.equal(
    await inspectLandedWorktree(expiresBeforePerCommit),
    'unverified',
  )
})

test('inspectLandedWorktree covers historical landing inspection on merge conflicts', async t => {
  // Empty source manifest -> unverified
  assert.equal(
    await inspectLandedWorktree(
      makeHistoricalConfig({
        onDiff: (_parent, sha) => (sha === HEAD ? ok('') : ok(SOURCE_DIFF_2)),
      }),
    ),
    'unverified',
  )

  // Empty target history -> unverified
  assert.equal(
    await inspectLandedWorktree(
      makeHistoricalConfig({ targetHistory: ok('') }),
    ),
    'unverified',
  )

  // Missing target manifest -> unverified
  assert.equal(
    await inspectLandedWorktree(
      makeHistoricalConfig({
        onDiff: (_parent, sha) => {
          if (sha === HEAD) {
            return ok(SOURCE_DIFF_1)
          }
          if (sha === COMMIT_2) {
            return ok(SOURCE_DIFF_2)
          }
          return fail()
        },
      }),
    ),
    'unverified',
  )

  // Multi-commit historical match returns 'unverified' (because historical !== 'unlanded')
  assert.equal(
    await inspectLandedWorktree(
      makeHistoricalConfig({
        onDiff: (_parent, sha) => {
          if (sha === HEAD) {
            return ok(SOURCE_DIFF_1)
          }
          if (sha === COMMIT_2) {
            return ok(SOURCE_DIFF_2)
          }
          if (sha === TARGET_COMMIT) {
            return ok('')
          }
          if (sha === TARGET_CHILD) {
            return ok(SOURCE_DIFF_1)
          }
          return fail()
        },
        targetHistory: ok(
          `${TARGET_COMMIT} ${TARGET_CHILD}\n${TARGET_CHILD} ${ROOT_1}\n${ROOT_1} ${PARENT_1}\n`,
        ),
      }),
    ),
    'unverified',
  )

  // Complete match across all source commits returns 'unverified' (inspectHistoricalLanding returns 'landed')
  assert.equal(
    await inspectLandedWorktree(makeHistoricalConfig()),
    'unverified',
  )

  // Target commit restores source preimage -> 'unlanded'
  assert.equal(
    await inspectLandedWorktree(
      makeHistoricalConfig({
        onDiff: (_parent, sha) => {
          if (sha === HEAD) {
            return ok(SOURCE_DIFF_1)
          }
          if (sha === COMMIT_2) {
            return ok(SOURCE_DIFF_2)
          }
          if (sha === TARGET_COMMIT) {
            return ok(REVERT_DIFF_1)
          }
          return ok('')
        },
      }),
    ),
    'unlanded',
  )

  // Target history ends without matching all source manifests -> 'unlanded'
  assert.equal(
    await inspectLandedWorktree(
      makeHistoricalConfig({
        onDiff: (_parent, sha) => {
          if (sha === HEAD) {
            return ok(SOURCE_DIFF_1)
          }
          if (sha === COMMIT_2) {
            return ok(SOURCE_DIFF_2)
          }
          return ok('')
        },
      }),
    ),
    'unlanded',
  )

  // Deadline expires mid-historical-loop -> 'unverified'
  let histNow = 1000
  let expireAfterManifestCheck = false
  t.mock.method(Date, 'now', () => {
    const current = histNow
    if (expireAfterManifestCheck) {
      expireAfterManifestCheck = false
      histNow = 20_000
    }
    return current
  })

  const expiresInHistoricalLoop = makeHistoricalConfig({
    deadline: 10_000,
    onDiff: (_parent, sha) => {
      if (sha === TARGET_COMMIT) {
        expireAfterManifestCheck = true
      }
      return defaultHistoricalDiff(sha)
    },
  })
  assert.equal(
    await inspectLandedWorktree(expiresInHistoricalLoop),
    'unverified',
  )

  // Deadline expires right when sourceIndex === sourceManifests.length -> 'unverified'
  histNow = 1000
  expireAfterManifestCheck = false
  const expiresOnLastMatch = makeHistoricalConfig({
    deadline: 10_000,
    onDiff: (_parent, sha) => {
      if (sha === TARGET_CHILD) {
        histNow = 20_000
      }
      return defaultHistoricalDiff(sha)
    },
  })
  assert.equal(await inspectLandedWorktree(expiresOnLastMatch), 'unverified')
})
