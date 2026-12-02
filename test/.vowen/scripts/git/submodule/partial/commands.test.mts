import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { toWorktreeRelative as realToWorktreeRelative } from '../../../../../../.vowen/scripts/git/submodule/partial/internal.mts'
import type {
  CommonOpts,
  Gitmodules,
  Submodule,
} from '../../../../../../.vowen/scripts/git/submodule/partial/internal.mts'

const COMMANDS_URL = pathToFileURL(
  fileURLToPath(
    new URL(
      '../../../../../../.vowen/scripts/git/submodule/partial/commands.mts',
      import.meta.url,
    ),
  ),
).href

const MOCK_KEY = Symbol.for('vowen.test.git.submodule.partial.commands.mocks')

class ExitSignal extends Error {
  readonly code: number
  constructor(code: number) {
    super(`process.exit(${code})`)
    this.code = code
  }
}

interface MockState {
  applySparsePatternsCalls: Array<{
    config: CommonOpts & { mode?: string | undefined }
    sparsePatterns: string
    submoduleWorktreeRoot: string
  }>
  errors: string[]
  gitmodules: Gitmodules
  logs: string[]
  onReadGitOutput: (
    gitArgs: string[],
    options?: { okReturnCodes?: number[] | undefined },
  ) => string
  readGitOutputCalls: Array<{
    gitArgs: string[]
    options: { okReturnCodes?: number[] | undefined } | undefined
  }>
  readGitmodulesCalls: Array<{ config: CommonOpts; worktreeRoot: string }>
  roots: { repoRoot: string; worktreeRoot: string }
  runGitCalls: Array<{
    config: CommonOpts
    gitArgs: string[]
    runOptions: { okReturnCodes?: number[] | undefined } | undefined
  }>
  toWorktreeRelative: (worktreeRoot: string, input: string) => string
  warns: string[]
}

const mockState: MockState = {
  applySparsePatternsCalls: [],
  errors: [],
  gitmodules: { byName: new Map(), byPath: new Map() },
  logs: [],
  onReadGitOutput: () => '',
  readGitOutputCalls: [],
  readGitmodulesCalls: [],
  roots: { repoRoot: '/tmp/repo', worktreeRoot: '/tmp/worktree' },
  runGitCalls: [],
  toWorktreeRelative: realToWorktreeRelative,
  warns: [],
}

function resetMockState(
  worktreeRoot: string,
  repoRoot: string,
  submodules: Submodule[] = [],
) {
  mockState.applySparsePatternsCalls.length = 0
  mockState.errors.length = 0
  mockState.logs.length = 0
  mockState.warns.length = 0
  mockState.readGitOutputCalls.length = 0
  mockState.readGitmodulesCalls.length = 0
  mockState.runGitCalls.length = 0
  mockState.onReadGitOutput = () => ''
  mockState.roots = { repoRoot, worktreeRoot }
  const byName = new Map<string, Submodule>()
  const byPath = new Map<string, Submodule>()
  for (const sub of submodules) {
    byName.set(sub.name, sub)
    if (sub.path) {
      byPath.set(sub.path, sub)
    }
  }
  mockState.gitmodules = { byName, byPath }
}

