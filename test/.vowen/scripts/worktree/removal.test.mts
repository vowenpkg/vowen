import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { removeWorktreeRecoverably } from '../../../../.vowen/scripts/worktree/removal.mts'
import type { WorktreeEntry } from '../../../../.vowen/scripts/worktree/policy.mts'
import type { WorktreeRemovalConfig } from '../../../../.vowen/scripts/worktree/removal.mts'
import type { WorktreeCommand } from '../../../../.vowen/scripts/worktree/safety.mts'

const HEAD_OID = 'a'.repeat(40)
const SUB_OID = 'b'.repeat(40)

function createTempDir(t: test.TestContext): string {
  const dir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-removal-')),
  )
  t.after(() => {
    rmSync(dir, { force: true, recursive: true })
  })
  return dir
}

function porcelainEntry(fields: {
  branch?: string | undefined
  head?: string | undefined
  locked?: boolean
  path: string
  prunable?: boolean
}): string {
  const lines = [`worktree ${fields.path}`]
  if (fields.head) {
    lines.push(`HEAD ${fields.head}`)
  }
  if (fields.branch) {
    lines.push(`branch ${fields.branch}`)
  }
  if (fields.locked) {
    lines.push('locked')
  }
  if (fields.prunable) {
    lines.push('prunable gitdir missing')
  }
  return `${lines.join('\0')}\0\0`
}

function makeFixture(t: test.TestContext) {
  const root = createTempDir(t)
  const repoRoot = path.join(root, 'repo')
  const commonDir = path.join(root, 'common')
  const gitdir = path.join(commonDir, 'worktrees', 'wt1')
  const wtPath = path.join(root, 'wt1')
  mkdirSync(repoRoot, { recursive: true })
  mkdirSync(gitdir, { recursive: true })
  mkdirSync(wtPath, { recursive: true })

  const entry: WorktreeEntry = {
    branch: 'feat',
    head: HEAD_OID,
    locked: false,
    path: wtPath,
    prunable: false,
  }
  return { commonDir, entry, gitdir, repoRoot, root, wtPath }
}

function createStandardRunner(fixture: {
  commonDir: string
  gitdir: string
  repoRoot: string
  wtPath: string
}): {
  commands: Array<{ args: string[]; cwd: string; input: string | undefined }>
  removedFlag: { value: boolean }
  run: WorktreeCommand
} {
  const commands: Array<{
    args: string[]
    cwd: string
    input: string | undefined
  }> = []
  const removedFlag = { value: false }
  const run: WorktreeCommand = async (args, cwd, _command, input) => {
    commands.push({ args: [...args], cwd, input })
    if (args[0] === 'worktree' && args[1] === 'list') {
      const entries = [
        porcelainEntry({ head: HEAD_OID, path: fixture.repoRoot }),
      ]
      if (!removedFlag.value) {
        entries.push(
          porcelainEntry({
            branch: 'refs/heads/feat',
            head: HEAD_OID,
            path: fixture.wtPath,
          }),
        )
      }
      return { code: 0, stderr: '', stdout: entries.join('') }
    }
    if (args[0] === 'rev-parse' && args[1] === '--verify') {
      return { code: 0, stderr: '', stdout: `${HEAD_OID}\n` }
    }
    if (args[0] === 'diff-index') {
      return { code: 0, stderr: '', stdout: '' }
    }
    if (
      args[0] === 'rev-parse' &&
      args[1] === '--path-format=absolute' &&
      args[2] === '--absolute-git-dir'
    ) {
      return {
        code: 0,
        stderr: '',
        stdout: `${fixture.gitdir}\n${fixture.commonDir}\n`,
      }
    }
    if (args[0] === 'worktree' && args[1] === 'remove') {
      removedFlag.value = true
      rmSync(fixture.wtPath, { force: true, recursive: true })
      return { code: 0, stderr: '', stdout: '' }
    }
    return { code: 0, stderr: '', stdout: '' }
  }
  return { commands, removedFlag, run }
}

test('removeWorktreeRecoverably removes ordinary worktree and verifies completion', async t => {
  const fixture = makeFixture(t)
  const { commands, run } = createStandardRunner(fixture)
  const result = await removeWorktreeRecoverably({
    deadline: Date.now() + 60_000,
    entry: fixture.entry,
    repoRoot: fixture.repoRoot,
    run,
  })
  assert.deepEqual(result, { detail: '', status: 'removed' })
  const removeCall = commands.find(
    cmd => cmd.args[0] === 'worktree' && cmd.args[1] === 'remove',
  )
  assert.deepEqual(removeCall?.args, [
    'worktree',
    'remove',
    '--',
    fixture.wtPath,
  ])
})

