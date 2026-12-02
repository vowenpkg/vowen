import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

interface SpawnSyncCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface MockState {
  calls: SpawnSyncCall[]
  handler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => { status: number | null; stdout: string }
}

const MOCK_KEY = Symbol.for('vowen.test.pathToRepoMocks')
const mockState: MockState = {
  calls: [],
  handler: () => ({ status: 0, stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:path-to-repo-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.pathToRepoMocks')]
          export function spawnSync(command, args = [], options = {}) {
            state.calls.push({ command, args, options })
            return state.handler(command, args, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/fs/path-to-repo.mts') &&
      specifier === '../process/child-process.mts'
    ) {
      return { shortCircuit: true, url: 'mock:path-to-repo-child-process' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  clearRepoCache,
  findGitRoot,
  getOriginRemoteUrl,
  parseGitRemoteUrl,
  resolvePathToRepo,
  resolvePathToRepoCached,
} = await import('../../../../.vowen/scripts/fs/path-to-repo.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  clearRepoCache()
  mockState.calls.length = 0
  mockState.handler = () => ({ status: 0, stdout: '' })
}

test('parseGitRemoteUrl parses https, http, ssh colon, ssh url, and rejects unknown urls', () => {
  assert.deepEqual(parseGitRemoteUrl('https://github.com/octo/repo.git'), {
    owner: 'octo',
    repo: 'repo',
  })
  assert.deepEqual(parseGitRemoteUrl('  http://example.com/org/proj  '), {
    owner: 'org',
    repo: 'proj',
  })
  assert.deepEqual(parseGitRemoteUrl('git@github.com:octo/repo.git'), {
    owner: 'octo',
    repo: 'repo',
  })
  assert.deepEqual(parseGitRemoteUrl('git@github.com:octo/repo'), {
    owner: 'octo',
    repo: 'repo',
  })
  assert.deepEqual(parseGitRemoteUrl('ssh://git@github.com/octo/repo.git'), {
    owner: 'octo',
    repo: 'repo',
  })
  assert.deepEqual(parseGitRemoteUrl('ssh://git@github.com/octo/repo'), {
    owner: 'octo',
    repo: 'repo',
  })
  assert.equal(parseGitRemoteUrl('file:///tmp/local-repo'), undefined)
  assert.equal(parseGitRemoteUrl('https://github.com/only-owner'), undefined)
  assert.equal(parseGitRemoteUrl(''), undefined)
})

test('findGitRoot walks up from existing and missing files and stops at filesystem root', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'path-to-repo-root-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const repoDir = path.join(dir, 'repo')
  const nestedDir = path.join(repoDir, 'a', 'b')
  mkdirSync(path.join(repoDir, '.git'), { recursive: true })
  mkdirSync(nestedDir, { recursive: true })
  const existingFile = path.join(nestedDir, 'file.mts')
  writeFileSync(existingFile, 'export {}\n')

  assert.equal(findGitRoot(existingFile), repoDir)
  assert.equal(findGitRoot(path.join(nestedDir, 'nonexistent.mts')), repoDir)
  assert.equal(findGitRoot(repoDir), repoDir)
  assert.equal(findGitRoot(dir), undefined)
  assert.equal(findGitRoot(path.parse(dir).root), undefined)
})

test('getOriginRemoteUrl returns trimmed url on status 0 and undefined on failure or empty output', () => {
  resetMocks()
  mockState.handler = () => ({
    status: 0,
    stdout: '  https://github.com/vowen/core.git\n',
  })
  assert.equal(
    getOriginRemoteUrl('/tmp/repo'),
    'https://github.com/vowen/core.git',
  )
  assert.equal(mockState.calls[0]!.command, 'git')
  assert.deepEqual(mockState.calls[0]!.args, ['remote', 'get-url', 'origin'])

  mockState.handler = () => ({ status: 1, stdout: 'fatal: not a git repo' })
  assert.equal(getOriginRemoteUrl('/tmp/repo'), undefined)

  mockState.handler = () => ({ status: 0, stdout: '   \n' })
  assert.equal(getOriginRemoteUrl('/tmp/repo'), undefined)
})

test('resolvePathToRepo and resolvePathToRepoCached resolve and cache both hits and misses', t => {
  resetMocks()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'path-to-repo-resolve-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const repoDir = path.join(dir, 'repo')
  const subDir = path.join(repoDir, 'src')
  mkdirSync(path.join(repoDir, '.git'), { recursive: true })
  mkdirSync(subDir, { recursive: true })
  const fileA = path.join(subDir, 'a.mts')
  const fileB = path.join(subDir, 'b.mts')
  writeFileSync(fileA, '')
  writeFileSync(fileB, '')

  // No git root
  assert.equal(resolvePathToRepo(dir), undefined)
  assert.equal(resolvePathToRepoCached(dir), undefined)

  // Missing origin -> caches null sentinel
  mockState.handler = () => ({ status: 1, stdout: '' })
  assert.equal(resolvePathToRepo(fileA), undefined)
  assert.equal(resolvePathToRepoCached(fileA), undefined)
  assert.equal(resolvePathToRepoCached(fileB), undefined)
  assert.equal(mockState.calls.length, 2)

  // Unparseable origin
  clearRepoCache()
  mockState.calls.length = 0
  mockState.handler = () => ({ status: 0, stdout: 'file:///local/only\n' })
  assert.equal(resolvePathToRepo(fileA), undefined)

  // Valid origin -> caches identity
  clearRepoCache()
  mockState.calls.length = 0
  mockState.handler = () => ({
    status: 0,
    stdout: 'git@github.com:vowen/sdk.git\n',
  })
  const expected = { gitRoot: repoDir, owner: 'vowen', repo: 'sdk' }
  assert.deepEqual(resolvePathToRepoCached(fileA), expected)
  assert.deepEqual(resolvePathToRepoCached(fileB), expected)
  assert.equal(mockState.calls.length, 1)
})