;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const INTERNAL_MOCK_URL = `data:text/javascript,${encodeURIComponent(`
const state = globalThis[Symbol.for('vowen.test.git.submodule.partial.commands.mocks')]
export const logger = {
  log(msg) { state.logs.push(String(msg)) },
  warn(msg) { state.warns.push(String(msg)) },
  error(msg) { state.errors.push(String(msg)) },
}
export async function getRoots() {
  return state.roots
}
export async function readGitmodules(config, worktreeRoot) {
  state.readGitmodulesCalls.push({ config, worktreeRoot })
  return state.gitmodules
}
export async function readGitOutput(gitArgs, options) {
  state.readGitOutputCalls.push({ gitArgs, options })
  return state.onReadGitOutput(gitArgs, options)
}
export async function runGit(config, gitArgs, runOptions) {
  state.runGitCalls.push({ config, gitArgs, runOptions })
  return config.dryRun ? undefined : { code: 0 }
}
export async function applySparsePatterns(submoduleWorktreeRoot, sparsePatterns, config) {
  state.applySparsePatternsCalls.push({ submoduleWorktreeRoot, sparsePatterns, config })
}
export function toWorktreeRelative(worktreeRoot, input) {
  return state.toWorktreeRelative(worktreeRoot, input)
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === COMMANDS_URL && specifier === './internal.mts') {
      return { shortCircuit: true, url: INTERNAL_MOCK_URL }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

const {
  buildAddCloneArgs,
  buildCheckoutArgs,
  buildCoreWorktreeConfigArgs,
  buildSaveSparseModeSetArgs,
  buildSaveSparseModeUnsetArgs,
  buildSaveSparseSetArgs,
  buildSaveSparseUnsetArgs,
  buildSparseCheckoutDisableArgs,
  buildSubmoduleAddArgs,
  buildSubmoduleCloneArgs,
  cmdAdd,
  cmdClone,
  cmdRestoreSparse,
  cmdSaveSparse,
  decideCloneAction,
  decideCloneCheckoutArgs,
  isShallowDeclared,
  isUpstreamReferencePath,
  parseStagedGitlinks,
  resolvePinnedCommit,
} = await import(COMMANDS_URL)

function makeTempRoots(t: test.TestContext): {
  repoRoot: string
  tmpDir: string
  worktreeRoot: string
} {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-partial-cmd-'))
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }))
  const worktreeRoot = path.join(tmpDir, 'worktree')
  const repoRoot = path.join(tmpDir, 'gitdir')
  mkdirSync(worktreeRoot, { recursive: true })
  mkdirSync(repoRoot, { recursive: true })
  return { repoRoot, tmpDir, worktreeRoot }
}

