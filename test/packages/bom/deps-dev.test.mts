import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import {
  defaultDepsDevCacheDir,
  DEPS_DEV_ENRICH_TTL_MS,
  enrichBomComponents,
  fetchDepsDevEnrichment,
} from '../../../packages/bom/src/api/goog/deps.mts'
import type { DepsDevFetchLike } from '../../../packages/bom/src/api/goog/deps.mts'
import { generateSbom } from '../../../packages/bom/src/generate.mts'
import type { BomComponent } from '../../../packages/bom/src/types.mts'

function makeTempDir(prefix: string): string {
  return mkdtempSync(path.join(os.tmpdir(), prefix))
}

test('fetchDepsDevEnrichment batches PURLs, follows nextPageToken, and uses long-TTL disk cache', async () => {
  const cacheDir = makeTempDir('vowen-bom-deps-dev-')
  let calls = 0
  let currentNow = 1_700_000_000_000

  const fetchImpl: DepsDevFetchLike = async (_input, init) => {
    calls += 1
    const body = JSON.parse(String(init?.body ?? '{}')) as {
      pageToken?: string
      requests?: Array<{ purl: string }>
    }
    if (!body.pageToken) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          nextPageToken: 'page-2',
          responses: [
            {
              request: { purl: 'pkg:npm/lodash@4.17.21' },
              result: {
                version: {
                  publishedAt: '2021-02-20T15:42:16Z',
                  licenseDetails: [{ spdx: 'MIT' }],
                  advisoryKeys: [{ id: 'GHSA-r5fr-rjxr-66jc' }],
                  links: [
                    {
                      label: 'SOURCE_REPO',
                      url: 'git+https://github.com/lodash/lodash.git',
                    },
                  ],
                  slsaProvenances: [],
                  isDeprecated: false,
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
      json: async () => ({
        responses: [
          {
            request: { purl: 'pkg:pypi/requests@2.32.3' },
            result: {
              version: {
                publishedAt: '2024-05-29T15:00:00Z',
                licenses: ['Apache-2.0'],
                advisoryKeys: [],
                links: [],
                slsaProvenances: [
                  { sourceRepository: 'https://github.com/psf/requests' },
                ],
                isDeprecated: true,
                deprecatedReason: 'use newer version',
              },
            },
          },
        ],
      }),
    }
  }

  try {
    const purls = ['pkg:npm/lodash@4.17.21', 'pkg:pypi/requests@2.32.3']
    const first = await fetchDepsDevEnrichment(purls, {
      cacheDir,
      maxRequestsPerMinute: 0,
      fetchImpl,
      now: () => currentNow,
    })
    assert.equal(calls, 2)
    assert.equal(first.fetched, 2)
    assert.equal(first.cacheHits, 0)
    assert.equal(
      first.results.get('pkg:npm/lodash@4.17.21')?.advisories[0],
      'GHSA-r5fr-rjxr-66jc',
    )

    // Second call within TTL hits disk cache with 0 HTTP calls.
    currentNow += 3 * 24 * 60 * 60 * 1000
    const second = await fetchDepsDevEnrichment(purls, {
      cacheDir,
      maxRequestsPerMinute: 0,
      fetchImpl,
      now: () => currentNow,
    })
    assert.equal(calls, 2)
    assert.equal(second.fetched, 0)
    assert.equal(second.cacheHits, 2)

    // Past TTL refetches.
    currentNow += DEPS_DEV_ENRICH_TTL_MS
    const third = await fetchDepsDevEnrichment(purls, {
      cacheDir,
      maxRequestsPerMinute: 0,
      fetchImpl,
      now: () => currentNow,
    })
    assert.equal(calls, 4)
    assert.equal(third.fetched, 2)
  } finally {
    rmSync(cacheDir, { recursive: true, force: true })
  }
})

test('fetchDepsDevEnrichment enforces conservative rate limit and retries HTTP 429', async () => {
  const sleepDurations: number[] = []
  let attempts = 0
  let currentNow = 1_000_000

  const fetchImpl: DepsDevFetchLike = async () => {
    attempts += 1
    if (attempts === 1) {
      return {
        ok: false,
        status: 429,
        headers: { get: name => (name === 'retry-after' ? '2' : null) },
        json: async () => ({}),
      }
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        responses: [
          {
            request: { purl: 'pkg:npm/lodash@4.17.21' },
            result: {
              version: {
                publishedAt: '2021-02-20T15:42:16Z',
                licenses: ['MIT'],
                advisoryKeys: [],
                links: [],
                slsaProvenances: [],
                isDeprecated: false,
              },
            },
          },
        ],
      }),
    }
  }

  const res = await fetchDepsDevEnrichment(['pkg:npm/lodash@4.17.21'], {
    cacheDir: false,
    maxRequestsPerMinute: 60,
    fetchImpl,
    now: () => currentNow,
    sleep: async ms => {
      sleepDurations.push(ms)
      currentNow += ms
    },
  })
  assert.equal(attempts, 2)
  assert.equal(res.fetched, 1)
  assert.ok(sleepDurations.some(d => d >= 2000))
})

test('enrichBomComponents fills missing licenses without overwriting existing ones', async () => {
  const components: BomComponent[] = [
    {
      type: 'library',
      'bom-ref': 'pkg:npm/lodash@4.17.21',
      name: 'lodash',
      version: '4.17.21',
      purl: 'pkg:npm/lodash@4.17.21',
    },
    {
      type: 'library',
      'bom-ref': 'pkg:npm/existing@1.0.0',
      name: 'existing',
      version: '1.0.0',
      purl: 'pkg:npm/existing@1.0.0',
      licenses: [{ license: { id: 'ISC' } }],
    },
  ]

  const enriched = await enrichBomComponents(components, {
    cacheDir: false,
    maxRequestsPerMinute: 0,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        responses: [
          {
            request: { purl: 'pkg:npm/lodash@4.17.21' },
            result: {
              version: {
                publishedAt: '2021-02-20T15:42:16Z',
                licenses: ['MIT'],
                advisoryKeys: [],
                links: [],
                slsaProvenances: [],
                isDeprecated: false,
              },
            },
          },
          {
            request: { purl: 'pkg:npm/existing@1.0.0' },
            result: {
              version: {
                licenses: ['Apache-2.0'],
                advisoryKeys: [],
                links: [],
                slsaProvenances: [],
                isDeprecated: false,
              },
            },
          },
        ],
      }),
    }),
  })

  assert.equal(enriched.components[0]?.licenses?.[0]?.license.id, 'MIT')
  assert.equal(enriched.components[1]?.licenses?.[0]?.license.id, 'ISC')
})

