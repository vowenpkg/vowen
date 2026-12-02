import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  buildDepsDevPurl,
  createDepsDevMcpClient,
  createPackageMetadataToolHandler,
  defaultDepsDevMcpCacheDir,
  DEPS_DEV_CACHE_MAX_ENTRIES,
  DEPS_DEV_DEFAULT_TIMEOUT_MS,
  DEPS_DEV_GRAPH_TTL_MS,
  DEPS_DEV_MAX_RETRY_AFTER_MS,
  DEPS_DEV_METADATA_TTL_MS,
  DEPS_DEV_PACKAGE_TTL_MS,
  DEPS_DEV_SCORECARD_TTL_MS,
  extractProjectId,
  lookupPackageMetadata,
  normalizeDepsDevSystem,
  PACKAGE_METADATA_TOOL,
  parsePackageLookupInput,
} from '../../../packages/mcp/index.mts'
import type { DepsDevMcpFetchLike } from '../../../packages/mcp/index.mts'

function makeTempDir(t: test.TestContext, prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function requireDefined<T>(value: T | undefined, label: string): T {
  if (value === undefined) {
    throw new assert.AssertionError({
      message: `Expected ${label} to be defined`,
    })
  }
  return value
}

test('normalizeDepsDevSystem, buildDepsDevPurl, and parsePackageLookupInput cover ecosystems and reject invalid input', () => {
  assert.equal(normalizeDepsDevSystem('NPM'), 'npm')
  assert.equal(normalizeDepsDevSystem('golang'), 'go')
  assert.equal(normalizeDepsDevSystem('crates.io'), 'cargo')
  assert.equal(normalizeDepsDevSystem('python'), 'pypi')
  assert.equal(normalizeDepsDevSystem('gem'), 'rubygems')
  assert.equal(normalizeDepsDevSystem('unknown'), undefined)

  assert.equal(
    buildDepsDevPurl('npm', '@types/node', '22.0.0'),
    'pkg:npm/%40types/node@22.0.0',
  )
  assert.equal(
    buildDepsDevPurl('maven', 'org.apache.commons:commons-lang3', '3.14.0'),
    'pkg:maven/org.apache.commons/commons-lang3@3.14.0',
  )
  assert.equal(
    buildDepsDevPurl('go', 'golang.org/x/sync'),
    'pkg:golang/golang.org/x/sync',
  )

  assert.deepEqual(
    parsePackageLookupInput({ purl: 'pkg:npm/%40types/node@22.0.0' }),
    {
      system: 'npm',
      name: '@types/node',
      version: '22.0.0',
      purl: 'pkg:npm/%40types/node@22.0.0',
    },
  )
  assert.deepEqual(parsePackageLookupInput({ purl: 'pkg:npm/@scope/pkg' }), {
    system: 'npm',
    name: '@scope/pkg',
    version: undefined,
    purl: 'pkg:npm/%40scope/pkg',
  })
  assert.deepEqual(
    parsePackageLookupInput({
      purl: 'pkg:pypi/requests@2.32.3?arch=any#sub/path',
    }),
    {
      system: 'pypi',
      name: 'requests',
      version: '2.32.3',
      purl: 'pkg:pypi/requests@2.32.3',
    },
  )
  assert.deepEqual(
    parsePackageLookupInput({
      purl: 'pkg:maven/org.apache.commons/commons-lang3@3.14.0',
    }),
    {
      system: 'maven',
      name: 'org.apache.commons:commons-lang3',
      version: '3.14.0',
      purl: 'pkg:maven/org.apache.commons/commons-lang3@3.14.0',
    },
  )
  assert.deepEqual(
    parsePackageLookupInput({ purl: 'pkg:gem/rails@7.1.3', version: '7.1.4' }),
    {
      system: 'rubygems',
      name: 'rails',
      version: '7.1.4',
      purl: 'pkg:gem/rails@7.1.4',
    },
  )
  assert.deepEqual(
    parsePackageLookupInput({
      system: 'golang',
      name: 'golang.org/x/sync',
      version: 'v0.8.0',
    }),
    {
      system: 'go',
      name: 'golang.org/x/sync',
      version: 'v0.8.0',
      purl: 'pkg:golang/golang.org/x/sync@v0.8.0',
    },
  )

  assert.deepEqual(
    parsePackageLookupInput({ purl: 'pkg:npm/@types%2Fnode@22.0.0' }),
    {
      system: 'npm',
      name: '@types/node',
      version: '22.0.0',
      purl: 'pkg:npm/%40types/node@22.0.0',
    },
  )
  assert.deepEqual(
    parsePackageLookupInput({
      system: 'maven',
      name: 'org.apache.commons/commons-lang3',
      version: '3.14.0',
    }),
    {
      system: 'maven',
      name: 'org.apache.commons:commons-lang3',
      version: '3.14.0',
      purl: 'pkg:maven/org.apache.commons/commons-lang3@3.14.0',
    },
  )

  for (const bad of [
    {},
    { system: 'npm' },
    { name: 'lodash' },
    { purl: 'not-a-purl' },
    { purl: 'pkg:npm/\x00bad' },
    { purl: 'pkg:npm/foo%00bar@1.0.0' },
    { purl: 'pkg:npm/lodash@1.0%00' },
    { purl: 'pkg:npm/%ZZ@1.0.0' },
    { purl: 'pkg:npm/lodash', version: '1.0\r\n' },
    { purl: 'pkg:npm/' },
    { purl: 'pkg:bogus/foo@1.0.0' },
    { purl: 'pkg:npm///' },
    { system: 'bogus', name: 'foo' },
    { system: 'npm', name: 'bad\x07name' },
    { system: 'npm', name: 'lodash', version: '1.0\x7f' },
  ]) {
    assert.throws(() => parsePackageLookupInput(bad))
  }
})

test('extractProjectId resolves relatedProjects, prefers SOURCE_REPO links, and blocks spoofed hosts', () => {
  assert.equal(
    extractProjectId({
      relatedProjects: [
        {
          projectKey: { id: 'github.com/other/repo' },
          relationType: 'ISSUE_TRACKER',
        },
        {
          projectKey: { id: 'github.com/lodash/lodash' },
          relationType: 'SOURCE_REPO',
        },
      ],
    }),
    'github.com/lodash/lodash',
  )
  assert.equal(
    extractProjectId({
      relatedProjects: [
        {
          projectKey: { id: 'github.com/fallback/repo' },
          relationType: 'OTHER',
        },
      ],
    }),
    'github.com/fallback/repo',
  )
  assert.equal(
    extractProjectId({
      links: [
        { label: 'HOMEPAGE', url: 'https://github.com/docs/site' },
        { label: 'SOURCE_REPO', url: 'git+https://github.com/org/demo.git' },
      ],
    }),
    'github.com/org/demo',
  )
  assert.equal(
    extractProjectId({
      links: [{ label: 'HOMEPAGE', url: 'https://gitlab.com/team/tool' }],
    }),
    'gitlab.com/team/tool',
  )
  assert.equal(
    extractProjectId({
      links: [
        { label: 'SOURCE_REPO', url: 'https://evilgithub.com/attacker/repo' },
        { label: 'HOMEPAGE', url: 'not a valid url' },
        { label: 'DOCS', url: 'https://github.com/only-org' },
        { label: 'DOCS', url: 'https://github.com/org/.git' },
        { label: 'DOCS', url: 123 },
      ],
    }),
    undefined,
  )
})

test('defaultDepsDevMcpCacheDir respects XDG_CACHE_HOME and falls back to ~/.cache', () => {
  const prev = process.env['XDG_CACHE_HOME']
  try {
    process.env['XDG_CACHE_HOME'] = '/tmp/custom-xdg-mcp'
    assert.equal(
      defaultDepsDevMcpCacheDir(),
      path.join('/tmp/custom-xdg-mcp', 'vowen', 'deps-dev'),
    )
    delete process.env['XDG_CACHE_HOME']
    assert.equal(
      defaultDepsDevMcpCacheDir(),
      path.join(os.homedir(), '.cache', 'vowen', 'deps-dev'),
    )
  } finally {
    if (prev === undefined) {
      delete process.env['XDG_CACHE_HOME']
    } else {
      process.env['XDG_CACHE_HOME'] = prev
    }
  }
})

test('lookupPackageMetadata returns versions, licenses, publishedAt, deprecation, advisories, dependency graph, and OpenSSF Scorecard with disk caching', async t => {
  const cacheDir = makeTempDir(t, 'vowen-mcp-deps-dev-')
  const seenUrls: string[] = []
  let currentNow = 1_750_000_000_000

  const fetchImpl: DepsDevMcpFetchLike = async input => {
    const url = String(input)
    seenUrls.push(url)
    if (url.endsWith('/v3/systems/npm/packages/lodash')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          versions: [
            {
              versionKey: { version: '4.17.20' },
              publishedAt: '2020-08-13T00:00:00Z',
              isDefault: false,
              isDeprecated: true,
            },
            {
              versionKey: { version: '4.17.21' },
              publishedAt: '2021-02-20T15:42:16Z',
              isDefault: true,
              isDeprecated: false,
            },
            {
              versionKey: { version: '' },
            },
            {
              versionKey: { version: '4.17.19' },
            },
          ],
        }),
      }
    }
    if (url.endsWith('/v3/systems/npm/packages/lodash/versions/4.17.21')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          publishedAt: '2021-02-20T15:42:16Z',
          isDefault: true,
          isDeprecated: true,
          deprecatedReason: 'example deprecation note',
          licenseDetails: [{ spdx: 'MIT' }],
          advisoryKeys: [{ id: 'GHSA-r5fr-rjxr-66jc' }],
          links: [
            { label: 'SOURCE_REPO', url: 'https://github.com/lodash/lodash' },
            { label: 'HOMEPAGE', url: 'https://lodash.com/' },
          ],
          slsaProvenances: [
            { sourceRepository: 'https://github.com/lodash/lodash' },
          ],
          relatedProjects: [
            {
              projectKey: { id: 'github.com/lodash/lodash' },
              relationType: 'SOURCE_REPO',
            },
          ],
        }),
      }
    }
    if (
      url.endsWith(
        '/v3/systems/npm/packages/lodash/versions/4.17.21:dependencies',
      )
    ) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          nodes: [
            {
              versionKey: { system: 'NPM', name: 'lodash', version: '4.17.21' },
              relation: 'SELF',
            },
            {
              versionKey: { system: 'NPM', name: 'beta', version: '2.0.0' },
              relation: 'DIRECT',
              bundled: false,
            },
            {
              versionKey: { system: 'NPM', name: 'alpha', version: '1.0.0' },
              relation: 'DIRECT',
              bundled: true,
            },
            {
              versionKey: { system: 'NPM', name: 'gamma', version: '3.0.0' },
              relation: 'INDIRECT',
              bundled: false,
            },
            {
              versionKey: { system: 'NPM', name: 'invalid' },
              relation: 'INDIRECT',
            },
          ],
          edges: [{ fromNode: 0, toNode: 1 }],
          error: 'partial resolution note',
        }),
      }
    }
    if (url.endsWith('/v3/projects/github.com%2Flodash%2Flodash')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          projectKey: { id: 'github.com/lodash/lodash' },
          starsCount: 59_000,
          forksCount: 7000,
          openIssuesCount: 400,
          license: 'MIT',
          ossFuzz: { lineCount: 100 },
          scorecard: {
            date: '2026-01-01T00:00:00Z',
            overallScore: 6.4,
            repository: {
              name: 'github.com/lodash/lodash',
              commit: 'abcdef1234',
            },
            scorecard: { version: 'v5.0.0' },
            checks: [
              {
                name: 'Vulnerabilities',
                score: 10,
                reason: 'no vulnerabilities found',
                documentation: { url: 'https://scorecard.dev/vuln' },
              },
              {
                name: 'Maintained',
                score: 2,
                reason: 'few recent commits',
              },
              {
                name: 'BadCheck',
                score: 'not-a-number',
              },
            ],
          },
        }),
      }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }

  const first = await lookupPackageMetadata(
    {
      purl: 'pkg:npm/lodash',
      maxVersions: 2,
      maxDependencies: 1,
    },
    {
      cacheDir,
      maxRequestsPerMinute: 0,
      fetchImpl,
      now: () => currentNow,
    },
  )

  assert.equal(first.found, true)
  assert.equal(first.version, '4.17.21')
  assert.equal(first.publishedAt, '2021-02-20T15:42:16Z')
  assert.equal(first.isDefault, true)
  assert.equal(first.isDeprecated, true)
  assert.equal(first.deprecatedReason, 'example deprecation note')
  assert.deepEqual(first.licenses, ['MIT'])
  assert.deepEqual(first.advisories, ['GHSA-r5fr-rjxr-66jc'])
  assert.equal(first.links.sourceRepo, 'https://github.com/lodash/lodash')
  assert.equal(first.links.homepage, 'https://lodash.com/')
  assert.deepEqual(first.slsaProvenances, ['https://github.com/lodash/lodash'])
  assert.equal(first.totalVersions, 3)
  const versions = requireDefined(first.versions, 'versions')
  assert.equal(versions.length, 2)
  assert.equal(requireDefined(versions[0], 'versions[0]').version, '4.17.21')

  const dependencies = requireDefined(first.dependencies, 'dependencies')
  assert.equal(dependencies.directCount, 2)
  assert.equal(dependencies.indirectCount, 1)
  assert.equal(dependencies.totalCount, 3)
  assert.equal(dependencies.edgesCount, 1)
  assert.equal(dependencies.truncated, true)
  assert.equal(
    requireDefined(dependencies.direct[0], 'dependencies.direct[0]').name,
    'alpha',
  )
  assert.equal(dependencies.error, 'partial resolution note')

  const project = requireDefined(first.project, 'project')
  assert.equal(project.starsCount, 59_000)
  assert.equal(project.ossFuzz, true)

  const scorecard = requireDefined(first.scorecard, 'scorecard')
  assert.equal(scorecard.overallScore, 6.4)
  assert.equal(scorecard.checks.length, 2)
  assert.equal(
    requireDefined(scorecard.checks[0], 'scorecard.checks[0]').name,
    'Maintained',
  )
  assert.equal(first.cache.misses, 4)
  assert.equal(first.cache.hits, 0)
  assert.equal(seenUrls.length, 4)

  // Warm disk cache hit in a brand new client: 0 HTTP requests.
  currentNow += 60 * 60 * 1000
  const second = await lookupPackageMetadata(
    { purl: 'pkg:npm/lodash' },
    {
      cacheDir,
      maxRequestsPerMinute: 0,
      fetchImpl,
      now: () => currentNow,
    },
  )
  assert.equal(seenUrls.length, 4)
  assert.equal(second.cache.hits, 4)
  assert.equal(second.cache.misses, 0)

  // Advance past package TTL (24h) but within metadata/graph/scorecard TTL:
  // only the package endpoint refetches.
  currentNow += DEPS_DEV_PACKAGE_TTL_MS
  const third = await lookupPackageMetadata(
    { purl: 'pkg:npm/lodash' },
    {
      cacheDir,
      maxRequestsPerMinute: 0,
      fetchImpl,
      now: () => currentNow,
    },
  )
  assert.equal(seenUrls.length, 5)
  assert.equal(third.cache.misses, 1)
  assert.equal(third.cache.hits, 3)

  // Advance past all TTLs including graph (30d).
  currentNow += Math.max(
    DEPS_DEV_METADATA_TTL_MS,
    DEPS_DEV_SCORECARD_TTL_MS,
    DEPS_DEV_GRAPH_TTL_MS,
  )
  const client = createDepsDevMcpClient({
    cacheDir,
    maxRequestsPerMinute: 0,
    fetchImpl,
    now: () => currentNow,
  })
  const fourth = await client.lookupPackageMetadata({ purl: 'pkg:npm/lodash' })
  assert.equal(fourth.cache.misses, 4)
  client.clearMemoryCache()
})