test('removeWorktreeRecoverably handles missing, non-directory, lstat errors, and TOCTOU identity changes', async t => {
  const fixture = makeFixture(t)
  const { run } = createStandardRunner(fixture)

  // Missing directory.
  const missingEntry = {
    ...fixture.entry,
    path: path.join(fixture.root, 'missing'),
  }
  assert.deepEqual(
    await removeWorktreeRecoverably({
      deadline: Date.now() + 60_000,
      entry: missingEntry,
      repoRoot: fixture.repoRoot,
      run,
    }),
    { detail: 'pre-removal snapshot could not be verified', status: 'failed' },
  )

  // Symlink path is unsafe.
  const linkPath = path.join(fixture.root, 'sym-wt')
  symlinkSync(fixture.wtPath, linkPath)
  assert.deepEqual(
    await removeWorktreeRecoverably({
      deadline: Date.now() + 60_000,
      entry: { ...fixture.entry, path: linkPath },
      repoRoot: fixture.repoRoot,
      run,
    }),
    { detail: 'pre-removal snapshot could not be verified', status: 'failed' },
  )

  // Non-ENOENT lstat error is unsafe.
  await t.test('lstat non-ENOENT error', async t2 => {
    const realLstat = fs.lstat.bind(fs)
    t2.mock.method(
      fs,
      'lstat',
      async (
        target: Parameters<typeof fs.lstat>[0],
        options?: Parameters<typeof fs.lstat>[1],
      ) => {
        if (String(target) === fixture.wtPath) {
          const err = new Error('EACCES') as NodeJS.ErrnoException
          err.code = 'EACCES'
          throw err
        }
        return realLstat(target, options as never)
      },
    )
    assert.deepEqual(
      await removeWorktreeRecoverably({
        deadline: Date.now() + 60_000,
        entry: fixture.entry,
        repoRoot: fixture.repoRoot,
        run,
      }),
      {
        detail: 'pre-removal snapshot could not be verified',
        status: 'failed',
      },
    )
  })

  // Directory replaced between registrationMatches and snapshotMatches.
  const replacedPath = path.join(fixture.root, 'replaced-wt')
  mkdirSync(replacedPath)
  let listCount = 0
  const replaceOnListRun: WorktreeCommand = async (
    args,
    cwd,
    command,
    input,
  ) => {
    const res = await run(args, cwd, command, input)
    if (args[0] === 'worktree' && args[1] === 'list') {
      listCount += 1
      if (listCount === 1) {
        const backup = path.join(fixture.root, 'replaced-old')
        renameSync(replacedPath, backup)
        mkdirSync(replacedPath)
      }
      return {
        code: 0,
        stderr: '',
        stdout: [
          porcelainEntry({ head: HEAD_OID, path: fixture.repoRoot }),
          porcelainEntry({
            branch: 'refs/heads/feat',
            head: HEAD_OID,
            path: replacedPath,
          }),
        ].join(''),
      }
    }
    return res
  }
  assert.deepEqual(
    await removeWorktreeRecoverably({
      deadline: Date.now() + 60_000,
      entry: { ...fixture.entry, path: replacedPath },
      repoRoot: fixture.repoRoot,
      run: replaceOnListRun,
    }),
    { detail: 'pre-removal snapshot could not be verified', status: 'failed' },
  )

  // Directory deleted during rev-parse (second identity check fails).
  const deletedMidPath = path.join(fixture.root, 'deleted-mid-wt')
  mkdirSync(deletedMidPath)
  const deleteOnRevParseRun: WorktreeCommand = async (
    args,
    cwd,
    command,
    input,
  ) => {
    if (args[0] === 'worktree' && args[1] === 'list') {
      return {
        code: 0,
        stderr: '',
        stdout: [
          porcelainEntry({ head: HEAD_OID, path: fixture.repoRoot }),
          porcelainEntry({
            branch: 'refs/heads/feat',
            head: HEAD_OID,
            path: deletedMidPath,
          }),
        ].join(''),
      }
    }
    if (args[0] === 'rev-parse' && args[1] === '--verify') {
      rmSync(deletedMidPath, { force: true, recursive: true })
    }
    return run(args, cwd, command, input)
  }
  assert.deepEqual(
    await removeWorktreeRecoverably({
      deadline: Date.now() + 60_000,
      entry: { ...fixture.entry, path: deletedMidPath },
      repoRoot: fixture.repoRoot,
      run: deleteOnRevParseRun,
    }),
    { detail: 'pre-removal snapshot could not be verified', status: 'failed' },
  )
})