test('generateSbom stays offline by default and enriches when enrich: true', async () => {
  const dir = makeTempDir('vowen-bom-gen-')
  try {
    writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name: 'demo-app',
        version: '1.0.0',
        dependencies: { lodash: '4.17.21' },
      }),
    )

    const offline = await generateSbom(dir, { deterministic: true })
    assert.equal(offline.diagnostics.length, 0)

    const enriched = await generateSbom(dir, {
      deterministic: true,
      format: 'spdx',
      enrich: true,
      enrichOptions: {
        cacheDir: false,
        maxRequestsPerMinute: 0,
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          json: async () => ({
            responses: [
              {
                request: { purl: 'pkg:npm/lodash@4.17.21' },
                result: {
                  version: {
                    publishedAt: '2021-02-20T15:42:16Z',
                    licenses: ['MIT'],
                    advisoryKeys: [],
                    links: [],
                    slsaProvenances: [],
                    isDeprecated: false,
                  },
                },
              },
            ],
          }),
        }),
      },
    })
    const lodashPkg = enriched.document.packages.find(p => p.name === 'lodash')
    assert.equal(lodashPkg?.licenseConcluded, 'MIT')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('fetchDepsDevEnrichment handles retries, HTTP errors, malformed JSON, and abort', async () => {
  const originalXdg = process.env['XDG_CACHE_HOME']
  try {
    process.env['XDG_CACHE_HOME'] = '/tmp/vowen-xdg-test'
    assert.match(defaultDepsDevCacheDir(), /vowen-xdg-test/)
    delete process.env['XDG_CACHE_HOME']
    assert.match(defaultDepsDevCacheDir(), /deps-dev/)
  } finally {
    if (originalXdg !== undefined) {
      process.env['XDG_CACHE_HOME'] = originalXdg
    } else {
      delete process.env['XDG_CACHE_HOME']
    }
  }

  let calls = 0
  const retry429 = await fetchDepsDevEnrichment(['pkg:npm/a@1.0.0'], {
    cacheDir: false,
    maxRequestsPerMinute: 0,
    maxRetries: 1,
    sleep: async () => {},
    fetchImpl: async () => {
      calls += 1
      if (calls === 1) {
        return {
          ok: false,
          status: 429,
          headers: { get: () => '0' },
          json: async () => ({}),
        }
      }
      return {
        ok: false,
        status: 503,
        headers: { get: () => new Date(Date.now() + 50).toUTCString() },
        json: async () => ({}),
      }
    },
  })
  assert.equal(retry429.warnings.length, 1)
  assert.match(retry429.warnings[0]!, /503/)

  const badStatus = await fetchDepsDevEnrichment(['pkg:npm/b@1.0.0'], {
    cacheDir: false,
    maxRequestsPerMinute: 0,
    maxRetries: 0,
    fetchImpl: async () => ({
      ok: false,
      status: 500,
      json: async () => ({}),
    }),
  })
  assert.match(badStatus.warnings[0]!, /HTTP 500/)

  const badJson = await fetchDepsDevEnrichment(['pkg:npm/c@1.0.0'], {
    cacheDir: false,
    maxRequestsPerMinute: 0,
    maxRetries: 0,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('bad')
      },
    }),
  })
  assert.match(badJson.warnings[0]!, /unreadable JSON/)

  const controller = new AbortController()
  controller.abort()
  const aborted = await fetchDepsDevEnrichment(['pkg:npm/d@1.0.0'], {
    cacheDir: false,
    maxRequestsPerMinute: 0,
    signal: controller.signal,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}) }),
  })
  assert.match(aborted.warnings[0]!, /aborted/)
})

