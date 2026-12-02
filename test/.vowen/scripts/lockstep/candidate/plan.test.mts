import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { SOAK_MINUTES } from '../../../../../.vowen/scripts/constants/soak.mts'
import type {
  Manifest,
  VersionPinRow,
} from '../../../../../.vowen/scripts/lockstep/schema.mts'

interface PlanMockState {
  curlJson: (url: string) => unknown
}

const MOCK_KEY = Symbol.for('vowen.test.lockstepPlanMocks')
const defaultCurlJson = (): unknown => undefined
const mockState: PlanMockState = {
  curlJson: defaultCurlJson,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:lockstep-plan-external-tools-update') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.lockstepPlanMocks')]
          export function curlJson(url) {
            return state.curlJson(url)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/lockstep/candidate/plan.mts',
      ) &&
      specifier === '../../external-tools/update.mts'
    ) {
      return {
        shortCircuit: true,
        url: 'mock:lockstep-plan-external-tools-update',
      }
    }
    return nextResolve(specifier, context)
  },
})

test.after(() => {
  hooks.deregister()
})

const {
  candidateLockstepEligibility,
  lockstepReleaseDate,
  planLockstepCandidate,
  readLockstepRelease,
  selectLockstepCandidateTag,
} = await import('../../../../../.vowen/scripts/lockstep/candidate/plan.mts')

function git(cwd: string, args: string[]): string {
  const result = spawnSync(
    'git',
    [
      '-C',
      cwd,
      '-c',
      'commit.gpgsign=false',
      '-c',
      'tag.gpgsign=false',
      ...args,
    ],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_EMAIL: 'test@example.com',
        GIT_AUTHOR_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.com',
        GIT_COMMITTER_NAME: 'Test',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
      },
    },
  )
  assert.equal(
    result.status,
    0,
    `git ${args.join(' ')} failed: ${String(result.stderr)}`,
  )
  return String(result.stdout).trim()
}

function createTempDir(t: test.TestContext, prefix = 'lockstep-plan-'): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => {
    rmSync(dir, { force: true, recursive: true })
  })
  return dir
}

function createTempRepoFixture(t: test.TestContext) {
  const root = createTempDir(t, 'lockstep-plan-repo-')
  const remoteDir = path.join(root, 'remote.git')
  const checkout = path.join(root, 'vendor', 'upstream')
  mkdirSync(remoteDir, { recursive: true })
  mkdirSync(checkout, { recursive: true })

  git(remoteDir, ['init', '--bare', '--initial-branch=main'])
  git(checkout, ['init', '--initial-branch=main'])
  git(checkout, ['remote', 'add', 'origin', remoteDir])

  writeFileSync(path.join(checkout, 'README.md'), 'init\n')
  git(checkout, ['add', 'README.md'])
  git(checkout, ['commit', '-m', 'v1.0.0'])
  git(checkout, ['tag', 'v1.0.0'])
  const shaV100 = git(checkout, ['rev-parse', 'HEAD'])

  mkdirSync(path.join(checkout, 'src'), { recursive: true })
  writeFileSync(path.join(checkout, 'src', 'a.ts'), 'export const a = 1\n')
  git(checkout, ['add', 'src/a.ts'])
  git(checkout, ['commit', '-m', 'v1.1.0'])
  git(checkout, ['tag', 'v1.1.0'])
  const shaV110 = git(checkout, ['rev-parse', 'HEAD'])

  writeFileSync(path.join(checkout, 'src', 'b.ts'), 'export const b = 2\n')
  git(checkout, ['add', 'src/b.ts'])
  git(checkout, ['commit', '-m', 'v2.0.0'])
  git(checkout, ['tag', 'v2.0.0'])
  const shaV200 = git(checkout, ['rev-parse', 'HEAD'])

  git(checkout, ['push', 'origin', 'main', '--tags'])

  const row: VersionPinRow = {
    id: 'pin-upstream',
    kind: 'version-pin',
    pinned_sha: shaV100,
    pinned_tag: 'v1.0.0',
    upgrade_policy: 'track-latest',
    upstream: 'upstream',
  }
  const manifest: Manifest = {
    rows: [row],
    upstreams: {
      upstream: {
        repo: 'https://github.com/example/upstream.git',
        submodule: 'vendor/upstream',
      },
    },
  }

  return { checkout, manifest, root, row, shaV100, shaV110, shaV200 }
}

function makeDeps(
  overrides: Partial<Parameters<typeof selectLockstepCandidateTag>[2]> = {},
) {
  return {
    fetch: () => true,
    git: () => '',
    now: () => Date.parse('2026-06-01T00:00:00Z'),
    reachable: () => true,
    release: () => undefined,
    ...overrides,
  }
}