test('removeWorktreeRecoverably rejects invalid registration and snapshot states', async t => {
  const fixture = makeFixture(t)
  const { run } = createStandardRunner(fixture)

  const preCheckFailCases: Array<
    Partial<WorktreeRemovalConfig> & {
      runOverride?: WorktreeCommand
    }
  > = [
    // Registration list fails.
    {
      runOverride: async args =>
        args[0] === 'worktree'
          ? { code: 1, stderr: 'err', stdout: '' }
          : { code: 0, stderr: '', stdout: '' },
    },
    // Expired deadline before worktree list.
    { deadline: Date.now() - 1 },
    // Missing head on entry.
    { entry: { ...fixture.entry, head: undefined } },
    // Entry locked / prunable / wrong head / wrong branch / duplicate.
    {
      runOverride: async () => ({
        code: 0,
        stderr: '',
        stdout: porcelainEntry({
          branch: 'refs/heads/feat',
          head: HEAD_OID,
          locked: true,
          path: fixture.wtPath,
        }),
      }),
    },
    {
      runOverride: async () => ({
        code: 0,
        stderr: '',
        stdout: porcelainEntry({
          branch: 'refs/heads/feat',
          head: HEAD_OID,
          path: fixture.wtPath,
          prunable: true,
        }),
      }),
    },
    {
      runOverride: async () => ({
        code: 0,
        stderr: '',
        stdout: porcelainEntry({
          branch: 'refs/heads/other',
          head: HEAD_OID,
          path: fixture.wtPath,
        }),
      }),
    },
    // diff-index fails.
    {
      runOverride: async (args, cwd, command, input) =>
        args[0] === 'diff-index'
          ? { code: 1, stderr: '', stdout: '' }
          : run(args, cwd, command, input),
    },
    // rev-parse fails under discardReviewed.
    {
      discardReviewed: true,
      runOverride: async (args, cwd, command, input) =>
        args[0] === 'rev-parse' && args[1] === '--verify'
          ? { code: 1, stderr: '', stdout: '' }
          : run(args, cwd, command, input),
    },
  ]

  for (const testCase of preCheckFailCases) {
    assert.deepEqual(
      await removeWorktreeRecoverably({
        deadline: testCase.deadline ?? Date.now() + 60_000,
        discardReviewed: testCase.discardReviewed,
        entry: testCase.entry ?? fixture.entry,
        repoRoot: fixture.repoRoot,
        run: testCase.runOverride ?? run,
      }),
      {
        detail: 'pre-removal snapshot could not be verified',
        status: 'failed',
      },
    )
  }

  // Deadline expires right after registrationMatches before snapshotMatches.
  const expireConfig: WorktreeRemovalConfig = {
    deadline: Date.now() + 60_000,
    entry: fixture.entry,
    repoRoot: fixture.repoRoot,
    run: async (args, cwd, command, input) => {
      const res = await run(args, cwd, command, input)
      if (args[0] === 'worktree' && args[1] === 'list') {
        ;(expireConfig as { deadline: number }).deadline = Date.now() - 1
      }
      return res
    },
  }
  assert.deepEqual(await removeWorktreeRecoverably(expireConfig), {
    detail: 'pre-removal snapshot could not be verified',
    status: 'failed',
  })

  // Deadline expires between registrationMatches and snapshotMatches (during lstat).
  await t.test('deadline expires before snapshotMatches', async t2 => {
    const realLstat = fs.lstat.bind(fs)
    let lstatCalls = 0
    const expireSnapshotConfig: WorktreeRemovalConfig = {
      deadline: Date.now() + 60_000,
      entry: fixture.entry,
      repoRoot: fixture.repoRoot,
      run,
    }
    t2.mock.method(
      fs,
      'lstat',
      async (
        target: Parameters<typeof fs.lstat>[0],
        options?: Parameters<typeof fs.lstat>[1],
      ) => {
        if (String(target) === fixture.wtPath) {
          lstatCalls += 1
          if (lstatCalls === 2) {
            ;(expireSnapshotConfig as { deadline: number }).deadline =
              Date.now() - 1
          }
        }
        return realLstat(target, options as never)
      },
    )
    assert.deepEqual(await removeWorktreeRecoverably(expireSnapshotConfig), {
      detail: 'pre-removal snapshot could not be verified',
      status: 'failed',
    })
  })
})

