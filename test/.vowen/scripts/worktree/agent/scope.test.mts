import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as ScopeModule from '../../../../../.vowen/scripts/worktree/agent/scope.mts'
import type { GitSyncResult } from '../../../../../.vowen/scripts/git/exec.mts'

interface ScopeMockState {
  gitSyncImpl?:
    | ((
        args: readonly string[],
        options?: { cwd?: string | undefined },
      ) => GitSyncResult)
    | undefined
  realpathOverride?: ((target: string) => string) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.worktreeAgentScopeMocks')
const mockState: ScopeMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const SCOPE_PATH = path.join(SCRIPTS_DIR, 'worktree/agent/scope.mts')
const SCOPE_URL = pathToFileURL(SCOPE_PATH).href
const GIT_EXEC_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'git/exec.mts')).href

const MOCK_FS_URL = 'mock:worktree-scope-fs'
const MOCK_GIT_EXEC_URL = 'mock:worktree-scope-git-exec'

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === MOCK_FS_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realFs from 'node:fs'
          const state = globalThis[Symbol.for('vowen.test.worktreeAgentScopeMocks')]
          export const readFileSync = realFs.readFileSync
          export const writeFileSync = realFs.writeFileSync
          export function realpathSync(target) {
            if (state.realpathOverride) {
              return state.realpathOverride(target)
            }
            return realFs.realpathSync(target)
          }
        `,
      }
    }
    if (url === MOCK_GIT_EXEC_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as real from '${GIT_EXEC_URL}'
          const state = globalThis[Symbol.for('vowen.test.worktreeAgentScopeMocks')]
          export function gitSync(args, options) {
            if (state.gitSyncImpl) {
              return state.gitSyncImpl(args, options)
            }
            return real.gitSync(args, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCOPE_URL) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: MOCK_FS_URL }
      }
      if (specifier === '../../git/exec.mts') {
        return { shortCircuit: true, url: MOCK_GIT_EXEC_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const scope = (await import(SCOPE_URL)) as typeof ScopeModule

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(t: test.TestContext): void {
  mockState.gitSyncImpl = undefined
  mockState.realpathOverride = undefined
  t.after(() => {
    mockState.gitSyncImpl = undefined
    mockState.realpathOverride = undefined
  })
}

function createTempRepoWithWorktree(t: test.TestContext): {
  root: string
  repo: string
  worktree: string
  outside: string
} {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-agent-scope-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = path.join(root, 'repo')
  const worktree = path.join(root, 'wt')
  const outside = path.join(root, 'outside')
  mkdirSync(repo, { recursive: true })
  mkdirSync(outside, { recursive: true })

  execFileSync('git', ['init', '-b', 'main'], { cwd: repo })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], {
    cwd: repo,
  })
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repo })
  execFileSync('git', ['config', 'commit.gpgsign', 'false'], { cwd: repo })
  writeFileSync(path.join(repo, 'README.md'), 'hello\n')
  mkdirSync(path.join(repo, 'src'), { recursive: true })
  writeFileSync(path.join(repo, 'src', 'index.mts'), 'export const x = 1\n')
  execFileSync('git', ['add', '.'], { cwd: repo })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repo })
  execFileSync('git', ['worktree', 'add', '-b', 'feat/wt', worktree, 'main'], {
    cwd: repo,
  })

  return { root, repo, worktree, outside }
}

test('isValidWorktreeName accepts lowercase hyphenated names and rejects others', () => {
  assert.equal(scope.isValidWorktreeName('maple'), true)
  assert.equal(scope.isValidWorktreeName('vowen-cli-1'), true)
  assert.equal(scope.isValidWorktreeName('Maple'), false)
  assert.equal(scope.isValidWorktreeName('-bad'), false)
  assert.equal(scope.isValidWorktreeName('bad-'), false)
  assert.equal(scope.isValidWorktreeName('bad--name'), false)
  assert.equal(scope.isValidWorktreeName(''), false)
})

test('normalizeScopePath normalizes valid paths and throws on invalid scopes', () => {
  assert.equal(scope.normalizeScopePath('src/client.mts'), 'src/client.mts')
  assert.equal(scope.normalizeScopePath('test/unit/'), 'test/unit')
  assert.equal(scope.normalizeScopePath('a/../b'), 'b')
  assert.equal(scope.normalizeScopePath('a//b'), 'a/b')
  assert.equal(scope.normalizeScopePath('docs'), 'docs')

  for (const invalid of [
    '',
    '.',
    '..',
    '../escape',
    '/abs/path',
    'C:/windows/path',
    'src/*.mts',
    'src/file?.mts',
    'src/[a].mts',
    'src/a].mts',
    '.git',
    'sub/.git/config',
    'src/\0bad',
  ]) {
    assert.throws(
      () => scope.normalizeScopePath(invalid),
      /Invalid worktree scope/u,
    )
  }
})

test('validateAgentWorktreeScope validates fields, sorts, and deduplicates paths', () => {
  assert.throws(
    () => scope.validateAgentWorktreeScope('Bad', 'feat', ['src']),
    /Invalid agent name/u,
  )
  assert.throws(
    () => scope.validateAgentWorktreeScope('maple', 'Bad', ['src']),
    /Invalid feature name/u,
  )
  assert.throws(
    () => scope.validateAgentWorktreeScope('maple', 'feat', []),
    /Missing worktree scope/u,
  )

  const result = scope.validateAgentWorktreeScope('maple', 'vowen-cli', [
    'test/unit',
    'src/client.mts',
    'test/unit',
  ])
  assert.deepEqual(result, {
    version: 1,
    agent: 'maple',
    feature: 'vowen-cli',
    paths: ['src/client.mts', 'test/unit'],
  })
})

test('isPathInAgentWorktreeScope and pathsOutsideAgentWorktreeScope check scope boundaries', () => {
  const allowed = ['src/worktree', 'test/worktree/scope.test.mts']
  assert.equal(scope.isPathInAgentWorktreeScope('src/worktree', allowed), true)
  assert.equal(
    scope.isPathInAgentWorktreeScope('src/worktree/command.mts', allowed),
    true,
  )
  assert.equal(
    scope.isPathInAgentWorktreeScope('test/worktree/scope.test.mts', allowed),
    true,
  )
  assert.equal(
    scope.isPathInAgentWorktreeScope('src/worktree2/a.mts', allowed),
    false,
  )
  assert.equal(scope.isPathInAgentWorktreeScope('', allowed), false)
  assert.equal(scope.isPathInAgentWorktreeScope('/abs', allowed), false)
  assert.equal(scope.isPathInAgentWorktreeScope('../up', allowed), false)
  assert.equal(scope.isPathInAgentWorktreeScope('src/../etc', allowed), false)

  assert.deepEqual(
    scope.pathsOutsideAgentWorktreeScope(
      ['src/worktree/a.mts', 'README.md', '../escape'],
      allowed,
    ),
    ['README.md', '../escape'],
  )
})

test('resolveScopedRepoPath resolves existing, nested missing, symlink, and out-of-repo paths', t => {
  resetMocks(t)
  const { repo, outside } = createTempRepoWithWorktree(t)

  assert.equal(
    scope.resolveScopedRepoPath(repo, 'src/index.mts'),
    'src/index.mts',
  )
  assert.equal(
    scope.resolveScopedRepoPath(repo, 'src/nested/missing/file.mts'),
    'src/nested/missing/file.mts',
  )
  assert.equal(scope.resolveScopedRepoPath(repo, '.'), undefined)
  assert.equal(scope.resolveScopedRepoPath(repo, '../outside'), undefined)

  // Non-ENOENT error (ENOTDIR when traversing through a regular file)
  assert.equal(
    scope.resolveScopedRepoPath(repo, 'README.md/sub/file.mts'),
    undefined,
  )

  // Symlink inside repo pointing outside repo
  writeFileSync(path.join(outside, 'secret.txt'), 'secret')
  symlinkSync(path.join(outside, 'secret.txt'), path.join(repo, 'escape-link'))
  assert.equal(scope.resolveScopedRepoPath(repo, 'escape-link'), undefined)

  // Walking all the way to filesystem root when realpathSync always fails ENOENT
  let calls = 0
  mockState.realpathOverride = target => {
    calls += 1
    if (calls === 1) {
      return target
    }
    throw Object.assign(new Error('missing'), { code: 'ENOENT' })
  }
  assert.equal(scope.resolveScopedRepoPath(repo, 'src/index.mts'), undefined)
})

test('isLinkedAgentWorktree, readAgentWorktreeScope, and writeAgentWorktreeScope work across worktrees and error cases', t => {
  resetMocks(t)
  const { root, repo, worktree } = createTempRepoWithWorktree(t)

  const nonRepo = path.join(root, 'plain')
  mkdirSync(nonRepo, { recursive: true })
  assert.equal(scope.isLinkedAgentWorktree(nonRepo), false)
  assert.equal(scope.isLinkedAgentWorktree(repo), false)
  assert.equal(scope.isLinkedAgentWorktree(worktree), true)

  assert.equal(scope.readAgentWorktreeScope(repo), undefined)
  assert.equal(scope.readAgentWorktreeScope(worktree), undefined)

  const validScope = {
    version: 1 as const,
    actorId: '0123456789abcdef',
    agent: 'maple',
    feature: 'vowen-cli',
    paths: ['src/index.mts'],
  }

  assert.throws(
    () => scope.writeAgentWorktreeScope(repo, validScope),
    /Worktree metadata cannot be saved/u,
  )

  scope.writeAgentWorktreeScope(worktree, validScope)
  assert.deepEqual(scope.readAgentWorktreeScope(worktree), validScope)

  const gitDir = execFileSync(
    'git',
    ['rev-parse', '--path-format=absolute', '--git-dir'],
    { cwd: worktree, encoding: 'utf8' },
  ).trim()
  const metaPath = path.join(gitDir, 'vowen-agent-worktree.json')
  assert.equal(statSync(metaPath).mode & 0o777, 0o600)
  assert.match(readFileSync(metaPath, 'utf8'), /"actorId": "0123456789abcdef"/u)

  // Writing again fails due to wx flag
  assert.throws(() => scope.writeAgentWorktreeScope(worktree, validScope))

  // Invalid JSON in metadata file
  writeFileSync(metaPath, '{bad json')
  assert.equal(scope.readAgentWorktreeScope(worktree), undefined)

  // Valid JSON failing schema checks
  for (const badPayload of [
    null,
    'string',
    { ...validScope, version: 2 },
    { ...validScope, actorId: 'not-hex' },
    { ...validScope, actorId: 123 },
    { ...validScope, agent: 'Bad' },
    { ...validScope, feature: 'Bad' },
    { ...validScope, paths: [] },
    { ...validScope, paths: ['../bad'] },
    { ...validScope, paths: ['a//b'] },
    { ...validScope, paths: [123] },
  ]) {
    writeFileSync(metaPath, JSON.stringify(badPayload))
    assert.equal(scope.readAgentWorktreeScope(worktree), undefined)
  }

  // Valid without actorId
  const withoutActor = {
    version: 1 as const,
    agent: 'maple',
    feature: 'vowen-cli',
    paths: ['src/index.mts'],
  }
  writeFileSync(metaPath, JSON.stringify(withoutActor))
  assert.deepEqual(scope.readAgentWorktreeScope(worktree), withoutActor)

  // Mock gitSync returning empty stdout with status 0
  mockState.gitSyncImpl = () => ({
    pid: 1,
    output: [null, '', ''],
    stdout: '',
    stderr: '',
    status: 0,
    signal: null,
  })
  assert.equal(scope.isLinkedAgentWorktree(worktree), false)

  // Mock gitSync returning non-existent path so realpathSync throws
  mockState.gitSyncImpl = () => ({
    pid: 1,
    output: [null, '/nonexistent/git/dir\n', ''],
    stdout: '/nonexistent/git/dir\n',
    stderr: '',
    status: 0,
    signal: null,
  })
  assert.equal(scope.isLinkedAgentWorktree(worktree), false)
})
