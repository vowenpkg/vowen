import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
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
  checkDepsDevPackages,
  collectCargoLockPurls,
  collectGoModPurls,
  collectPackageJsonPurls,
  collectPnpmLockPurls,
  collectRepoUpdatePurls,
  collectRequirementsPurls,
  collectUvLockPurls,
  defaultDepsDevUpdateCacheDir,
  DEPS_DEV_CACHE_MAX_ENTRIES,
  DEPS_DEV_MAX_RETRY_AFTER_MS,
  DEPS_DEV_PUBLISH_DATE_TTL_MS,
  DEPS_DEV_SOAK_STATUS,
  evaluateDepsDevPackage,
  fetchDepsDevPublishDate,
  fetchDepsDevVersionMetadata,
  hasPurlVersion,
  main,
} from '../../../../.vowen/scripts/update/deps-dev.mts'
import type { DepsDevHttpRequestLike } from '../../../../.vowen/scripts/update/deps-dev.mts'

function makeTempDir(t: test.TestContext, prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('buildDepsDevPurl normalizes ecosystems and rejects invalid inputs', () => {
  assert.equal(
    buildDepsDevPurl('npm', '@types/node', '22.0.0'),
    'pkg:npm/%40types/node@22.0.0',
  )
  assert.equal(
    buildDepsDevPurl('rust', 'serde', '1.0.210'),
    'pkg:cargo/serde@1.0.210',
  )
  assert.equal(
    buildDepsDevPurl('go', 'golang.org/x/sync', 'v0.8.0'),
    'pkg:golang/golang.org/x/sync@v0.8.0',
  )
  assert.equal(
    buildDepsDevPurl('python', 'requests', '2.32.3'),
    'pkg:pypi/requests@2.32.3',
  )
  assert.equal(
    buildDepsDevPurl('maven', 'org.apache.commons:commons-lang3', '3.14.0'),
    'pkg:maven/org.apache.commons/commons-lang3@3.14.0',
  )
  assert.equal(
    buildDepsDevPurl('rubygems', 'rails', '7.1.3'),
    'pkg:gem/rails@7.1.3',
  )
  assert.throws(() => buildDepsDevPurl('unknown', 'a', '1.0.0'))
  assert.throws(() => buildDepsDevPurl('npm', '', '1.0.0'))
  assert.throws(() => buildDepsDevPurl('npm', 'lodash', ' '))
})

test('multi-ecosystem collectors extract exact pinned PURLs and skip ranges/vendored dirs', t => {
  assert.deepEqual(
    collectPackageJsonPurls(
      JSON.stringify({
        dependencies: {
          lodash: '4.17.21',
          '@types/node': '22.0.0',
          caret: '^1.2.3',
          local: 'workspace:*',
          cat: 'catalog:',
        },
        devDependencies: {
          vitest: '5.1.2',
        },
      }),
    ),
    [
      'pkg:npm/%40types/node@22.0.0',
      'pkg:npm/lodash@4.17.21',
      'pkg:npm/vitest@5.1.2',
    ],
  )
  assert.deepEqual(collectPackageJsonPurls('{invalid'), [])

  assert.deepEqual(
    collectCargoLockPurls(`
[[package]]
name = "local-crate"
version = "0.1.0"

[[package]]
name = "serde"
version = "1.0.210"
source = "registry+https://github.com/rust-lang/crates.io-index"
`),
    ['pkg:cargo/serde@1.0.210'],
  )

  assert.deepEqual(
    collectGoModPurls(`
module example.com/app
go 1.24
require (
  golang.org/x/sync v0.8.0
)
`),
    ['pkg:golang/golang.org/x/sync@v0.8.0'],
  )

  assert.deepEqual(
    collectRequirementsPurls(`
# comment
-r other.txt
requests[security]==2.32.3 ; python_version >= "3.8"
urllib3==2.2.2 # inline comment
loose>=1.0
`),
    ['pkg:pypi/requests@2.32.3', 'pkg:pypi/urllib3@2.2.2'],
  )

  assert.deepEqual(
    collectUvLockPurls(`
[[package]]
name = "local-pkg"
version = "0.1.0"
source = { editable = "." }

[[package]]
name = "ruff"
version = "0.8.0"
source = { registry = "https://pypi.org/simple" }
`),
    ['pkg:pypi/ruff@0.8.0'],
  )

  assert.deepEqual(
    collectPnpmLockPurls(`---
lockfileVersion: '9.0'
packages:
  pnpm@12.25.1:
    resolution: {integrity: sha512-abc}
snapshots:
  pnpm@12.25.1: {}
---
lockfileVersion: '9.0'
packages:
  '@types/node@22.0.0':
    resolution: {integrity: sha512-def}
  '/lodash@4.17.21(peer@1.0.0)':
    resolution: {integrity: sha512-ghi}
  'local-pkg@file:../local':
    resolution: {directory: ../local}
snapshots:
  '@types/node@22.0.0': {}
`),
    [
      'pkg:npm/%40types/node@22.0.0',
      'pkg:npm/lodash@4.17.21',
      'pkg:npm/pnpm@12.25.1',
    ],
  )

  const repo = makeTempDir(t, 'vowen-update-deps-dev-repo-')
  writeFileSync(
    path.join(repo, 'package.json'),
    JSON.stringify({ dependencies: { lodash: '4.17.21' } }),
  )
  writeFileSync(
    path.join(repo, 'pnpm-lock.yaml'),
    "lockfileVersion: '9.0'\npackages:\n  '@types/node@22.0.0':\n    resolution: {}\n",
  )
  writeFileSync(
    path.join(repo, 'Cargo.lock'),
    '[[package]]\nname = "serde"\nversion = "1.0.210"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n',
  )
  writeFileSync(
    path.join(repo, 'go.mod'),
    'module example.com/x\nrequire golang.org/x/sync v0.8.0\n',
  )
  writeFileSync(path.join(repo, 'requirements.txt'), 'requests==2.32.3\n')
  writeFileSync(
    path.join(repo, 'uv.lock'),
    '[[package]]\nname = "ruff"\nversion = "0.8.0"\nsource = { registry = "https://pypi.org/simple" }\n',
  )
  mkdirSync(path.join(repo, 'node_modules', 'ignored'), { recursive: true })
  writeFileSync(
    path.join(repo, 'node_modules', 'ignored', 'package.json'),
    JSON.stringify({ dependencies: { hidden: '9.9.9' } }),
  )

  assert.deepEqual(collectRepoUpdatePurls(repo), [
    'pkg:cargo/serde@1.0.210',
    'pkg:golang/golang.org/x/sync@v0.8.0',
    'pkg:npm/%40types/node@22.0.0',
    'pkg:npm/lodash@4.17.21',
    'pkg:pypi/requests@2.32.3',
    'pkg:pypi/ruff@0.8.0',
  ])
})

test('fetchDepsDevVersionMetadata batches, paginates, caches for 30 days, and honors rate limit + 429/503 retries', async t => {
  const cacheDir = makeTempDir(t, 'vowen-update-deps-dev-cache-')
  let currentNow = Date.parse('2026-04-20T00:00:00Z')
  let calls = 0
  const sleepDurations: number[] = []

  const request: DepsDevHttpRequestLike = async (_url, opts) => {
    calls += 1
    const body = JSON.parse(String(opts?.body ?? '{}')) as {
      pageToken?: string
    }
    if (calls === 1) {
      return {
        ok: false,
        status: 429,
        headers: { 'retry-after': '2' },
        json: () => ({}),
      }
    }
    if (!body.pageToken) {
      return {
        ok: true,
        status: 200,
        headers: {},
        json: () => ({
          nextPageToken: 'page-2',
          responses: [
            {
              request: { purl: 'pkg:npm/lodash@4.17.21' },
              result: {
                version: {
                  publishedAt: '2026-04-01T00:00:00Z',
                  isDeprecated: false,
                  licenseDetails: [{ spdx: 'MIT' }],
                  advisoryKeys: [{ id: 'GHSA-1' }],
                },
              },
            },
          ],
        }),
      }
    }
    return {
      ok: true,
      status: 200,
      headers: {},
      json: () => ({
        responses: [
          {
            request: { purl: 'pkg:pypi/requests@2.32.3' },
            result: {
              version: {
                publishedAt: '2026-04-18T00:00:00Z',
                isDeprecated: true,
                deprecatedReason: 'superseded by 2.33.0',
                licenses: ['Apache-2.0'],
                advisoryKeys: [],
              },
            },
          },
        ],
      }),
    }
  }

  const purls = ['pkg:npm/lodash@4.17.21', 'pkg:pypi/requests@2.32.3']
  const first = await fetchDepsDevVersionMetadata(purls, {
    cacheDir,
    maxRequestsPerMinute: 60,
    request,
    now: () => currentNow,
    sleep: async ms => {
      sleepDurations.push(ms)
      currentNow += ms
    },
  })
  assert.equal(calls, 3)
  assert.equal(first.fetched, 2)
  assert.equal(first.cacheHits, 0)
  assert.ok(sleepDurations.some(d => d >= 2000))
  assert.equal(
    first.results.get('pkg:npm/lodash@4.17.21')?.publishedDate,
    '2026-04-01',
  )
  assert.equal(
    first.results.get('pkg:pypi/requests@2.32.3')?.isDeprecated,
    true,
  )

  // 29 days later: still hits the 30-day cache with 0 network calls.
  currentNow += 29 * 86_400_000
  const second = await fetchDepsDevVersionMetadata(purls, {
    cacheDir,
    maxRequestsPerMinute: 0,
    request,
    now: () => currentNow,
  })
  assert.equal(calls, 3)
  assert.equal(second.cacheHits, 2)
  assert.equal(second.fetched, 0)

  // Past 30-day TTL: refetches.
  currentNow += DEPS_DEV_PUBLISH_DATE_TTL_MS
  const third = await fetchDepsDevVersionMetadata(purls, {
    cacheDir,
    maxRequestsPerMinute: 0,
    request,
    now: () => currentNow,
  })
  assert.equal(third.fetched, 2)
})

test('fetchDepsDevPublishDate and error paths fail open without caching errors', async t => {
  const one = await fetchDepsDevPublishDate('cargo', 'serde', '1.0.210', {
    cacheDir: false,
    maxRequestsPerMinute: 0,
    request: async () => ({
      ok: true,
      status: 200,
      headers: {},
      json: () => ({
        responses: [
          {
            request: { purl: 'pkg:cargo/serde@1.0.210' },
            result: {
              version: {
                publishedAt: '2026-01-10T12:00:00Z',
                isDeprecated: false,
              },
            },
          },
        ],
      }),
    }),
  })
  assert.equal(one?.publishedDate, '2026-01-10')
  assert.equal(one?.isDeprecated, false)

  const missing = await fetchDepsDevPublishDate('cargo', 'missing', '0.0.1', {
    cacheDir: false,
    maxRequestsPerMinute: 0,
    maxRetries: 0,
    request: async () => ({
      ok: false,
      status: 503,
      headers: {},
      json: () => ({}),
    }),
  })
  assert.equal(missing, undefined)

  const errRes = await fetchDepsDevVersionMetadata(['pkg:npm/a@1.0.0'], {
    cacheDir: false,
    maxRequestsPerMinute: 0,
    maxRetries: 1,
    sleep: async () => {},
    request: async () => {
      throw new Error('offline')
    },
  })
  assert.equal(errRes.results.size, 0)
  assert.ok(errRes.warnings[0]?.includes('offline'))

  const badJson = await fetchDepsDevVersionMetadata(['pkg:npm/a@1.0.0'], {
    cacheDir: false,
    maxRequestsPerMinute: 0,
    request: async () => ({
      ok: true,
      status: 200,
      headers: {},
      json: () => {
        throw new SyntaxError('invalid')
      },
    }),
  })
  assert.ok(badJson.warnings[0]?.includes('unreadable JSON'))

  const controller = new AbortController()
  controller.abort()
  const aborted = await fetchDepsDevVersionMetadata(['pkg:npm/a@1.0.0'], {
    cacheDir: false,
    maxRequestsPerMinute: 0,
    signal: controller.signal,
    request: async () => ({
      ok: true,
      status: 200,
      headers: {},
      json: () => ({}),
    }),
  })
  assert.ok(aborted.warnings[0]?.includes('aborted'))

  // XDG_CACHE_HOME resolution + cache eviction.
  const prevXdg = process.env['XDG_CACHE_HOME']
  try {
    process.env['XDG_CACHE_HOME'] = '/tmp/vowen-xdg-update'
    assert.equal(
      defaultDepsDevUpdateCacheDir(),
      path.join('/tmp/vowen-xdg-update', 'vowen', 'deps-dev'),
    )
    delete process.env['XDG_CACHE_HOME']
    assert.equal(
      defaultDepsDevUpdateCacheDir(),
      path.join(os.homedir(), '.cache', 'vowen', 'deps-dev'),
    )
  } finally {
    if (prevXdg === undefined) {
      delete process.env['XDG_CACHE_HOME']
    } else {
      process.env['XDG_CACHE_HOME'] = prevXdg
    }
  }

  const cacheDir = makeTempDir(t, 'vowen-update-evict-')
  const entries: Record<
    string,
    {
      purl: string
      isDeprecated: boolean
      licenses: string[]
      advisories: string[]
      fetchedAt: number
    }
  > = {}
  for (let i = 0; i <= DEPS_DEV_CACHE_MAX_ENTRIES; i += 1) {
    entries[`pkg:npm/p${i}@1.0.0`] = {
      purl: `pkg:npm/p${i}@1.0.0`,
      isDeprecated: false,
      licenses: [],
      advisories: [],
      fetchedAt: i,
    }
  }
  writeFileSync(
    path.join(cacheDir, 'update-soak-cache.json'),
    JSON.stringify({ version: 1, entries }),
  )
  const evictRes = await fetchDepsDevVersionMetadata(['pkg:npm/fresh@1.0.0'], {
    cacheDir,
    maxRequestsPerMinute: 0,
    request: async () => ({
      ok: true,
      status: 200,
      headers: {},
      json: () => ({
        responses: [
          {
            request: { purl: 'pkg:npm/fresh@1.0.0' },
            result: {
              version: {
                publishedAt: '2026-01-01T00:00:00Z',
                isDeprecated: false,
              },
            },
          },
        ],
      }),
    }),
  })
  assert.equal(evictRes.fetched, 1)

  // Versionless scoped npm PURLs are excluded from purlbatch requests.
  assert.equal(hasPurlVersion('pkg:npm/@types/node'), false)
  assert.equal(hasPurlVersion('pkg:npm/@types/node@22.0.0'), true)
  assert.equal(hasPurlVersion('pkg:npm/%40types/node@22.0.0'), true)
  assert.equal(hasPurlVersion('pkg:npm/lodash'), false)
  assert.equal(hasPurlVersion('not-a-purl'), false)

  const sentPurls: string[] = []
  await fetchDepsDevVersionMetadata(
    ['pkg:npm/@types/node', 'pkg:npm/lodash@4.17.21'],
    {
      cacheDir: false,
      maxRequestsPerMinute: 0,
      request: async (_url, opts) => {
        const parsed = JSON.parse(String(opts?.body ?? '{}')) as {
          requests: Array<{ purl: string }>
        }
        sentPurls.push(...parsed.requests.map(r => r.purl))
        return {
          ok: true,
          status: 200,
          headers: {},
          json: () => ({ responses: [] }),
        }
      },
    },
  )
  assert.deepEqual(sentPurls, ['pkg:npm/lodash@4.17.21'])

  // Mixed-case Retry-After cap fails open immediately without sleeping hours.
  assert.equal(DEPS_DEV_MAX_RETRY_AFTER_MS, 60_000)
  let slept = false
  const capped = await fetchDepsDevVersionMetadata(['pkg:npm/a@1.0.0'], {
    cacheDir: false,
    maxRequestsPerMinute: 0,
    sleep: async () => {
      slept = true
    },
    request: async () => ({
      ok: false,
      status: 429,
      headers: { 'Retry-After': '86400' },
      json: () => ({}),
    }),
  })
  assert.equal(slept, false)
  assert.ok(capped.warnings[0]?.includes('exceeds 60s cap'))

  // Cache merge preserves entries written concurrently on disk.
  const mergeDir = makeTempDir(t, 'vowen-update-merge-')
  const makeResp = (purl: string) => ({
    ok: true,
    status: 200,
    headers: {},
    json: () => ({
      responses: [
        {
          request: { purl },
          result: {
            version: {
              publishedAt: '2026-01-01T00:00:00Z',
              isDeprecated: false,
            },
          },
        },
      ],
    }),
  })
  await fetchDepsDevVersionMetadata(['pkg:npm/first@1.0.0'], {
    cacheDir: mergeDir,
    maxRequestsPerMinute: 0,
    request: async () => makeResp('pkg:npm/first@1.0.0'),
  })
  await fetchDepsDevVersionMetadata(['pkg:npm/second@1.0.0'], {
    cacheDir: mergeDir,
    maxRequestsPerMinute: 0,
    request: async () => makeResp('pkg:npm/second@1.0.0'),
  })
  const bothCached = await fetchDepsDevVersionMetadata(
    ['pkg:npm/first@1.0.0', 'pkg:npm/second@1.0.0'],
    {
      cacheDir: mergeDir,
      maxRequestsPerMinute: 0,
      request: async () => {
        throw new Error('should not hit network')
      },
    },
  )
  assert.equal(bothCached.cacheHits, 2)
  assert.equal(bothCached.fetched, 0)
})

test('evaluateDepsDevPackage covers all 5 status states and exact soak boundary', () => {
  const nowMs = Date.parse('2026-04-20T00:00:00Z')
  const exactCutoff = new Date(nowMs - 7 * 86_400_000).toISOString()
  const justUnder = new Date(nowMs - 7 * 86_400_000 + 1).toISOString()

  assert.equal(
    evaluateDepsDevPackage(
      'pkg:npm/cleared@1.0.0',
      {
        purl: 'pkg:npm/cleared@1.0.0',
        publishedAt: exactCutoff,
        publishedDate: exactCutoff.slice(0, 10),
        isDeprecated: false,
        licenses: [],
        advisories: [],
        fetchedAt: nowMs,
      },
      { soakDays: 7, nowMs },
    ).status,
    DEPS_DEV_SOAK_STATUS.CLEARED,
  )
  assert.equal(
    evaluateDepsDevPackage(
      'pkg:npm/recent@1.0.0',
      {
        purl: 'pkg:npm/recent@1.0.0',
        publishedAt: justUnder,
        publishedDate: justUnder.slice(0, 10),
        isDeprecated: false,
        licenses: [],
        advisories: [],
        fetchedAt: nowMs,
      },
      { soakDays: 7, nowMs },
    ).status,
    DEPS_DEV_SOAK_STATUS.UNDER_SOAK,
  )
  assert.equal(
    evaluateDepsDevPackage(
      'pkg:npm/old-dep@1.0.0',
      {
        purl: 'pkg:npm/old-dep@1.0.0',
        publishedAt: exactCutoff,
        publishedDate: exactCutoff.slice(0, 10),
        isDeprecated: true,
        deprecatedReason: 'use v2',
        licenses: [],
        advisories: [],
        fetchedAt: nowMs,
      },
      { soakDays: 7, nowMs },
    ).status,
    DEPS_DEV_SOAK_STATUS.DEPRECATED,
  )
  assert.equal(
    evaluateDepsDevPackage(
      'pkg:npm/both@1.0.0',
      {
        purl: 'pkg:npm/both@1.0.0',
        publishedAt: justUnder,
        publishedDate: justUnder.slice(0, 10),
        isDeprecated: true,
        licenses: [],
        advisories: [],
        fetchedAt: nowMs,
      },
      { soakDays: 7, nowMs },
    ).status,
    DEPS_DEV_SOAK_STATUS.UNDER_SOAK_AND_DEPRECATED,
  )
  assert.equal(
    evaluateDepsDevPackage('pkg:npm/unknown@1.0.0', undefined, {
      soakDays: 7,
      nowMs,
    }).status,
    DEPS_DEV_SOAK_STATUS.UNVERIFIED,
  )
  assert.throws(() =>
    evaluateDepsDevPackage('pkg:npm/a@1.0.0', undefined, { soakDays: 0 }),
  )
})

test('checkDepsDevPackages and main enforce soak gate and optional --check-deprecated gate', async () => {
  const nowMs = Date.parse('2026-04-20T00:00:00Z')
  const request: DepsDevHttpRequestLike = async () => ({
    ok: true,
    status: 200,
    headers: {},
    json: () => ({
      responses: [
        {
          request: { purl: 'pkg:npm/cleared@1.0.0' },
          result: {
            version: {
              publishedAt: '2026-04-01T00:00:00Z',
              isDeprecated: false,
            },
          },
        },
        {
          request: { purl: 'pkg:pypi/deprecated-pkg@2.0.0' },
          result: {
            version: {
              publishedAt: '2026-04-01T00:00:00Z',
              isDeprecated: true,
              deprecatedReason: 'migrated to v3',
            },
          },
        },
        {
          request: { purl: 'pkg:cargo/brand-new@0.1.0' },
          result: {
            version: {
              publishedAt: '2026-04-19T00:00:00Z',
              isDeprecated: false,
            },
          },
        },
      ],
    }),
  })

  const report = await checkDepsDevPackages(
    [
      'pkg:npm/cleared@1.0.0',
      'pkg:pypi/deprecated-pkg@2.0.0',
      'pkg:cargo/brand-new@0.1.0',
      'pkg:golang/unindexed.example/mod@v1.0.0',
    ],
    {
      soakDays: 7,
      cacheDir: false,
      maxRequestsPerMinute: 0,
      now: () => nowMs,
      request,
    },
  )
  assert.equal(report.underSoak.length, 1)
  assert.equal(report.deprecated.length, 1)
  assert.equal(report.unverified.length, 1)

  // Cleared + deprecated without --check-deprecated -> exit 0.
  const warnOnly = await main(
    [
      '--soak-days',
      '7',
      '--no-cache',
      '--purl',
      'pkg:npm/cleared@1.0.0',
      '--purl=pkg:pypi/deprecated-pkg@2.0.0',
    ],
    { maxRequestsPerMinute: 0, now: () => nowMs, request },
  )
  assert.equal(warnOnly.exitCode, 0)
  assert.equal(warnOnly.data.deprecated.length, 1)

  // With --check-deprecated -> exit 1.
  const strictDeprecated = await main(
    [
      '--soak-days',
      '7',
      '--no-cache',
      '--check-deprecated',
      '--purl',
      'pkg:pypi/deprecated-pkg@2.0.0',
    ],
    { maxRequestsPerMinute: 0, now: () => nowMs, request },
  )
  assert.equal(strictDeprecated.exitCode, 1)

  // Under soak -> exit 1 even without --check-deprecated.
  const underSoak = await main(
    ['--soak-days', '7', '--no-cache', '--purl', 'pkg:cargo/brand-new@0.1.0'],
    { maxRequestsPerMinute: 0, now: () => nowMs, request },
  )
  assert.equal(underSoak.exitCode, 1)

  // Unrecognized flag throws.
  await assert.rejects(() => main(['--soak-days', '7', '--bogus']))
})

test('CLI entrypoint responds to --describe --json and --help in isolated subprocess', () => {
  const scriptPath = path.resolve('.vowen/scripts/update/deps-dev.mts')
  const desc = spawnSync(
    process.execPath,
    [scriptPath, '--describe', '--json'],
    { encoding: 'utf8', timeout: 10_000 },
  )
  assert.equal(desc.status, 0, desc.stderr)
  const parsed = JSON.parse(desc.stdout) as {
    description?: string
    name?: string
  }
  assert.equal(parsed.name, 'deps-dev.mts')
  assert.ok(parsed.description?.includes('api.deps.dev'))

  const help = spawnSync(process.execPath, [scriptPath, '--help'], {
    encoding: 'utf8',
    timeout: 10_000,
  })
  assert.equal(help.status, 0, help.stderr)
  assert.ok(help.stdout.includes('--soak-days'))
  assert.ok(help.stdout.includes('--check-deprecated'))
})

test('deps-dev update handles mid-flight abort, corrupt/array caches, rename cleanup, retries, and edge cases', async t => {
  // Mid-flight abort stops immediately without sleeping or retrying.
  const midAbort = new AbortController()
  let abortAttempts = 0
  let abortSlept = false
  const midAbortRes = await fetchDepsDevVersionMetadata(['pkg:npm/a@1.0.0'], {
    cacheDir: false,
    maxRequestsPerMinute: 60,
    maxRetries: 3,
    signal: midAbort.signal,
    sleep: async () => {
      abortSlept = true
    },
    request: async () => {
      abortAttempts += 1
      midAbort.abort()
      throw new Error('aborted mid-flight')
    },
  })
  assert.equal(abortAttempts, 1)
  assert.equal(abortSlept, false)
  assert.ok(midAbortRes.warnings[0]?.includes('aborted'))

  // Network error retry advances rate limiter and succeeds on retry.
  let retryAttempt = 0
  const retried = await fetchDepsDevVersionMetadata(['pkg:npm/retry@1.0.0'], {
    cacheDir: false,
    maxRequestsPerMinute: 60,
    maxRetries: 1,
    sleep: async () => {},
    request: async () => {
      retryAttempt += 1
      if (retryAttempt === 1) {
        throw new Error('transient')
      }
      return {
        ok: true,
        status: 200,
        headers: {},
        json: () => ({
          responses: [
            {
              request: { purl: 'pkg:npm/retry@1.0.0' },
              result: {
                version: {
                  publishedAt: '2026-01-01T00:00:00Z',
                  isDeprecated: false,
                },
              },
            },
          ],
        }),
      }
    },
  })
  assert.equal(retried.fetched, 1)

  // Exercise defaultSleep via tiny 1ms interval (maxRequestsPerMinute = 60_000) across two pages.
  let fastCalls = 0
  await fetchDepsDevVersionMetadata(['pkg:npm/fast@1.0.0'], {
    cacheDir: false,
    maxRequestsPerMinute: 60_000,
    request: async () => {
      fastCalls += 1
      return {
        ok: true,
        status: 200,
        headers: {},
        json: () => ({
          ...(fastCalls === 1 ? { nextPageToken: 'p2' } : {}),
          responses: [],
        }),
      }
    },
  })
  assert.equal(fastCalls, 2)

  // HTTP-date Retry-After, HTTP 500, and malformed JSON body.
  let nowMs = Date.parse('2026-04-20T00:00:00Z')
  let dateRetryCalls = 0
  const dateRetryRes = await fetchDepsDevVersionMetadata(
    ['pkg:npm/date-retry@1.0.0'],
    {
      cacheDir: false,
      maxRequestsPerMinute: 0,
      maxRetries: 2,
      now: () => nowMs,
      sleep: async ms => {
        nowMs += ms
      },
      request: async () => {
        dateRetryCalls += 1
        if (dateRetryCalls === 1) {
          return {
            ok: false,
            status: 503,
            headers: {
              'Retry-After': [new Date(nowMs + 1500).toUTCString()],
            },
            json: () => ({}),
          }
        }
        if (dateRetryCalls === 2) {
          return {
            ok: false,
            status: 429,
            headers: { 'Retry-After': 'not-a-date' },
            json: () => ({}),
          }
        }
        return {
          ok: true,
          status: 200,
          headers: {},
          json: () => [],
        }
      },
    },
  )
  assert.ok(dateRetryRes.warnings[0]?.includes('malformed JSON'))

  const http500 = await fetchDepsDevVersionMetadata(['pkg:npm/err@1.0.0'], {
    cacheDir: false,
    maxRequestsPerMinute: 0,
    request: async () => ({
      ok: false,
      status: 500,
      headers: {},
      json: () => ({}),
    }),
  })
  assert.ok(http500.warnings[0]?.includes('HTTP 500'))

  // Corrupt JSON, wrong version, and array `entries` cache files are ignored cleanly.
  const corruptDir = makeTempDir(t, 'vowen-update-corrupt-')
  for (const raw of [
    '{not-json',
    JSON.stringify({ version: 99, entries: {} }),
    JSON.stringify({ version: 1, entries: ['bad'] }),
  ]) {
    writeFileSync(path.join(corruptDir, 'update-soak-cache.json'), raw, 'utf8')
    const res = await fetchDepsDevVersionMetadata(['pkg:npm/ok@1.0.0'], {
      cacheDir: corruptDir,
      maxRequestsPerMinute: 0,
      request: async () => ({
        ok: true,
        status: 200,
        headers: {},
        json: () => ({ responses: [] }),
      }),
    })
    assert.equal(res.cacheHits, 0)
  }

  // Directory at cache file path triggers rename error, temp-file cleanup, and warning.
  const renameDir = makeTempDir(t, 'vowen-update-rename-fail-')
  mkdirSync(path.join(renameDir, 'update-soak-cache.json'))
  const renameFail = await fetchDepsDevVersionMetadata(['pkg:npm/rf@1.0.0'], {
    cacheDir: renameDir,
    maxRequestsPerMinute: 0,
    request: async () => ({
      ok: true,
      status: 200,
      headers: {},
      json: () => ({
        responses: [
          {
            request: { purl: 'pkg:npm/rf@1.0.0' },
            result: {
              version: {
                publishedAt: '2026-01-01T00:00:00Z',
                isDeprecated: false,
              },
            },
          },
        ],
      }),
    }),
  })
  assert.ok(renameFail.warnings.some(w => w.includes('cache write failed')))
  assert.deepEqual(readdirSync(renameDir), ['update-soak-cache.json'])

  // Collector edge cases: empty version, non-object JSON, malformed PURLs, empty/no-at pnpm lockfile keys, unreadable file.
  assert.deepEqual(collectPackageJsonPurls('[]'), [])
  assert.deepEqual(
    collectPackageJsonPurls(JSON.stringify({ dependencies: { empty: '   ' } })),
    [],
  )
  assert.equal(hasPurlVersion('pkg:npm/'), false)
  assert.deepEqual(
    collectPnpmLockPurls("packages:\n  '':\n  no-version:\n  '@scope/only':\n"),
    [],
  )
  const unreadableRepo = makeTempDir(t, 'vowen-update-unreadable-')
  mkdirSync(path.join(unreadableRepo, 'sub'))
  writeFileSync(path.join(unreadableRepo, 'sub', 'package.json'), '[]')
  assert.deepEqual(collectRepoUpdatePurls(unreadableRepo), [])

  // Metadata without publishedAt evaluates to UNVERIFIED; invalid soakDays rejects.
  assert.equal(
    evaluateDepsDevPackage(
      'pkg:npm/nodate@1.0.0',
      {
        purl: 'pkg:npm/nodate@1.0.0',
        isDeprecated: false,
        licenses: [],
        advisories: [],
        fetchedAt: nowMs,
      },
      { soakDays: 7, nowMs },
    ).status,
    DEPS_DEV_SOAK_STATUS.UNVERIFIED,
  )
  await assert.rejects(() => checkDepsDevPackages([], { soakDays: 0 }))

  // main all-clear path with unverified package + warning logs.
  const allClear = await main(
    ['--soak-days', '7', '--no-cache', '--purl', 'pkg:npm/unindexed@1.0.0'],
    {
      maxRequestsPerMinute: 0,
      now: () => nowMs,
      request: async () => ({
        ok: false,
        status: 500,
        headers: {},
        json: () => ({}),
      }),
    },
  )
  assert.equal(allClear.exitCode, 0)
  assert.equal(allClear.data.unverified.length, 1)
  assert.equal(allClear.data.warnings.length, 1)
})