test('removeWorktreeRecoverably handles submodule safety checks and --force removal', async t => {
  const fixture = makeFixture(t)
  const { run } = createStandardRunner(fixture)

  // Submodule inspection returns unsafe.
  assert.deepEqual(
    await removeWorktreeRecoverably({
      deadline: Date.now() + 60_000,
      entry: fixture.entry,
      repoRoot: fixture.repoRoot,
      run: async (args, cwd, command, input) =>
        args[0] === 'rev-parse' && args[2] === '--absolute-git-dir'
          ? { code: 1, stderr: 'bad', stdout: '' }
          : run(args, cwd, command, input),
    }),
    {
      detail:
        'Submodule removal safety could not be verified; worktree retained',
      status: 'failed',
    },
  )

  // discardReviewed allows dirty status and removes with --force.
  const dirtyDiscardCommands: string[][] = []
  assert.deepEqual(
    await removeWorktreeRecoverably({
      deadline: Date.now() + 60_000,
      discardReviewed: true,
      entry: fixture.entry,
      repoRoot: fixture.repoRoot,
      run: async (args, cwd, command, input) => {
        dirtyDiscardCommands.push([...args])
        if (args[0] === 'status') {
          return { code: 0, stderr: '', stdout: ' M dirty.txt\0' }
        }
        return run(args, cwd, command, input)
      },
    }),
    { detail: '', status: 'removed' },
  )
  assert.ok(
    dirtyDiscardCommands.some(
      args =>
        args[0] === 'worktree' && args[1] === 'remove' && args[2] === '--force',
    ),
  )

  // Re-create wtPath and set up a valid submodule fixture so inspectWorktreeSubmoduleRemoval returns 'force'.
  mkdirSync(fixture.wtPath, { recursive: true })
  const { commands: forceCommands, run: forceBaseRun } =
    createStandardRunner(fixture)
  const subModuleMeta = path.join(fixture.gitdir, 'modules', 'sub1')
  const subCloneDir = path.join(fixture.wtPath, 'upstream', 'sub1')
  mkdirSync(subModuleMeta, { recursive: true })
  mkdirSync(subCloneDir, { recursive: true })
  writeFileSync(path.join(subCloneDir, '.git'), `gitdir: ${subModuleMeta}\n`)

  const staticSubmoduleReply = (args: readonly string[]) => {
    const key = `${args[0] ?? ''} ${args[1] ?? ''} ${args[2] ?? ''}`
    const map: Record<
      string,
      { code: number; stderr: string; stdout: string }
    > = {
      'ls-files --stage -z': { code: 0, stderr: '', stdout: '' },
      'config --file ': {
        code: 0,
        stderr: '',
        stdout: [
          'submodule.sub1.path\nupstream/sub1',
          `submodule.sub1.ref\n${SUB_OID}`,
          'submodule.sub1.url\nhttps://example.com/sub1.git',
          '',
        ].join('\0'),
      },
      'rev-parse --show-toplevel --absolute-git-dir': {
        code: 0,
        stderr: '',
        stdout: `${subCloneDir}\n${subModuleMeta}\n${subModuleMeta}\n${SUB_OID}\n`,
      },
      'config --local --get-regexp': {
        code: 0,
        stderr: '',
        stdout: 'remote.origin.url\nhttps://example.com/sub1.git\0',
      },
    }
    if (args[0] === 'config' && args[1] === '--file') {
      return map['config --file ']
    }
    if (args[0] === 'rev-parse' && args[2] === '--show-toplevel') {
      return map['rev-parse --show-toplevel --absolute-git-dir']
    }
    if (args[0] === 'status' && args.includes('--ignored=matching')) {
      return { code: 0, stderr: '', stdout: '' }
    }
    if (args[0] === 'config' && args[2] === '--get-regexp') {
      return map['config --local --get-regexp']
    }
    if (args[0] === 'rev-list') {
      return { code: 0, stderr: '', stdout: '' }
    }
    return map[key]
  }

  const submoduleRun = (options?: {
    failSecondInspection?: boolean
    failSnapshotAfterStatus?: boolean
    statusCode?: number
    statusStdout?: string
  }): WorktreeCommand => {
    let subInspectCalls = 0
    let worktreeListCalls = 0
    const statusReply = {
      code: options?.statusCode ?? 0,
      stderr: '',
      stdout: options?.statusStdout ?? '',
    }
    return async (args, cwd, command, input) => {
      if (args[0] === 'rev-parse' && args[2] === '--absolute-git-dir') {
        subInspectCalls += 1
        return options?.failSecondInspection && subInspectCalls >= 2
          ? { code: 1, stderr: '', stdout: '' }
          : {
              code: 0,
              stderr: '',
              stdout: `${fixture.gitdir}\n${fixture.commonDir}\n`,
            }
      }
      if (args[0] === 'status' && args.includes('--ignore-submodules=none')) {
        return statusReply
      }
      if (args[0] === 'worktree' && args[1] === 'list') {
        worktreeListCalls += 1
        if (options?.failSnapshotAfterStatus && worktreeListCalls === 2) {
          return { code: 1, stderr: '', stdout: '' }
        }
      }
      return (
        staticSubmoduleReply(args) ?? forceBaseRun(args, cwd, command, input)
      )
    }
  }

  // Unsafe submodule verification variants.
  for (const opts of [
    { statusCode: 1 },
    { statusStdout: '?? extra\0' },
    { failSnapshotAfterStatus: true },
    { failSecondInspection: true },
  ]) {
    assert.deepEqual(
      await removeWorktreeRecoverably({
        deadline: Date.now() + 60_000,
        entry: fixture.entry,
        repoRoot: fixture.repoRoot,
        run: submoduleRun(opts),
      }),
      {
        detail:
          'Submodule removal safety could not be verified; worktree retained',
        status: 'failed',
      },
    )
  }

  // Successful force submodule removal.
  forceCommands.length = 0
  assert.deepEqual(
    await removeWorktreeRecoverably({
      deadline: Date.now() + 60_000,
      entry: fixture.entry,
      repoRoot: fixture.repoRoot,
      run: submoduleRun(),
    }),
    { detail: '', status: 'removed' },
  )
  const forceRemove = forceCommands.find(
    cmd => cmd.args[0] === 'worktree' && cmd.args[1] === 'remove',
  )
  assert.deepEqual(forceRemove?.args, [
    'worktree',
    'remove',
    '--force',
    '--',
    fixture.wtPath,
  ])
})

