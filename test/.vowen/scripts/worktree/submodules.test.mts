import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { WorktreeCommand } from '../../../../.vowen/scripts/worktree/safety.mts'
import {
  inspectWorktreeSubmoduleRemoval,
  WORKTREE_SUBMODULE_HISTORY_LIMIT,
} from '../../../../.vowen/scripts/worktree/submodules.mts'

const SHA_A = '1111111111111111111111111111111111111111'
const SHA_B = '2222222222222222222222222222222222222222'
const SHA_C = '3333333333333333333333333333333333333333'
const SHA_UNPINNED = '4444444444444444444444444444444444444444'
const FILE_BLOB = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'

const URL_HTTPS = 'https://github.com/example/dep.git'
const URL_SCP = 'git@github.com:example/other.git'
const URL_SSH = 'ssh://git@github.com/example/third.git'

interface SubmoduleFixture {
  candidatePath: string
  commonDir: string
  gitdir: string
  modulesDir: string
  root: string
  upstreamDir: string
}

function createFixture(t: test.TestContext): SubmoduleFixture {
  const root = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-worktree-submodules-')),
  )
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const commonDir = path.join(root, 'repo', '.git')
  const gitdir = path.join(commonDir, 'worktrees', 'wt-1')
  const modulesDir = path.join(gitdir, 'modules')
  const candidatePath = path.join(root, 'wt-1')
  const upstreamDir = path.join(candidatePath, 'upstream')
  mkdirSync(modulesDir, { recursive: true })
  mkdirSync(upstreamDir, { recursive: true })
  return { candidatePath, commonDir, gitdir, modulesDir, root, upstreamDir }
}

function addSubmoduleDirs(
  fixture: SubmoduleFixture,
  options: {
    gitType?: 'dir' | 'file' | 'symlink' | undefined
    name: string
    relative: string
  },
): { cloneDir: string; moduleGitdir: string } {
  const cloneDir = path.join(fixture.candidatePath, options.relative)
  const moduleGitdir = path.join(fixture.modulesDir, options.name)
  mkdirSync(cloneDir, { recursive: true })
  mkdirSync(moduleGitdir, { recursive: true })
  const marker = path.join(cloneDir, '.git')
  if (options.gitType === 'dir') {
    mkdirSync(marker, { recursive: true })
  } else if (options.gitType === 'symlink') {
    symlinkSync(moduleGitdir, marker)
  } else {
    writeFileSync(marker, `gitdir: ${moduleGitdir}\n`)
  }
  return { cloneDir, moduleGitdir }
}

function makeDeclarationsOutput(
  entries: Array<{ name: string; path: string; ref: string; url: string }>,
): string {
  return entries
    .flatMap(entry => [
      `submodule.${entry.name}.path\n${entry.path}\0`,
      `submodule.${entry.name}.ref\n${entry.ref}\0`,
      `submodule.${entry.name}.url\n${entry.url}\0`,
    ])
    .join('')
}

interface CloneStub {
  gitdir: string
  lsFiles?: string | undefined
  ref: string
  remotes?: string | undefined
  revList?: (args: readonly string[]) => string
  revParsePeer?: (ref: string) => { code: number; stdout: string }
  status?: string | undefined
}

function runCandidateCommand(
  fixture: SubmoduleFixture,
  args: readonly string[],
  options: {
    declarationsStdout?: string | undefined
    rootLsFiles?: string | undefined
  },
) {
  if (args[0] === 'rev-parse' && args.includes('--absolute-git-dir')) {
    return {
      code: 0,
      stderr: '',
      stdout: `${fixture.gitdir}\n${fixture.commonDir}\n`,
    }
  }
  if (args[0] === 'ls-files') {
    return {
      code: 0,
      stderr: '',
      stdout: options.rootLsFiles ?? `100644 ${FILE_BLOB} 0\tREADME.md\0`,
    }
  }
  if (args[0] === 'config' && args.includes('.gitmodules')) {
    return {
      code: 0,
      stderr: '',
      stdout: options.declarationsStdout ?? '',
    }
  }
  return undefined
}