test('pure arg builders and predicate helpers cover all flag combinations', () => {
  assert.deepEqual(
    buildAddCloneArgs(
      {
        branch: 'main',
        repository: 'https://example.com/repo.git',
        sparse: true,
      },
      '/repo/modules/foo',
      '/wt/foo',
    ),
    [
      'clone',
      '--filter=blob:none',
      '--no-checkout',
      '--separate-git-dir',
      '/repo/modules/foo',
      '--branch',
      'main',
      '--sparse',
      'https://example.com/repo.git',
      '/wt/foo',
    ],
  )
  assert.deepEqual(
    buildAddCloneArgs(
      {
        branch: undefined,
        repository: 'https://example.com/repo.git',
        sparse: false,
      },
      '/repo/modules/foo',
      '/wt/foo',
    ),
    [
      'clone',
      '--filter=blob:none',
      '--no-checkout',
      '--separate-git-dir',
      '/repo/modules/foo',
      'https://example.com/repo.git',
      '/wt/foo',
    ],
  )

  assert.equal(isShallowDeclared(undefined), false)
  assert.equal(isShallowDeclared('1'), true)
  assert.equal(isShallowDeclared(' TRUE '), true)
  assert.equal(isShallowDeclared('Yes'), true)
  assert.equal(isShallowDeclared('false'), false)
  assert.equal(isShallowDeclared('0'), false)

  assert.deepEqual(
    buildSubmoduleCloneArgs(
      { branch: 'dev', shallow: 'true' },
      'https://example.com/sub.git',
      '/repo/modules/sub',
      '/wt/sub',
    ),
    [
      'clone',
      '--filter=blob:none',
      '--no-checkout',
      '--separate-git-dir',
      '/repo/modules/sub',
      '--branch',
      'dev',
      '--depth=1',
      '--single-branch',
      'https://example.com/sub.git',
      '/wt/sub',
    ],
  )
  assert.deepEqual(
    buildSubmoduleCloneArgs(
      { branch: undefined, shallow: 'false' },
      'https://example.com/sub.git',
      '/repo/modules/sub',
      '/wt/sub',
    ),
    [
      'clone',
      '--filter=blob:none',
      '--no-checkout',
      '--separate-git-dir',
      '/repo/modules/sub',
      'https://example.com/sub.git',
      '/wt/sub',
    ],
  )

  assert.deepEqual(buildCheckoutArgs('/wt/sub', 'main'), [
    '-C',
    '/wt/sub',
    'checkout',
    'main',
  ])
  assert.deepEqual(buildCheckoutArgs('/wt/sub', undefined), [
    '-C',
    '/wt/sub',
    'checkout',
  ])

  const staged = parseStagedGitlinks(
    [
      '',
      'malformed-without-tab',
      '100644 deadbeef 0\tREADME.md',
      '160000\tmissing-sha',
      '160000 abc123 0\tvendor/a',
      '160000 def456 0\tvendor/b',
      '',
    ].join('\r\n'),
  )
  assert.deepEqual(
    [...staged.entries()],
    [
      ['vendor/a', 'abc123'],
      ['vendor/b', 'def456'],
    ],
  )

  assert.equal(resolvePinnedCommit({ ref: '  abc123  ' }, 'gitlink'), 'abc123')
  assert.equal(resolvePinnedCommit({ ref: '   ' }, 'gitlink'), 'gitlink')
  assert.equal(resolvePinnedCommit({ ref: undefined }, undefined), undefined)

  assert.equal(
    decideCloneAction({ repoNonempty: true, worktreeNonempty: true }),
    'skip-cloned',
  )
  assert.equal(
    decideCloneAction({ repoNonempty: true, worktreeNonempty: false }),
    'reclone',
  )
  assert.equal(
    decideCloneAction({ repoNonempty: false, worktreeNonempty: true }),
    'skip-worktree-conflict',
  )
  assert.equal(
    decideCloneAction({ repoNonempty: false, worktreeNonempty: false }),
    'clone',
  )

  assert.deepEqual(decideCloneCheckoutArgs('main', 'sha1', 'sha1'), ['main'])
  assert.deepEqual(decideCloneCheckoutArgs('main', 'sha1', 'sha2'), [
    '--detach',
    'sha1',
  ])
  assert.deepEqual(decideCloneCheckoutArgs(undefined, 'sha1', 'sha1'), [
    '--detach',
    'sha1',
  ])

  assert.deepEqual(buildCoreWorktreeConfigArgs('/wt/sub'), [
    '-C',
    '/wt/sub',
    'config',
    'core.worktree',
    '/wt/sub'.replaceAll(path.sep, '/'),
  ])

  assert.equal(isUpstreamReferencePath('upstream'), true)
  assert.equal(isUpstreamReferencePath('upstream/libfoo'), true)
  assert.equal(isUpstreamReferencePath('vendor/libfoo'), false)

  assert.deepEqual(
    buildSubmoduleAddArgs(
      {
        branch: 'main',
        name: 'custom',
        repository: 'https://example.com/a.git',
      },
      '/wt',
      'vendor/a',
    ),
    [
      '-C',
      '/wt',
      'submodule',
      'add',
      '-b',
      'main',
      '--name',
      'custom',
      'https://example.com/a.git',
      'vendor/a',
    ],
  )
  assert.deepEqual(
    buildSubmoduleAddArgs(
      {
        branch: undefined,
        name: undefined,
        repository: 'https://example.com/a.git',
      },
      '/wt',
      'vendor/a',
    ),
    ['-C', '/wt', 'submodule', 'add', 'https://example.com/a.git', 'vendor/a'],
  )

  assert.deepEqual(buildSaveSparseSetArgs('/wt', 'sub', 'src docs'), [
    '-C',
    '/wt',
    'config',
    '-f',
    '.gitmodules',
    'submodule.sub.sparse-checkout',
    'src docs',
  ])
  assert.deepEqual(buildSaveSparseUnsetArgs('/wt', 'sub'), [
    '-C',
    '/wt',
    'config',
    '-f',
    '.gitmodules',
    '--unset',
    'submodule.sub.sparse-checkout',
  ])
  assert.deepEqual(buildSaveSparseModeSetArgs('/wt', 'sub', 'no-cone'), [
    '-C',
    '/wt',
    'config',
    '-f',
    '.gitmodules',
    'submodule.sub.sparse-mode',
    'no-cone',
  ])
  assert.deepEqual(buildSaveSparseModeUnsetArgs('/wt', 'sub'), [
    '-C',
    '/wt',
    'config',
    '-f',
    '.gitmodules',
    '--unset',
    'submodule.sub.sparse-mode',
  ])
  assert.deepEqual(buildSparseCheckoutDisableArgs('/wt/sub'), [
    '-C',
    '/wt/sub',
    'sparse-checkout',
    'disable',
  ])
})