test('enrichBomComponents merges sourceRepo, advisories, slsaProvenances, and deprecated', async () => {
  const result = await enrichBomComponents(
    [
      {
        type: 'library',
        name: 'pkg-a',
        version: '1.0.0',
        purl: 'pkg:npm/pkg-a@1.0.0',
        'bom-ref': 'pkg:npm/pkg-a@1.0.0',
        properties: [{ name: 'vowen:existing', value: '1' }],
      },
      {
        type: 'library',
        name: 'pkg-b',
        version: '1.0.0',
        purl: 'pkg:npm/pkg-b@1.0.0',
        'bom-ref': 'pkg:npm/pkg-b@1.0.0',
      },
    ],
    {
      cacheDir: false,
      maxRequestsPerMinute: 0,
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          responses: [
            {
              request: { purl: 'pkg:npm/pkg-a@1.0.0' },
              result: {
                version: {
                  publishedAt: '2025-01-01T00:00:00Z',
                  licenses: ['Apache-2.0'],
                  advisoryKeys: [{ id: 'GHSA-1234' }],
                  links: [{ label: 'SOURCE_REPO', url: 'https://github.com/a/b' }],
                  slsaProvenances: [{ sourceRepository: 'https://github.com/a/b' }],
                  isDeprecated: true,
                  deprecatedReason: 'use v2',
                },
              },
            },
          ],
        }),
      }),
    },
  )
  const a = result.components[0]!
  assert.equal(a.licenses?.[0]?.license.id, 'Apache-2.0')
  assert.ok(a.properties?.some(p => p.name === 'vowen:deps-dev:sourceRepo'))
  assert.ok(a.properties?.some(p => p.name === 'vowen:deps-dev:advisories'))
  assert.ok(a.properties?.some(p => p.name === 'vowen:deps-dev:slsaProvenance'))
  assert.ok(a.properties?.some(p => p.name === 'vowen:deps-dev:deprecated'))

  const networkFail = await fetchDepsDevEnrichment(['pkg:npm/net@1.0.0'], {
    cacheDir: false,
    maxRequestsPerMinute: 0,
    maxRetries: 1,
    sleep: async () => {},
    fetchImpl: async () => {
      throw new Error('ECONNRESET')
    },
  })
  assert.match(networkFail.warnings[0]!, /ECONNRESET/)
})