test('createDepsDevMcpClient enforces rate limit, HTTP 429/503 retries, error paths, and optional flags', async t => {
  const sleepDurations: number[] = []
  let currentNow = 2_000_000
  let attempts = 0

  const fetchImpl: DepsDevMcpFetchLike = async input => {
    const url = String(input)
    attempts += 1
    if (attempts === 1) {
      return {
        ok: false,
        status: 429,
        headers: { get: name => (name === 'retry-after' ? '3' : null) },
        json: async () => ({}),
      }
    }
    if (attempts === 2) {
      const futureDate = new Date(currentNow + 2500).toUTCString()
      return {
        ok: false,
        status: 503,
        headers: { get: name => (name === 'retry-after' ? futureDate : null) },
        json: async () => ({}),
      }
    }
    if (attempts === 3) {
      return {
        ok: false,
        status: 429,
        headers: {
          get: name => (name === 'retry-after' ? 'invalid-date' : null),
        },
        json: async () => ({}),
      }
    }
    if (attempts === 4) {
      return {
        ok: false,
        status: 429,
        headers: { get: () => null },
        json: async () => ({}),
      }
    }
    if (url.endsWith('/v3/systems/npm/packages/demo/versions/1.0.0')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          publishedAt: '2025-01-01T00:00:00Z',
          licenses: ['Apache-2.0'],
          links: [{ label: 'SOURCE_REPO', url: 'https://github.com/org/demo' }],
        }),
      }
    }
    if (url.endsWith('/v3/projects/github.com%2Forg%2Fdemo')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          starsCount: 12,
        }),
      }
    }
    return { ok: false, status: 404, json: async () => ({}) }
  }

  const client = createDepsDevMcpClient({
    cacheDir: false,
    maxRequestsPerMinute: 60,
    maxRetries: 5,
    fetchImpl,
    now: () => currentNow,
    sleep: async ms => {
      sleepDurations.push(ms)
      currentNow += ms
    },
  })

  const res = await client.lookupPackageMetadata({
    system: 'npm',
    name: 'demo',
    version: '1.0.0',
    includeVersions: false,
    includeDependencies: false,
    includeScorecard: true,
  })

  assert.equal(res.found, true)
  assert.deepEqual(res.licenses, ['Apache-2.0'])
  assert.equal(res.project?.id, 'github.com/org/demo')
  assert.equal(res.scorecard, undefined)
  assert.equal(res.versions, undefined)
  assert.equal(res.dependencies, undefined)
  assert.ok(sleepDurations.some(d => d >= 3000))
  assert.ok(sleepDurations.some(d => d >= 1000))

  // Exercise defaultSleep via tiny 1ms interval (maxRequestsPerMinute = 60_000).
  const fastClient = createDepsDevMcpClient({
    cacheDir: false,
    maxRequestsPerMinute: 60_000,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ licenses: ['MIT'] }),
    }),
  })
  await fastClient.lookupPackageMetadata({
    system: 'npm',
    name: 'a',
    version: '1.0.0',
    includeVersions: false,
    includeDependencies: false,
    includeScorecard: false,
  })
  await fastClient.lookupPackageMetadata({
    system: 'npm',
    name: 'b',
    version: '1.0.0',
    includeVersions: false,
    includeDependencies: false,
    includeScorecard: false,
  })

  // Exhausted retries (429), network error, HTTP 500, malformed JSON, unreadable JSON, abort, and 404s.
  const rateLimited = await lookupPackageMetadata(
    { system: 'npm', name: 'x', version: '1.0.0', includeVersions: false },
    {
      cacheDir: false,
      maxRequestsPerMinute: 0,
      maxRetries: 0,
      fetchImpl: async () => ({
        ok: false,
        status: 429,
        json: async () => ({}),
      }),
    },
  )
  assert.equal(rateLimited.found, false)
  assert.ok(rateLimited.warnings[0]?.includes('HTTP 429'))

  const serverError = await lookupPackageMetadata(
    { system: 'npm', name: 'x', version: '1.0.0', includeVersions: false },
    {
      cacheDir: false,
      maxRequestsPerMinute: 0,
      maxRetries: 0,
      fetchImpl: async () => ({
        ok: false,
        status: 500,
        json: async () => ({}),
      }),
    },
  )
  assert.equal(serverError.found, false)
  assert.ok(serverError.warnings[0]?.includes('HTTP 500'))

  const networkError = await lookupPackageMetadata(
    { system: 'npm', name: 'x', version: '1.0.0', includeVersions: false },
    {
      cacheDir: false,
      maxRequestsPerMinute: 0,
      maxRetries: 1,
      sleep: async () => {},
      fetchImpl: async () => {
        throw new Error('ECONNRESET')
      },
    },
  )
  assert.equal(networkError.found, false)
  assert.ok(networkError.warnings[0]?.includes('ECONNRESET'))

  const malformed = await lookupPackageMetadata(
    { system: 'npm', name: 'x', version: '1.0.0', includeVersions: false },
    {
      cacheDir: false,
      maxRequestsPerMinute: 0,
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => [] }),
    },
  )
  assert.ok(malformed.warnings[0]?.includes('malformed JSON'))

  const unreadable = await lookupPackageMetadata(
    { system: 'npm', name: 'x', version: '1.0.0', includeVersions: false },
    {
      cacheDir: false,
      maxRequestsPerMinute: 0,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => {
          throw new SyntaxError('bad json')
        },
      }),
    },
  )
  assert.ok(unreadable.warnings[0]?.includes('unreadable JSON'))

  const controller = new AbortController()
  controller.abort()
  const aborted = await lookupPackageMetadata(
    { system: 'npm', name: 'x', version: '1.0.0', includeVersions: false },
    {
      cacheDir: false,
      maxRequestsPerMinute: 0,
      signal: controller.signal,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({}),
      }),
    },
  )
  assert.ok(aborted.warnings[0]?.includes('aborted'))

  // Package not found when version is omitted, and empty versions list.
  const missingPkg = await lookupPackageMetadata(
    { system: 'npm', name: 'does-not-exist' },
    {
      cacheDir: false,
      maxRequestsPerMinute: 0,
      fetchImpl: async () => ({
        ok: false,
        status: 404,
        json: async () => ({}),
      }),
    },
  )
  assert.equal(missingPkg.found, false)

  const emptyVersions = await lookupPackageMetadata(
    { system: 'npm', name: 'empty-pkg' },
    {
      cacheDir: false,
      maxRequestsPerMinute: 0,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ versions: [] }),
      }),
    },
  )
  assert.equal(emptyVersions.found, false)
  assert.equal(emptyVersions.totalVersions, 0)

  // Package without isDefault picks newest version; version 404 still returns versions list.
  const noDefault = await lookupPackageMetadata(
    { system: 'npm', name: 'no-default' },
    {
      cacheDir: false,
      maxRequestsPerMinute: 0,
      fetchImpl: async input => {
        if (String(input).endsWith('/packages/no-default')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              versions: [
                {
                  versionKey: { version: '1.0.0' },
                  publishedAt: '2024-01-01T00:00:00Z',
                },
                {
                  versionKey: { version: '2.0.0' },
                  publishedAt: '2025-01-01T00:00:00Z',
                },
              ],
            }),
          }
        }
        return { ok: false, status: 404, json: async () => ({}) }
      },
    },
  )
  assert.equal(noDefault.found, false)
  assert.equal(noDefault.version, '2.0.0')
  assert.equal(noDefault.totalVersions, 2)

  // Corrupt cache file and bad cache version are ignored cleanly; cache eviction trims oldest entries.
  const badCacheDir = makeTempDir(t, 'vowen-mcp-bad-cache-')
  writeFileSync(path.join(badCacheDir, 'mcp-cache.json'), '{bad json', 'utf8')
  const afterCorrupt = await lookupPackageMetadata(
    {
      system: 'npm',
      name: 'ok',
      version: '1.0.0',
      includeVersions: false,
      includeDependencies: false,
      includeScorecard: false,
    },
    {
      cacheDir: badCacheDir,
      maxRequestsPerMinute: 0,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ licenses: ['MIT'] }),
      }),
    },
  )
  assert.equal(afterCorrupt.found, true)

  writeFileSync(
    path.join(badCacheDir, 'mcp-cache.json'),
    JSON.stringify({ version: 99, entries: {} }),
    'utf8',
  )
  const afterWrongVersion = await lookupPackageMetadata(
    {
      system: 'npm',
      name: 'ok',
      version: '1.0.0',
      includeVersions: false,
      includeDependencies: false,
      includeScorecard: false,
    },
    {
      cacheDir: badCacheDir,
      maxRequestsPerMinute: 0,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ licenses: ['MIT'] }),
      }),
    },
  )
  assert.equal(afterWrongVersion.cache.misses, 1)

  // Cache eviction when entries exceed DEPS_DEV_CACHE_MAX_ENTRIES.
  const overflowDir = makeTempDir(t, 'vowen-mcp-overflow-')
  const bigEntries: Record<
    string,
    { data: Record<string, unknown>; fetchedAt: number; ttlMs: number }
  > = {}
  for (let i = 0; i <= DEPS_DEV_CACHE_MAX_ENTRIES; i += 1) {
    bigEntries[`k:${i}`] = { data: {}, fetchedAt: i, ttlMs: 1000 }
  }
  writeFileSync(
    path.join(overflowDir, 'mcp-cache.json'),
    JSON.stringify({ version: 1, entries: bigEntries }),
    'utf8',
  )
  const afterEvict = await lookupPackageMetadata(
    {
      system: 'npm',
      name: 'evict',
      version: '1.0.0',
      includeVersions: false,
      includeDependencies: false,
      includeScorecard: false,
    },
    {
      cacheDir: overflowDir,
      maxRequestsPerMinute: 0,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ licenses: ['ISC'] }),
      }),
    },
  )
  assert.equal(afterEvict.found, true)

  // Cache write failure produces warning without failing lookup.
  const unwritableParent = makeTempDir(t, 'vowen-mcp-unwritable-')
  const blockingFile = path.join(unwritableParent, 'not-a-dir')
  writeFileSync(blockingFile, 'x', 'utf8')
  const writeFail = await lookupPackageMetadata(
    {
      system: 'npm',
      name: 'wf',
      version: '1.0.0',
      includeVersions: false,
      includeDependencies: false,
      includeScorecard: false,
    },
    {
      cacheDir: path.join(blockingFile, 'sub'),
      maxRequestsPerMinute: 0,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ licenses: ['MIT'] }),
      }),
    },
  )
  assert.equal(writeFail.found, true)
  assert.ok(writeFail.warnings.some(w => w.includes('cache write failed')))

  // Also test flush on empty versions and on missing version when pkg was fetched and cached.
  const emptyCacheDir = makeTempDir(t, 'vowen-mcp-empty-cache-')
  mkdirSync(emptyCacheDir, { recursive: true })
  await lookupPackageMetadata(
    { system: 'npm', name: 'empty-cached' },
    {
      cacheDir: emptyCacheDir,
      maxRequestsPerMinute: 0,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ versions: [] }),
      }),
    },
  )
  await lookupPackageMetadata(
    { system: 'npm', name: 'ver-missing-cached' },
    {
      cacheDir: emptyCacheDir,
      maxRequestsPerMinute: 0,
      fetchImpl: async input =>
        String(input).endsWith('/packages/ver-missing-cached')
          ? {
              ok: true,
              status: 200,
              json: async () => ({
                versions: [
                  { versionKey: { version: '1.0.0' }, isDefault: true },
                ],
              }),
            }
          : { ok: false, status: 404, json: async () => ({}) },
    },
  )
})