test('cmdAdd clones, checks out, configures core.worktree, and registers submodule', async t => {
  const { repoRoot, worktreeRoot } = makeTempRoots(t)
  resetMockState(worktreeRoot, repoRoot)

  const subPath = path.join(worktreeRoot, 'vendor', 'liba')
  mkdirSync(subPath, { recursive: true })

  await cmdAdd({
    branch: 'main',
    dryRun: false,
    name: undefined,
    path: subPath,
    repository: 'https://example.com/liba.git',
    sparse: true,
    verbose: true,
  })

  assert.equal(mockState.logs.length, 2)
  assert.match(mockState.logs[0]!, /worktree root:/)
  assert.match(mockState.logs[1]!, /repo root:/)
  assert.equal(mockState.readGitOutputCalls.length, 1)
  assert.deepEqual(mockState.readGitOutputCalls[0]!.gitArgs, [
    '-C',
    worktreeRoot,
    'ls-files',
    '--cached',
    'vendor/liba',
  ])
  assert.equal(mockState.runGitCalls.length, 4)
  assert.equal(mockState.runGitCalls[0]!.gitArgs[0], 'clone')
  assert.equal(mockState.runGitCalls[1]!.gitArgs[2], 'checkout')
  assert.equal(mockState.runGitCalls[2]!.gitArgs[2], 'config')
  assert.equal(mockState.runGitCalls[3]!.gitArgs[2], 'submodule')
})

test('cmdAdd supports dryRun without creating directories and explicit custom name', async t => {
  const { repoRoot, worktreeRoot } = makeTempRoots(t)
  resetMockState(worktreeRoot, repoRoot)

  const subPath = path.join(worktreeRoot, 'vendor', 'libb')
  await cmdAdd({
    branch: undefined,
    dryRun: true,
    name: 'custom-libb',
    path: subPath,
    repository: 'https://example.com/libb.git',
    sparse: false,
    verbose: false,
  })

  assert.equal(mockState.logs.length, 0)
  assert.equal(mockState.runGitCalls.length, 4)
  assert.equal(
    mockState.runGitCalls[0]!.gitArgs[4],
    path.join(repoRoot, 'modules', 'custom-libb'),
  )
  assert.ok(mockState.runGitCalls[3]!.gitArgs.includes('--name'))
})