test('removeWorktreeRecoverably fails when post-removal list fails or entry remains', async t => {
  for (const mode of [
    'list-fails',
    'still-registered',
    'dir-exists',
  ] as const) {
    const fixture = makeFixture(t)
    const { run } = createStandardRunner(fixture)
    let sawRemove = false
    const result = await removeWorktreeRecoverably({
      deadline: Date.now() + 60_000,
      entry: fixture.entry,
      repoRoot: fixture.repoRoot,
      run: async (args, cwd, command, input) => {
        if (args[0] === 'worktree' && args[1] === 'remove') {
          sawRemove = true
          if (mode !== 'dir-exists') {
            rmSync(fixture.wtPath, { force: true, recursive: true })
          }
          return { code: 0, stderr: '', stdout: '' }
        }
        if (sawRemove && args[0] === 'worktree' && args[1] === 'list') {
          if (mode === 'list-fails') {
            return { code: 1, stderr: 'err', stdout: '' }
          }
          if (mode === 'still-registered') {
            return {
              code: 0,
              stderr: '',
              stdout: [
                porcelainEntry({ head: HEAD_OID, path: fixture.repoRoot }),
                porcelainEntry({
                  branch: 'refs/heads/feat',
                  head: HEAD_OID,
                  path: fixture.wtPath,
                }),
              ].join(''),
            }
          }
        }
        return run(args, cwd, command, input)
      },
    })
    assert.deepEqual(result, {
      detail: 'Git removal completion could not be verified',
      status: 'failed',
    })
  }
})

