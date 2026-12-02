import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

const MOCK_KEY = Symbol.for('vowen.test.releaseTagsMocks')
const realGitUrl = new URL(
  '../../../../../../../template/base/universal/.git-hooks/_shared/git.mts',
  import.meta.url,
).href

interface ReleaseTagsMockState {
  debugMessages: string[]
  gitHandler: ((...args: string[]) => string) | undefined
  gitLinesHandler: ((...args: string[]) => string[]) | undefined
}

const mockState: ReleaseTagsMockState = {
  debugMessages: [],
  gitHandler: undefined,
  gitLinesHandler: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:release-tags-git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { git as realGit, gitLines as realGitLines } from ${JSON.stringify(realGitUrl)}
          const state = globalThis[Symbol.for('vowen.test.releaseTagsMocks')]
          export const git = (...args) =>
            state.gitHandler ? state.gitHandler(...args) : realGit(...args)
          export const gitLines = (...args) =>
            state.gitLinesHandler ? state.gitLinesHandler(...args) : realGitLines(...args)
        `,
      }
    }
    if (url === 'mock:release-tags-check-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.releaseTagsMocks')]
          export function debugCheck(...args) {
            state.debugMessages.push(args.map(String).join(' '))
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/template/base/universal/.git-hooks/_shared/push/release-tags.mts',
      )
    ) {
      if (specifier === '../git.mts') {
        return { shortCircuit: true, url: 'mock:release-tags-git' }
      }
      if (specifier === '../check-output.mts') {
        return { shortCircuit: true, url: 'mock:release-tags-check-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  formatReleaseTagExemption,
  isReleaseTagName,
  listLocalReleaseTagCommits,
  listPublishedReleaseTagCommits,
  reportReleaseTagExemption,
  resolveRewritableCommits,
} =
  await import('../../../../../../../template/base/universal/.git-hooks/_shared/push/release-tags.mts')

function resetMocks(): void {
  mockState.debugMessages.length = 0
  mockState.gitHandler = undefined
  mockState.gitLinesHandler = undefined
}

function runGit(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function initRepo(dir: string): void {
  runGit(dir, 'init', '-b', 'main')
  runGit(dir, 'config', 'user.name', 'Test User')
  runGit(dir, 'config', 'user.email', 'test@example.invalid')
  runGit(dir, 'config', 'commit.gpgsign', 'false')
  runGit(dir, 'config', 'tag.gpgsign', 'false')
}

function addCommit(dir: string, filename: string, content: string): string {
  writeFileSync(path.join(dir, filename), content)
  runGit(dir, 'add', filename)
  runGit(dir, 'commit', '-m', `add ${filename}`)
  return runGit(dir, 'rev-parse', 'HEAD')
}

test('isReleaseTagName recognizes semver release tags with optional v prefix', () => {
  assert.equal(isReleaseTagName('v1.0.0'), true)
  assert.equal(isReleaseTagName('0.0.10'), true)
  assert.equal(isReleaseTagName('v2.3.4-rc.1+build.5'), true)
  assert.equal(isReleaseTagName('backup/v1.0.0'), false)
  assert.equal(isReleaseTagName('v01.0.0'), false)
  assert.equal(isReleaseTagName('vowen-lib-prebump-backup'), false)
})

test('listLocalReleaseTagCommits and listPublishedReleaseTagCommits resolve lightweight, annotated, and missing remotes', t => {
  resetMocks()
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-release-tags-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const localDir = path.join(root, 'local')
  const remoteDir = path.join(root, 'remote.git')
  execFileSync('mkdir', ['-p', localDir, remoteDir])
  initRepo(localDir)
  runGit(remoteDir, 'init', '--bare')

  const c1 = addCommit(localDir, 'a.txt', '1\n')
  const c2 = addCommit(localDir, 'b.txt', '2\n')
  runGit(localDir, 'tag', '1.0.0', c1)
  runGit(localDir, 'tag', '-a', 'v2.0.0', c2, '-m', 'release v2.0.0')
  runGit(localDir, 'tag', 'backup-tag', c2)
  runGit(localDir, 'remote', 'add', 'origin', remoteDir)
  runGit(localDir, 'push', 'origin', 'main', '--tags')

  const local = listLocalReleaseTagCommits({ cwd: localDir })
  assert.deepEqual(
    [...local.entries()].toSorted(([a], [b]) => a.localeCompare(b)),
    [
      ['1.0.0', c1],
      ['v2.0.0', c2],
    ],
  )

  const published = listPublishedReleaseTagCommits('origin', { cwd: localDir })
  assert.deepEqual(
    [...published.entries()].toSorted(([a], [b]) => a.localeCompare(b)),
    [
      ['1.0.0', c1],
      ['v2.0.0', c2],
    ],
  )

  const missingRemote = listPublishedReleaseTagCommits(
    path.join(root, 'does-not-exist.git'),
    { cwd: localDir },
  )
  assert.equal(missingRemote.size, 0)
})

test('listLocalReleaseTagCommits and listPublishedReleaseTagCommits handle default cwd and malformed output lines', () => {
  resetMocks()
  mockState.gitLinesHandler = (...args) => {
    assert.equal(args[0], 'for-each-ref')
    return ['   ', 'v1.0.0', 'backup-1 abcdef', 'v1.0.1 111111 222222']
  }
  assert.deepEqual(
    [...listLocalReleaseTagCommits().entries()],
    [['v1.0.1', '222222']],
  )

  resetMocks()
  mockState.gitHandler = (...args) => {
    assert.equal(args[0], 'ls-remote')
    return [
      'invalid-single-token',
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa refs/tags/backup-only',
      'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb refs/tags/v1.0.0^{}',
      'cccccccccccccccccccccccccccccccccccccccc refs/tags/v1.0.0',
      'dddddddddddddddddddddddddddddddddddddddd refs/tags/1.0.1',
    ].join('\n')
  }
  assert.deepEqual(
    [...listPublishedReleaseTagCommits('origin').entries()],
    [
      ['v1.0.0', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'],
      ['1.0.1', 'dddddddddddddddddddddddddddddddddddddddd'],
    ],
  )
})

test('resolveRewritableCommits splits exempt published commits and unverified/rewritable commits', t => {
  resetMocks()
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-resolve-tags-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const localDir = path.join(root, 'local')
  const remoteDir = path.join(root, 'remote.git')
  execFileSync('mkdir', ['-p', localDir, remoteDir])
  initRepo(localDir)
  runGit(remoteDir, 'init', '--bare')
  runGit(localDir, 'remote', 'add', 'origin', remoteDir)

  const base = addCommit(localDir, 'base.txt', '0\n')
  // Empty range returns empty scanned/exempt.
  assert.deepEqual(
    resolveRewritableCommits(`${base}..${base}`, 'origin', { cwd: localDir }),
    {
      exempt: [],
      scanned: [],
      tags: [],
      unverifiedTags: [],
    },
  )

  // Commits in range with no local tags at all.
  const c1 = addCommit(localDir, 'c1.txt', '1\n')
  const noTagResult = resolveRewritableCommits(`${base}..${c1}`, 'origin', {
    cwd: localDir,
  })
  assert.deepEqual(noTagResult, {
    exempt: [],
    scanned: [c1],
    tags: [],
    unverifiedTags: [],
  })

  // Tag behind the range base does not exempt commits inside the range.
  runGit(localDir, 'tag', 'v0.1.0', base)
  const behindResult = resolveRewritableCommits(`${base}..${c1}`, 'origin', {
    cwd: localDir,
  })
  assert.deepEqual(behindResult, {
    exempt: [],
    scanned: [c1],
    tags: [],
    unverifiedTags: [],
  })

  // Local-only unverified tag in range grants no exemption.
  const c2 = addCommit(localDir, 'c2.txt', '2\n')
  const c3 = addCommit(localDir, 'c3.txt', '3\n')
  const c4 = addCommit(localDir, 'c4.txt', '4\n')
  const c5 = addCommit(localDir, 'c5.txt', '5\n')
  const c6 = addCommit(localDir, 'c6.txt', '6\n')
  runGit(localDir, 'tag', 'v1.0.0', c6)
  const unverifiedOnly = resolveRewritableCommits(`${base}..${c6}`, 'origin', {
    cwd: localDir,
  })
  assert.equal(unverifiedOnly.exempt.length, 0)
  assert.equal(unverifiedOnly.scanned.length, 6)
  assert.deepEqual(unverifiedOnly.tags, [])
  assert.deepEqual(unverifiedOnly.unverifiedTags, ['v1.0.0'])

  // Publish v1.0.0 at c6, add local-only v1.1.0 at c7 and untagged c8.
  runGit(localDir, 'push', 'origin', 'refs/tags/v1.0.0')
  const c7 = addCommit(localDir, 'c7.txt', '7\n')
  const c8 = addCommit(localDir, 'c8.txt', '8\n')
  runGit(localDir, 'tag', 'v1.1.0', c7)

  const split = resolveRewritableCommits(`${base}..${c8}`, 'origin', {
    cwd: localDir,
  })
  assert.deepEqual(split.tags, ['v1.0.0'])
  assert.deepEqual(split.unverifiedTags, ['v1.1.0'])
  assert.deepEqual(split.scanned, [c8, c7])
  assert.equal(split.exempt.length, 6)
  assert.deepEqual(
    split.exempt.slice(0, 5).every(entry => entry.oneline.length > 0),
    true,
  )
  assert.equal(split.exempt[5]!.oneline, '')
  assert.equal(split.exempt[5]!.sha, c1)
  assert.deepEqual(
    split.exempt.map(entry => entry.sha),
    [c6, c5, c4, c3, c2, c1],
  )
})

test('formatReleaseTagExemption and reportReleaseTagExemption format singular, plural, sampled, and unverified notices', () => {
  resetMocks()
  assert.deepEqual(
    formatReleaseTagExemption(
      { exempt: [], scanned: ['aaa'], tags: [], unverifiedTags: [] },
      'commit message',
    ),
    [],
  )

  const singleLines = formatReleaseTagExemption(
    {
      exempt: [{ oneline: '', sha: '1111111' }],
      scanned: [],
      tags: ['v1.0.0'],
      unverifiedTags: ['v1.1.0'],
    },
    'commit message',
  )
  assert.deepEqual(singleLines, [
    'Skipping 1 commit(s) in this range for the commit message check:',
    '  release tag v1.0.0 already publishes them.',
    '  A published tag pins these SHAs — rewriting one orphans the tag, so',
    '  this check has no remedy to offer for them.',
    '    - 1111111',
    'Release tag v1.1.0 could not be confirmed on the push remote — scanning those commits.',
  ])

  const pluralLines = formatReleaseTagExemption(
    {
      exempt: [
        { oneline: 'aaa one', sha: 'aaa' },
        { oneline: 'bbb two', sha: 'bbb' },
        { oneline: 'ccc three', sha: 'ccc' },
        { oneline: 'ddd four', sha: 'ddd' },
        { oneline: 'eee five', sha: 'eee' },
        { oneline: '', sha: 'fff' },
      ],
      scanned: ['ggg'],
      tags: ['v1.0.0', 'v1.1.0'],
      unverifiedTags: ['v1.2.0', 'v1.3.0'],
    },
    'trailer',
  )
  assert.deepEqual(pluralLines, [
    'Skipping 6 commit(s) in this range for the trailer check:',
    '  release tags v1.0.0 and v1.1.0 already publish them.',
    '  A published tag pins these SHAs — rewriting one orphans the tag, so',
    '  this check has no remedy to offer for them.',
    '    - aaa one',
    '    - bbb two',
    '    - ccc three',
    '    - ddd four',
    '    - eee five',
    '    ... and 1 more',
    'Release tags v1.2.0 and v1.3.0 could not be confirmed on the push remote — scanning those commits.',
  ])

  reportReleaseTagExemption(
    {
      exempt: [{ oneline: 'aaa one', sha: 'aaa' }],
      scanned: [],
      tags: ['v1.0.0'],
      unverifiedTags: [],
    },
    'signoff',
  )
  assert.equal(mockState.debugMessages.length, 5)
  assert.equal(
    mockState.debugMessages[0],
    'Skipping 1 commit(s) in this range for the signoff check:',
  )
})