test('lookupPackageMetadata enforces total version ordering, GetPackage deprecation fallback, bounds, Retry-After cap, and cache merge', async t => {
  assert.equal(PACKAGE_METADATA_TOOL.name, 'lookup_package_metadata')
  assert.equal(DEPS_DEV_DEFAULT_TIMEOUT_MS, 15_000)
  assert.equal(DEPS_DEV_MAX_RETRY_AFTER_MS, 60_000)

  // Invalid maxVersions / maxDependencies rejected even outside MCP validator.
  await assert.rejects(
    () =>
      lookupPackageMetadata(
        { system: 'npm', name: 'lodash', version: '4.17.21', maxVersions: -1 },
        { cacheDir: false, maxRequestsPerMinute: 0 },
      ),
    /Invalid maxVersions/,
  )
  await assert.rejects(
    () =>
      lookupPackageMetadata(
        {
          system: 'npm',
          name: 'lodash',
          version: '4.17.21',
          maxDependencies: 0,
        },
        { cacheDir: false, maxRequestsPerMinute: 0 },
      ),
    /Invalid maxDependencies/,
  )

  // Mixed dated + undated versions sort with dated newest-first ahead of undated,
  // and GetPackage deprecation metadata is preserved when GetVersion omits it.
  const ordered = await lookupPackageMetadata(
    {
      system: 'npm',
      name: 'mixed-versions',
      includeDependencies: false,
      includeScorecard: false,
    },
    {
      cacheDir: false,
      maxRequestsPerMinute: 0,
      timeoutMs: 0,
      fetchImpl: async input => {
        if (String(input).endsWith('/packages/mixed-versions')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              versions: [
                {
                  versionKey: { version: '3.0.0' },
                  publishedAt: '2020-01-01T00:00:00Z',
                },
                {
                  versionKey: { version: '2.0.0' },
                },
                {
                  versionKey: { version: '1.0.0' },
                  publishedAt: '2026-01-01T00:00:00Z',
                  isDeprecated: true,
                  deprecatedReason: 'deprecated on package listing',
                },
              ],
            }),
          }
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            licenses: ['MIT'],
          }),
        }
      },
    },
  )
  assert.equal(ordered.found, true)
  assert.equal(ordered.version, '1.0.0')
  assert.deepEqual(
    ordered.versions?.map(v => v.version),
    ['1.0.0', '3.0.0', '2.0.0'],
  )
  assert.equal(ordered.isDeprecated, true)
  assert.equal(ordered.deprecatedReason, 'deprecated on package listing')
  assert.equal(ordered.publishedAt, '2026-01-01T00:00:00Z')

  // Huge Retry-After fails fast with warning instead of sleeping hours.
  let slept = false
  const hugeRetry = await lookupPackageMetadata(
    {
      system: 'npm',
      name: 'throttled',
      version: '1.0.0',
      includeVersions: false,
      includeDependencies: false,
      includeScorecard: false,
    },
    {
      cacheDir: false,
      maxRequestsPerMinute: 0,
      sleep: async () => {
        slept = true
      },
      fetchImpl: async () => ({
        ok: false,
        status: 429,
        headers: { get: name => (name === 'retry-after' ? '86400' : null) },
        json: async () => ({}),
      }),
    },
  )
  assert.equal(hugeRetry.found, false)
  assert.equal(slept, false)
  assert.ok(hugeRetry.warnings[0]?.includes('exceeds 60s cap'))

  // Abort mid-fetch stops immediately without retrying.
  const midAbort = new AbortController()
  let abortAttempts = 0
  const midAbortRes = await lookupPackageMetadata(
    {
      system: 'npm',
      name: 'mid-abort',
      version: '1.0.0',
      includeVersions: false,
      includeDependencies: false,
      includeScorecard: false,
    },
    {
      cacheDir: false,
      maxRequestsPerMinute: 60,
      maxRetries: 3,
      signal: midAbort.signal,
      sleep: async () => {},
      fetchImpl: async () => {
        abortAttempts += 1
        midAbort.abort()
        throw new Error('aborted')
      },
    },
  )
  assert.equal(abortAttempts, 1)
  assert.ok(midAbortRes.warnings[0]?.includes('aborted'))

  // Network error retry advances rateState.nextSlotAt when rate limit is enabled.
  let retryCalls = 0
  const retrySlotRes = await lookupPackageMetadata(
    {
      system: 'npm',
      name: 'retry-slot',
      version: '1.0.0',
      includeVersions: false,
      includeDependencies: false,
      includeScorecard: false,
    },
    {
      cacheDir: false,
      maxRequestsPerMinute: 60,
      maxRetries: 1,
      sleep: async () => {},
      fetchImpl: async () => {
        retryCalls += 1
        if (retryCalls === 1) {
          throw new Error('transient')
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ licenses: ['MIT'] }),
        }
      },
    },
  )
  assert.equal(retrySlotRes.found, true)

  // Two separate clients writing to the same cacheDir merge entries instead of clobbering.
  const sharedDir = makeTempDir(t, 'vowen-mcp-merge-')
  const handlerA = createPackageMetadataToolHandler({
    cacheDir: sharedDir,
    maxRequestsPerMinute: 0,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ licenses: ['MIT'] }),
    }),
  })
  const handlerB = createPackageMetadataToolHandler({
    cacheDir: sharedDir,
    maxRequestsPerMinute: 0,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ licenses: ['ISC'] }),
    }),
  })
  await handlerA({
    system: 'npm',
    name: 'pkg-a',
    version: '1.0.0',
    includeVersions: false,
    includeDependencies: false,
    includeScorecard: false,
  })
  await handlerB({
    system: 'npm',
    name: 'pkg-b',
    version: '1.0.0',
    includeVersions: false,
    includeDependencies: false,
    includeScorecard: false,
  })
  let readerCalls = 0
  const reader = createDepsDevMcpClient({
    cacheDir: sharedDir,
    maxRequestsPerMinute: 0,
    fetchImpl: async () => {
      readerCalls += 1
      return { ok: false, status: 404, json: async () => ({}) }
    },
  })
  const fromA = await reader.lookupPackageMetadata({
    system: 'npm',
    name: 'pkg-a',
    version: '1.0.0',
    includeVersions: false,
    includeDependencies: false,
    includeScorecard: false,
  })
  const fromB = await reader.lookupPackageMetadata({
    system: 'npm',
    name: 'pkg-b',
    version: '1.0.0',
    includeVersions: false,
    includeDependencies: false,
    includeScorecard: false,
  })
  assert.equal(readerCalls, 0)
  assert.deepEqual(fromA.licenses, ['MIT'])
  assert.deepEqual(fromB.licenses, ['ISC'])
})

