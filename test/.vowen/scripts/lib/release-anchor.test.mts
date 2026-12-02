import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  deriveReleaseCommits,
  describeAnchor,
  findVersionFlipCommit,
  lastReleaseTag,
  readCommitStream,
  resolveReleaseAnchor,
  type ReleaseLane,
} from '../../../../.vowen/scripts/lib/release-anchor.mts'

function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: env ? { ...process.env, ...env } : process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function makeTempRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'release-anchor-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  git(dir, ['init', '-b', 'main'])
  git(dir, ['config', 'user.name', 'Test User'])
  git(dir, ['config', 'user.email', 'test@example.com'])
  git(dir, ['config', 'commit.gpgsign', 'false'])
  return dir
}

function commitManifest(
  dir: string,
  manifest: Record<string, unknown>,
  message: string,
  isoDate?: string,
): string {
  writeFileSync(
    path.join(dir, 'package.json'),
    `${JSON.stringify(manifest, null, 2)}\n`,
  )
  git(dir, ['add', 'package.json'])
  const env = isoDate
    ? { GIT_AUTHOR_DATE: isoDate, GIT_COMMITTER_DATE: isoDate }
    : undefined
  git(dir, ['commit', '-m', message], env)
  return git(dir, ['rev-parse', 'HEAD'])
}

function makeLane(overrides: Partial<ReleaseLane> = {}): ReleaseLane {
  return {
    fetchLatest: async () => ({ latest: undefined, reachable: true }),
    fetchPublishedAt: async () => undefined,
    manifestPath: 'package.json',
    parseManifestVersion: text => {
      try {
        const parsed = JSON.parse(text) as { version?: unknown }
        return typeof parsed.version === 'string' ? parsed.version : undefined
      } catch {
        return undefined
      }
    },
    ...overrides,
  }
}

test('lastReleaseTag returns latest v-prefixed tag or undefined', async t => {
  const nonGit = mkdtempSync(path.join(os.tmpdir(), 'release-anchor-nogit-'))
  t.after(() => rmSync(nonGit, { recursive: true, force: true }))
  assert.equal(await lastReleaseTag(nonGit), undefined)

  const repo = makeTempRepo(t)
  commitManifest(repo, { name: 'pkg', version: '0.1.0' }, 'chore: init')
  git(repo, ['tag', 'release-0.1.0'])
  assert.equal(await lastReleaseTag(repo), undefined)

  git(repo, ['tag', 'v0.1.0'])
  assert.equal(await lastReleaseTag(repo), 'v0.1.0')
})

test('findVersionFlipCommit finds root and intermediate flips and skips non-flips', async t => {
  const repo = makeTempRepo(t)
  const lane = makeLane()

  // Unborn HEAD (no commits yet) causes git log to fail.
  assert.equal(await findVersionFlipCommit(lane, '1.0.0', repo), undefined)

  const cRoot = commitManifest(
    repo,
    { name: 'pkg', version: '0.1.0' },
    'chore: initial release 0.1.0',
  )
  assert.equal(await findVersionFlipCommit(lane, '0.1.0', repo), cRoot)

  const c100 = commitManifest(
    repo,
    { name: 'pkg', version: '1.0.0' },
    'chore(release): 1.0.0',
  )
  commitManifest(
    repo,
    { dep: '1.0.0', name: 'pkg', version: '1.0.0' },
    'chore: pin dep to 1.0.0 while already on 1.0.0',
  )
  commitManifest(
    repo,
    { dep: '1.0.0', name: 'pkg', version: '1.1.0' },
    'chore(release): 1.1.0',
  )

  // Searching 1.0.0 visits 1.1.0 first (skips because current !== 1.0.0),
  // skips the dep pin (parent also had 1.0.0), and returns c100.
  assert.equal(await findVersionFlipCommit(lane, '1.0.0', repo), c100)
  assert.equal(await findVersionFlipCommit(lane, '9.9.9', repo), undefined)
})

test('resolveReleaseAnchor follows strict chain: first-release, tag, bump-commit, published-at, undefined', async t => {
  const repo = makeTempRepo(t)
  const lane = makeLane({
    fetchPublishedAt: async v =>
      v === '2.0.0' ? '2026-01-02T00:00:00Z' : undefined,
  })

  // 1. No previous version -> first-release.
  assert.deepEqual(
    await resolveReleaseAnchor({ cwd: repo, lane, prevVersion: undefined }),
    { kind: 'first-release' },
  )

  const c1 = commitManifest(repo, { version: '1.0.0' }, 'chore(release): 1.0.0')
  git(repo, ['tag', 'v1.0.0'])
  commitManifest(repo, { version: '1.0.1' }, 'fix: follow up')

  // 2. Reachable tag wins.
  assert.deepEqual(
    await resolveReleaseAnchor({ cwd: repo, lane, prevVersion: '1.0.0' }),
    { kind: 'tag', ref: 'v1.0.0', version: '1.0.0' },
  )

  // 3. Off-lineage tag is rejected and falls back to bump-commit.
  git(repo, ['checkout', '--orphan', 'off-lineage'])
  commitManifest(repo, { version: '1.2.0' }, 'chore: side branch')
  git(repo, ['tag', 'v1.2.0'])
  git(repo, ['checkout', 'main'])
  git(repo, ['tag', '-d', 'v1.0.0'])

  assert.deepEqual(
    await resolveReleaseAnchor({ cwd: repo, lane, prevVersion: '1.0.0' }),
    { kind: 'bump-commit', ref: c1, version: '1.0.0' },
  )

  // Off-lineage v1.2.0 tag + no bump commit on main -> falls back to undefined.
  assert.equal(
    await resolveReleaseAnchor({ cwd: repo, lane, prevVersion: '1.2.0' }),
    undefined,
  )

  // 4. No tag and no bump commit, but registry publish timestamp available.
  assert.deepEqual(
    await resolveReleaseAnchor({ cwd: repo, lane, prevVersion: '2.0.0' }),
    {
      kind: 'published-at',
      since: '2026-01-02T00:00:00Z',
      version: '2.0.0',
    },
  )
})