function runCloneRevParse(
  cwd: string,
  clone: CloneStub,
  args: readonly string[],
) {
  if (args.includes('--show-toplevel')) {
    return {
      code: 0,
      stderr: '',
      stdout: `${cwd}\n${clone.gitdir}\n${clone.gitdir}\n${clone.ref}\n`,
    }
  }
  if (args[1] === '--verify') {
    const ref = args[2]?.replace(/\^\{commit\}$/u, '') ?? ''
    const resolved = clone.revParsePeer?.(ref)
    return resolved
      ? { ...resolved, stderr: '' }
      : { code: 1, stderr: '', stdout: '' }
  }
  return undefined
}

function runCloneCommand(
  cwd: string,
  clone: CloneStub,
  args: readonly string[],
) {
  if (args[0] === 'rev-parse') {
    return runCloneRevParse(cwd, clone, args)
  }
  if (args[0] === 'ls-files') {
    return {
      code: 0,
      stderr: '',
      stdout: clone.lsFiles ?? `100644 ${FILE_BLOB} 0\tindex.js\0`,
    }
  }
  if (args[0] === 'status') {
    return { code: 0, stderr: '', stdout: clone.status ?? '' }
  }
  if (args[0] === 'config' && args.includes('--get-regexp')) {
    return {
      code: 0,
      stderr: '',
      stdout: clone.remotes ?? `remote.origin.url\n${URL_HTTPS}\0`,
    }
  }
  if (args[0] === 'rev-list') {
    return {
      code: 0,
      stderr: '',
      stdout: clone.revList?.(args) ?? '',
    }
  }
  return undefined
}

function createDefaultRunner(
  fixture: SubmoduleFixture,
  clones: Record<string, CloneStub>,
  options: {
    declarationsStdout?: string | undefined
    rootLsFiles?: string | undefined
  } = {},
): WorktreeCommand {
  return async (args, cwd) => {
    const result =
      cwd === fixture.candidatePath
        ? runCandidateCommand(fixture, args, options)
        : clones[cwd]
          ? runCloneCommand(cwd, clones[cwd], args)
          : undefined
    return result ?? { code: 1, stderr: 'unexpected command', stdout: '' }
  }
}

test('WORKTREE_SUBMODULE_HISTORY_LIMIT is 64', () => {
  assert.equal(WORKTREE_SUBMODULE_HISTORY_LIMIT, 64)
})

test('inspectWorktreeSubmoduleRemoval returns ordinary when modules dir is absent or empty', async t => {
  const fixture = createFixture(t)
  rmSync(fixture.modulesDir, { force: true, recursive: true })

  const run = createDefaultRunner(fixture, {})
  assert.equal(
    await inspectWorktreeSubmoduleRemoval({
      candidatePath: fixture.candidatePath,
      deadline: Date.now() + 30_000,
      run,
    }),
    'ordinary',
  )

  mkdirSync(fixture.modulesDir, { recursive: true })
  assert.equal(
    await inspectWorktreeSubmoduleRemoval({
      candidatePath: fixture.candidatePath,
      deadline: Date.now() + 30_000,
      run,
    }),
    'ordinary',
  )
})

