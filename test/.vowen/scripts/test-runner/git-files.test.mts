import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as GitFilesModule from '../../../../.vowen/scripts/test-runner/git-files.mts'

interface GitSyncCall {
  args: string[]
  options: Record<string, unknown>
}

interface MockState {
  gitSyncCalls: GitSyncCall[]
  gitSyncImpl?:
    | ((
        args: readonly string[],
        options?: Record<string, unknown>,
      ) => {
        status: number | null
        stderr: string | Buffer
        stdout: string | Buffer | undefined
      })
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.test-runner.git-files.test.mocks')
const mockState: MockState = {
  gitSyncCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const GIT_FILES_PATH = path.join(SCRIPTS_DIR, 'test-runner/git-files.mts')
const GIT_FILES_URL = pathToFileURL(GIT_FILES_PATH).href
const GIT_EXEC_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'git/exec.mts')).href
const MOCK_GIT_EXEC_URL = 'mock:test-runner-git-exec?git-files-test=1'

registerHooks({
  load(url, context, nextLoad) {
    if (url === MOCK_GIT_EXEC_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
import * as real from '${GIT_EXEC_URL}'
const state = globalThis[Symbol.for('vowen.test-runner.git-files.test.mocks')]
export function gitSync(args, options = {}) {
  state.gitSyncCalls.push({ args: [...args], options })
  if (state.gitSyncImpl) {
    return state.gitSyncImpl(args, options)
  }
  return { status: 0, stdout: '', stderr: '' }
}
export const GIT_DEFAULT_TIMEOUT_MS = real.GIT_DEFAULT_TIMEOUT_MS
`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === GIT_FILES_URL &&
      specifier === '../git/exec.mts'
    ) {
      return { shortCircuit: true, url: MOCK_GIT_EXEC_URL }
    }
    return nextResolve(specifier, context)
  },
})

const gitFilesMod = (await import(GIT_FILES_URL)) as typeof GitFilesModule

function resetMocks(t: test.TestContext): void {
  mockState.gitSyncCalls = []
  mockState.gitSyncImpl = undefined
  t.after(() => {
    mockState.gitSyncCalls = []
    mockState.gitSyncImpl = undefined
  })
}

test('gitFiles splits trimmed non-empty lines and passes cwd when given', t => {
  resetMocks(t)

  mockState.gitSyncImpl = () => ({
    status: 0,
    stderr: '',
    stdout: '  a.mts \r\n\n  b.mts\n   \r\n',
  })
  assert.deepEqual(gitFilesMod.gitFiles(['ls-files'], '/tmp/repo'), [
    'a.mts',
    'b.mts',
  ])
  assert.deepEqual(mockState.gitSyncCalls[0], {
    args: ['ls-files'],
    options: { cwd: '/tmp/repo' },
  })

  mockState.gitSyncImpl = () => ({
    status: 0,
    stderr: '',
    stdout: 'c.mts\n',
  })
  assert.deepEqual(gitFilesMod.gitFiles(['status']), ['c.mts'])
  assert.deepEqual(mockState.gitSyncCalls[1], {
    args: ['status'],
    options: {},
  })
})

test('gitFiles returns empty array on non-zero status or non-string stdout', t => {
  resetMocks(t)

  mockState.gitSyncImpl = () => ({
    status: 1,
    stderr: 'fatal',
    stdout: 'ignored.mts\n',
  })
  assert.deepEqual(gitFilesMod.gitFiles(['ls-files']), [])

  mockState.gitSyncImpl = () => ({
    status: 0,
    stderr: '',
    stdout: Buffer.from('buffer-output'),
  })
  assert.deepEqual(gitFilesMod.gitFiles(['ls-files']), [])
})

test('gitText returns trimmed stdout on status 0 or undefined on failure', t => {
  resetMocks(t)

  mockState.gitSyncImpl = () => ({
    status: 0,
    stderr: '',
    stdout: '  abc123 \n',
  })
  assert.equal(gitFilesMod.gitText(['rev-parse', 'HEAD']), 'abc123')

  mockState.gitSyncImpl = () => ({
    status: 128,
    stderr: 'unknown revision',
    stdout: '',
  })
  assert.equal(gitFilesMod.gitText(['rev-parse', 'HEAD^']), undefined)

  mockState.gitSyncImpl = () => ({
    status: 0,
    stderr: '',
    stdout: undefined,
  })
  assert.equal(gitFilesMod.gitText(['rev-parse', 'HEAD^']), undefined)
})

test('resolveCiBaseRef prioritizes PR merge-base, valid before SHA, and HEAD^ fallback', () => {
  const calls: string[][] = []
  const ref = gitFilesMod.resolveCiBaseRef({
    env: {
      GITHUB_BASE_REF: 'main',
      GITHUB_EVENT_BEFORE: 'deadbeef',
    },
    git: args => {
      calls.push(args)
      if (args[0] === 'merge-base') {
        return 'merge-base-sha'
      }
      return undefined
    },
  })
  assert.equal(ref, 'merge-base-sha')
  assert.deepEqual(calls, [['merge-base', 'origin/main', 'HEAD']])

  const pushRef = gitFilesMod.resolveCiBaseRef({
    env: {
      GITHUB_BASE_REF: 'main',
      GITHUB_EVENT_BEFORE: '1234abcd',
    },
    git: args => {
      if (args[0] === 'merge-base') {
        return ''
      }
      if (args[0] === 'cat-file') {
        return ''
      }
      return undefined
    },
  })
  assert.equal(pushRef, '1234abcd')

  const zeroShaFallback = gitFilesMod.resolveCiBaseRef({
    env: {
      GITHUB_EVENT_BEFORE: '0000000000000000000000000000000000000000',
    },
    git: args => {
      assert.deepEqual(args, ['rev-parse', 'HEAD^'])
      return 'parent-sha'
    },
  })
  assert.equal(zeroShaFallback, 'parent-sha')

  const missingCatFileFallback = gitFilesMod.resolveCiBaseRef({
    env: {
      GITHUB_EVENT_BEFORE: 'badsha',
    },
    git: args => {
      if (args[0] === 'cat-file') {
        return undefined
      }
      return undefined
    },
  })
  assert.equal(missingCatFileFallback, '')
})

test('resolveCiBaseRef uses process.env and gitText by default when options are omitted', t => {
  resetMocks(t)
  const prevBase = process.env['GITHUB_BASE_REF']
  const prevBefore = process.env['GITHUB_EVENT_BEFORE']
  delete process.env['GITHUB_BASE_REF']
  delete process.env['GITHUB_EVENT_BEFORE']
  t.after(() => {
    if (prevBase === undefined) {
      delete process.env['GITHUB_BASE_REF']
    } else {
      process.env['GITHUB_BASE_REF'] = prevBase
    }
    if (prevBefore === undefined) {
      delete process.env['GITHUB_EVENT_BEFORE']
    } else {
      process.env['GITHUB_EVENT_BEFORE'] = prevBefore
    }
  })

  mockState.gitSyncImpl = () => ({
    status: 0,
    stderr: '',
    stdout: 'head-parent\n',
  })
  assert.equal(gitFilesMod.resolveCiBaseRef(), 'head-parent')
  assert.deepEqual(mockState.gitSyncCalls[0]?.args, ['rev-parse', 'HEAD^'])
})

test('getStagedFiles, getModifiedFiles, and getUntrackedFiles invoke expected git commands', t => {
  resetMocks(t)

  mockState.gitSyncImpl = () => ({
    status: 0,
    stderr: '',
    stdout: 'src/a.mts\n',
  })

  assert.deepEqual(gitFilesMod.getStagedFiles({ cwd: '/tmp/w' }), ['src/a.mts'])
  assert.deepEqual(gitFilesMod.getModifiedFiles(), ['src/a.mts'])
  assert.deepEqual(gitFilesMod.getUntrackedFiles({ cwd: '/tmp/u' }), [
    'src/a.mts',
  ])

  assert.deepEqual(mockState.gitSyncCalls, [
    {
      args: ['diff', '--cached', '--name-only', '--diff-filter=ACMR'],
      options: { cwd: '/tmp/w' },
    },
    {
      args: ['diff', '--name-only', '--diff-filter=ACMR', 'HEAD'],
      options: {},
    },
    {
      args: ['ls-files', '--others', '--exclude-standard'],
      options: { cwd: '/tmp/u' },
    },
  ])
})