test('lookupPackageMetadata rejects array/corrupt cache entries, cleans up temp files on rename error, and tie-breaks equal version timestamps', async t => {
  assert.throws(
    () => requireDefined(undefined, 'sample'),
    err =>
      err instanceof assert.AssertionError &&
      err.message === 'Expected sample to be defined',
  )

  // Array `entries` and malformed entry objects in cache file are ignored cleanly.
  const arrayCacheDir = makeTempDir(t, 'vowen-mcp-array-cache-')
  writeFileSync(
    path.join(arrayCacheDir, 'mcp-cache.json'),
    JSON.stringify({ version: 1, entries: ['corrupt'] }),
    'utf8',
  )
  const afterArrayCache = await lookupPackageMetadata(
    {
      system: 'npm',
      name: 'arr-ok',
      version: '1.0.0',
      includeVersions: false,
      includeDependencies: false,
      includeScorecard: false,
    },
    {
      cacheDir: arrayCacheDir,
      maxRequestsPerMinute: 0,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ licenses: ['MIT'] }),
      }),
    },
  )
  assert.equal(afterArrayCache.found, true)
  assert.equal(afterArrayCache.cache.misses, 1)

  // Directory at cache file path triggers rename failure and cleans up the temp file.
  const renameFailDir = makeTempDir(t, 'vowen-mcp-rename-fail-')
  mkdirSync(path.join(renameFailDir, 'mcp-cache.json'))
  const renameFailRes = await lookupPackageMetadata(
    {
      system: 'npm',
      name: 'rename-fail',
      version: '1.0.0',
      includeVersions: false,
      includeDependencies: false,
      includeScorecard: false,
    },
    {
      cacheDir: renameFailDir,
      maxRequestsPerMinute: 0,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({ licenses: ['MIT'] }),
      }),
    },
  )
  assert.equal(renameFailRes.found, true)
  assert.ok(renameFailRes.warnings.some(w => w.includes('cache write failed')))
  assert.deepEqual(readdirSync(renameFailDir), ['mcp-cache.json'])

  // Equal publishedAt timestamps and multiple undated versions tie-break deterministically by version name.
  const tied = await lookupPackageMetadata(
    {
      system: 'npm',
      name: 'tied-pkg',
      includeDependencies: false,
      includeScorecard: false,
    },
    {
      cacheDir: false,
      maxRequestsPerMinute: 0,
      fetchImpl: async input => {
        if (String(input).endsWith('/packages/tied-pkg')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              versions: [
                {
                  versionKey: { version: '1.0.0' },
                  publishedAt: '2025-01-01T00:00:00Z',
                },
                {
                  versionKey: { version: '1.1.0' },
                  publishedAt: '2025-01-01T00:00:00Z',
                },
                { versionKey: { version: '0.1.0' } },
                { versionKey: { version: '0.2.0' } },
              ],
            }),
          }
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ licenses: ['MIT'] }),
        }
      },
    },
  )
  const tiedVersions = requireDefined(tied.versions, 'tied.versions')
  assert.deepEqual(
    tiedVersions.map(v => v.version),
    ['1.1.0', '1.0.0', '0.2.0', '0.1.0'],
  )
})
