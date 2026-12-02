import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import http from 'node:http'
import https from 'node:https'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, beforeEach, describe, it, mock } from 'node:test'
import { brotliCompressSync, gzipSync } from 'node:zlib'

import {
  clearReleaseChecksumGithubRateLimits,
  getReleaseChecksumGithubRateLimit,
} from '../../../../../../../.vowen/scripts/build/infra/lib/release-checksums/github-rate-limit.mts'

interface MockAssetDownloadCall {
  options: Record<string, unknown>
  outputPath: string
  url: string
}

interface GithubReleaseMockState {
  authHeaderCalls: Array<Record<string, string>>
  authHeaders: Record<string, string>
  downloadCalls: MockAssetDownloadCall[]
  downloadError: Error | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.githubReleaseMocks')
const mockState: GithubReleaseMockState = {
  authHeaderCalls: [],
  authHeaders: {},
  downloadCalls: [],
  downloadError: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:github-release-auth') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.githubReleaseMocks')]
          export async function getReleaseChecksumGithubHeaders(extra = {}) {
            state.authHeaderCalls.push(extra)
            return {
              Accept: 'application/vnd.github+json',
              'X-GitHub-Api-Version': '2022-11-28',
              ...state.authHeaders,
              ...extra,
            }
          }
        `,
      }
    }
    if (url === 'mock:github-release-asset-download') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.githubReleaseMocks')]
          export async function downloadReleaseChecksumAsset(url, outputPath, options) {
            state.downloadCalls.push({ url, outputPath, options })
            if (state.downloadError) {
              throw state.downloadError
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/build/infra/lib/release-checksums/github-release.mts',
      )
    ) {
      if (specifier === './github-auth.mts') {
        return { shortCircuit: true, url: 'mock:github-release-auth' }
      }
      if (specifier === './asset-download.mts') {
        return { shortCircuit: true, url: 'mock:github-release-asset-download' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const previousRetryEnv = process.env['SOCKET_GITHUB_RETRY_BASE_DELAY_MS']
process.env['SOCKET_GITHUB_RETRY_BASE_DELAY_MS'] = '0'

const {
  downloadReleaseAsset,
  getLatestRelease,
  getReleaseAssetUrl,
  requestGithubReleaseApi,
} =
  await import('../../../../../../../.vowen/scripts/build/infra/lib/release-checksums/github-release.mts')
import type { GithubReleaseResponse } from '../../../../../../../.vowen/scripts/build/infra/lib/release-checksums/github-release.mts'

interface FakeRequestRecord {
  body: string
  options: http.RequestOptions
}

interface FakeResponseSpec {
  chunks?: Buffer[]
  headers?: http.IncomingHttpHeaders
  incomingError?: Error
  requestError?: Error
  statusCode?: number
  statusMessage?: string
  triggerTimeout?: boolean
}

class FakeIncomingMessage extends EventEmitter {
  headers: http.IncomingHttpHeaders
  resumed = false
  statusCode: number | undefined
  statusMessage: string | undefined

  constructor(spec: FakeResponseSpec) {
    super()
    this.headers = spec.headers ?? {}
    this.statusCode = spec.statusCode
    this.statusMessage = spec.statusMessage
  }

  resume(): void {
    this.resumed = true
  }
}

class FakeClientRequest extends EventEmitter {
  bodyChunks: Buffer[] = []
  timeoutCallback: (() => void) | undefined

  destroy(error?: Error): this {
    if (error) {
      queueMicrotask(() => {
        this.emit('error', error)
      })
    }
    return this
  }

  end(): this {
    return this
  }

  setTimeout(_ms: number, callback: () => void): this {
    this.timeoutCallback = callback
    return this
  }

  write(chunk: string | Buffer): boolean {
    this.bodyChunks.push(
      typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk,
    )
    return true
  }
}

function installHttpMocks(
  responder: (record: FakeRequestRecord) => FakeResponseSpec,
): FakeRequestRecord[] {
  const recorded: FakeRequestRecord[] = []

  const createHandler = () =>
    function fakeRequest(
      options: http.RequestOptions,
      callback?: (res: http.IncomingMessage) => void,
    ): http.ClientRequest {
      const req = new FakeClientRequest()
      const origEnd = req.end.bind(req)
      req.end = () => {
        origEnd()
        const record: FakeRequestRecord = {
          body: Buffer.concat(req.bodyChunks).toString('utf8'),
          options,
        }
        recorded.push(record)
        const spec = responder(record)
        queueMicrotask(() => {
          if (spec.triggerTimeout && req.timeoutCallback) {
            req.timeoutCallback()
            return
          }
          if (spec.requestError) {
            req.emit('error', spec.requestError)
            return
          }
          const incoming = new FakeIncomingMessage(spec)
          callback?.(incoming as unknown as http.IncomingMessage)
          queueMicrotask(() => {
            if (spec.incomingError) {
              incoming.emit('error', spec.incomingError)
              return
            }
            for (const chunk of spec.chunks ?? []) {
              incoming.emit('data', chunk)
            }
            incoming.emit('end')
          })
        })
        return req
      }
      return req as unknown as http.ClientRequest
    }

  mock.method(
    http,
    'request',
    createHandler() as unknown as typeof http.request,
  )
  mock.method(
    https,
    'request',
    createHandler() as unknown as typeof https.request,
  )
  return recorded
}

function makeResponse(
  body: string | Buffer,
  init: {
    headers?: http.IncomingHttpHeaders
    ok?: boolean
    status?: number
    statusText?: string
  } = {},
): GithubReleaseResponse {
  const status = init.status ?? 200
  return {
    body: typeof body === 'string' ? Buffer.from(body, 'utf8') : body,
    headers: init.headers ?? {},
    ok: init.ok ?? (status >= 200 && status < 300),
    status,
    statusText: init.statusText ?? 'OK',
  }
}

describe('github-release', () => {
  beforeEach(() => {
    mockState.authHeaderCalls = []
    mockState.authHeaders = {}
    mockState.downloadCalls = []
    mockState.downloadError = undefined
    clearReleaseChecksumGithubRateLimits()
  })

  afterEach(() => {
    mock.restoreAll()
  })

  after(() => {
    hooks.deregister()
    if (previousRetryEnv === undefined) {
      delete process.env['SOCKET_GITHUB_RETRY_BASE_DELAY_MS']
    } else {
      process.env['SOCKET_GITHUB_RETRY_BASE_DELAY_MS'] = previousRetryEnv
    }
  })

  describe('requestGithubReleaseApi', () => {
    it('performs HTTPS GET, records rate limits, and handles non-2xx statuses', async () => {
      const requests = installHttpMocks(() => ({
        chunks: [Buffer.from('{"ok":true}')],
        headers: {
          'x-ratelimit-limit': '5000',
          'x-ratelimit-remaining': '4995',
          'x-ratelimit-resource': 'core',
        },
        statusCode: 200,
        statusMessage: 'OK',
      }))

      const okRes = await requestGithubReleaseApi(
        'https://api.github.com/repos/a/b/releases?per_page=10',
      )
      assert.equal(okRes.ok, true)
      assert.equal(okRes.status, 200)
      assert.equal(okRes.statusText, 'OK')
      assert.equal(okRes.body.toString('utf8'), '{"ok":true}')
      assert.equal(requests[0]?.options.method, 'GET')
      assert.equal(requests[0]?.options.protocol, 'https:')
      assert.equal(requests[0]?.options.path, '/repos/a/b/releases?per_page=10')
      assert.equal(getReleaseChecksumGithubRateLimit('core')?.remaining, 4995)
    })

    it('performs HTTP POST with body, custom headers, and missing status metadata', async () => {
      const requests = installHttpMocks(() => ({
        chunks: [Buffer.from('not found')],
      }))

      const res = await requestGithubReleaseApi('http://localhost:8080/hook', {
        body: '{"ping":1}',
        headers: { 'X-Custom': 'yes' },
        method: 'POST',
        timeout: 1234,
      })

      assert.equal(res.ok, false)
      assert.equal(res.status, 0)
      assert.equal(res.statusText, '')
      assert.equal(requests[0]?.body, '{"ping":1}')
      assert.equal(requests[0]?.options.protocol, 'http:')
      assert.equal(requests[0]?.options.timeout, 1234)
      const sentHeaders = requests[0]?.options.headers as Record<string, string>
      assert.equal(sentHeaders['Content-Type'], 'application/json')
      assert.equal(sentHeaders['X-Custom'], 'yes')
    })

    it('decodes gzip, brotli, and falls back to raw buffer on corrupt compression', async () => {
      let call = 0
      installHttpMocks(() => {
        call += 1
        if (call === 1) {
          const gz = gzipSync(Buffer.from('hello-gzip'))
          return {
            chunks: [gz.subarray(0, 5), gz.subarray(5)],
            headers: { 'content-encoding': 'gzip' },
            statusCode: 200,
          }
        }
        if (call === 2) {
          return {
            chunks: [brotliCompressSync(Buffer.from('hello-brotli'))],
            headers: { 'content-encoding': 'br' },
            statusCode: 200,
          }
        }
        return {
          chunks: [Buffer.from('invalid-gzip-bytes')],
          headers: { 'content-encoding': 'gzip' },
          statusCode: 200,
        }
      })

      const gzRes = await requestGithubReleaseApi('https://api.github.com/gz')
      assert.equal(gzRes.body.toString('utf8'), 'hello-gzip')

      const brRes = await requestGithubReleaseApi('https://api.github.com/br')
      assert.equal(brRes.body.toString('utf8'), 'hello-brotli')

      const rawRes = await requestGithubReleaseApi('https://api.github.com/bad')
      assert.equal(rawRes.body.toString('utf8'), 'invalid-gzip-bytes')
    })

    it('rejects unsupported URL protocol', async () => {
      await assert.rejects(
        () => requestGithubReleaseApi('ftp://example.com/resource'),
        /Unsupported URL protocol: ftp:/,
      )
    })

    it('follows same-origin and cross-origin redirects with header stripping', async () => {
      mockState.authHeaders = {
        Authorization: 'Bearer secret',
        Cookie: 'session=abc',
        'Proxy-Authenticate': 'Basic',
        'Proxy-Authorization': 'Basic xyz',
      }

      let step = 0
      const requests = installHttpMocks(() => {
        step += 1
        if (step === 1) {
          return {
            headers: { location: '/v2/item' },
            statusCode: 302,
          }
        }
        if (step === 2) {
          return {
            headers: { location: 'https://cdn.example.com/item' },
            statusCode: 301,
          }
        }
        return {
          chunks: [Buffer.from('final')],
          statusCode: 200,
        }
      })

      const res = await requestGithubReleaseApi(
        'https://api.github.com/v1/item',
        { headers: { 'X-Trace': '123' } },
      )
      assert.equal(res.body.toString('utf8'), 'final')
      assert.equal(requests.length, 3)

      const sameOriginHeaders = requests[1]?.options.headers as Record<
        string,
        string
      >
      assert.equal(sameOriginHeaders['Authorization'], 'Bearer secret')
      assert.equal(sameOriginHeaders['Cookie'], 'session=abc')

      const crossOriginHeaders = requests[2]?.options.headers as Record<
        string,
        string
      >
      assert.equal(crossOriginHeaders['Authorization'], undefined)
      assert.equal(crossOriginHeaders['Cookie'], undefined)
      assert.equal(crossOriginHeaders['Proxy-Authenticate'], undefined)
      assert.equal(crossOriginHeaders['Proxy-Authorization'], undefined)
      assert.equal(crossOriginHeaders['X-Trace'], '123')
    })

    it('rejects redirect limit, invalid redirect URL, unsupported scheme, and HTTPS downgrade', async () => {
      installHttpMocks(() => ({
        headers: { location: 'https://api.github.com/loop' },
        statusCode: 302,
      }))
      await assert.rejects(
        () => requestGithubReleaseApi('https://api.github.com/loop'),
        /Too many redirects \(exceeded maximum: 0\)/,
      )

      mock.restoreAll()
      installHttpMocks(() => ({
        headers: { location: 'http://[' },
        statusCode: 302,
      }))
      await assert.rejects(
        () => requestGithubReleaseApi('https://api.github.com/bad-loc'),
        TypeError,
      )

      mock.restoreAll()
      installHttpMocks(() => ({
        headers: { location: 'ftp://files.example.com/a' },
        statusCode: 302,
      }))
      await assert.rejects(
        () => requestGithubReleaseApi('https://api.github.com/ftp-loc'),
        /Redirect has an unsupported scheme: ftp:\/\/files\.example\.com\/a/,
      )

      mock.restoreAll()
      installHttpMocks(() => ({
        headers: { location: 'http://insecure.example.com/a' },
        statusCode: 302,
      }))
      await assert.rejects(
        () => requestGithubReleaseApi('https://api.github.com/downgrade'),
        /Redirect from HTTPS to HTTP is not allowed/,
      )
    })

    it('rejects on request error, incoming stream error, and timeout', async () => {
      installHttpMocks(() => ({
        requestError: new Error('ECONNRESET'),
      }))
      await assert.rejects(
        () => requestGithubReleaseApi('https://api.github.com/err'),
        /ECONNRESET/,
      )

      mock.restoreAll()
      installHttpMocks(() => ({
        incomingError: new Error('stream aborted'),
        statusCode: 200,
      }))
      await assert.rejects(
        () => requestGithubReleaseApi('https://api.github.com/stream-err'),
        /stream aborted/,
      )

      mock.restoreAll()
      installHttpMocks(() => ({
        triggerTimeout: true,
      }))
      await assert.rejects(
        () =>
          requestGithubReleaseApi('https://api.github.com/slow', {
            method: 'POST',
            timeout: 250,
          }),
        /POST request timed out after 250ms: https:\/\/api\.github\.com\/slow/,
      )
    })
  })

  describe('getLatestRelease', () => {
    const repo = { owner: 'vowen', repo: 'tools' }

    it('filters by prefix and assetPattern (exact, glob, none) and sorts by published_at', async () => {
      const releases = [
        {
          assets: [{ name: 'cli-linux-x64.tar.gz' }],
          published_at: '2025-01-01T00:00:00Z',
          tag_name: 'other-v9.9.9',
        },
        {
          assets: [],
          published_at: '2025-03-01T00:00:00Z',
          tag_name: 'cli-v3.0.0',
        },
        {
          assets: [{ name: 'cli-v1.0.0+linux.tar.gz' }],
          published_at: '2025-01-10T00:00:00Z',
          tag_name: 'cli-v1.0.0',
        },
        {
          assets: [{ name: 'cli-v2.0.0+darwin.tar.gz' }],
          published_at: '2025-02-10T00:00:00Z',
          tag_name: 'cli-v2.0.0',
        },
      ]

      const request = async () => makeResponse(JSON.stringify(releases))

      assert.equal(
        await getLatestRelease('cli-v', repo, {}, { request }),
        'cli-v2.0.0',
      )
      assert.equal(
        await getLatestRelease(
          'cli-v',
          repo,
          { assetPattern: 'cli-v1.0.0+linux.tar.gz' },
          { request },
        ),
        'cli-v1.0.0',
      )
      assert.equal(
        await getLatestRelease(
          'cli-v',
          repo,
          { assetPattern: 'cli-v*+linux.tar.gz' },
          { request },
        ),
        'cli-v1.0.0',
      )
      assert.equal(
        await getLatestRelease(
          'cli-v',
          repo,
          { assetPattern: '*.zip' },
          { request },
        ),
        undefined,
      )
    })

    it('retries transient errors and uses default sleep when sleep runtime is omitted', async () => {
      let calls = 0
      const sleepDurations: number[] = []
      const retryRes = await getLatestRelease(
        'cli-v',
        repo,
        {},
        {
          request: async () => {
            calls += 1
            if (calls < 3) {
              return makeResponse('', { status: 503 })
            }
            return makeResponse(
              JSON.stringify([
                {
                  assets: [{ name: 'a.bin' }],
                  published_at: '2025-01-01T00:00:00Z',
                  tag_name: 'cli-v1.2.3',
                },
              ]),
            )
          },
          retryBaseDelayMs: 5,
          sleep: async ms => {
            sleepDurations.push(ms)
          },
        },
      )
      assert.equal(retryRes, 'cli-v1.2.3')
      assert.deepEqual(sleepDurations, [5, 10])

      // Also exercise defaultRuntime.sleep with SOCKET_GITHUB_RETRY_BASE_DELAY_MS=0
      let defaultSleepCalls = 0
      await assert.rejects(
        () =>
          getLatestRelease(
            'cli-v',
            repo,
            {},
            {
              request: async () => {
                defaultSleepCalls += 1
                return makeResponse('', { status: 500 })
              },
            },
          ),
        /Failed to fetch vowen\/tools releases: 500/,
      )
      assert.equal(defaultSleepCalls, 3)
    })

    it('throws on invalid REST JSON', async () => {
      await assert.rejects(
        () =>
          getLatestRelease(
            'cli-v',
            repo,
            {},
            {
              request: async () => makeResponse('{invalid-json'),
              retryBaseDelayMs: 0,
              sleep: async () => {},
            },
          ),
        /Failed to parse vowen\/tools releases response/,
      )
    })

    it('falls back to GraphQL when REST returns empty body or non-array', async () => {
      const request = async (url: string) => {
        if (url.endsWith('/graphql')) {
          return makeResponse(
            JSON.stringify({
              data: {
                repository: {
                  releases: {
                    nodes: [
                      {
                        publishedAt: '2025-04-01T00:00:00Z',
                        releaseAssets: { nodes: [{ name: 'cli.tgz' }] },
                        tagName: 'cli-v4.0.0',
                      },
                      {},
                    ],
                  },
                },
              },
            }),
          )
        }
        return makeResponse('')
      }

      assert.equal(
        await getLatestRelease('cli-v', repo, {}, { request }),
        'cli-v4.0.0',
      )

      // Non-array REST response + GraphQL empty repository
      assert.equal(
        await getLatestRelease(
          'cli-v',
          repo,
          {},
          {
            request: async url =>
              url.endsWith('/graphql')
                ? makeResponse(JSON.stringify({ data: {} }))
                : makeResponse('{}'),
          },
        ),
        undefined,
      )
    })

    it('handles GraphQL errors with and without nothrow', async () => {
      const makeFallbackFailure =
        (graphqlResponse: GithubReleaseResponse) => async (url: string) =>
          url.endsWith('/graphql') ? graphqlResponse : makeResponse('[]')

      assert.equal(
        await getLatestRelease(
          'cli-v',
          repo,
          { nothrow: true },
          { request: makeFallbackFailure(makeResponse('', { status: 502 })) },
        ),
        undefined,
      )

      await assert.rejects(
        () =>
          getLatestRelease(
            'cli-v',
            repo,
            {},
            {
              request: makeFallbackFailure(makeResponse('', { status: 502 })),
              retryBaseDelayMs: 0,
              sleep: async () => {},
            },
          ),
        error => {
          assert.match(
            (error as Error).message,
            /both REST and GraphQL backends degraded/,
          )
          assert.match(
            ((error as Error).cause as Error).message,
            /Failed to fetch vowen\/tools releases \(GraphQL\): 502/,
          )
          return true
        },
      )

      await assert.rejects(
        () =>
          getLatestRelease(
            'cli-v',
            repo,
            {},
            {
              request: makeFallbackFailure(makeResponse('not-json')),
              retryBaseDelayMs: 0,
              sleep: async () => {},
            },
          ),
        error => {
          assert.match(
            ((error as Error).cause as Error).message,
            /Failed to parse GitHub GraphQL response for vowen\/tools releases/,
          )
          return true
        },
      )

      await assert.rejects(
        () =>
          getLatestRelease(
            'cli-v',
            repo,
            {},
            {
              request: makeFallbackFailure(
                makeResponse(
                  JSON.stringify({ errors: [{ message: 'rate limited' }] }),
                ),
              ),
              retryBaseDelayMs: 0,
              sleep: async () => {},
            },
          ),
        error => {
          assert.match(
            ((error as Error).cause as Error).message,
            /GraphQL repository\.releases\(vowen\/tools\) returned errors: rate limited/,
          )
          return true
        },
      )
    })
  })

  describe('getReleaseAssetUrl', () => {
    const repo = { owner: 'vowen', repo: 'tools' }

    it('returns asset download URL from REST and handles missing asset', async () => {
      const request = async () =>
        makeResponse(
          JSON.stringify({
            assets: [
              {
                browser_download_url: 'https://example.com/a.tar.gz',
                name: 'a.tar.gz',
              },
            ],
          }),
        )

      assert.equal(
        await getReleaseAssetUrl('v1.0.0', 'a.tar.gz', repo, {}, { request }),
        'https://example.com/a.tar.gz',
      )
      assert.equal(
        await getReleaseAssetUrl(
          'v1.0.0',
          'missing.tar.gz',
          repo,
          { nothrow: true },
          { request },
        ),
        undefined,
      )
      await assert.rejects(
        () =>
          getReleaseAssetUrl('v1.0.0', 'missing.tar.gz', repo, {}, { request }),
        /Asset missing\.tar\.gz not found in release v1\.0\.0/,
      )
    })

    it('throws on REST error status, invalid JSON, and non-array assets', async () => {
      const noSleep = { retryBaseDelayMs: 0, sleep: async () => {} }

      await assert.rejects(
        () =>
          getReleaseAssetUrl(
            'v1.0.0',
            'a.tar.gz',
            repo,
            {},
            {
              ...noSleep,
              request: async () => makeResponse('', { status: 404 }),
            },
          ),
        /Failed to fetch vowen\/tools release v1\.0\.0: 404/,
      )

      await assert.rejects(
        () =>
          getReleaseAssetUrl(
            'v1.0.0',
            'a.tar.gz',
            repo,
            {},
            { ...noSleep, request: async () => makeResponse('{bad') },
          ),
        /Failed to parse vowen\/tools release v1\.0\.0 response/,
      )

      await assert.rejects(
        () =>
          getReleaseAssetUrl(
            'v1.0.0',
            'a.tar.gz',
            repo,
            {},
            { ...noSleep, request: async () => makeResponse('{}') },
          ),
        /Release v1\.0\.0 has no assets in vowen\/tools/,
      )
    })

    it('falls back to GraphQL when REST body is empty', async () => {
      const noSleep = { retryBaseDelayMs: 0, sleep: async () => {} }

      assert.equal(
        await getReleaseAssetUrl(
          'v1.0.0',
          'b.tar.gz',
          repo,
          {},
          {
            request: async url =>
              url.endsWith('/graphql')
                ? makeResponse(
                    JSON.stringify({
                      data: {
                        repository: {
                          release: {
                            releaseAssets: {
                              nodes: [
                                {
                                  downloadUrl: 'https://example.com/b.tar.gz',
                                  name: 'b.tar.gz',
                                },
                              ],
                            },
                          },
                        },
                      },
                    }),
                  )
                : makeResponse(''),
          },
        ),
        'https://example.com/b.tar.gz',
      )

      // Release exists in GraphQL without releaseAssets field
      assert.equal(
        await getReleaseAssetUrl(
          'v1.0.0',
          'b.tar.gz',
          repo,
          { nothrow: true },
          {
            request: async url =>
              url.endsWith('/graphql')
                ? makeResponse(
                    JSON.stringify({ data: { repository: { release: {} } } }),
                  )
                : makeResponse(''),
          },
        ),
        undefined,
      )

      // Release missing in GraphQL (null)
      const nullReleaseRequest = async (url: string) =>
        url.endsWith('/graphql')
          ? makeResponse(
              JSON.stringify({ data: { repository: { release: null } } }),
            )
          : makeResponse('')

      assert.equal(
        await getReleaseAssetUrl(
          'v1.0.0',
          'b.tar.gz',
          repo,
          { nothrow: true },
          { request: nullReleaseRequest },
        ),
        undefined,
      )
      await assert.rejects(
        () =>
          getReleaseAssetUrl(
            'v1.0.0',
            'b.tar.gz',
            repo,
            {},
            { ...noSleep, request: nullReleaseRequest },
          ),
        /Release v1\.0\.0 not found in vowen\/tools/,
      )

      // GraphQL failures with tagged operation error formatting
      const makeTaggedFailure =
        (graphqlResponse: GithubReleaseResponse) => async (url: string) =>
          url.endsWith('/graphql') ? graphqlResponse : makeResponse('')

      assert.equal(
        await getReleaseAssetUrl(
          'v1.0.0',
          'b.tar.gz',
          repo,
          { nothrow: true },
          {
            request: makeTaggedFailure(
              makeResponse('', { status: 500, statusText: 'Bad Gateway' }),
            ),
          },
        ),
        undefined,
      )

      await assert.rejects(
        () =>
          getReleaseAssetUrl(
            'v1.0.0',
            'b.tar.gz',
            repo,
            {},
            {
              ...noSleep,
              request: makeTaggedFailure(
                makeResponse('', { status: 500, statusText: 'Bad Gateway' }),
              ),
            },
          ),
        error => {
          assert.match(
            ((error as Error).cause as Error).message,
            /Failed to fetch vowen\/tools release v1\.0\.0 \(GraphQL\): 500 Bad Gateway/,
          )
          return true
        },
      )

      await assert.rejects(
        () =>
          getReleaseAssetUrl(
            'v1.0.0',
            'b.tar.gz',
            repo,
            {},
            {
              ...noSleep,
              request: makeTaggedFailure(makeResponse('bad-json')),
            },
          ),
        error => {
          assert.match(
            ((error as Error).cause as Error).message,
            /Failed to parse vowen\/tools release v1\.0\.0 response \(GraphQL\)/,
          )
          return true
        },
      )

      await assert.rejects(
        () =>
          getReleaseAssetUrl(
            'v1.0.0',
            'b.tar.gz',
            repo,
            {},
            {
              ...noSleep,
              request: makeTaggedFailure(
                makeResponse(
                  JSON.stringify({ errors: [{ message: 'forbidden' }] }),
                ),
              ),
            },
          ),
        error => {
          assert.match(
            ((error as Error).cause as Error).message,
            /GraphQL repository\.release\(vowen\/tools, v1\.0\.0\) returned errors: forbidden/,
          )
          return true
        },
      )
    })
  })

  describe('downloadReleaseAsset', () => {
    const repo = { owner: 'vowen', repo: 'tools' }

    it('resolves the asset URL and delegates to downloadReleaseChecksumAsset', async () => {
      installHttpMocks(() => ({
        chunks: [
          Buffer.from(
            JSON.stringify({
              assets: [
                {
                  browser_download_url: 'https://downloads.example.com/cli.tgz',
                  name: 'cli.tgz',
                },
              ],
            }),
          ),
        ],
        statusCode: 200,
      }))

      const outputPath = path.join(os.tmpdir(), 'cli.tgz')
      await downloadReleaseAsset('v1.0.0', 'cli.tgz', outputPath, repo)

      assert.deepEqual(mockState.downloadCalls, [
        {
          options: { retries: 2, retryDelay: 5000 },
          outputPath,
          url: 'https://downloads.example.com/cli.tgz',
        },
      ])
    })

    it('throws when the resolved asset download URL is empty', async () => {
      installHttpMocks(() => ({
        chunks: [
          Buffer.from(
            JSON.stringify({
              assets: [{ browser_download_url: '', name: 'cli.tgz' }],
            }),
          ),
        ],
        statusCode: 200,
      }))

      await assert.rejects(
        () =>
          downloadReleaseAsset(
            'v1.0.0',
            'cli.tgz',
            path.join(os.tmpdir(), 'cli.tgz'),
            repo,
          ),
        /Asset cli\.tgz not found in release v1\.0\.0/,
      )
    })
  })
})
