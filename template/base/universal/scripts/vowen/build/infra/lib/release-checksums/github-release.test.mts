import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { gzipSync } from 'node:zlib'
import test from 'node:test'

import {
  clearReleaseChecksumGithubTokenCache,
  getReleaseChecksumGithubHeaders,
} from './github-auth.mts'
import {
  clearReleaseChecksumGithubRateLimits,
  getReleaseChecksumGithubRateLimit,
  readReleaseChecksumGithubRateLimit,
} from './github-rate-limit.mts'
import {
  getLatestRelease,
  getReleaseAssetUrl,
  requestGithubReleaseApi,
} from './github-release.mts'
import type {
  GithubReleaseRequestOptions,
  GithubReleaseResponse,
} from './github-release.mts'

const emptyHeaders = {}

function response(
  status: number,
  body: unknown,
  headers: GithubReleaseResponse['headers'] = emptyHeaders,
): GithubReleaseResponse {
  return {
    body: Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)),
    headers,
    ok: status >= 200 && status < 300,
    status,
    statusText: '',
  }
}

test('release API headers include the GitHub version and bearer auth', async () => {
  const headers = await getReleaseChecksumGithubHeaders(
    { 'Content-Type': 'application/json' },
    async () => 'release-test-token',
  )

  assert.equal(headers.Accept, 'application/vnd.github+json')
  assert.equal(headers['X-GitHub-Api-Version'], '2022-11-28')
  assert.equal(headers.Authorization, 'Bearer release-test-token')
  assert.equal(headers['Content-Type'], 'application/json')
})

test('release listing falls back to GraphQL and selects the newest matching asset release', async () => {
  const urls: string[] = []
  const latest = await getLatestRelease(
    'tool-',
    { owner: 'acme', repo: 'runtime' },
    { assetPattern: 'checksums.txt' },
    {
      request: async url => {
        urls.push(url)
        if (url.endsWith('/releases?per_page=100')) {
          return response(200, '')
        }
        return response(200, {
          data: {
            repository: {
              releases: {
                nodes: [
                  {
                    tagName: 'tool-old',
                    publishedAt: '2024-01-01T00:00:00Z',
                    releaseAssets: { nodes: [{ name: 'checksums.txt' }] },
                  },
                  {
                    tagName: 'tool-new',
                    publishedAt: '2025-01-01T00:00:00Z',
                    releaseAssets: { nodes: [{ name: 'checksums.txt' }] },
                  },
                  {
                    tagName: 'tool-no-checksums',
                    publishedAt: '2026-01-01T00:00:00Z',
                    releaseAssets: { nodes: [{ name: 'binary.tar.gz' }] },
                  },
                ],
              },
            },
          },
        })
      },
      retryBaseDelayMs: 0,
      sleep: async () => {},
    },
  )

  assert.equal(latest, 'tool-new')
  assert.equal(urls.length, 2)
  assert.match(urls[1]!, /graphql$/)
})

test('release asset metadata retries transient failures and selects exact asset names', async () => {
  let attempts = 0
  const delays: number[] = []
  const assetUrl = await getReleaseAssetUrl(
    'tool-v1',
    'checksums.txt',
    { owner: 'acme', repo: 'runtime' },
    {},
    {
      request: async (_url: string, _options?: GithubReleaseRequestOptions) => {
        attempts += 1
        if (attempts < 3) {
          return response(503, {})
        }
        return response(200, {
          assets: [
            {
              name: 'checksums.txt.bak',
              browser_download_url: 'https://x/bak',
            },
            { name: 'checksums.txt', browser_download_url: 'https://x/real' },
          ],
        })
      },
      retryBaseDelayMs: 0,
      sleep: async milliseconds => {
        delays.push(milliseconds)
      },
    },
  )

  assert.equal(assetUrl, 'https://x/real')
  assert.equal(attempts, 3)
  assert.deepEqual(delays, [0, 0])
})

test('per-tag release metadata falls back to GraphQL for an empty REST body', async () => {
  const requested: string[] = []
  const assetUrl = await getReleaseAssetUrl(
    'tool-v1',
    'checksums.txt',
    { owner: 'acme', repo: 'runtime' },
    {},
    {
      request: async url => {
        requested.push(url)
        if (url.includes('/releases/tags/')) {
          return response(200, '')
        }
        return response(200, {
          data: {
            repository: {
              release: {
                releaseAssets: {
                  nodes: [
                    {
                      name: 'checksums.txt',
                      downloadUrl: 'https://x/checksums',
                    },
                  ],
                },
              },
            },
          },
        })
      },
      retryBaseDelayMs: 0,
      sleep: async () => {},
    },
  )

  assert.equal(assetUrl, 'https://x/checksums')
  assert.equal(requested.length, 2)
  assert.match(requested[1]!, /graphql$/)
})