test('cmdAdd exits on upstream reference path, existing repo, nonempty worktree, and nonempty index', async t => {
  const { repoRoot, worktreeRoot } = makeTempRoots(t)
  t.mock.method(process, 'exit', (code?: number) => {
    throw new ExitSignal(code ?? 0)
  })

  resetMockState(worktreeRoot, repoRoot)
  await assert.rejects(
    cmdAdd({
      branch: undefined,
      dryRun: false,
      name: undefined,
      path: path.join(worktreeRoot, 'upstream', 'zlib'),
      repository: 'https://example.com/zlib.git',
      sparse: false,
      verbose: false,
    }),
    err => err instanceof ExitSignal && err.code === 1,
  )
  assert.match(mockState.errors[0]!, /Refusing to `submodule add`/)

  resetMockState(worktreeRoot, repoRoot)
  mkdirSync(path.join(repoRoot, 'modules', 'vendor', 'existing'), {
    recursive: true,
  })
  await assert.rejects(
    cmdAdd({
      branch: undefined,
      dryRun: false,
      name: undefined,
      path: path.join(worktreeRoot, 'vendor', 'existing'),
      repository: 'https://example.com/existing.git',
      sparse: false,
      verbose: false,
    }),
    err => err instanceof ExitSignal && err.code === 1,
  )
  assert.match(mockState.errors[0]!, /repo already exists!/)

  resetMockState(worktreeRoot, repoRoot)
  const nonemptyWt = path.join(worktreeRoot, 'vendor', 'dirty')
  mkdirSync(nonemptyWt, { recursive: true })
  writeFileSync(path.join(nonemptyWt, 'file.txt'), 'content')
  await assert.rejects(
    cmdAdd({
      branch: undefined,
      dryRun: false,
      name: undefined,
      path: nonemptyWt,
      repository: 'https://example.com/dirty.git',
      sparse: false,
      verbose: false,
    }),
    err => err instanceof ExitSignal && err.code === 1,
  )
  assert.match(mockState.errors[0]!, /submodule worktree is nonempty!/)

  resetMockState(worktreeRoot, repoRoot)
  mockState.onReadGitOutput = () => 'vendor/indexed/file.txt\n'
  await assert.rejects(
    cmdAdd({
      branch: undefined,
      dryRun: false,
      name: undefined,
      path: path.join(worktreeRoot, 'vendor', 'indexed'),
      repository: 'https://example.com/indexed.git',
      sparse: false,
      verbose: false,
    }),
    err => err instanceof ExitSignal && err.code === 1,
  )
  assert.match(mockState.errors[0]!, /nonempty in the index!/)
})

