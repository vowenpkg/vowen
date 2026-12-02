import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type {
  GitSyncOptions,
  GitSyncResult,
} from '../../../../.vowen/scripts/git/exec.mts'
import type { GitMutexOptions } from '../../../../.vowen/scripts/git/mutex.mts'

type RealGitSync = (
  args: readonly string[],
  options?: GitSyncOptions,
) => GitSyncResult

type RealAcquireMutex = (
  repoDir: string,
  options?: GitMutexOptions,
) => Promise<(() => Promise<void>) | undefined>

interface FastForwardMockState {
  gitHook?:
    | ((
        args: readonly string[],
        options: GitSyncOptions | undefined,
        realGitSync: RealGitSync,
      ) => GitSyncResult)
    | undefined
  mutexOverride?:
    | ((
        repoDir: string,
        options: GitMutexOptions | undefined,
        realAcquire: RealAcquireMutex,
      ) => Promise<(() => Promise<void>) | undefined>)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.fastForwardMocks')
const mockState: FastForwardMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const EXEC_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/git/exec.mts'),
).href
const MUTEX_URL = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/git/mutex.mts'),
).href

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:fast-forward-exec') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { gitSync as realGitSync } from ${JSON.stringify(EXEC_URL)}
          const state = globalThis[Symbol.for('vowen.test.fastForwardMocks')]
          export function gitSync(args, options) {
            if (state.gitHook) {
              return state.gitHook(args, options, realGitSync)
            }
            return realGitSync(args, options)
          }
        `,
      }
    }
    if (url === 'mock:fast-forward-mutex') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { acquireGitMutex as realAcquire } from ${JSON.stringify(MUTEX_URL)}
          const state = globalThis[Symbol.for('vowen.test.fastForwardMocks')]
          export async function acquireGitMutex(repoDir, options) {
            if (state.mutexOverride) {
              return state.mutexOverride(repoDir, options, realAcquire)
            }
            return realAcquire(repoDir, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/git/fast-forward.mts')) {
      if (specifier === './exec.mts') {
        return { shortCircuit: true, url: 'mock:fast-forward-exec' }
      }
      if (specifier === './mutex.mts') {
        return { shortCircuit: true, url: 'mock:fast-forward-mutex' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { fastForwardPreservingEdits } =
  await import('../../../../.vowen/scripts/git/fast-forward.mts')

function runGit(repoDir: string, args: string[]): string {
  const result = nodeSpawnSync('git', args, {
    cwd: repoDir,
    encoding: 'utf8',
  })
  assert.equal(
    result.status,
    0,
    `git ${args.join(' ')} failed: ${result.stderr}`,
  )
  return result.stdout.trim()
}

function createRepo(t: test.TestContext): string {
  const dir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-ff-repo-')),
  )
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  runGit(dir, ['init', '-b', 'main'])
  runGit(dir, ['config', 'user.email', 'test@example.com'])
  runGit(dir, ['config', 'user.name', 'Test User'])
  runGit(dir, ['config', 'commit.gpgsign', 'false'])
  runGit(dir, ['config', 'tag.gpgsign', 'false'])
  return dir
}

function commitFiles(
  repoDir: string,
  files: Record<string, string | { content: string; exec?: boolean }>,
  message: string,
): string {
  for (const [relPath, spec] of Object.entries(files)) {
    const absPath = path.join(repoDir, relPath)
    mkdirSync(path.dirname(absPath), { recursive: true })
    const content = typeof spec === 'string' ? spec : spec.content
    writeFileSync(absPath, content)
    if (typeof spec !== 'string' && spec.exec) {
      chmodSync(absPath, 0o755)
    }
  }
  runGit(repoDir, ['add', '-A'])
  runGit(repoDir, ['commit', '-m', message])
  return runGit(repoDir, ['rev-parse', 'HEAD'])
}

function cleanupRecoveryDirFromError(error: unknown): string | undefined {
  const message = error instanceof Error ? error.message : String(error)
  const match = /Edit recovery data: ([^\s]+)\./.exec(message)
  if (match?.[1]) {
    rmSync(match[1], { recursive: true, force: true })
  }
  return match?.[1]
}

test('fastForwardPreservingEdits throws when mutex cannot be acquired', async t => {
  const repoDir = createRepo(t)
  mockState.mutexOverride = async () => undefined
  t.after(() => {
    mockState.mutexOverride = undefined
  })

  await assert.rejects(
    () => fastForwardPreservingEdits(repoDir, 'HEAD'),
    /Another landing owns/,
  )
})

test('fastForwardPreservingEdits fast-forwards clean checkout with no edits or adoptions', async t => {
  const repoDir = createRepo(t)
  commitFiles(repoDir, { 'readme.txt': 'v1\n' }, 'base')
  runGit(repoDir, ['checkout', '-b', 'tip'])
  const tipSha = commitFiles(repoDir, { 'readme.txt': 'v2\n' }, 'tip')
  runGit(repoDir, ['checkout', 'main'])

  await fastForwardPreservingEdits(repoDir, tipSha)
  assert.equal(runGit(repoDir, ['rev-parse', 'HEAD']), tipSha)
  assert.equal(readFileSync(path.join(repoDir, 'readme.txt'), 'utf8'), 'v2\n')
})

test('fastForwardPreservingEdits preserves staged, unstaged, JSON-merged edits and adopts untracked files', async t => {
  const repoDir = createRepo(t)
  commitFiles(
    repoDir,
    {
      'clean.txt': 'base\n',
      'staged-matches-worktree.txt': 'line1\nline2\nline3\n',
      'superset.txt': 'top\nmiddle\nbottom\n',
      'worktree-only.txt': 'a\nb\nc\n',
      'already-merged-wt.txt': 'alpha\nbeta\ngamma\n',
      'settings.json': '{\n  "a": 1,\n  "b": 2\n}\n',
    },
    'base',
  )

  runGit(repoDir, ['checkout', '-b', 'tip'])
  const tipSha = commitFiles(
    repoDir,
    {
      'clean.txt': 'incoming\n',
      'staged-matches-worktree.txt': 'TOP\nline2\nline3\n',
      'superset.txt': 'INCOMING_TOP\nmiddle\nbottom\n',
      'worktree-only.txt': 'A_TIP\nb\nc\n',
      'already-merged-wt.txt': 'ALPHA_TIP\nbeta\ngamma\n',
      'settings.json': '{\n  "a": 10,\n  "b": 2\n}\n',
      'adopted-plain.txt': 'hello adopted\n',
      'adopted-exec.sh': { content: '#!/bin/sh\necho ok\n', exec: true },
      'already-indexed.txt': 'indexed content\n',
    },
    'tip',
  )
  runGit(repoDir, ['checkout', 'main'])

  // Stage edits on main
  writeFileSync(
    path.join(repoDir, 'staged-matches-worktree.txt'),
    'line1\nline2\nBOTTOM\n',
  )
  writeFileSync(
    path.join(repoDir, 'superset.txt'),
    'INCOMING_TOP\nmiddle\nSTAGED_BOTTOM\n',
  )
  writeFileSync(
    path.join(repoDir, 'already-merged-wt.txt'),
    'alpha\nbeta\nGAMMA_LOCAL\n',
  )
  writeFileSync(
    path.join(repoDir, 'settings.json'),
    '{\n  "a": 1,\n  "b": 20\n}\n',
  )
  writeFileSync(path.join(repoDir, 'already-indexed.txt'), 'indexed content\n')
  runGit(repoDir, ['add', '-A'])

  // Unstaged worktree edits on main
  writeFileSync(
    path.join(repoDir, 'superset.txt'),
    'INCOMING_TOP\nmiddle\nWT_BOTTOM\n',
  )
  writeFileSync(path.join(repoDir, 'worktree-only.txt'), 'a\nb\nC_WT\n')
  writeFileSync(
    path.join(repoDir, 'already-merged-wt.txt'),
    'ALPHA_TIP\nbeta\nGAMMA_LOCAL\n',
  )

  // Untracked files matching tip additions
  writeFileSync(path.join(repoDir, 'adopted-plain.txt'), 'hello adopted\n')
  writeFileSync(path.join(repoDir, 'adopted-exec.sh'), '#!/bin/sh\necho ok\n')
  chmodSync(path.join(repoDir, 'adopted-exec.sh'), 0o755)

  await fastForwardPreservingEdits(repoDir, tipSha)

  assert.equal(runGit(repoDir, ['rev-parse', 'HEAD']), tipSha)
  assert.equal(
    readFileSync(path.join(repoDir, 'clean.txt'), 'utf8'),
    'incoming\n',
  )
  assert.equal(
    readFileSync(path.join(repoDir, 'staged-matches-worktree.txt'), 'utf8'),
    'TOP\nline2\nBOTTOM\n',
  )
  assert.equal(
    readFileSync(path.join(repoDir, 'superset.txt'), 'utf8'),
    'INCOMING_TOP\nmiddle\nWT_BOTTOM\n',
  )
  assert.equal(
    readFileSync(path.join(repoDir, 'worktree-only.txt'), 'utf8'),
    'A_TIP\nb\nC_WT\n',
  )
  assert.equal(
    readFileSync(path.join(repoDir, 'already-merged-wt.txt'), 'utf8'),
    'ALPHA_TIP\nbeta\nGAMMA_LOCAL\n',
  )
  assert.equal(
    readFileSync(path.join(repoDir, 'settings.json'), 'utf8'),
    '{\n  "a": 10,\n  "b": 20\n}\n',
  )
  assert.equal(
    readFileSync(path.join(repoDir, 'adopted-plain.txt'), 'utf8'),
    'hello adopted\n',
  )
  assert.equal(
    readFileSync(path.join(repoDir, 'adopted-exec.sh'), 'utf8'),
    '#!/bin/sh\necho ok\n',
  )
})

test('fastForwardPreservingEdits rejects non-ancestor tips, guard failures, deletions, mode changes, binary edits, and conflicts', async t => {
  // Non-ancestor tip
  {
    const repoDir = createRepo(t)
    commitFiles(repoDir, { 'a.txt': '1\n' }, 'base')
    runGit(repoDir, ['checkout', '-b', 'side'])
    const sideSha = commitFiles(repoDir, { 'a.txt': 'side\n' }, 'side')
    runGit(repoDir, ['checkout', 'main'])
    commitFiles(repoDir, { 'a.txt': 'main\n' }, 'main-ahead')

    await assert.rejects(
      () => fastForwardPreservingEdits(repoDir, sideSha),
      /Git landing failed .* merge-base/,
    )
    await assert.rejects(
      () =>
        fastForwardPreservingEdits(repoDir, sideSha, {
          expectedBranch: 'other',
        }),
      /Landing target checkout changed before fast-forward/,
    )
  }

  // Deletion at tip triggers landFileEntry error
  {
    const repoDir = createRepo(t)
    commitFiles(repoDir, { 'gone.txt': 'base\n' }, 'base')
    runGit(repoDir, ['checkout', '-b', 'tip'])
    runGit(repoDir, ['rm', 'gone.txt'])
    runGit(repoDir, ['commit', '-m', 'remove'])
    const tipSha = runGit(repoDir, ['rev-parse', 'HEAD'])
    runGit(repoDir, ['checkout', 'main'])
    writeFileSync(path.join(repoDir, 'gone.txt'), 'local edit\n')
    runGit(repoDir, ['add', 'gone.txt'])

    await assert.rejects(
      () => fastForwardPreservingEdits(repoDir, tipSha),
      /Cannot preserve gone\.txt while landing/,
    )
  }

  // Mode change triggers prepareLandEdit error
  {
    const repoDir = createRepo(t)
    commitFiles(repoDir, { 'script.sh': 'echo 1\n' }, 'base')
    runGit(repoDir, ['checkout', '-b', 'tip'])
    const tipSha = commitFiles(repoDir, { 'script.sh': 'echo 2\n' }, 'tip')
    runGit(repoDir, ['checkout', 'main'])
    writeFileSync(path.join(repoDir, 'script.sh'), 'echo 3\n')
    chmodSync(path.join(repoDir, 'script.sh'), 0o755)
    runGit(repoDir, ['add', 'script.sh'])

    await assert.rejects(
      () => fastForwardPreservingEdits(repoDir, tipSha),
      /Cannot preserve file mode changes in script\.sh/,
    )
  }

  // Binary merge failure
  {
    const repoDir = createRepo(t)
    commitFiles(repoDir, { 'bin.dat': 'abc\n' }, 'base')
    runGit(repoDir, ['checkout', '-b', 'tip'])
    const tipSha = commitFiles(repoDir, { 'bin.dat': 'def\n' }, 'tip')
    runGit(repoDir, ['checkout', 'main'])
    writeFileSync(path.join(repoDir, 'bin.dat'), Buffer.from([0, 1, 2]))
    runGit(repoDir, ['add', 'bin.dat'])

    await assert.rejects(
      () => fastForwardPreservingEdits(repoDir, tipSha),
      /Cannot merge binary edits in bin\.dat/,
    )
  }

  // Text conflict and unmergeable JSON conflict
  {
    const repoDir = createRepo(t)
    commitFiles(
      repoDir,
      { 'conflict.txt': 'same\n', 'bad.json': '{"a":1}\n' },
      'base',
    )
    runGit(repoDir, ['checkout', '-b', 'tip'])
    const tipSha = commitFiles(
      repoDir,
      { 'conflict.txt': 'tip\n', 'bad.json': '{"a":2}\n' },
      'tip',
    )
    runGit(repoDir, ['checkout', 'main'])

    writeFileSync(path.join(repoDir, 'conflict.txt'), 'local\n')
    runGit(repoDir, ['add', 'conflict.txt'])
    await assert.rejects(
      () => fastForwardPreservingEdits(repoDir, tipSha),
      /Landing conflicts with edits in conflict\.txt/,
    )

    runGit(repoDir, ['checkout', '--', 'conflict.txt'])
    writeFileSync(path.join(repoDir, 'bad.json'), '{"a":3}\n')
    runGit(repoDir, ['add', 'bad.json'])
    await assert.rejects(
      () => fastForwardPreservingEdits(repoDir, tipSha),
      /Landing conflicts with edits in bad\.json/,
    )
  }
})

test('fastForwardPreservingEdits rejects invalid untracked adoptions', async t => {
  // Symlink in tip tree
  {
    const repoDir = createRepo(t)
    commitFiles(repoDir, { 'base.txt': '1\n' }, 'base')
    runGit(repoDir, ['checkout', '-b', 'tip'])
    symlinkSync('base.txt', path.join(repoDir, 'sym-in-tip'))
    runGit(repoDir, ['add', 'sym-in-tip'])
    runGit(repoDir, ['commit', '-m', 'add symlink'])
    const tipSha = runGit(repoDir, ['rev-parse', 'HEAD'])
    runGit(repoDir, ['checkout', 'main'])
    writeFileSync(path.join(repoDir, 'sym-in-tip'), 'base.txt')

    await assert.rejects(
      () => fastForwardPreservingEdits(repoDir, tipSha),
      /Cannot adopt sym-in-tip .* Expected a regular target file/,
    )
  }

  // Local mode differs from tip
  {
    const repoDir = createRepo(t)
    commitFiles(repoDir, { 'base.txt': '1\n' }, 'base')
    runGit(repoDir, ['checkout', '-b', 'tip'])
    const tipSha = commitFiles(
      repoDir,
      { 'tool.sh': { content: 'echo hi\n', exec: true } },
      'add exec',
    )
    runGit(repoDir, ['checkout', 'main'])
    writeFileSync(path.join(repoDir, 'tool.sh'), 'echo hi\n')
    chmodSync(path.join(repoDir, 'tool.sh'), 0o644)

    await assert.rejects(
      () => fastForwardPreservingEdits(repoDir, tipSha),
      /Cannot adopt tool\.sh .* Local file type or mode differs/,
    )
  }

  // Local bytes differ from tip
  {
    const repoDir = createRepo(t)
    commitFiles(repoDir, { 'base.txt': '1\n' }, 'base')
    runGit(repoDir, ['checkout', '-b', 'tip'])
    const tipSha = commitFiles(repoDir, { 'new.txt': 'expected\n' }, 'add new')
    runGit(repoDir, ['checkout', 'main'])
    writeFileSync(path.join(repoDir, 'new.txt'), 'different\n')

    await assert.rejects(
      () => fastForwardPreservingEdits(repoDir, tipSha),
      /Cannot adopt new\.txt .* Local bytes differ/,
    )
  }
})

test('fastForwardPreservingEdits rolls back and preserves recovery data when checkout mutates or merge fails', async t => {
  // 1. Pre-apply checkout changed (with non-empty adoptions whose index entries were never added)
  {
    const repoDir = createRepo(t)
    commitFiles(
      repoDir,
      { 'edit.txt': 'line1\nctx1\nctx2\nctx3\nline5\n' },
      'base',
    )
    runGit(repoDir, ['checkout', '-b', 'tip'])
    const tipSha = commitFiles(
      repoDir,
      {
        'edit.txt': 'TIP_1\nctx1\nctx2\nctx3\nline5\n',
        'adopt.txt': 'adopted\n',
      },
      'tip',
    )
    runGit(repoDir, ['checkout', 'main'])
    writeFileSync(
      path.join(repoDir, 'edit.txt'),
      'line1\nctx1\nctx2\nctx3\nLOCAL_5\n',
    )
    runGit(repoDir, ['add', 'edit.txt'])
    writeFileSync(path.join(repoDir, 'adopt.txt'), 'adopted\n')

    let revParseCalls = 0
    mockState.gitHook = (args, options, realGitSync) => {
      if (args[0] === 'rev-parse' && args[1] === 'HEAD') {
        revParseCalls += 1
        // 1st in fastForwardPreservingEdits, 2nd in applyLandEdits
        if (revParseCalls === 2) {
          writeFileSync(
            path.join(repoDir, 'adopt.txt'),
            'mutated-before-apply\n',
          )
        }
      }
      return realGitSync(args, options)
    }
    t.after(() => {
      mockState.gitHook = undefined
    })

    let caught: unknown
    try {
      await fastForwardPreservingEdits(repoDir, tipSha)
    } catch (error) {
      caught = error
    }
    assert.ok(caught instanceof Error)
    assert.match(caught.message, /Landing stopped in/)
    assert.match(
      (caught.cause as Error).message,
      /Checkout changed while preparing a landing/,
    )
    const scratchDir = cleanupRecoveryDirFromError(caught)
    assert.ok(scratchDir)
    mockState.gitHook = undefined
  }

  // 1b. updateLandIndex fails inside try -> removeAdoptedIndexEntries skips absent entry
  {
    const repoDir = createRepo(t)
    commitFiles(
      repoDir,
      { 'edit.txt': 'line1\nctx1\nctx2\nctx3\nline5\n' },
      'base',
    )
    runGit(repoDir, ['checkout', '-b', 'tip'])
    const tipSha = commitFiles(
      repoDir,
      {
        'edit.txt': 'TIP_1\nctx1\nctx2\nctx3\nline5\n',
        'adopt.txt': 'adopted\n',
      },
      'tip',
    )
    runGit(repoDir, ['checkout', 'main'])
    writeFileSync(
      path.join(repoDir, 'edit.txt'),
      'line1\nctx1\nctx2\nctx3\nLOCAL_5\n',
    )
    runGit(repoDir, ['add', 'edit.txt'])
    writeFileSync(path.join(repoDir, 'adopt.txt'), 'adopted\n')

    let updateIndexCalls = 0
    mockState.gitHook = (args, options, realGitSync) => {
      if (args[0] === 'update-index') {
        updateIndexCalls += 1
        if (updateIndexCalls === 1) {
          return {
            pid: 0,
            output: [null, Buffer.alloc(0), Buffer.from('update-index failed')],
            stdout: Buffer.alloc(0),
            stderr: Buffer.from('update-index failed'),
            status: 1,
            signal: null,
          }
        }
      }
      return realGitSync(args, options)
    }
    t.after(() => {
      mockState.gitHook = undefined
    })

    let caught: unknown
    try {
      await fastForwardPreservingEdits(repoDir, tipSha)
    } catch (error) {
      caught = error
    }
    assert.ok(caught instanceof Error)
    assert.match(
      (caught.cause as Error).message,
      /Git landing failed .* update-index/,
    )
    cleanupRecoveryDirFromError(caught)
    mockState.gitHook = undefined
  }

  // 2. Merge fails mid-flight -> restores edits and removes adopted index entries
  {
    const repoDir = createRepo(t)
    commitFiles(
      repoDir,
      { 'edit.txt': 'line1\nctx1\nctx2\nctx3\nline5\n' },
      'base',
    )
    runGit(repoDir, ['checkout', '-b', 'tip'])
    const tipSha = commitFiles(
      repoDir,
      {
        'edit.txt': 'TIP_1\nctx1\nctx2\nctx3\nline5\n',
        'adopt.txt': 'adopted\n',
      },
      'tip',
    )
    runGit(repoDir, ['checkout', 'main'])
    writeFileSync(
      path.join(repoDir, 'edit.txt'),
      'line1\nctx1\nctx2\nctx3\nLOCAL_5\n',
    )
    runGit(repoDir, ['add', 'edit.txt'])
    writeFileSync(path.join(repoDir, 'adopt.txt'), 'adopted\n')

    mockState.gitHook = (args, options, realGitSync) => {
      if (args[0] === 'merge' && args[1] === '--ff-only') {
        return {
          pid: 0,
          output: [null, Buffer.alloc(0), Buffer.from('forced failure')],
          stdout: Buffer.alloc(0),
          stderr: Buffer.from('forced failure'),
          status: 1,
          signal: null,
        }
      }
      return realGitSync(args, options)
    }
    t.after(() => {
      mockState.gitHook = undefined
    })

    let caught: unknown
    try {
      await fastForwardPreservingEdits(repoDir, tipSha)
    } catch (error) {
      caught = error
    }
    assert.ok(caught instanceof Error)
    assert.match((caught.cause as Error).message, /Git landing failed .* merge/)
    assert.equal(
      readFileSync(path.join(repoDir, 'edit.txt'), 'utf8'),
      'line1\nctx1\nctx2\nctx3\nLOCAL_5\n',
    )
    assert.equal(runGit(repoDir, ['ls-files', '--', 'adopt.txt']), '')
    cleanupRecoveryDirFromError(caught)
    mockState.gitHook = undefined
  }

  // 3. Merge fails AND edit file was overwritten unexpectedly during landing
  {
    const repoDir = createRepo(t)
    commitFiles(
      repoDir,
      { 'edit.txt': 'line1\nctx1\nctx2\nctx3\nline5\n' },
      'base',
    )
    runGit(repoDir, ['checkout', '-b', 'tip'])
    const tipSha = commitFiles(
      repoDir,
      { 'edit.txt': 'TIP_1\nctx1\nctx2\nctx3\nline5\n' },
      'tip',
    )
    runGit(repoDir, ['checkout', 'main'])
    writeFileSync(
      path.join(repoDir, 'edit.txt'),
      'line1\nctx1\nctx2\nctx3\nLOCAL_5\n',
    )
    runGit(repoDir, ['add', 'edit.txt'])

    mockState.gitHook = (args, options, realGitSync) => {
      if (args[0] === 'merge' && args[1] === '--ff-only') {
        writeFileSync(path.join(repoDir, 'edit.txt'), 'unexpected-external\n')
        return {
          pid: 0,
          output: [null, Buffer.alloc(0), Buffer.from('forced failure')],
          stdout: Buffer.alloc(0),
          stderr: Buffer.from('forced failure'),
          status: 1,
          signal: null,
        }
      }
      return realGitSync(args, options)
    }
    t.after(() => {
      mockState.gitHook = undefined
    })

    let caught: unknown
    try {
      await fastForwardPreservingEdits(repoDir, tipSha)
    } catch (error) {
      caught = error
    }
    assert.ok(caught instanceof Error)
    const inner = caught.cause as Error
    assert.match(inner.message, /Files changed during landing/)
    assert.ok(inner.cause instanceof Error)
    cleanupRecoveryDirFromError(caught)
    mockState.gitHook = undefined
  }
})

test('fastForwardPreservingEdits detects post-merge index and worktree tampering', async t => {
  const runTamperCase = async (
    tamperKind:
      | 'post-merge-edit-index'
      | 'post-merge-adopted-file'
      | 'post-merge-adopted-index'
      | 'post-merge-preserved-worktree',
    expectedCausePattern: RegExp,
  ) => {
    const repoDir = createRepo(t)
    commitFiles(
      repoDir,
      { 'edit.txt': 'line1\nctx1\nctx2\nctx3\nline5\n' },
      'base',
    )
    runGit(repoDir, ['checkout', '-b', 'tip'])
    const tipSha = commitFiles(
      repoDir,
      {
        'edit.txt': 'TIP_1\nctx1\nctx2\nctx3\nline5\n',
        'adopt.txt': 'adopted\n',
      },
      'tip',
    )
    runGit(repoDir, ['checkout', 'main'])
    writeFileSync(
      path.join(repoDir, 'edit.txt'),
      'line1\nctx1\nctx2\nctx3\nLOCAL_5\n',
    )
    runGit(repoDir, ['add', 'edit.txt'])
    writeFileSync(path.join(repoDir, 'adopt.txt'), 'adopted\n')

    let mergeDone = false
    let updateLandCalls = 0
    mockState.gitHook = (args, options, realGitSync) => {
      const res = realGitSync(args, options)
      if (args[0] === 'merge' && args[1] === '--ff-only') {
        mergeDone = true
        if (tamperKind === 'post-merge-edit-index') {
          const tampered = nodeSpawnSync(
            'git',
            ['update-index', '-z', '--index-info'],
            {
              cwd: repoDir,
              input: `100644 ${runGit(repoDir, ['hash-object', '-w', path.join(repoDir, 'adopt.txt')])}\tedit.txt\0`,
            },
          )
          assert.equal(tampered.status, 0)
        }
      }
      if (mergeDone && args[0] === 'update-index') {
        updateLandCalls += 1
        if (updateLandCalls === 1) {
          if (tamperKind === 'post-merge-adopted-file') {
            writeFileSync(path.join(repoDir, 'adopt.txt'), 'tampered-adopt\n')
          } else if (tamperKind === 'post-merge-adopted-index') {
            const otherOid = runGit(repoDir, [
              'hash-object',
              '-w',
              path.join(repoDir, 'edit.txt'),
            ])
            nodeSpawnSync('git', ['update-index', '-z', '--index-info'], {
              cwd: repoDir,
              input: `100644 ${otherOid}\tadopt.txt\0`,
            })
          } else if (tamperKind === 'post-merge-preserved-worktree') {
            writeFileSync(path.join(repoDir, 'edit.txt'), 'tampered-edit\n')
          }
        }
      }
      return res
    }
    t.after(() => {
      mockState.gitHook = undefined
    })

    let caught: unknown
    try {
      await fastForwardPreservingEdits(repoDir, tipSha)
    } catch (error) {
      caught = error
    }
    assert.ok(caught instanceof Error)
    assert.match((caught.cause as Error).message, expectedCausePattern)
    cleanupRecoveryDirFromError(caught)
    mockState.gitHook = undefined
  }

  await runTamperCase(
    'post-merge-edit-index',
    /The index changed during landing/,
  )
  await runTamperCase(
    'post-merge-adopted-file',
    /Adopted files changed during landing/,
  )
  await runTamperCase(
    'post-merge-adopted-index',
    /Adopted index entries changed during landing/,
  )
  await runTamperCase(
    'post-merge-preserved-worktree',
    /Preserved edits changed during landing/,
  )
})
