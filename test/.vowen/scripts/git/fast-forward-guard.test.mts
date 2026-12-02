import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

interface GuardMockState {
  gitSync?:
    | ((
        args: readonly string[],
        options?: Record<string, unknown>,
      ) => {
        status: number | null
        stderr: string | Buffer | null
        stdout: string | Buffer | null
      })
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.git.ff_guard.test.mocks')
const mockState: GuardMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const GUARD_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'git/fast-forward-guard.mts'),
).href
const EXEC_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'git/exec.mts')).href
const EXEC_MOCK_URL = 'mock:ff-guard-exec'

const WRAPPER_SOURCE = `
import * as real from '${EXEC_URL}'
const state = globalThis[Symbol.for('vowen.git.ff_guard.test.mocks')]
export function gitSync(args, options) {
  return state.gitSync ? state.gitSync(args, options) : real.gitSync(args, options)
}
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === GUARD_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === EXEC_URL) {
        return { shortCircuit: true, url: EXEC_MOCK_URL }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === EXEC_MOCK_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: WRAPPER_SOURCE,
      }
    }
    return nextLoad(url, context)
  },
})

const { assertFastForwardGuard } =
  await import('../../../../.vowen/scripts/git/fast-forward-guard.mts')

function git(cwd: string, args: string[]): string {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8' })
  assert.equal(res.status, 0, res.stderr)
  return res.stdout.trim()
}

function createTempRepo(t: test.TestContext): {
  dir: string
  gitDir: string
  head: string
} {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ff-guard-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  git(dir, ['init', '-b', 'main'])
  git(dir, ['config', 'user.name', 'Test User'])
  git(dir, ['config', 'user.email', 'test@example.com'])
  writeFileSync(path.join(dir, 'README.md'), 'init\n')
  git(dir, ['add', 'README.md'])
  git(dir, ['commit', '--no-gpg-sign', '-m', 'init'])
  const head = git(dir, ['rev-parse', 'HEAD'])
  const gitDir = git(dir, ['rev-parse', '--absolute-git-dir'])
  return { dir, gitDir, head }
}

test.beforeEach(() => {
  mockState.gitSync = undefined
})

test('assertFastForwardGuard passes for matching clean checkout and empty guard', t => {
  const { dir, head } = createTempRepo(t)
  assertFastForwardGuard(dir, {
    expectedBranch: 'main',
    expectedHead: head,
    requireClean: true,
  })
  assertFastForwardGuard(dir, {})
})

test('assertFastForwardGuard throws on head or branch mismatch', t => {
  const { dir, head } = createTempRepo(t)
  assert.throws(
    () => assertFastForwardGuard(dir, { expectedHead: '0'.repeat(40) }),
    /Landing target checkout changed before fast-forward\./u,
  )
  assert.throws(
    () =>
      assertFastForwardGuard(dir, {
        expectedBranch: 'other',
        expectedHead: head,
      }),
    /Landing target checkout changed before fast-forward\./u,
  )
})

test('assertFastForwardGuard throws when checkout is dirty and requireClean is true', t => {
  const { dir, head } = createTempRepo(t)
  writeFileSync(path.join(dir, 'dirty.txt'), 'untracked\n')
  assert.throws(
    () =>
      assertFastForwardGuard(dir, {
        expectedBranch: 'main',
        expectedHead: head,
        requireClean: true,
      }),
    /Landing target checkout is not clean\./u,
  )
})

test('assertFastForwardGuard throws when a git operation marker exists', t => {
  for (const marker of [
    'MERGE_HEAD',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'rebase-merge',
    'rebase-apply',
    'index.lock',
  ]) {
    const { dir, gitDir, head } = createTempRepo(t)
    const markerPath = path.join(gitDir, marker)
    if (marker.startsWith('rebase-')) {
      mkdirSync(markerPath)
    } else {
      writeFileSync(markerPath, 'deadbeef\n')
    }
    assert.throws(
      () => assertFastForwardGuard(dir, { expectedHead: head }),
      /Landing target has a Git operation in progress\./u,
    )
  }
})

test('assertFastForwardGuard throws when git command fails and rethrows non-ENOENT lstat errors', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ff-guard-err-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.throws(
    () => assertFastForwardGuard(dir, {}),
    /Landing target guard could not verify the checkout\./u,
  )

  const fileAsGitDir = path.join(dir, 'not-a-directory')
  writeFileSync(fileAsGitDir, 'x')
  mockState.gitSync = args => {
    if (args[0] === 'rev-parse' && args[1] === '--absolute-git-dir') {
      return { status: 0, stdout: `${fileAsGitDir}\n`, stderr: '' }
    }
    return { status: 0, stdout: null, stderr: null }
  }
  assert.throws(
    () => assertFastForwardGuard(dir, {}),
    err => (err as NodeJS.ErrnoException).code === 'ENOTDIR',
  )
})