test('readLockstepRelease validates GitHub URLs and handles offline/online caching', t => {
  const root = createTempDir(t)
  t.after(() => {
    mockState.curlJson = defaultCurlJson
  })

  assert.throws(
    () =>
      readLockstepRelease(root, 'https://gitlab.com/example/repo', 'v1.0.0', {
        offline: true,
      }),
    /Unsupported release source/,
  )
  assert.throws(
    () =>
      readLockstepRelease(root, 'http://github.com/example/repo', 'v1.0.0', {
        offline: false,
      }),
    /Unsupported release source/,
  )

  assert.equal(
    readLockstepRelease(root, 'https://github.com/example/repo', 'v1.0.0', {
      offline: true,
    }),
    undefined,
  )

  const expectedUrl =
    'https://api.github.com/repos/example/repo/releases/tags/v1.0.0'
  const cachePath = path.join(
    root,
    '.cache',
    'vowen',
    'lockstep',
    'releases',
    `${crypto.createHash('sha256').update(expectedUrl).digest('hex')}.json`,
  )
  mkdirSync(path.dirname(cachePath), { recursive: true })
  writeFileSync(cachePath, '{invalid json')
  assert.equal(
    readLockstepRelease(
      root,
      'https://github.com/example/repo.git/',
      'v1.0.0',
      {
        offline: true,
      },
    ),
    undefined,
  )
  rmSync(cachePath, { force: true })

  const releasePayload = {
    draft: false,
    prerelease: false,
    published_at: '2026-01-01T00:00:00Z',
    tag_name: 'v1.0.0',
  }
  const seenUrls: string[] = []
  mockState.curlJson = url => {
    seenUrls.push(url)
    return releasePayload
  }
  const onlineResult = readLockstepRelease(
    root,
    'https://github.com/example/repo.git/',
    'v1.0.0',
    { offline: false },
  )
  assert.deepEqual(onlineResult, releasePayload)
  assert.deepEqual(seenUrls, [expectedUrl])
  assert.equal(existsSync(cachePath), true)
  assert.deepEqual(JSON.parse(readFileSync(cachePath, 'utf8')), releasePayload)
  if (process.platform !== 'win32') {
    assert.equal(statSync(cachePath).mode & 0o777, 0o600)
  }

  assert.deepEqual(
    readLockstepRelease(root, 'https://github.com/example/repo', 'v1.0.0', {
      offline: true,
    }),
    releasePayload,
  )

  mockState.curlJson = () => undefined
  assert.equal(
    readLockstepRelease(root, 'https://github.com/example/repo', 'v1.2.3', {
      offline: false,
    }),
    undefined,
  )
  const missCachePath = path.join(
    root,
    '.cache',
    'vowen',
    'lockstep',
    'releases',
    `${crypto
      .createHash('sha256')
      .update('https://api.github.com/repos/example/repo/releases/tags/v1.2.3')
      .digest('hex')}.json`,
  )
  assert.equal(existsSync(missCachePath), false)
})

test('lockstepReleaseDate validates release objects and timestamps', () => {
  assert.equal(lockstepReleaseDate(undefined, 'v1.0.0'), undefined)
  assert.equal(lockstepReleaseDate(null, 'v1.0.0'), undefined)
  assert.equal(lockstepReleaseDate('v1.0.0', 'v1.0.0'), undefined)
  assert.equal(
    lockstepReleaseDate(
      {
        draft: false,
        prerelease: false,
        published_at: '2026-01-01T00:00:00Z',
        tag_name: 'v0.9.0',
      },
      'v1.0.0',
    ),
    undefined,
  )
  assert.equal(
    lockstepReleaseDate(
      {
        draft: true,
        prerelease: false,
        published_at: '2026-01-01T00:00:00Z',
        tag_name: 'v1.0.0',
      },
      'v1.0.0',
    ),
    undefined,
  )
  assert.equal(
    lockstepReleaseDate(
      {
        draft: false,
        prerelease: true,
        published_at: '2026-01-01T00:00:00Z',
        tag_name: 'v1.0.0',
      },
      'v1.0.0',
    ),
    undefined,
  )
  assert.equal(
    lockstepReleaseDate(
      {
        draft: false,
        prerelease: false,
        published_at: 12_345,
        tag_name: 'v1.0.0',
      },
      'v1.0.0',
    ),
    undefined,
  )
  assert.equal(
    lockstepReleaseDate(
      {
        draft: false,
        prerelease: false,
        published_at: 'not-a-date',
        tag_name: 'v1.0.0',
      },
      'v1.0.0',
    ),
    undefined,
  )
  assert.equal(
    lockstepReleaseDate(
      {
        draft: false,
        prerelease: false,
        published_at: '2026-01-01T00:00:00Z',
        tag_name: 'v1.0.0',
      },
      'v1.0.0',
    ),
    '2026-01-01T00:00:00Z',
  )
})