test('cmdClone handles tracked/untracked, skip/reclone/conflict, missing url, sparse patterns, and branch checkout', async t => {
  const { repoRoot, worktreeRoot } = makeTempRoots(t)

  const subTracked: Submodule = {
    branch: 'main',
    name: 'vendor/tracked',
    path: 'vendor/tracked',
    shallow: 'true',
    'sparse-checkout': 'src/ docs/',
    'sparse-mode': 'no-cone',
    url: 'https://example.com/tracked.git',
  }
  const subReclone: Submodule = {
    branch: 'dev',
    name: 'upstream/reclone',
    path: 'upstream/reclone',
    ref: 'deadbeef',
    url: 'https://example.com/reclone.git',
  }
  const subAlreadyCloned: Submodule = {
    name: 'vendor/cloned',
    path: 'vendor/cloned',
    ref: '1111111',
    url: 'https://example.com/cloned.git',
  }
  const subConflict: Submodule = {
    name: 'vendor/conflict',
    path: 'vendor/conflict',
    ref: '2222222',
    url: 'https://example.com/conflict.git',
  }
  const subNoUrl: Submodule = {
    name: 'vendor/nourl',
    path: 'vendor/nourl',
    ref: '3333333',
  }

  // Prepare filesystem states:
  // 1. subReclone has nonempty module repo and empty worktree.
  const recloneRepo = path.join(repoRoot, 'modules', subReclone.name)
  mkdirSync(recloneRepo, { recursive: true })
  writeFileSync(path.join(recloneRepo, 'HEAD'), 'ref: refs/heads/dev\n')

  // 2. subAlreadyCloned has nonempty module repo and nonempty worktree.
  const clonedRepo = path.join(repoRoot, 'modules', subAlreadyCloned.name)
  const clonedWt = path.join(worktreeRoot, subAlreadyCloned.path!)
  mkdirSync(clonedRepo, { recursive: true })
  mkdirSync(clonedWt, { recursive: true })
  writeFileSync(path.join(clonedRepo, 'HEAD'), 'ref: refs/heads/main\n')
  writeFileSync(path.join(clonedWt, 'README.md'), 'hi')

  // 3. subConflict has empty/absent module repo and nonempty worktree.
  const conflictWt = path.join(worktreeRoot, subConflict.path!)
  mkdirSync(conflictWt, { recursive: true })
  writeFileSync(path.join(conflictWt, 'unmanaged.txt'), 'keep')

  resetMockState(worktreeRoot, repoRoot, [
    subTracked,
    subReclone,
    subAlreadyCloned,
    subConflict,
    subNoUrl,
  ])

  mockState.onReadGitOutput = gitArgs => {
    if (gitArgs.includes('ls-files')) {
      return [
        '160000 aaaabbbb 0\tvendor/tracked',
        '160000 ccccdddd 0\tvendor/cloned',
      ].join('\n')
    }
    if (gitArgs.includes('rev-parse')) {
      // Match tracked branch head, mismatch reclone branch head.
      if (gitArgs[1]!.endsWith('vendor/tracked')) {
        return 'aaaabbbb\n'
      }
      return 'other-sha\n'
    }
    return ''
  }

  await cmdClone({
    dryRun: false,
    paths: [
      path.join(worktreeRoot, 'vendor/missing-from-gitmodules'),
      path.join(worktreeRoot, 'vendor/tracked'),
      path.join(worktreeRoot, 'upstream/reclone'),
      path.join(worktreeRoot, 'vendor/cloned'),
      path.join(worktreeRoot, 'vendor/conflict'),
      path.join(worktreeRoot, 'vendor/nourl'),
    ],
    verbose: true,
  })

  // Missing from .gitmodules + conflict + missing url => 3 errors
  assert.equal(mockState.errors.length, 3)
  assert.match(
    mockState.errors[0]!,
    /Couldn't find vendor\/missing-from-gitmodules/,
  )
  assert.match(
    mockState.errors[1]!,
    /vendor\/conflict submodule worktree is nonempty!/,
  )
  assert.match(mockState.errors[2]!, /Submodule vendor\/nourl missing url/)

  // Reclone warning emitted
  assert.equal(mockState.warns.length, 1)
  assert.match(mockState.warns[0]!, /discarding the stale module repo/)

  // Sparse checkout applied for vendor/tracked
  assert.equal(mockState.applySparsePatternsCalls.length, 1)
  assert.equal(
    mockState.applySparsePatternsCalls[0]!.sparsePatterns,
    'src/ docs/',
  )
  assert.equal(mockState.applySparsePatternsCalls[0]!.config.mode, 'no-cone')

  // submodule init called only for tracked gitlink paths that were requested
  assert.deepEqual(mockState.runGitCalls[0]!.gitArgs, [
    'submodule',
    'init',
    'vendor/tracked',
    'vendor/cloned',
  ])

  // Checkouts: tracked matches branch head => ['main']; reclone mismatches => ['--detach', 'deadbeef']
  const checkoutCalls = mockState.runGitCalls.filter(c =>
    c.gitArgs.includes('checkout'),
  )
  assert.equal(checkoutCalls.length, 2)
  assert.deepEqual(checkoutCalls[0]!.gitArgs.slice(2), ['checkout', 'main'])
  assert.deepEqual(checkoutCalls[1]!.gitArgs.slice(2), [
    'checkout',
    '--detach',
    'deadbeef',
  ])

  // Summary log: 2 cloned, 4 skipped (missing, already cloned, conflict, no url)
  assert.equal(mockState.logs.at(-1), 'Cloned 2 submodules and skipped 4.')
})

