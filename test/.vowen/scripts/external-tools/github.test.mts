import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { GithubReleaseTool } from '../../../../.vowen/scripts/external-tools/update.mts'
import type * as GithubModuleNamespace from '../../../../.vowen/scripts/external-tools/github.mts'
import type { GithubRelease } from '../../../../.vowen/scripts/external-tools/github.mts'

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../..',
)
const GITHUB_URL = pathToFileURL(
  path.join(REPO_ROOT, '.vowen/scripts/external-tools/github.mts'),
).href
const SOAK_RULES_URL = pathToFileURL(
  path.join(REPO_ROOT, '.vowen/scripts/soak/rules.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === '../soak-rules.mts' &&
      context.parentURL?.includes('/.vowen/scripts/')
    ) {
      return { url: SOAK_RULES_URL, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

type GithubModule = typeof GithubModuleNamespace
let cachedGithubModule: GithubModule | undefined

async function loadGithubModule(): Promise<GithubModule> {
  if (!cachedGithubModule) {
    cachedGithubModule = (await import(GITHUB_URL)) as GithubModule
  }
  return cachedGithubModule
}

const OLD_PUBLISHED = '2020-01-01T00:00:00Z'

function makeRelease(overrides: Partial<GithubRelease> = {}): GithubRelease {
  return {
    tag_name: 'v1.2.0',
    draft: false,
    prerelease: false,
    published_at: OLD_PUBLISHED,
    assets: [],
    ...overrides,
  }
}

function makeTool(
  overrides: Partial<GithubReleaseTool> = {},
): GithubReleaseTool {
  return {
    origin: 'gh-asset',
    repository: 'github:owner/tool',
    version: '1.1.0',
    tag: 'v1.1.0',
    platforms: {
      'linux-x64': {
        asset: 'tool-1.1.0-linux-x64.tar.gz',
        integrity: 'sha512-old',
      },
    },
    ...overrides,
  }
}

test('computeSoakBypass handles invalid dates, cleared releases, and active soak windows', async () => {
  const { computeSoakBypass } = await loadGithubModule()
  const nowMs = Date.parse('2026-11-29T12:00:00Z')

  assert.equal(
    computeSoakBypass({
      newVersion: '1.2.0',
      nowMs,
      publishedAt: 'not-a-date',
      soakMinutes: 10_080,
    }),
    undefined,
  )

  assert.equal(
    computeSoakBypass({
      newVersion: '1.2.0',
      nowMs,
      publishedAt: '2026-11-22T12:00:00Z',
      soakMinutes: 10_080,
    }),
    undefined,
  )

  assert.deepEqual(
    computeSoakBypass({
      newVersion: '1.2.0',
      nowMs,
      publishedAt: '2026-11-28T12:00:00Z',
      soakMinutes: 10_080,
    }),
    {
      published: '2026-11-28',
      removable: '2026-12-05',
      version: '1.2.0',
    },
  )
})

test('releaseTagToVersion normalizes tags while preserving v-prefix convention', async () => {
  const { releaseTagToVersion } = await loadGithubModule()

  assert.equal(releaseTagToVersion('v1.15.0', '1.14.0'), '1.15.0')
  assert.equal(releaseTagToVersion('v1.15.0', 'v1.14.0'), 'v1.15.0')
  assert.equal(releaseTagToVersion('kani-0.67.0', '0.66.0'), '0.67.0')
  assert.equal(releaseTagToVersion('vnonsemver', '1.0.0'), 'nonsemver')
  assert.equal(releaseTagToVersion('nonsemver', 'v1.0.0'), 'vnonsemver')
})

test('fetchGitHubReleases requests GitHub API with expected headers and slug normalization', async t => {
  const { GITHUB_RELEASES_TIMEOUT_MS, fetchGitHubReleases } =
    await loadGithubModule()

  assert.equal(GITHUB_RELEASES_TIMEOUT_MS, 380_000)

  const originalToken = process.env['GH_TOKEN']
  process.env['GH_TOKEN'] = 'ghp_test_token_1234567890'
  t.after(() => {
    if (originalToken === undefined) {
      delete process.env['GH_TOKEN']
    } else {
      process.env['GH_TOKEN'] = originalToken
    }
  })

  const seenUrls: string[] = []
  const seenAgents: Array<string | null> = []
  t.mock.method(
    globalThis,
    'fetch',
    async (input: string | URL | Request, init?: RequestInit) => {
      seenUrls.push(String(input))
      const headers = new Headers(init?.headers)
      seenAgents.push(headers.get('user-agent'))
      return new Response(JSON.stringify([{ tag_name: 'v1.0.0' }]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    },
  )

  const res1 = await fetchGitHubReleases('github:owner/repo')
  const res2 = await fetchGitHubReleases('other/repo')
  assert.deepEqual(res1, [{ tag_name: 'v1.0.0' }])
  assert.deepEqual(res2, [{ tag_name: 'v1.0.0' }])
  assert.deepEqual(seenUrls, [
    'https://api.github.com/repos/owner/repo/releases?per_page=100',
    'https://api.github.com/repos/other/repo/releases?per_page=100',
  ])
  assert.deepEqual(seenAgents, [
    'vowen-update-external-tools',
    'vowen-update-external-tools',
  ])
})

test('pickNewestSoakedRelease validates release and asset metadata', async () => {
  const { pickNewestSoakedRelease } = await loadGithubModule()

  assert.throws(
    () =>
      pickNewestSoakedRelease('github:owner/repo', 10_080, [], 'tool', {
        releases: undefined,
      }),
    /GitHub releases response for owner\/repo is invalid/,
  )

  assert.throws(
    () =>
      pickNewestSoakedRelease('owner/repo', 10_080, [], 'tool', {
        releases: { not: 'an-array' },
      }),
    /GitHub releases response for owner\/repo is invalid/,
  )

  assert.throws(
    () =>
      pickNewestSoakedRelease('github:owner/repo', 10_080, [], 'tool', {
        releases: [{ tag_name: 123 }],
      }),
    /Invalid GitHub release metadata/,
  )

  assert.throws(
    () =>
      pickNewestSoakedRelease('github:owner/repo', 10_080, [], 'tool', {
        releases: [
          {
            tag_name: 'v1.0.0',
            published_at: OLD_PUBLISHED,
            draft: false,
            prerelease: false,
            assets: [
              {
                name: 'tool.tgz',
                browser_download_url: 'https://example.invalid/tool.tgz',
                digest: 42,
              },
            ],
          },
        ],
      }),
    /Invalid GitHub release asset metadata/,
  )
})

test('pickNewestSoakedRelease filters, honors bypasses and requiredAssets, and picks highest semver', async () => {
  const { pickNewestSoakedRelease } = await loadGithubModule()

  const freshDate = new Date(Date.now() - 60_000).toISOString()
  const releases: GithubRelease[] = [
    makeRelease({ tag_name: 'v9.0.0', draft: true }),
    makeRelease({ tag_name: 'v8.0.0', prerelease: true }),
    makeRelease({ tag_name: 'nightly' }),
    makeRelease({ tag_name: 'v7.0.0', published_at: 'invalid-date' }),
    makeRelease({ tag_name: 'v12.0.0', published_at: freshDate }),
    makeRelease({
      tag_name: 'v10.34.5',
      published_at: '2026-01-02T00:00:00Z',
      assets: [
        {
          name: 'tool-10.34.5.tar.gz',
          browser_download_url: 'https://example.invalid/10.34.5',
          digest: null,
        },
      ],
    }),
    makeRelease({
      tag_name: 'v11.11.0',
      published_at: '2025-12-01T00:00:00Z',
      assets: [
        {
          name: 'tool-11.11.0.tar.gz',
          browser_download_url: 'https://example.invalid/11.11.0',
          digest: 'sha256:' + 'a'.repeat(64),
        },
      ],
    }),
  ]

  const picked = pickNewestSoakedRelease(
    'github:owner/tool',
    10_080,
    [],
    'tool',
    {
      releases,
    },
  )
  assert.equal(picked?.tag_name, 'v11.11.0')

  const excludedPick = pickNewestSoakedRelease(
    'github:owner/tool',
    10_080,
    ['tool'],
    'tool',
    { releases },
  )
  assert.equal(excludedPick?.tag_name, 'v12.0.0')

  const vowenPick = pickNewestSoakedRelease(
    'github:example-org/tool',
    10_080,
    [],
    'tool',
    {
      releases: [makeRelease({ tag_name: 'v2.0.0', published_at: freshDate })],
    },
  )
  assert.equal(vowenPick?.tag_name, 'v2.0.0')

  const requiredPick = pickNewestSoakedRelease(
    'github:owner/tool',
    10_080,
    [],
    'tool',
    {
      releases: [
        makeRelease({
          tag_name: 'v11.12.0',
          assets: [
            {
              name: 'wrong-name.tar.gz',
              browser_download_url: 'https://example.invalid/wrong',
            },
          ],
        }),
        ...releases,
      ],
      requiredAssets: {
        version: '1.0.0',
        names: ['tool-1.0.0.tar.gz'],
      },
    },
  )
  assert.equal(requiredPick?.tag_name, 'v11.11.0')

  assert.equal(
    pickNewestSoakedRelease('github:owner/tool', 10_080, [], 'tool', {
      releases: [makeRelease({ tag_name: 'v1.0.0', draft: true })],
    }),
    undefined,
  )
})

test('planGithubUpdate handles no release, preserve layout, and downgrade guard', async () => {
  const { planGithubUpdate } = await loadGithubModule()

  let capturedDeps: unknown
  const noRelease = await planGithubUpdate('tool', makeTool(), 10_080, [], {
    fetchGitHubReleases: async () => [],
    pickNewestSoakedRelease: (_repo, _soak, _ex, _name, deps) => {
      capturedDeps = deps
      return undefined
    },
  })
  assert.equal(noRelease, undefined)
  assert.deepEqual(capturedDeps, { releases: undefined })

  let capturedRequired: unknown
  const downgrade = await planGithubUpdate(
    'tool',
    makeTool({ archiveLayout: 'preserve', version: '2.0.0', tag: 'v2.0.0' }),
    10_080,
    [],
    {
      fetchGitHubReleases: async () => [makeRelease({ tag_name: 'v1.5.0' })],
      pickNewestSoakedRelease: (_repo, _soak, _ex, _name, deps) => {
        capturedRequired = deps?.requiredAssets
        return makeRelease({ tag_name: 'v1.5.0' })
      },
    },
  )
  assert.equal(downgrade, undefined)
  assert.deepEqual(capturedRequired, {
    version: '2.0.0',
    names: ['tool-1.1.0-linux-x64.tar.gz'],
  })
})

test('planGithubUpdate verifies same-version integrity and repairs drift with GitHub SHA-256 proof', async () => {
  const { planGithubUpdate } = await loadGithubModule()

  const sha256Hex = 'b'.repeat(64)
  const sha512Hex = 'c'.repeat(128)
  const repairedSri = `sha512-${Buffer.from(sha512Hex, 'hex').toString('base64')}`

  const cleanTool = makeTool({
    version: '1.1.0',
    tag: 'v1.1.0',
    platforms: {
      'darwin-x64': {
        asset: 'tool-1.1.0.tgz',
        integrity: 'sha512-npm-ok',
      },
      'linux-x64': {
        asset: 'tool-1.1.0-linux-x64.tar.gz',
        integrity: repairedSri,
      },
    },
  })

  const cleanPlan = await planGithubUpdate('tool', cleanTool, 10_080, [], {
    fetchGitHubReleases: async () => [makeRelease({ tag_name: 'v1.1.0' })],
    fetchNpmVersionIntegrity: async () => 'sha512-npm-ok',
    curlAssetDigests: () => ({ sha256: sha256Hex, sha512: sha512Hex }),
  })
  assert.equal(cleanPlan, undefined)

  const driftRepairTool = makeTool({
    version: '1.1.0',
    tag: 'v1.1.0',
    platforms: {
      'linux-x64': {
        asset: 'tool-1.1.0-linux-x64.tar.gz',
        integrity: 'sha512-stale',
      },
    },
  })
  const repairPlan = await planGithubUpdate(
    'tool',
    driftRepairTool,
    10_080,
    [],
    {
      pickNewestSoakedRelease: () =>
        makeRelease({
          tag_name: 'v1.1.0',
          assets: [
            {
              name: 'tool-1.1.0-linux-x64.tar.gz',
              browser_download_url: 'https://example.invalid/asset',
              digest: `sha256:${sha256Hex.toUpperCase()}`,
            },
          ],
        }),
      curlAssetDigests: () => ({ sha256: sha256Hex, sha512: sha512Hex }),
    },
  )
  assert.deepEqual(repairPlan, {
    name: 'tool',
    oldVersion: '1.1.0',
    newVersion: '1.1.0',
    changes: [
      `linux-x64 integrity repaired from verified GitHub SHA-256: sha512-stale → ${repairedSri}`,
    ],
  })
  assert.equal(driftRepairTool.platforms['linux-x64']!.integrity, repairedSri)
})

test('planGithubUpdate throws on same-version verification errors or unproved drift', async () => {
  const { planGithubUpdate } = await loadGithubModule()

  await assert.rejects(
    planGithubUpdate(
      'tool',
      makeTool({
        version: '1.1.0',
        platforms: {
          'darwin-x64': { asset: 'tool-1.1.0.tgz', integrity: 'sha512-npm' },
        },
      }),
      10_080,
      [],
      {
        pickNewestSoakedRelease: () => makeRelease({ tag_name: 'v1.1.0' }),
        fetchNpmVersionIntegrity: async () => undefined,
      },
    ),
    /npm integrity verification failed/,
  )

  await assert.rejects(
    planGithubUpdate(
      'tool',
      makeTool({
        version: '1.1.0',
        platforms: {
          'darwin-x64': { asset: 'tool-1.1.0.tgz', integrity: 'sha512-npm' },
        },
      }),
      10_080,
      [],
      {
        pickNewestSoakedRelease: () => makeRelease({ tag_name: 'v1.1.0' }),
        fetchNpmVersionIntegrity: async () => 'sha512-other',
      },
    ),
    /immutable release integrity drift detected/,
  )

  await assert.rejects(
    planGithubUpdate('tool', makeTool(), 10_080, [], {
      pickNewestSoakedRelease: () => makeRelease({ tag_name: 'v1.1.0' }),
      curlAssetDigests: () => undefined,
    }),
    /asset verification failed/,
  )

  await assert.rejects(
    planGithubUpdate('tool', makeTool({ tag: 'release-1.1.0' }), 10_080, [], {
      pickNewestSoakedRelease: () =>
        makeRelease({
          tag_name: 'v1.1.0',
          assets: [
            {
              name: 'tool-1.1.0-linux-x64.tar.gz',
              browser_download_url: 'https://example.invalid/asset',
              digest: `sha256:${'a'.repeat(64)}`,
            },
          ],
        }),
      curlAssetDigests: () => ({
        sha256: 'b'.repeat(64),
        sha512: 'c'.repeat(128),
      }),
    }),
    /GitHub SHA-256 proof was missing, invalid, or mismatched/,
  )

  await assert.rejects(
    planGithubUpdate('tool', makeTool(), 10_080, [], {
      pickNewestSoakedRelease: () =>
        makeRelease({
          tag_name: 'v1.1.0',
          assets: [
            {
              name: 'tool-1.1.0-linux-x64.tar.gz',
              browser_download_url: 'https://example.invalid/asset',
              digest: 'not-a-sha256',
            },
          ],
        }),
      curlAssetDigests: () => ({
        sha256: 'b'.repeat(64),
        sha512: 'c'.repeat(128),
      }),
    }),
    /GitHub SHA-256 proof was missing, invalid, or mismatched/,
  )
})

test('planGithubUpdate bumps npm and release assets and updates soakBypass annotations', async () => {
  const { hexToSri } =
    await import('../../../../.vowen/scripts/external-tools/update.mts')
  const { planGithubUpdate } = await loadGithubModule()

  const sameHex = 'd'.repeat(128)
  const sameSri = hexToSri(sameHex)
  const newHex = 'e'.repeat(128)
  const newSri = hexToSri(newHex)

  const freshPublished = new Date(Date.now() - 60_000).toISOString()
  const soakingTool = makeTool({
    version: '1.1.0',
    tag: 'v1.1.0',
    platforms: {
      'darwin-x64': { asset: 'tool-1.1.0.tgz', integrity: 'sha512-npm-old' },
      'linux-x64': {
        asset: 'tool-1.1.0-linux-x64.tar.gz',
        integrity: 'sha512-old',
      },
      'win32-x64': {
        asset: 'tool-static-win.zip',
        integrity: sameSri,
      },
    },
  })

  const soakPlan = await planGithubUpdate(
    'tool',
    soakingTool,
    10_080,
    ['tool'],
    {
      pickNewestSoakedRelease: () =>
        makeRelease({ tag_name: 'v1.2.0', published_at: freshPublished }),
      fetchNpmVersionIntegrity: async () => 'sha512-npm-new',
      curlSha512: url =>
        url.endsWith('tool-static-win.zip') ? sameHex : newHex,
    },
  )

  assert.ok(soakPlan)
  assert.equal(soakPlan.oldVersion, '1.1.0')
  assert.equal(soakPlan.newVersion, '1.2.0')
  assert.ok(soakPlan.changes.some(c => c === 'version: 1.1.0 → 1.2.0'))
  assert.ok(
    soakPlan.changes.some(c => c.includes('darwin-x64 (npm) integrity')),
  )
  assert.ok(
    soakPlan.changes.some(
      c =>
        c ===
        'linux-x64 asset: tool-1.1.0-linux-x64.tar.gz → tool-1.2.0-linux-x64.tar.gz',
    ),
  )
  assert.ok(soakPlan.changes.some(c => c.startsWith('soakBypass → 1.2.0')))
  assert.equal(soakingTool.tag, 'v1.2.0')
  assert.equal(soakingTool.platforms['win32-x64']!.asset, 'tool-static-win.zip')
  assert.equal(soakingTool.platforms['linux-x64']!.integrity, newSri)
  assert.equal(soakingTool.soakBypass?.version, '1.2.0')

  const clearedTool = makeTool({
    version: '1.1.0',
    tag: 'v1.1.0',
    soakBypass: {
      version: '1.1.0',
      published: '2020-01-01',
      removable: '2020-01-08',
    },
    platforms: {
      'darwin-x64': { asset: 'tool-1.1.0.tgz', integrity: 'sha512-same' },
    },
  })
  const clearedPlan = await planGithubUpdate('tool', clearedTool, 10_080, [], {
    pickNewestSoakedRelease: () =>
      makeRelease({ tag_name: 'v1.2.0', published_at: OLD_PUBLISHED }),
    fetchNpmVersionIntegrity: async () => 'sha512-same',
  })
  assert.deepEqual(clearedPlan, {
    name: 'tool',
    oldVersion: '1.1.0',
    newVersion: '1.2.0',
    changes: ['version: 1.1.0 → 1.2.0', 'soakBypass dropped (soak cleared)'],
  })
  assert.equal(clearedTool.soakBypass, undefined)

  const undatedTool = makeTool({
    version: '1.1.0',
    tag: 'v1.1.0',
    platforms: {
      'linux-x64': { asset: 'tool-static.tgz', integrity: sameSri },
    },
  })
  const undatedPlan = await planGithubUpdate('tool', undatedTool, 10_080, [], {
    pickNewestSoakedRelease: () =>
      ({
        tag_name: 'v1.2.0',
        draft: false,
        prerelease: false,
        published_at: undefined as unknown as string,
        assets: [],
      }) satisfies GithubRelease,
    curlSha512: () => sameHex,
  })
  assert.deepEqual(undatedPlan, {
    name: 'tool',
    oldVersion: '1.1.0',
    newVersion: '1.2.0',
    changes: ['version: 1.1.0 → 1.2.0'],
  })
})

test('planGithubUpdate throws when new-version npm or release asset fetch fails', async () => {
  const { planGithubUpdate } = await loadGithubModule()

  await assert.rejects(
    planGithubUpdate(
      'tool',
      makeTool({
        platforms: {
          'darwin-x64': { asset: 'tool-1.1.0.tgz', integrity: 'sha512-old' },
        },
      }),
      10_080,
      [],
      {
        pickNewestSoakedRelease: () => makeRelease({ tag_name: 'v1.2.0' }),
        fetchNpmVersionIntegrity: async () => undefined,
      },
    ),
    /npm integrity fetch failed/,
  )

  await assert.rejects(
    planGithubUpdate('tool', makeTool(), 10_080, [], {
      pickNewestSoakedRelease: () => makeRelease({ tag_name: 'v1.2.0' }),
      curlSha512: () => undefined,
    }),
    /asset fetch failed/,
  )
})