test('selectLockstepCandidateTag resolves compatible tags and rejects invalid schemes', () => {
  const baseRow: VersionPinRow = {
    id: 'row-1',
    kind: 'version-pin',
    pinned_tag: 'v1.0.0',
    upgrade_policy: 'track-latest',
    upstream: 'upstream',
  }

  assert.throws(
    () =>
      selectLockstepCandidateTag(
        '/tmp/checkout',
        { ...baseRow, pinned_tag: 'unparseable-tag' },
        makeDeps({ git: () => 'v1.0.0\n' }),
      ),
    /ambiguous version scheme/,
  )

  const filtered = selectLockstepCandidateTag(
    '/tmp/checkout',
    baseRow,
    makeDeps({
      git: () => 'v1.0.0\nother-9.0.0\nv1.2.0\nv2.0.0-rc.1\n',
    }),
  )
  assert.equal(filtered.candidateTag, 'v1.2.0')
  assert.equal(filtered.baselineVersion?.version.major, 1)

  const withoutPinnedTag = selectLockstepCandidateTag(
    '/tmp/checkout',
    {
      id: 'row-2',
      kind: 'version-pin',
      upgrade_policy: 'track-latest',
      upstream: 'upstream',
    },
    makeDeps({ git: () => 'v1.0.0\nv1.5.0\n' }),
  )
  assert.equal(withoutPinnedTag.candidateTag, 'v1.5.0')
  assert.equal(withoutPinnedTag.baselineVersion, undefined)

  assert.throws(
    () =>
      selectLockstepCandidateTag(
        '/tmp/checkout',
        baseRow,
        makeDeps({ git: () => 'v2.0.0-alpha.1\n' }),
      ),
    /Cannot select a stable release\. Where: row-1/,
  )
})

test('candidateLockstepEligibility evaluates metadata, soak window, locked, and major-gate policies', () => {
  const nowMs = Date.parse('2026-06-15T00:00:00Z')
  const soakedDate = new Date(nowMs - SOAK_MINUTES * 60_000).toISOString()
  const freshDate = new Date(
    nowMs - (SOAK_MINUTES * 60_000 - 1000),
  ).toISOString()

  const baseRow: VersionPinRow = {
    id: 'row-elig',
    kind: 'version-pin',
    pinned_tag: 'v1.0.0',
    upgrade_policy: 'track-latest',
    upstream: 'upstream',
  }

  const missingMeta = candidateLockstepEligibility(
    baseRow,
    'https://github.com/example/repo',
    'v1.1.0',
    { prefix: '', raw: 'v1.0.0', version: { major: 1, minor: 0, patch: 0 } },
    makeDeps({ now: () => nowMs, release: () => undefined }),
  )
  assert.equal(missingMeta.publishedAt, undefined)
  assert.deepEqual(missingMeta.messages, [
    'Published release metadata is unavailable; eligibility is unknown.',
  ])

  const unsoaked = candidateLockstepEligibility(
    { ...baseRow, upgrade_policy: 'locked' },
    'https://github.com/example/repo',
    'v1.1.0',
    { prefix: '', raw: 'v1.0.0', version: { major: 1, minor: 0, patch: 0 } },
    makeDeps({
      now: () => nowMs,
      release: () => ({
        draft: false,
        prerelease: false,
        published_at: freshDate,
        tag_name: 'v1.1.0',
      }),
    }),
  )
  assert.equal(unsoaked.publishedAt, freshDate)
  assert.deepEqual(unsoaked.messages, [
    'Newest stable release has not completed the vowen soak window.',
    'Locked policy requires an explicit acceptance decision.',
  ])

  const majorGateNoBaseline = candidateLockstepEligibility(
    { ...baseRow, upgrade_policy: 'major-gate' },
    'https://github.com/example/repo',
    'v1.1.0',
    undefined,
    makeDeps({
      now: () => nowMs,
      release: () => ({
        draft: false,
        prerelease: false,
        published_at: soakedDate,
        tag_name: 'v1.1.0',
      }),
    }),
  )
  assert.deepEqual(majorGateNoBaseline.messages, [
    'Major-version policy requires an explicit acceptance decision.',
  ])

  const majorGateBump = candidateLockstepEligibility(
    { ...baseRow, upgrade_policy: 'major-gate' },
    'https://github.com/example/repo',
    'v2.0.0',
    { prefix: '', raw: 'v1.0.0', version: { major: 1, minor: 0, patch: 0 } },
    makeDeps({
      now: () => nowMs,
      release: () => ({
        draft: false,
        prerelease: false,
        published_at: soakedDate,
        tag_name: 'v2.0.0',
      }),
    }),
  )
  assert.deepEqual(majorGateBump.messages, [
    'Major-version policy requires an explicit acceptance decision.',
  ])

  const majorGateMinor = candidateLockstepEligibility(
    { ...baseRow, upgrade_policy: 'major-gate' },
    'https://github.com/example/repo',
    'v1.1.0',
    { prefix: '', raw: 'v1.0.0', version: { major: 1, minor: 0, patch: 0 } },
    makeDeps({
      now: () => nowMs,
      release: () => ({
        draft: false,
        prerelease: false,
        published_at: soakedDate,
        tag_name: 'v1.1.0',
      }),
    }),
  )
  assert.deepEqual(majorGateMinor.messages, [])
})

