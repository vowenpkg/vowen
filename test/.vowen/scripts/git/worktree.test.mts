import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface GitSyncCall {
  args: readonly string[]
  options: Record<string, unknown> | undefined
}

interface GitSyncResult {
  status: number | null
  stdout: string | Buffer | null | undefined
}

interface WorktreeMockState {
  calls: GitSyncCall[]
  gitHandler: ((call: GitSyncCall) => GitSyncResult) | undefined
  rmdirError: NodeJS.ErrnoException | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.git.worktree.mocks')
const mockState: WorktreeMockState = {
  calls: [],
  gitHandler: undefined,
  rmdirError: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const WORKTREE_URL = pathToFileURL(
  fileURLToPath(
    new URL('../../../../.vowen/scripts/git/worktree.mts', import.meta.url),
  ),
).href
const EXEC_URL = pathToFileURL(
  fileURLToPath(
    new URL('../../../../.vowen/scripts/git/exec.mts', import.meta.url),
  ),
).href

const EXEC_MOCK_URL = `data:text/javascript,${encodeURIComponent(`
const state = globalThis[Symbol.for('vowen.test.git.worktree.mocks')]
export function gitSync(args, options) {
  const call = { args, options }
  state.calls.push(call)
  if (state.gitHandler) {
    return state.gitHandler(call)
  }
  return { status: 0, stdout: '' }
}
`)}`

const FS_MOCK_URL = `data:text/javascript,${encodeURIComponent(`
import * as realFs from 'node:fs'
const state = globalThis[Symbol.for('vowen.test.git.worktree.mocks')]
export const lstatSync = realFs.lstatSync
export const mkdtempSync = realFs.mkdtempSync
export const mkdirSync = realFs.mkdirSync
export const realpathSync = realFs.realpathSync
export function rmdirSync(target) {
  if (state.rmdirError) {
    const err = state.rmdirError
    state.rmdirError = undefined
    throw err
  }
  return realFs.rmdirSync(target)
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === WORKTREE_URL) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: FS_MOCK_URL }
      }
      const resolved = nextResolve(specifier, context)
      if (resolved.url === EXEC_URL) {
        return { shortCircuit: true, url: EXEC_MOCK_URL }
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

const worktreeMod = await import('../../../../.vowen/scripts/git/worktree.mts')

function withIsolatedTmpDir(t: test.TestContext): string {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-wt-test-'))
  t.after(() => rmSync(tmpRoot, { force: true, recursive: true }))
  t.mock.method(os, 'tmpdir', () => tmpRoot)
  return tmpRoot
}

beforeEach(() => {
  mockState.calls.length = 0
  mockState.gitHandler = undefined
  mockState.rmdirError = undefined
})

test('resolveWorktreePath resolves realpaths and falls back for missing paths', t => {
  const tmpRoot = withIsolatedTmpDir(t)
  const targetDir = path.join(tmpRoot, 'real-dir')
  const linkDir = path.join(tmpRoot, 'link-dir')
  mkdirSync(targetDir)
  symlinkSync(targetDir, linkDir)

  assert.equal(
    worktreeMod.resolveWorktreePath(linkDir),
    worktreeMod.resolveWorktreePath(targetDir),
  )

  const missing = path.join(tmpRoot, 'does-not-exist', 'sub')
  assert.equal(
    worktreeMod.resolveWorktreePath(missing),
    path.resolve(missing).replaceAll('\\', '/'),
  )
})

test('splitPorcelainLines handles NUL, LF, and CRLF delimiters', () => {
  assert.deepEqual(worktreeMod.splitPorcelainLines('a\0b\0'), ['a', 'b', ''])
  assert.deepEqual(worktreeMod.splitPorcelainLines('a\nb\r\nc'), [
    'a',
    'b',
    'c',
  ])
})

test('sanitizeWorktreeLabel normalizes, truncates, and falls back to task', () => {
  assert.equal(
    worktreeMod.sanitizeWorktreeLabel('feat/my branch!'),
    'feat-my-branch',
  )
  assert.equal(worktreeMod.sanitizeWorktreeLabel('..--abc--..'), 'abc')
  assert.equal(worktreeMod.sanitizeWorktreeLabel('...---///'), 'task')
  assert.equal(worktreeMod.sanitizeWorktreeLabel(''), 'task')
  assert.equal(worktreeMod.sanitizeWorktreeLabel('a'.repeat(55)).length, 40)
})

test('getGitWorktreeTmpDir, createGitWorktreeTmpDir, and worktreeScratchDir create dirs in os.tmpdir', t => {
  const tmpRoot = withIsolatedTmpDir(t)

  const nsDir = worktreeMod.getGitWorktreeTmpDir('my/ns')
  assert.equal(
    nsDir,
    worktreeMod.resolveWorktreePath(path.join(tmpRoot, 'my-ns')),
  )

  const created = worktreeMod.createGitWorktreeTmpDir('my/ns', 'job 1')
  assert.ok(created.startsWith(`${nsDir}/job-1-`))

  const scratch = worktreeMod.worktreeScratchDir()
  assert.equal(
    scratch,
    worktreeMod.resolveWorktreePath(
      path.join(tmpRoot, worktreeMod.WORKTREE_SCRATCH_DIR_NAME),
    ),
  )
})

test('parseGitWorktreePorcelain parses NUL and newline records and skips incomplete blocks', () => {
  assert.equal(
    worktreeMod.parseWorktreePorcelain,
    worktreeMod.parseGitWorktreePorcelain,
  )
  assert.deepEqual(worktreeMod.parseGitWorktreePorcelain(''), [])

  const nulPorcelain = [
    'HEAD deadbeef',
    '',
    'worktree /tmp/repo-main',
    'HEAD 1111111111111111111111111111111111111111',
    'branch refs/heads/main',
    'bare',
    '',
    'worktree /tmp/repo-locked',
    'HEAD 2222222222222222222222222222222222222222',
    'detached',
    'locked reason with spaces',
    'prunable',
    '',
    'worktree /tmp/repo-prunable',
    'locked',
    'prunable gitdir file missing',
  ].join('\0')

  const parsed = worktreeMod.parseGitWorktreePorcelain(nulPorcelain)
  assert.deepEqual(parsed, [
    {
      bare: true,
      branch: 'main',
      detached: false,
      head: '1111111111111111111111111111111111111111',
      locked: false,
      lockReason: undefined,
      main: true,
      path: worktreeMod.resolveWorktreePath('/tmp/repo-main'),
      prunable: false,
      prunableReason: undefined,
    },
    {
      bare: false,
      branch: undefined,
      detached: true,
      head: '2222222222222222222222222222222222222222',
      locked: true,
      lockReason: 'reason with spaces',
      main: false,
      path: worktreeMod.resolveWorktreePath('/tmp/repo-locked'),
      prunable: true,
      prunableReason: undefined,
    },
    {
      bare: false,
      branch: undefined,
      detached: false,
      head: undefined,
      locked: true,
      lockReason: undefined,
      main: false,
      path: worktreeMod.resolveWorktreePath('/tmp/repo-prunable'),
      prunable: true,
      prunableReason: 'gitdir file missing',
    },
  ])
})

test('listGitWorktreesSync and listWorktrees parse output and return empty on error or null stdout', () => {
  mockState.gitHandler = () => ({
    status: 0,
    stdout: 'worktree /tmp/wt-1\0HEAD abc\0branch refs/heads/dev\0\0',
  })
  const entries = worktreeMod.listWorktrees('/repo')
  assert.equal(entries.length, 1)
  assert.equal(entries[0]?.branch, 'dev')
  assert.deepEqual(mockState.calls[0]?.args, [
    '-C',
    '/repo',
    ...worktreeMod.WORKTREE_LIST_ARGS,
  ])

  mockState.gitHandler = () => ({ status: 0, stdout: null })
  assert.deepEqual(worktreeMod.listGitWorktreesSync('/repo'), [])

  mockState.gitHandler = () => ({ status: 128, stdout: 'fatal' })
  assert.deepEqual(worktreeMod.listGitWorktreesSync('/repo'), [])
})

test('worktreePathFor, isOwnedWorktreePath, and releaseWorktreeReservation manage ownership safely', t => {
  const tmpRoot = withIsolatedTmpDir(t)

  const unreserved = path.join(tmpRoot, 'unreserved')
  assert.equal(worktreeMod.isOwnedWorktreePath(unreserved), false)
  assert.equal(worktreeMod.releaseWorktreeReservation(unreserved), false)

  // Owned and empty -> released cleanly.
  const ownedEmpty = worktreeMod.worktreePathFor('empty-case')
  assert.equal(worktreeMod.isOwnedWorktreePath(ownedEmpty), true)
  assert.equal(worktreeMod.releaseWorktreeReservation(ownedEmpty), true)
  assert.equal(worktreeMod.isOwnedWorktreePath(ownedEmpty), false)

  // Already deleted externally -> releases reservation and returns true.
  const ownedDeleted = worktreeMod.worktreePathFor('deleted-case')
  rmSync(ownedDeleted, { force: true, recursive: true })
  assert.equal(worktreeMod.isOwnedWorktreePath(ownedDeleted), false)
  assert.equal(worktreeMod.releaseWorktreeReservation(ownedDeleted), true)
  assert.equal(worktreeMod.releaseWorktreeReservation(ownedDeleted), false)

  // Replaced by a regular file -> not owned, release refuses.
  const replacedByFile = worktreeMod.worktreePathFor('file-case')
  rmSync(replacedByFile, { force: true, recursive: true })
  writeFileSync(replacedByFile, 'not a dir')
  assert.equal(worktreeMod.isOwnedWorktreePath(replacedByFile), false)
  assert.equal(worktreeMod.releaseWorktreeReservation(replacedByFile), false)

  // Replaced by a dangling symlink -> not owned (isSymbolicLink check).
  const replacedBySymlink = worktreeMod.worktreePathFor('symlink-case')
  rmSync(replacedBySymlink, { force: true, recursive: true })
  symlinkSync(path.join(tmpRoot, 'missing-target'), replacedBySymlink)
  assert.equal(worktreeMod.isOwnedWorktreePath(replacedBySymlink), false)

  // Recreated directory with different inode -> not owned.
  const recreated = worktreeMod.worktreePathFor('recreated-case')
  rmSync(recreated, { force: true, recursive: true })
  mkdirSync(recreated)
  assert.equal(worktreeMod.isOwnedWorktreePath(recreated), false)

  // Owned and non-empty -> ENOTEMPTY caught and returns false.
  const nonEmpty = worktreeMod.worktreePathFor('non-empty')
  writeFileSync(path.join(nonEmpty, 'keep.txt'), 'data')
  assert.equal(worktreeMod.releaseWorktreeReservation(nonEmpty), false)

  // EEXIST is also treated as non-empty -> returns false.
  const eexistCase = worktreeMod.worktreePathFor('eexist-case')
  mockState.rmdirError = Object.assign(new Error('exists'), { code: 'EEXIST' })
  assert.equal(worktreeMod.releaseWorktreeReservation(eexistCase), false)

  // Unexpected rmdir error is rethrown.
  const unexpectedCase = worktreeMod.worktreePathFor('eacces-case')
  mockState.rmdirError = Object.assign(new Error('denied'), { code: 'EACCES' })
  assert.throws(
    () => worktreeMod.releaseWorktreeReservation(unexpectedCase),
    err => (err as NodeJS.ErrnoException).code === 'EACCES',
  )
})

test('findWorktree, isRemovableWorktree, and removeWorktree handle all outcomes', t => {
  const tmpRoot = withIsolatedTmpDir(t)
  const mainDir = path.join(tmpRoot, 'main')
  const lockedDir = path.join(tmpRoot, 'locked')
  const linkedDir = path.join(tmpRoot, 'linked')
  const linkToLinked = path.join(tmpRoot, 'linked-alias')
  mkdirSync(mainDir)
  mkdirSync(lockedDir)
  mkdirSync(linkedDir)
  symlinkSync(linkedDir, linkToLinked)

  const porcelain = [
    `worktree ${mainDir}`,
    'branch refs/heads/main',
    '',
    `worktree ${lockedDir}`,
    'locked busy',
    '',
    `worktree ${linkedDir}`,
    'branch refs/heads/feature',
    '',
  ].join('\0')

  mockState.gitHandler = call => {
    if (call.args.includes('list')) {
      return { status: 0, stdout: porcelain }
    }
    if (call.args.includes('--force')) {
      return { status: 0, stdout: '' }
    }
    return { status: 1, stdout: '' }
  }

  assert.equal(
    worktreeMod.findWorktree('/repo', linkToLinked)?.path,
    worktreeMod.resolveWorktreePath(linkedDir),
  )
  assert.equal(
    worktreeMod.findWorktree('/repo', path.join(tmpRoot, 'nope')),
    undefined,
  )

  assert.equal(worktreeMod.isRemovableWorktree('/repo', mainDir), false)
  assert.equal(worktreeMod.isRemovableWorktree('/repo', lockedDir), false)
  assert.equal(worktreeMod.isRemovableWorktree('/repo', linkedDir), true)
  assert.equal(
    worktreeMod.isRemovableWorktree('/repo', path.join(tmpRoot, 'missing')),
    false,
  )

  assert.equal(
    worktreeMod.removeWorktree('/repo', path.join(tmpRoot, 'missing')),
    'not-a-worktree',
  )
  assert.equal(worktreeMod.removeWorktree('/repo', mainDir), 'main-worktree')
  assert.equal(worktreeMod.removeWorktree('/repo', lockedDir), 'locked')

  mockState.calls.length = 0
  assert.equal(
    worktreeMod.removeWorktree('/repo', linkedDir, { force: false }),
    'git-refused',
  )
  assert.deepEqual(mockState.calls.at(-1)?.args, [
    '-C',
    '/repo',
    'worktree',
    'remove',
    worktreeMod.resolveWorktreePath(linkedDir),
  ])

  assert.equal(
    worktreeMod.removeWorktree('/repo', linkToLinked, { force: true }),
    'removed',
  )
  assert.deepEqual(mockState.calls.at(-1)?.args, [
    '-C',
    '/repo',
    'worktree',
    'remove',
    '--force',
    worktreeMod.resolveWorktreePath(linkedDir),
  ])
})