test('inspectWorktreeSubmoduleRemoval returns force for verified single and peer submodules', async t => {
  const fixture = createFixture(t)
  const cloneA = addSubmoduleDirs(fixture, {
    name: 'upstream/alpha',
    relative: 'upstream/alpha',
  })
  const cloneB = addSubmoduleDirs(fixture, {
    name: 'beta',
    relative: 'upstream/beta',
  })
  const cloneC = addSubmoduleDirs(fixture, {
    gitType: 'dir',
    name: 'gamma',
    relative: 'upstream/gamma',
  })
  rmSync(cloneC.moduleGitdir, { force: true, recursive: true })
  mkdirSync(path.join(cloneA.cloneDir, 'src'), { recursive: true })
  writeFileSync(path.join(cloneA.cloneDir, 'src', 'file.ts'), 'export {}\n')

  const declarationsStdout = makeDeclarationsOutput([
    {
      name: 'upstream/alpha',
      path: 'upstream/alpha',
      ref: SHA_A,
      url: URL_HTTPS,
    },
    { name: 'beta', path: 'upstream/beta', ref: SHA_B, url: URL_HTTPS },
    { name: 'gamma', path: 'upstream/gamma', ref: SHA_C, url: URL_SCP },
    { name: 'missing', path: 'upstream/missing', ref: SHA_C, url: URL_SSH },
  ])

  let revListCallsA = 0
  const baseRunner = createDefaultRunner(
    fixture,
    {
      [cloneA.cloneDir]: {
        gitdir: cloneA.moduleGitdir,
        lsFiles: '',
        ref: SHA_A,
        remotes: `remote.upstream.url\nhttps://other.invalid/x.git\0remote.origin.url\n${URL_HTTPS}\0`,
        revList: () => {
          revListCallsA += 1
          return revListCallsA === 1 ? `${SHA_UNPINNED}\n` : ''
        },
        revParsePeer: ref =>
          ref === SHA_B
            ? { code: 0, stdout: `${SHA_B}\n` }
            : { code: 1, stdout: '' },
      },
      [cloneB.cloneDir]: {
        gitdir: cloneB.moduleGitdir,
        ref: SHA_B,
        remotes: `remote.origin.url\n${URL_HTTPS}\0`,
      },
      [cloneC.cloneDir]: {
        gitdir: path.join(cloneC.cloneDir, '.git'),
        ref: SHA_C,
        remotes: `remote.origin.url\n${URL_SCP}\0`,
      },
    },
    {
      declarationsStdout,
      rootLsFiles: '',
    },
  )

  const run: WorktreeCommand = async (args, cwd, command, input) => {
    if (args[0] === 'merge-base' && args[1] === '--is-ancestor') {
      assert.equal(cwd, cloneB.cloneDir)
      assert.equal(args[2], SHA_UNPINNED)
      assert.equal(args[3], SHA_B)
      return { code: 0, stderr: '', stdout: '' }
    }
    return baseRunner(args, cwd, command, input)
  }

  assert.equal(
    await inspectWorktreeSubmoduleRemoval({
      candidatePath: fixture.candidatePath,
      deadline: Date.now() + 30_000,
      run,
    }),
    'force',
  )
})

