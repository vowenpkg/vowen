import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import {
  ensurePublishedReleaseHistory,
  selectPreviousSameMajorVersion,
} from '../../../../.vowen/scripts/lib/release-history.mts'

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function makeTempDir(t: test.TestContext, prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function initRepo(dir: string): void {
  git(dir, ['init', '-b', 'main'])
  git(dir, ['config', 'user.name', 'Test User'])
  git(dir, ['config', 'user.email', 'test@example.com'])
  git(dir, ['config', 'commit.gpgsign', 'false'])
  git(dir, ['config', 'uploadpack.allowAnySHA1InWant', 'true'])
}

function commitFile(dir: string, filename: string, content: string): string {
  writeFileSync(path.join(dir, filename), content)
  git(dir, ['add', filename])
  git(dir, ['commit', '-m', `update ${filename}`])
  return git(dir, ['rev-parse', 'HEAD'])
}

function cloneShallow(
  t: test.TestContext,
  originDir: string,
  depth = 1,
): string {
  const cloneDir = makeTempDir(t, 'release-history-shallow-')
  execFileSync(
    'git',
    ['clone', `--depth=${depth}`, pathToFileURL(originDir).href, cloneDir],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  )
  git(cloneDir, ['config', 'user.name', 'Test User'])
  git(cloneDir, ['config', 'user.email', 'test@example.com'])
  git(cloneDir, ['config', 'commit.gpgsign', 'false'])
  return cloneDir
}

test('selectPreviousSameMajorVersion picks highest eligible stable version', () => {
  assert.equal(
    selectPreviousSameMajorVersion('not-semver', ['1.0.0']),
    undefined,
  )
  assert.equal(selectPreviousSameMajorVersion('v1.0.0', ['1.0.0']), undefined)

  assert.equal(
    selectPreviousSameMajorVersion('2.3.0', [
      'invalid',
      '2.4.0-rc.1',
      '1.9.9',
      '2.0.0',
      '2.1.5',
      '2.3.0',
      '2.4.0',
    ]),
    '2.3.0',
  )

  assert.equal(
    selectPreviousSameMajorVersion('2.3.0-beta.1', [
      '2.0.0',
      '2.2.9',
      '2.3.0',
      '2.4.0',
    ]),
    '2.2.9',
  )

  assert.equal(
    selectPreviousSameMajorVersion('3.0.0', ['1.0.0', '2.9.9']),
    undefined,
  )
})

test('ensurePublishedReleaseHistory returns false for invalid version and true for non-shallow repos', async t => {
  const nonGit = makeTempDir(t, 'release-history-nogit-')
  assert.equal(
    await ensurePublishedReleaseHistory({
      currentVersion: 'invalid',
      cwd: nonGit,
      readSource: async () => ({ reachable: false }),
    }),
    false,
  )

  // Non-git directory causes rev-parse --is-shallow-repository to fail -> treated as non-shallow.
  assert.equal(
    await ensurePublishedReleaseHistory({
      currentVersion: '1.0.0',
      cwd: nonGit,
      readSource: async () => ({ reachable: false }),
    }),
    true,
  )

  // Full (non-shallow) repository returns true immediately without consulting readSource.
  const fullRepo = makeTempDir(t, 'release-history-full-')
  initRepo(fullRepo)
  commitFile(fullRepo, 'a.txt', '1')
  assert.equal(
    await ensurePublishedReleaseHistory({
      currentVersion: '1.0.0',
      cwd: fullRepo,
      readSource: async () => {
        throw new Error('should not call readSource on non-shallow repo')
      },
    }),
    true,
  )
})

test('ensurePublishedReleaseHistory handles shallow validation and early exits', async t => {
  const origin = makeTempDir(t, 'release-history-origin-')
  initRepo(origin)
  const c1 = commitFile(origin, 'f.txt', 'v1')
  const c2 = commitFile(origin, 'f.txt', 'v2')

  // 1. Unreachable source.
  const shallowUnreachable = cloneShallow(t, origin, 1)
  assert.equal(
    await ensurePublishedReleaseHistory({
      currentVersion: '1.0.0',
      cwd: shallowUnreachable,
      readSource: async () => ({ reachable: false }),
    }),
    false,
  )

  // 2. Reachable source with no release yet.
  assert.equal(
    await ensurePublishedReleaseHistory({
      currentVersion: '1.0.0',
      cwd: shallowUnreachable,
      readSource: async () => ({ reachable: true, release: undefined }),
    }),
    true,
  )

  // 3. Invalid release SHA.
  assert.equal(
    await ensurePublishedReleaseHistory({
      currentVersion: '1.0.0',
      cwd: shallowUnreachable,
      readSource: async () => ({
        reachable: true,
        release: { sha: 'not-a-sha', version: '0.9.0' },
      }),
    }),
    false,
  )

  // 4. Release SHA already present and an ancestor of HEAD.
  assert.equal(
    await ensurePublishedReleaseHistory({
      currentVersion: '1.0.0',
      cwd: shallowUnreachable,
      readSource: async () => ({
        reachable: true,
        release: { sha: c2.toUpperCase(), version: '0.9.0' },
      }),
    }),
    true,
  )

  // 5. Non-existent release SHA fails initial fetchCommit(releaseSha, 1).
  assert.equal(
    await ensurePublishedReleaseHistory({
      currentVersion: '1.0.0',
      cwd: shallowUnreachable,
      readSource: async () => ({
        reachable: true,
        release: { sha: '0'.repeat(40), version: '0.9.0' },
      }),
    }),
    false,
  )

  // 6. Unborn HEAD in a shallow repo returns false.
  const shallowOrphan = cloneShallow(t, origin, 1)
  git(shallowOrphan, ['checkout', '--orphan', 'unborn'])
  assert.equal(
    await ensurePublishedReleaseHistory({
      currentVersion: '1.0.0',
      cwd: shallowOrphan,
      readSource: async () => ({
        reachable: true,
        release: { sha: c1, version: '0.9.0' },
      }),
    }),
    false,
  )
})

test('ensurePublishedReleaseHistory deepens shallow history to prove ancestry and handles missing or unrelated commits', async t => {
  const origin = makeTempDir(t, 'release-history-deep-origin-')
  initRepo(origin)
  const c1 = commitFile(origin, 'f.txt', '1')
  commitFile(origin, 'f.txt', '2')
  commitFile(origin, 'f.txt', '3')

  // Create an unrelated orphan branch in origin.
  git(origin, ['checkout', '--orphan', 'side'])
  git(origin, ['rm', '-rf', '.'])
  const cSide = commitFile(origin, 'side.txt', 'side')
  git(origin, ['checkout', 'main'])

  // 1. Deepens shallow clone via FETCH_DEPTHS until c1 becomes an ancestor of HEAD.
  const shallowDeepen = cloneShallow(t, origin, 1)
  assert.equal(
    await ensurePublishedReleaseHistory({
      currentVersion: '1.0.0',
      cwd: shallowDeepen,
      readSource: async () => ({
        reachable: true,
        release: { sha: c1, version: '0.9.0' },
      }),
    }),
    true,
  )

  // 2. Fails if fetching targetHead fails (e.g. HEAD is an unpushed local commit).
  const shallowLocalHead = cloneShallow(t, origin, 1)
  commitFile(shallowLocalHead, 'local.txt', 'unpushed')
  assert.equal(
    await ensurePublishedReleaseHistory({
      currentVersion: '1.0.0',
      cwd: shallowLocalHead,
      readSource: async () => ({
        reachable: true,
        release: { sha: c1, version: '0.9.0' },
      }),
    }),
    false,
  )

  // 3. Unrelated commit stays non-ancestor across all FETCH_DEPTHS and returns false.
  const shallowSide = cloneShallow(t, origin, 1)
  assert.equal(
    await ensurePublishedReleaseHistory({
      currentVersion: '1.0.0',
      cwd: shallowSide,
      readSource: async () => ({
        reachable: true,
        release: { sha: cSide, version: '0.9.0' },
      }),
    }),
    false,
  )
})