test('cmdClone covers default all-paths mode, quiet skip-cloned, dryRun reclone/branch, and no-tracked-paths', async t => {
  const { repoRoot, worktreeRoot } = makeTempRoots(t)

  const subReclone: Submodule = {
    branch: 'main',
    name: 'upstream/reclone',
    path: 'upstream/reclone',
    ref: 'deadbeef',
    url: 'https://example.com/reclone.git',
  }
  const subCloned: Submodule = {
    name: 'upstream/cloned',
    path: 'upstream/cloned',
    ref: '1111111',
    url: 'https://example.com/cloned.git',
  }

  const recloneRepo = path.join(repoRoot, 'modules', subReclone.name)
  mkdirSync(recloneRepo, { recursive: true })
  writeFileSync(path.join(recloneRepo, 'HEAD'), 'ref: refs/heads/main\n')

  const clonedRepo = path.join(repoRoot, 'modules', subCloned.name)
  const clonedWt = path.join(worktreeRoot, subCloned.path!)
  mkdirSync(clonedRepo, { recursive: true })
  mkdirSync(clonedWt, { recursive: true })
  writeFileSync(path.join(clonedRepo, 'HEAD'), 'ref: refs/heads/main\n')
  writeFileSync(path.join(clonedWt, 'a.txt'), 'ok')

  resetMockState(worktreeRoot, repoRoot, [subReclone, subCloned])

  await cmdClone({
    dryRun: true,
    paths: [],
    verbose: false,
  })

  // No gitlinks => no `submodule init` call; only clone + checkout + core.worktree for subReclone
  assert.equal(
    mockState.runGitCalls.some(c => c.gitArgs[0] === 'submodule'),
    false,
  )
  // dryRun skips rev-parse even when branch is set
  assert.equal(
    mockState.readGitOutputCalls.some(c => c.gitArgs.includes('rev-parse')),
    false,
  )
  // stale repo still exists because dryRun: true
  assert.equal(mockState.warns.length, 1)
  assert.equal(mockState.logs.at(-1), 'Cloned 1 submodules and skipped 1.')
})

test('cmdClone exits when pinned commit cannot be resolved', async t => {
  const { repoRoot, worktreeRoot } = makeTempRoots(t)
  t.mock.method(process, 'exit', (code?: number) => {
    throw new ExitSignal(code ?? 0)
  })

  const subUnpinned: Submodule = {
    name: 'upstream/unpinned',
    path: 'upstream/unpinned',
    url: 'https://example.com/unpinned.git',
  }
  resetMockState(worktreeRoot, repoRoot, [subUnpinned])

  await assert.rejects(
    cmdClone({
      dryRun: false,
      paths: [],
      verbose: false,
    }),
    err => err instanceof ExitSignal && err.code === 1,
  )
  assert.match(
    mockState.errors[0]!,
    /Cannot resolve a pinned commit for upstream\/unpinned/,
  )
})

test('cmdSaveSparse handles missing, empty, enabled (no-cone & cone), and disabled submodules', async t => {
  const { repoRoot, worktreeRoot } = makeTempRoots(t)

  const subEmpty: Submodule = { name: 'vendor/empty', path: 'vendor/empty' }
  const subNoCone: Submodule = {
    name: 'vendor/nocone',
    path: 'vendor/nocone',
  }
  const subCone: Submodule = { name: 'vendor/cone', path: 'vendor/cone' }
  const subDisabled: Submodule = {
    name: 'vendor/disabled',
    path: 'vendor/disabled',
  }

  mkdirSync(path.join(worktreeRoot, 'vendor/empty'), { recursive: true })
  for (const rel of ['vendor/nocone', 'vendor/cone', 'vendor/disabled']) {
    const dir = path.join(worktreeRoot, rel)
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'file'), 'x')
  }

  resetMockState(worktreeRoot, repoRoot, [
    subEmpty,
    subNoCone,
    subCone,
    subDisabled,
  ])

  mockState.onReadGitOutput = gitArgs => {
    const target = gitArgs[1]!
    const key = gitArgs[3]
    if (key === 'core.sparseCheckout') {
      return target.endsWith('vendor/disabled') ? 'false\n' : 'true\n'
    }
    if (gitArgs[2] === 'sparse-checkout' && gitArgs[3] === 'list') {
      return 'src/\ndocs/\n'
    }
    if (key === 'core.sparseCheckoutCone') {
      return target.endsWith('vendor/nocone') ? 'false\n' : 'true\n'
    }
    return ''
  }

  await cmdSaveSparse({
    dryRun: false,
    paths: [
      path.join(worktreeRoot, 'vendor/missing'),
      path.join(worktreeRoot, 'vendor/empty'),
      path.join(worktreeRoot, 'vendor/nocone'),
      path.join(worktreeRoot, 'vendor/cone'),
      path.join(worktreeRoot, 'vendor/disabled'),
    ],
    verbose: false,
  })

  assert.equal(mockState.errors.length, 2)
  assert.match(mockState.errors[0]!, /Couldn't find vendor\/missing/)
  assert.match(
    mockState.errors[1]!,
    /vendor\/empty submodule worktree is empty!/,
  )

  assert.deepEqual(
    mockState.runGitCalls.map(c => c.gitArgs.slice(4)),
    [
      ['.gitmodules', 'submodule.vendor/nocone.sparse-checkout', 'src/ docs/'],
      ['.gitmodules', 'submodule.vendor/nocone.sparse-mode', 'no-cone'],
      ['.gitmodules', 'submodule.vendor/cone.sparse-checkout', 'src/ docs/'],
      ['.gitmodules', '--unset', 'submodule.vendor/cone.sparse-mode'],
      ['.gitmodules', '--unset', 'submodule.vendor/disabled.sparse-checkout'],
      ['.gitmodules', '--unset', 'submodule.vendor/disabled.sparse-mode'],
    ],
  )
  assert.deepEqual(mockState.logs, [
    'Saved sparse-checkout patterns for vendor/nocone.',
    'Saved sparse-checkout patterns for vendor/cone.',
    'Sparse checkout not enabled for vendor/disabled.',
  ])

  // Also cover empty `paths` defaulting to all gitmodules entries
  resetMockState(worktreeRoot, repoRoot, [subDisabled])
  mockState.onReadGitOutput = () => 'false\n'
  await cmdSaveSparse({ dryRun: true, paths: [], verbose: false })
  assert.deepEqual(mockState.logs, [
    'Sparse checkout not enabled for vendor/disabled.',
  ])
})