test('inspectWorktreeSubmoduleRemoval checks deadline, worktree layout, and gitlinks', async t => {
  const fixture = createFixture(t)
  const cloneA = addSubmoduleDirs(fixture, {
    name: 'alpha',
    relative: 'upstream/alpha',
  })
  const declarationsStdout = makeDeclarationsOutput([
    { name: 'alpha', path: 'upstream/alpha', ref: SHA_A, url: URL_HTTPS },
  ])
  const run = createDefaultRunner(
    fixture,
    {
      [cloneA.cloneDir]: {
        gitdir: cloneA.moduleGitdir,
        ref: SHA_A,
      },
    },
    { declarationsStdout },
  )

  assert.equal(
    await inspectWorktreeSubmoduleRemoval({
      candidatePath: fixture.candidatePath,
      deadline: Date.now() - 1,
      run,
    }),
    'unsafe',
  )

  assert.equal(
    await inspectWorktreeSubmoduleRemoval({
      candidatePath: path.join(fixture.root, 'does-not-exist'),
      deadline: Date.now() + 30_000,
      run,
    }),
    'unsafe',
  )

  assert.equal(
    await inspectWorktreeSubmoduleRemoval({
      candidatePath: fixture.candidatePath,
      deadline: Date.now() + 30_000,
      run: async () => ({ code: 0, stderr: '', stdout: 'only-one-line\n' }),
    }),
    'unsafe',
  )

  const badGitdir = path.join(fixture.commonDir, 'not-worktrees', 'wt-1')
  mkdirSync(badGitdir, { recursive: true })
  assert.equal(
    await inspectWorktreeSubmoduleRemoval({
      candidatePath: fixture.candidatePath,
      deadline: Date.now() + 30_000,
      run: async () => ({
        code: 0,
        stderr: '',
        stdout: `${badGitdir}\n${fixture.commonDir}\n`,
      }),
    }),
    'unsafe',
  )

  rmSync(fixture.modulesDir, { force: true, recursive: true })
  writeFileSync(fixture.modulesDir, 'not-a-directory')
  assert.equal(
    await inspectWorktreeSubmoduleRemoval({
      candidatePath: fixture.candidatePath,
      deadline: Date.now() + 30_000,
      run,
    }),
    'unsafe',
  )
  rmSync(fixture.modulesDir, { force: true })
  mkdirSync(cloneA.moduleGitdir, { recursive: true })

  const gitlinkRunner = createDefaultRunner(
    fixture,
    { [cloneA.cloneDir]: { gitdir: cloneA.moduleGitdir, ref: SHA_A } },
    {
      declarationsStdout,
      rootLsFiles: `160000 ${SHA_A} 0\tupstream/alpha\0`,
    },
  )
  assert.equal(
    await inspectWorktreeSubmoduleRemoval({
      candidatePath: fixture.candidatePath,
      deadline: Date.now() + 30_000,
      run: gitlinkRunner,
    }),
    'unsafe',
  )
})

test('inspectWorktreeSubmoduleRemoval rejects malformed .gitmodules declarations and upstream entries', async t => {
  const fixture = createFixture(t)
  const cloneA = addSubmoduleDirs(fixture, {
    name: 'alpha',
    relative: 'upstream/alpha',
  })

  const badConfigs = [
    '',
    'no-null-terminator',
    'invalid-row\0',
    'submodule.alpha.unknown\nval\0',
    `submodule.alpha.path\nupstream/alpha\0submodule.alpha.path\nupstream/alpha\0`,
    `submodule.alpha.path\nupstream/alpha\0submodule.alpha.ref\nnot-a-sha\0submodule.alpha.url\n${URL_HTTPS}\0`,
    `submodule.alpha.path\nupstream/alpha\0submodule.alpha.ref\n${SHA_A}\0submodule.alpha.url\nhttp://insecure.example/repo.git\0`,
    `submodule.alpha.path\nupstream/alpha\0submodule.alpha.ref\n${SHA_A}\0submodule.alpha.url\nnot a url\0`,
    `submodule.alpha.path\nother/alpha\0submodule.alpha.ref\n${SHA_A}\0submodule.alpha.url\n${URL_HTTPS}\0`,
    `submodule.a.path\nupstream/alpha\0submodule.a.ref\n${SHA_A}\0submodule.a.url\n${URL_HTTPS}\0submodule.b.path\nupstream/alpha\0submodule.b.ref\n${SHA_B}\0submodule.b.url\n${URL_SSH}\0`,
  ]

  for (const declarationsStdout of badConfigs) {
    const run = createDefaultRunner(
      fixture,
      { [cloneA.cloneDir]: { gitdir: cloneA.moduleGitdir, ref: SHA_A } },
      { declarationsStdout },
    )
    assert.equal(
      await inspectWorktreeSubmoduleRemoval({
        candidatePath: fixture.candidatePath,
        deadline: Date.now() + 30_000,
        run,
      }),
      'unsafe',
    )
  }

  const validDeclarations = makeDeclarationsOutput([
    { name: 'alpha', path: 'upstream/alpha', ref: SHA_A, url: URL_HTTPS },
  ])
  const validRunner = createDefaultRunner(
    fixture,
    { [cloneA.cloneDir]: { gitdir: cloneA.moduleGitdir, ref: SHA_A } },
    { declarationsStdout: validDeclarations },
  )

  mkdirSync(path.join(fixture.upstreamDir, 'undeclared'), { recursive: true })
  assert.equal(
    await inspectWorktreeSubmoduleRemoval({
      candidatePath: fixture.candidatePath,
      deadline: Date.now() + 30_000,
      run: validRunner,
    }),
    'unsafe',
  )
  rmSync(path.join(fixture.upstreamDir, 'undeclared'), {
    force: true,
    recursive: true,
  })
})