test('fetchDepsDevEnrichment handles cache corruption, write failures, date retry-after, rate limiting, and warnings', async () => {
  const tmpDir = makeTempDir('vowen-bom-deps-edge-')
  try {
    // 1. Corrupt cache JSON + wrong version shape fall back cleanly
    const corruptCacheDir = path.join(tmpDir, 'corrupt')
    const wrongVerDir = path.join(tmpDir, 'wrong-ver')
    writeFileSync(path.join(tmpDir, 'file-as-dir'), 'not a dir', 'utf8')
    const cacheFileA = path.join(corruptCacheDir, 'purl-cache.json')
    const cacheFileB = path.join(wrongVerDir, 'purl-cache.json')
    const { mkdirSync } = await import('node:fs')
    mkdirSync(corruptCacheDir, { recursive: true })
    mkdirSync(wrongVerDir, { recursive: true })
    writeFileSync(cacheFileA, '{not-json', 'utf8')
    writeFileSync(cacheFileB, JSON.stringify({ version: 99, entries: {} }), 'utf8')

    const okResp = {
      ok: true,
      status: 200,
      json: async () => ({
        responses: [
          {
            request: { purl: 'pkg:npm/x@1.0.0' },
            result: {
              version: {
                links: [{ label: 'HOMEPAGE', url: 'https://example.com' }],
                cooldown: { end: '2026-01-01T00:00:00Z' },
                isDeprecated: false,
              },
            },
          },
        ],
      }),
    }
    const r1 = await fetchDepsDevEnrichment(['pkg:npm/x@1.0.0'], {
      cacheDir: corruptCacheDir,
      maxRequestsPerMinute: 0,
      fetchImpl: async () => okResp,
    })
    assert.equal(r1.fetched, 1)
    assert.equal(r1.results.get('pkg:npm/x@1.0.0')?.homepage, 'https://example.com')
    assert.equal(
      r1.results.get('pkg:npm/x@1.0.0')?.cooldownEnd,
      '2026-01-01T00:00:00Z',
    )

    const r2 = await fetchDepsDevEnrichment(['pkg:npm/x@1.0.0'], {
      cacheDir: wrongVerDir,
      maxRequestsPerMinute: 0,
      fetchImpl: async () => okResp,
    })
    assert.equal(r2.fetched, 1)

    // 2. Cache write failure when cacheDir is a file
    const writeFail = await fetchDepsDevEnrichment(['pkg:npm/x@1.0.0'], {
      cacheDir: path.join(tmpDir, 'file-as-dir'),
      maxRequestsPerMinute: 0,
      fetchImpl: async () => okResp,
    })
    assert.ok(writeFail.warnings.some(w => w.includes('cache write failed')))

    // 3. Date Retry-After (future + invalid) & rate limit sleep using defaultSleep
    let attempt = 0
    const retryDate = await fetchDepsDevEnrichment(['pkg:npm/y@1.0.0'], {
      cacheDir: false,
      maxRequestsPerMinute: 60_000,
      maxRetries: 2,
      fetchImpl: async () => {
        attempt += 1
        if (attempt === 1) {
          return {
            ok: false,
            status: 429,
            headers: { get: () => new Date(Date.now() + 20).toUTCString() },
            json: async () => ({}),
          }
        }
        if (attempt === 2) {
          return {
            ok: false,
            status: 503,
            headers: { get: () => 'not-a-date' },
            json: async () => ({}),
          }
        }
        return {
          ok: true,
          status: 200,
          json: async () => null,
        }
      },
      sleep: async () => {},
    })
    assert.match(retryDate.warnings[0]!, /malformed JSON/)

    // Exercise defaultSleep deterministically via a frozen clock across 2 paginated requests
    let pageCalls = 0
    const paged = await fetchDepsDevEnrichment(['pkg:npm/z@1.0.0'], {
      cacheDir: false,
      maxRequestsPerMinute: 60_000,
      now: () => 1_000_000,
      fetchImpl: async () => {
        pageCalls += 1
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ...(pageCalls === 1 ? { nextPageToken: 'p2' } : {}),
            responses: [],
          }),
        }
      },
    })
    assert.equal(pageCalls, 2)
    assert.equal(paged.warnings.length, 0)

    // 4. enrichBomComponents with component that needs no updates + generateSbom enrich warning
    const noChange = await enrichBomComponents(
      [
        {
          type: 'library',
          name: 'x',
          version: '1.0.0',
          purl: 'pkg:npm/x@1.0.0',
          'bom-ref': 'pkg:npm/x@1.0.0',
        },
      ],
      {
        cacheDir: false,
        maxRequestsPerMinute: 0,
        fetchImpl: async () => okResp,
      },
    )
    assert.equal(noChange.stats.enriched, 0)

    const projDir = path.join(tmpDir, 'proj')
    mkdirSync(projDir, { recursive: true })
    writeFileSync(
      path.join(projDir, 'package.json'),
      JSON.stringify({
        name: 'warn-app',
        version: '1.0.0',
        dependencies: { lodash: '4.17.21' },
      }),
    )
    const genWarn = await generateSbom(projDir, {
      enrich: true,
      enrichOptions: {
        cacheDir: false,
        maxRequestsPerMinute: 0,
        maxRetries: 0,
        fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({}) }),
      },
    })
    assert.ok(genWarn.diagnostics.some(d => d.code === 'DEPS_DEV_ENRICH_WARNING'))
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
})