test('describeAnchor formats all anchor kinds', () => {
  assert.equal(
    describeAnchor({ kind: 'tag', ref: 'v1.2.3', version: '1.2.3' }),
    'tag v1.2.3',
  )
  assert.equal(
    describeAnchor({
      kind: 'bump-commit',
      ref: '1234567890abcdef1234567890abcdef12345678',
      version: '1.2.3',
    }),
    'the 1.2.3 bump commit (1234567890ab)',
  )
  assert.equal(
    describeAnchor({
      kind: 'published-at',
      since: '2026-05-01T12:00:00Z',
      version: '1.2.3',
    }),
    'the 1.2.3 registry publish time (2026-05-01T12:00:00Z)',
  )
  assert.equal(
    describeAnchor({ kind: 'first-release' }),
    'the start of history',
  )
})

test('readCommitStream reads commits for every anchor kind and returns empty string on failure', async t => {
  const nonGit = mkdtempSync(path.join(os.tmpdir(), 'release-anchor-stream-'))
  t.after(() => rmSync(nonGit, { recursive: true, force: true }))
  assert.equal(await readCommitStream({ kind: 'first-release' }, nonGit), '')

  const repo = makeTempRepo(t)
  const c1 = commitManifest(
    repo,
    { version: '1.0.0' },
    'feat: first',
    '2026-01-01T00:00:00Z',
  )
  git(repo, ['tag', 'v1.0.0'])
  commitManifest(
    repo,
    { version: '1.0.1' },
    'fix: second',
    '2026-01-03T00:00:00Z',
  )

  const all = await readCommitStream({ kind: 'first-release' }, repo)
  assert.match(all, /feat: first/)
  assert.match(all, /fix: second/)

  const sinceTag = await readCommitStream(
    { kind: 'tag', ref: 'v1.0.0', version: '1.0.0' },
    repo,
  )
  assert.doesNotMatch(sinceTag, /feat: first/)
  assert.match(sinceTag, /fix: second/)

  const sinceBump = await readCommitStream(
    { kind: 'bump-commit', ref: c1, version: '1.0.0' },
    repo,
  )
  assert.doesNotMatch(sinceBump, /feat: first/)
  assert.match(sinceBump, /fix: second/)

  const sincePublished = await readCommitStream(
    {
      kind: 'published-at',
      since: '2026-01-02T00:00:00Z',
      version: '1.0.0',
    },
    repo,
  )
  assert.doesNotMatch(sincePublished, /feat: first/)
  assert.match(sincePublished, /fix: second/)
})

test('deriveReleaseCommits handles prepareHistory, unreachable registry, missing anchor, and valid releases', async t => {
  const repo = makeTempRepo(t)
  commitManifest(repo, { version: '1.0.0' }, 'feat: initial feature')

  // 1. prepareHistory returning false aborts derivation.
  assert.equal(
    await deriveReleaseCommits({
      cwd: repo,
      lane: makeLane({ prepareHistory: async () => false }),
      manifestVersion: '1.0.0',
    }),
    undefined,
  )

  // 2. Unreachable registry aborts derivation.
  assert.equal(
    await deriveReleaseCommits({
      cwd: repo,
      lane: makeLane({
        fetchLatest: async () => ({ reachable: false }),
        prepareHistory: async () => true,
      }),
      manifestVersion: '1.0.0',
    }),
    undefined,
  )

  // 3. First release (never published, no tags).
  const first = await deriveReleaseCommits({
    cwd: repo,
    lane: makeLane(),
    manifestVersion: '1.0.0',
  })
  assert.ok(first)
  assert.deepEqual(first.anchor, { kind: 'first-release' })
  assert.equal(first.base, '1.0.0')
  assert.equal(first.fromTag, undefined)
  assert.equal(first.publishedVersion, undefined)
  assert.equal(first.commits.length, 1)
  assert.equal(first.commits[0]?.description, 'initial feature')

  // 4. Published version whose anchor cannot be resolved returns undefined.
  assert.equal(
    await deriveReleaseCommits({
      cwd: repo,
      lane: makeLane({
        fetchLatest: async () => ({ latest: '9.9.9', reachable: true }),
      }),
      manifestVersion: '9.9.9',
    }),
    undefined,
  )

  // 5. Tagged prior release derives only subsequent conventional commits.
  git(repo, ['tag', 'v1.0.0'])
  commitManifest(repo, { version: '1.1.0' }, 'feat(core): add anchor chain')
  const next = await deriveReleaseCommits({
    cwd: repo,
    lane: makeLane({
      fetchLatest: async () => ({ latest: '1.0.0', reachable: true }),
    }),
    manifestVersion: '1.1.0',
  })
  assert.ok(next)
  assert.deepEqual(next.anchor, {
    kind: 'tag',
    ref: 'v1.0.0',
    version: '1.0.0',
  })
  assert.equal(next.base, '1.0.0')
  assert.equal(next.fromTag, 'v1.0.0')
  assert.equal(next.publishedVersion, '1.0.0')
  assert.equal(next.commits.length, 1)
  assert.equal(next.commits[0]?.scope, 'core')
  assert.equal(next.commits[0]?.description, 'add anchor chain')
})