test('inspectWorktreeSubmoduleRemoval rejects unsafe clones, lock markers, remotes, metadata, and history', async t => {
  const fixture = createFixture(t)
  const cloneA = addSubmoduleDirs(fixture, {
    name: 'alpha',
    relative: 'upstream/alpha',
  })
  const declarationsStdout = makeDeclarationsOutput([
    { name: 'alpha', path: 'upstream/alpha', ref: SHA_A, url: URL_HTTPS },
  ])

  const markerLock = path.join(cloneA.moduleGitdir, 'index.lock')
  writeFileSync(markerLock, '')
  assert.equal(
    await inspectWorktreeSubmoduleRemoval({
      candidatePath: fixture.candidatePath,
      deadline: Date.now() + 30_000,
      run: createDefaultRunner(
        fixture,
        { [cloneA.cloneDir]: { gitdir: cloneA.moduleGitdir, ref: SHA_A } },
        { declarationsStdout },
      ),
    }),
    'unsafe',
  )
  rmSync(markerLock, { force: true })

  assert.equal(
    await inspectWorktreeSubmoduleRemoval({
      candidatePath: fixture.candidatePath,
      deadline: Date.now() + 30_000,
      run: createDefaultRunner(
        fixture,
        {
          [cloneA.cloneDir]: {
            gitdir: cloneA.moduleGitdir,
            ref: SHA_A,
            status: ' M dirty.txt\0',
          },
        },
        { declarationsStdout },
      ),
    }),
    'unsafe',
  )

  assert.equal(
    await inspectWorktreeSubmoduleRemoval({
      candidatePath: fixture.candidatePath,
      deadline: Date.now() + 30_000,
      run: createDefaultRunner(
        fixture,
        {
          [cloneA.cloneDir]: {
            gitdir: cloneA.moduleGitdir,
            ref: SHA_A,
            remotes: 'remote.origin.url\nhttps://example.com/mismatch.git\0',
          },
        },
        { declarationsStdout },
      ),
    }),
    'unsafe',
  )

  assert.equal(
    await inspectWorktreeSubmoduleRemoval({
      candidatePath: fixture.candidatePath,
      deadline: Date.now() + 30_000,
      run: createDefaultRunner(
        fixture,
        {
          [cloneA.cloneDir]: {
            gitdir: cloneA.moduleGitdir,
            ref: SHA_A,
            revList: () => `${SHA_UNPINNED}\n`,
          },
        },
        { declarationsStdout },
      ),
    }),
    'unsafe',
  )

  const nestedGitDir = path.join(cloneA.cloneDir, 'nested', '.git')
  mkdirSync(nestedGitDir, { recursive: true })
  assert.equal(
    await inspectWorktreeSubmoduleRemoval({
      candidatePath: fixture.candidatePath,
      deadline: Date.now() + 30_000,
      run: createDefaultRunner(
        fixture,
        { [cloneA.cloneDir]: { gitdir: cloneA.moduleGitdir, ref: SHA_A } },
        { declarationsStdout },
      ),
    }),
    'unsafe',
  )
  rmSync(path.join(cloneA.cloneDir, 'nested'), {
    force: true,
    recursive: true,
  })

  const strayModule = path.join(fixture.modulesDir, 'stray')
  mkdirSync(strayModule, { recursive: true })
  assert.equal(
    await inspectWorktreeSubmoduleRemoval({
      candidatePath: fixture.candidatePath,
      deadline: Date.now() + 30_000,
      run: createDefaultRunner(
        fixture,
        { [cloneA.cloneDir]: { gitdir: cloneA.moduleGitdir, ref: SHA_A } },
        { declarationsStdout },
      ),
    }),
    'unsafe',
  )
  rmSync(strayModule, { force: true, recursive: true })

  // Duplicate metadata path from two declarations sharing one name/gitdir
  const cloneB = addSubmoduleDirs(fixture, {
    name: 'alpha-b',
    relative: 'upstream/alpha-b',
  })
  rmSync(cloneB.moduleGitdir, { force: true, recursive: true })
  writeFileSync(
    path.join(cloneB.cloneDir, '.git'),
    `gitdir: ${cloneA.moduleGitdir}\n`,
  )
  const dupMetadataDeclarations = makeDeclarationsOutput([
    { name: 'alpha', path: 'upstream/alpha', ref: SHA_A, url: URL_HTTPS },
    { name: 'alpha-b', path: 'upstream/alpha-b', ref: SHA_A, url: URL_HTTPS },
  ])
  assert.equal(
    await inspectWorktreeSubmoduleRemoval({
      candidatePath: fixture.candidatePath,
      deadline: Date.now() + 30_000,
      run: createDefaultRunner(
        fixture,
        {
          [cloneA.cloneDir]: { gitdir: cloneA.moduleGitdir, ref: SHA_A },
          [cloneB.cloneDir]: { gitdir: cloneA.moduleGitdir, ref: SHA_A },
        },
        { declarationsStdout: dupMetadataDeclarations },
      ),
    }),
    'unsafe',
  )
  rmSync(cloneB.cloneDir, { force: true, recursive: true })

  // Exceeding WORKTREE_SUBMODULE_HISTORY_LIMIT with peer retention
  const peerB = addSubmoduleDirs(fixture, {
    name: 'peer-b',
    relative: 'upstream/peer-b',
  })
  const peerDeclarations = makeDeclarationsOutput([
    { name: 'alpha', path: 'upstream/alpha', ref: SHA_A, url: URL_HTTPS },
    { name: 'peer-b', path: 'upstream/peer-b', ref: SHA_B, url: URL_HTTPS },
  ])
  let count = 0
  const overflowBase = createDefaultRunner(
    fixture,
    {
      [cloneA.cloneDir]: {
        gitdir: cloneA.moduleGitdir,
        ref: SHA_A,
        revList: () => {
          count += 1
          const hex = count.toString(16).padStart(40, '0')
          return `${hex}\n`
        },
      },
      [peerB.cloneDir]: {
        gitdir: peerB.moduleGitdir,
        ref: SHA_B,
      },
    },
    { declarationsStdout: peerDeclarations },
  )
  assert.equal(
    await inspectWorktreeSubmoduleRemoval({
      candidatePath: fixture.candidatePath,
      deadline: Date.now() + 30_000,
      run: async (args, cwd, command, input) => {
        if (args[0] === 'merge-base' && args[1] === '--is-ancestor') {
          return { code: 0, stderr: '', stdout: '' }
        }
        return overflowBase(args, cwd, command, input)
      },
    }),
    'unsafe',
  )
  assert.equal(count, WORKTREE_SUBMODULE_HISTORY_LIMIT + 1)

  // Non-ENOENT lstat error on clone path
  chmodSync(fixture.upstreamDir, 0o000)
  try {
    assert.equal(
      await inspectWorktreeSubmoduleRemoval({
        candidatePath: fixture.candidatePath,
        deadline: Date.now() + 30_000,
        run: createDefaultRunner(
          fixture,
          { [cloneA.cloneDir]: { gitdir: cloneA.moduleGitdir, ref: SHA_A } },
          { declarationsStdout },
        ),
      }),
      'unsafe',
    )
  } finally {
    chmodSync(fixture.upstreamDir, 0o755)
  }
})