test('removeWorktreeRecoverably recovers, reports unchanged, or fails when git removal fails', async t => {
  // discardReviewed removal failure skips recovery.
  {
    const fixture = makeFixture(t)
    const { run } = createStandardRunner(fixture)
    const result = await removeWorktreeRecoverably({
      deadline: Date.now() + 60_000,
      discardReviewed: true,
      entry: fixture.entry,
      repoRoot: fixture.repoRoot,
      run: async (args, cwd, command, input) => {
        if (args[0] === 'worktree' && args[1] === 'remove') {
          return { code: 2, stderr: 'permission denied\n', stdout: '' }
        }
        if (args[0] === 'status') {
          return { code: 0, stderr: '', stdout: '' }
        }
        return run(args, cwd, command, input)
      },
    })
    assert.deepEqual(result, {
      detail:
        'Git removal failed; recheck the candidate before retrying (exit 2; permission denied)',
      status: 'failed',
    })
  }

  // Interrupted removal with deleted tracked files restored -> recovered.
  {
    const fixture = makeFixture(t)
    const { commands, run } = createStandardRunner(fixture)
    const result = await removeWorktreeRecoverably({
      deadline: Date.now() + 60_000,
      entry: fixture.entry,
      repoRoot: fixture.repoRoot,
      run: async (args, cwd, command, input) => {
        if (args[0] === 'worktree' && args[1] === 'remove') {
          return { code: 1, stderr: 'interrupted\n', stdout: '' }
        }
        if (args[0] === 'ls-files' && args[1] === '--deleted') {
          return { code: 0, stderr: '', stdout: 'a.txt\0' }
        }
        if (args[0] === 'status') {
          return { code: 0, stderr: '', stdout: '' }
        }
        return run(args, cwd, command, input)
      },
    })
    assert.deepEqual(result, {
      detail: 'Git removal failed; missing tracked files restored',
      status: 'recovered',
    })
    const checkoutCall = commands.find(cmd => cmd.args[0] === 'checkout-index')
    assert.equal(checkoutCall?.input, 'a.txt\0')
  }

  // Interrupted removal with no deleted tracked files and clean status -> unchanged.
  {
    const fixture = makeFixture(t)
    const { run } = createStandardRunner(fixture)
    const result = await removeWorktreeRecoverably({
      deadline: Date.now() + 60_000,
      entry: fixture.entry,
      repoRoot: fixture.repoRoot,
      run: async (args, cwd, command, input) => {
        if (args[0] === 'worktree' && args[1] === 'remove') {
          return { code: 1, stderr: 'locked by av\n', stdout: '' }
        }
        if (args[0] === 'ls-files' && args[1] === '--deleted') {
          return { code: 0, stderr: '', stdout: '' }
        }
        if (args[0] === 'status') {
          return { code: 0, stderr: '', stdout: '' }
        }
        return run(args, cwd, command, input)
      },
    })
    assert.deepEqual(result, {
      detail:
        'Git removal failed; worktree remains unchanged (exit 1; locked by av)',
      status: 'unchanged',
    })
  }

  // Incomplete recovery variants.
  for (const mode of [
    'snapshot-mismatch',
    'ls-files-fails',
    'checkout-index-fails',
    'dirty-after-restore',
  ] as const) {
    const fixture = makeFixture(t)
    const { run } = createStandardRunner(fixture)
    let sawRemove = false
    const result = await removeWorktreeRecoverably({
      deadline: Date.now() + 60_000,
      entry: fixture.entry,
      repoRoot: fixture.repoRoot,
      run: async (args, cwd, command, input) => {
        if (args[0] === 'worktree' && args[1] === 'remove') {
          sawRemove = true
          return { code: 1, stderr: 'failed\n', stdout: '' }
        }
        if (
          mode === 'snapshot-mismatch' &&
          sawRemove &&
          args[0] === 'rev-parse' &&
          args[1] === '--verify'
        ) {
          return { code: 1, stderr: '', stdout: '' }
        }
        if (args[0] === 'ls-files' && args[1] === '--deleted') {
          if (mode === 'ls-files-fails') {
            return { code: 1, stderr: '', stdout: '' }
          }
          return { code: 0, stderr: '', stdout: 'a.txt\0' }
        }
        if (args[0] === 'checkout-index') {
          return {
            code: mode === 'checkout-index-fails' ? 1 : 0,
            stderr: '',
            stdout: '',
          }
        }
        if (args[0] === 'status') {
          return {
            code: 0,
            stderr: '',
            stdout: mode === 'dirty-after-restore' ? ' M a.txt\0' : '',
          }
        }
        return run(args, cwd, command, input)
      },
    })
    assert.deepEqual(result, {
      detail: 'Git removal failed and recovery was incomplete (exit 1; failed)',
      status: 'failed',
    })
  }
})