test('planLockstepCandidate rejects incomplete, unrefreshed, unreachable, changed, invalid, and backward baselines', t => {
  const { checkout, manifest, root, row, shaV100, shaV200 } =
    createTempRepoFixture(t)

  assert.throws(
    () => planLockstepCandidate(root, row, { rows: [row], upstreams: {} }),
    /Incomplete lockstep baseline/,
  )
  assert.throws(
    () =>
      planLockstepCandidate(root, { ...row, pinned_sha: undefined }, manifest),
    /Incomplete lockstep baseline/,
  )

  assert.throws(
    () =>
      planLockstepCandidate(root, row, manifest, {
        dependencies: { fetch: () => false },
        offline: false,
      }),
    /Cannot refresh upstream tags/,
  )

  assert.throws(
    () =>
      planLockstepCandidate(root, row, manifest, {
        dependencies: { reachable: () => false },
        offline: true,
      }),
    /Missing accepted baseline/,
  )

  assert.throws(
    () =>
      planLockstepCandidate(
        root,
        { ...row, pinned_sha: shaV200, pinned_tag: 'v1.0.0' },
        manifest,
        { offline: true },
      ),
    /Changed release tag/,
  )

  assert.throws(
    () =>
      planLockstepCandidate(root, row, manifest, {
        dependencies: {
          git: (_cwd, args) => {
            if (args[0] === 'tag') {
              return 'v1.0.0\nv2.0.0\n'
            }
            if (args[2] === 'v1.0.0^{commit}') {
              return `${shaV100}\n`
            }
            if (args[2] === 'v2.0.0^{commit}') {
              return 'not-a-40-hex-sha\n'
            }
            return ''
          },
        },
        offline: true,
      }),
    /Invalid candidate commit SHA/,
  )

  // Create a divergent branch and tag v3.0.0 so merge-base !== shaV200.
  git(checkout, ['checkout', '--orphan', 'divergent'])
  writeFileSync(path.join(checkout, 'divergent.txt'), 'divergent\n')
  git(checkout, ['add', 'divergent.txt'])
  git(checkout, ['commit', '-m', 'v3.0.0'])
  git(checkout, ['tag', 'v3.0.0'])

  assert.throws(
    () =>
      planLockstepCandidate(
        root,
        { ...row, pinned_sha: shaV200, pinned_tag: 'v2.0.0' },
        manifest,
        { offline: true },
      ),
    /Candidate ancestry is unknown or backward/,
  )
})

test('planLockstepCandidate produces eligible and ineligible plans with default dependencies', t => {
  const { checkout, manifest, root, row, shaV100, shaV200 } =
    createTempRepoFixture(t)
  t.after(() => {
    mockState.curlJson = defaultCurlJson
  })

  const soakedPublishedAt = new Date(
    Date.now() - (SOAK_MINUTES + 60) * 60_000,
  ).toISOString()
  mockState.curlJson = () => ({
    draft: false,
    prerelease: false,
    published_at: soakedPublishedAt,
    tag_name: 'v2.0.0',
  })

  const onlinePlan = planLockstepCandidate(root, row, manifest)
  assert.deepEqual(onlinePlan, {
    baselineSha: shaV100,
    candidateSha: shaV200,
    candidateTag: 'v2.0.0',
    changedFiles: ['src/a.ts', 'src/b.ts'],
    checkout,
    eligible: true,
    id: 'pin-upstream',
    messages: [],
    policy: 'track-latest',
    publishedAt: soakedPublishedAt,
    upstream: 'upstream',
  })

  // Now test offline mode reading the cached release written by the online run,
  // with a locked policy so eligible is false.
  mockState.curlJson = () => {
    throw new Error('curlJson must not be called in offline mode')
  }
  const lockedPlan = planLockstepCandidate(
    root,
    { ...row, upgrade_policy: 'locked' },
    manifest,
    { offline: true },
  )
  assert.equal(lockedPlan.eligible, false)
  assert.equal(lockedPlan.policy, 'locked')
  assert.deepEqual(lockedPlan.messages, [
    'Locked policy requires an explicit acceptance decision.',
  ])
  assert.equal(lockedPlan.publishedAt, soakedPublishedAt)
})