test('release API client sends auth/version headers, decodes gzip, and records rate limits', async t => {
  const oldGithubToken = process.env['GITHUB_TOKEN']
  const oldGhToken = process.env['GH_TOKEN']
  process.env['GITHUB_TOKEN'] = 'release-test-token'
  delete process.env['GH_TOKEN']
  clearReleaseChecksumGithubTokenCache()
  clearReleaseChecksumGithubRateLimits()
  t.after(() => {
    if (oldGithubToken === undefined) {
      delete process.env['GITHUB_TOKEN']
    } else {
      process.env['GITHUB_TOKEN'] = oldGithubToken
    }
    if (oldGhToken === undefined) {
      delete process.env['GH_TOKEN']
    } else {
      process.env['GH_TOKEN'] = oldGhToken
    }
    clearReleaseChecksumGithubTokenCache()
    clearReleaseChecksumGithubRateLimits()
  })

  let observedHeaders: Record<string, string | string[] | undefined> = {}
  const server = createServer((request, outgoing) => {
    observedHeaders = request.headers
    const body = gzipSync(Buffer.from('{"ok":true}'))
    outgoing.writeHead(200, {
      'content-encoding': 'gzip',
      'content-type': 'application/json',
      'x-ratelimit-limit': '5000',
      'x-ratelimit-remaining': '4999',
      'x-ratelimit-resource': 'core',
    })
    outgoing.end(body)
  })
  t.after(() => server.close())
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')

  const apiResponse = await requestGithubReleaseApi(
    `http://127.0.0.1:${address.port}/release`,
  )
  assert.deepEqual(JSON.parse(apiResponse.body.toString('utf8')), {
    ok: true,
  })
  assert.equal(observedHeaders['authorization'], 'Bearer release-test-token')
  assert.equal(observedHeaders['x-github-api-version'], '2022-11-28')
  assert.equal(getReleaseChecksumGithubRateLimit()?.remaining, 4999)
})

test('release API client strips credentials on cross-origin redirects', async t => {
  const oldGithubToken = process.env['GITHUB_TOKEN']
  const oldGhToken = process.env['GH_TOKEN']
  process.env['GITHUB_TOKEN'] = 'release-test-token'
  delete process.env['GH_TOKEN']
  clearReleaseChecksumGithubTokenCache()
  t.after(() => {
    if (oldGithubToken === undefined) {
      delete process.env['GITHUB_TOKEN']
    } else {
      process.env['GITHUB_TOKEN'] = oldGithubToken
    }
    if (oldGhToken === undefined) {
      delete process.env['GH_TOKEN']
    } else {
      process.env['GH_TOKEN'] = oldGhToken
    }
    clearReleaseChecksumGithubTokenCache()
  })

  let destinationAuthorization: string | undefined
  const destination = createServer((request, outgoing) => {
    destinationAuthorization = request.headers.authorization
    outgoing.end('{"ok":true}')
  })
  const redirect = createServer((_request, outgoing) => {
    const address = destination.address()
    assert.ok(address && typeof address !== 'string')
    outgoing.writeHead(302, {
      location: `http://127.0.0.1:${address.port}/destination`,
    })
    outgoing.end()
  })
  t.after(() => {
    redirect.close()
    destination.close()
  })
  await new Promise<void>(resolve =>
    destination.listen(0, '127.0.0.1', resolve),
  )
  await new Promise<void>(resolve => redirect.listen(0, '127.0.0.1', resolve))
  const redirectAddress = redirect.address()
  assert.ok(redirectAddress && typeof redirectAddress !== 'string')

  const apiResponse = await requestGithubReleaseApi(
    `http://127.0.0.1:${redirectAddress.port}/redirect`,
  )
  assert.deepEqual(JSON.parse(apiResponse.body.toString('utf8')), {
    ok: true,
  })
  assert.equal(destinationAuthorization, undefined)
})

test('release API client enforces its request deadline', async t => {
  const server = createServer(() => {})
  t.after(() => server.closeAllConnections())
  t.after(() => server.close())
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')

  await assert.rejects(
    requestGithubReleaseApi(`http://127.0.0.1:${address.port}/slow`, {
      timeout: 20,
    }),
    /request timed out after 20ms/,
  )
})

test('release rate-limit parser ignores malformed headers and defaults resource', () => {
  const parsed = readReleaseChecksumGithubRateLimit({
    'x-ratelimit-limit': 'not-a-number',
    'x-ratelimit-remaining': '4',
  })

  assert.equal(parsed?.limit, undefined)
  assert.equal(parsed?.resource, 'core')
  assert.equal(parsed?.remaining, 4)
})