test('cmdRestoreSparse handles missing, empty, sparse-enabled, and sparse-disabled submodules', async t => {
  const { repoRoot, worktreeRoot } = makeTempRoots(t)

  const subEmpty: Submodule = { name: 'vendor/empty', path: 'vendor/empty' }
  const subSparse: Submodule = {
    name: 'vendor/sparse',
    path: 'vendor/sparse',
    'sparse-checkout': 'include/ src/',
    'sparse-mode': 'no-cone',
  }
  const subFull: Submodule = {
    name: 'vendor/full',
    path: 'vendor/full',
  }

  for (const rel of ['vendor/sparse', 'vendor/full']) {
    const dir = path.join(worktreeRoot, rel)
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'file'), 'x')
  }

  resetMockState(worktreeRoot, repoRoot, [subEmpty, subSparse, subFull])

  await cmdRestoreSparse({
    dryRun: false,
    paths: [
      path.join(worktreeRoot, 'vendor/missing'),
      path.join(worktreeRoot, 'vendor/empty'),
      path.join(worktreeRoot, 'vendor/sparse'),
      path.join(worktreeRoot, 'vendor/full'),
    ],
    verbose: false,
  })

  assert.equal(mockState.errors.length, 2)
  assert.match(mockState.errors[0]!, /Couldn't find vendor\/missing/)
  assert.match(
    mockState.errors[1]!,
    /vendor\/empty submodule worktree is empty!/,
  )

  assert.equal(mockState.applySparsePatternsCalls.length, 1)
  assert.equal(
    mockState.applySparsePatternsCalls[0]!.sparsePatterns,
    'include/ src/',
  )
  assert.equal(mockState.applySparsePatternsCalls[0]!.config.mode, 'no-cone')

  assert.equal(mockState.runGitCalls.length, 1)
  assert.deepEqual(mockState.runGitCalls[0]!.gitArgs, [
    '-C',
    path.join(worktreeRoot, 'vendor/full'),
    'sparse-checkout',
    'disable',
  ])
  assert.deepEqual(mockState.logs, [
    'Applied sparse-checkout patterns for vendor/sparse.',
    'Sparse checkout disabled for vendor/full.',
  ])

  // Also cover empty `paths` defaulting to all gitmodules entries
  resetMockState(worktreeRoot, repoRoot, [subFull])
  await cmdRestoreSparse({ dryRun: true, paths: [], verbose: false })
  assert.deepEqual(mockState.logs, [
    'Sparse checkout disabled for vendor/full.',
  ])
})
