import assert from 'node:assert/strict'
import * as nodeCrypto from 'node:crypto'
import * as nodeFs from 'node:fs'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type { safeDelete } from '../../../../../.vowen/scripts/fs/safe.mts'
import type { HttpRequestOptions } from '../../../../../.vowen/scripts/http-request/request-types.mts'
import type { HttpResponse } from '../../../../../.vowen/scripts/http-request/response-types.mts'
import { HttpResponseError } from '../../../../../.vowen/scripts/http-request/response-types.mts'

interface MockRequestCall {
  options: HttpRequestOptions
  url: string
}

interface MockState {
  cryptoOverride: Partial<typeof nodeCrypto> | undefined
  delays: number[]
  fsOverride: Partial<typeof nodeFs> | undefined
  requestCalls: MockRequestCall[]
  requestImpl: (
    url: string,
    options: HttpRequestOptions,
  ) => Promise<HttpResponse>
  safeDeleteOverride: typeof safeDelete | undefined
}

const DOWNLOAD_URL = new URL(
  '../../../../../.vowen/scripts/http-request/download/download.mts',
  import.meta.url,
).href
const MOCK_KEY = Symbol.for('vowen.httpDownload.test.mockState')

const mockState: MockState = {
  cryptoOverride: undefined,
  delays: [],
  fsOverride: undefined,
  requestCalls: [],
  requestImpl: async () => {
    throw new Error('requestImpl not configured')
  },
  safeDeleteOverride: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const MOCK_REQUEST_URL = `${pathToFileURL(new URL('../../../../../.vowen/scripts/http-request/request.mts', import.meta.url).pathname).href}?vowen-download-request-mock`
const MOCK_SHARED_URL = `${pathToFileURL(new URL('../../../../../.vowen/scripts/http-request/shared.mts', import.meta.url).pathname).href}?vowen-download-shared-mock`
const MOCK_SAFE_URL = `${pathToFileURL(new URL('../../../../../.vowen/scripts/fs/safe.mts', import.meta.url).pathname).href}?vowen-download-safe-mock`
const MOCK_TIMERS_URL = 'mock:node-timers-promises-vowen-download'

const REAL_SHARED_URL = new URL(
  '../../../../../.vowen/scripts/http-request/shared.mts',
  import.meta.url,
).href
const REAL_SAFE_URL = new URL(
  '../../../../../.vowen/scripts/fs/safe.mts',
  import.meta.url,
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === DOWNLOAD_URL) {
      if (specifier === '../request.mts') {
        return { shortCircuit: true, url: MOCK_REQUEST_URL }
      }
      if (specifier === '../shared.mts') {
        return { shortCircuit: true, url: MOCK_SHARED_URL }
      }
      if (specifier === '../../fs/safe.mts') {
        return { shortCircuit: true, url: MOCK_SAFE_URL }
      }
      if (specifier === 'node:timers/promises') {
        return { shortCircuit: true, url: MOCK_TIMERS_URL }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === MOCK_REQUEST_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const state = globalThis[Symbol.for('vowen.httpDownload.test.mockState')]
export async function httpRequestAttempt(url, options) {
  state.requestCalls.push({ url, options })
  return await state.requestImpl(url, options)
}
`,
      }
    }
    if (url === MOCK_SHARED_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
import * as realShared from ${JSON.stringify(REAL_SHARED_URL)}
const state = globalThis[Symbol.for('vowen.httpDownload.test.mockState')]
export function getCrypto() {
  const base = realShared.getCrypto()
  return state.cryptoOverride ? { ...base, ...state.cryptoOverride } : base
}
export function getFs() {
  const base = realShared.getFs()
  return state.fsOverride ? { ...base, ...state.fsOverride } : base
}
`,
      }
    }
    if (url === MOCK_SAFE_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
import { safeDelete as realSafeDelete } from ${JSON.stringify(REAL_SAFE_URL)}
const state = globalThis[Symbol.for('vowen.httpDownload.test.mockState')]
export async function safeDelete(target, options) {
  const fn = state.safeDeleteOverride ?? realSafeDelete
  return await fn(target, options)
}
`,
      }
    }
    if (url === MOCK_TIMERS_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const state = globalThis[Symbol.for('vowen.httpDownload.test.mockState')]
export async function setTimeout(ms) {
  state.delays.push(ms)
}
`,
      }
    }
    return nextLoad(url, context)
  },
})

const { httpDownload, httpDownloadAttempt } =
  await import('../../../../../.vowen/scripts/http-request/download/download.mts')

function resetMocks(): void {
  mockState.cryptoOverride = undefined
  mockState.delays.length = 0
  mockState.fsOverride = undefined
  mockState.requestCalls.length = 0
  mockState.safeDeleteOverride = undefined
}

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-http-download-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function createStreamResponse(
  chunks: Array<Buffer | string>,
  overrides: Partial<HttpResponse> & {
    rawStream?: PassThrough | undefined
  } = {},
): HttpResponse {
  const raw = overrides.rawStream ?? new PassThrough()
  const totalBytes = chunks.reduce(
    (sum, chunk) => sum + Buffer.byteLength(chunk),
    0,
  )
  queueMicrotask(() => {
    for (const chunk of chunks) {
      raw.write(chunk)
    }
    raw.end()
  })
  return {
    arrayBuffer: () => new ArrayBuffer(0),
    body: Buffer.alloc(0),
    headers: { 'content-length': String(totalBytes) },
    json: () => ({}),
    ok: true,
    rawResponse: raw as unknown as HttpResponse['rawResponse'],
    status: 200,
    statusText: 'OK',
    text: () => '',
    ...overrides,
  }
}

function expectedDigests(data: Buffer): { integrity: string; sha256: string } {
  return {
    integrity: `sha512-${nodeCrypto.createHash('sha512').update(data).digest('base64')}`,
    sha256: nodeCrypto.createHash('sha256').update(data).digest('hex'),
  }
}

test('httpDownloadAttempt streams response, computes digests, and reports progress', async t => {
  resetMocks()
  const dir = makeTempDir(t)
  const destPath = path.join(dir, 'asset.bin')
  const payload = Buffer.from('hello world!', 'utf8')
  const progressEvents: Array<[number, number]> = []

  mockState.requestImpl = async () =>
    createStreamResponse(['hello ', 'world!'], {
      headers: { 'content-length': String(payload.length), 'x-test': '1' },
      status: 206,
      statusText: 'Partial Content',
    })

  const result = await httpDownloadAttempt(
    'https://example.test/asset.bin',
    destPath,
    {
      ca: ['ca-pem'],
      followRedirects: false,
      headers: { 'X-Custom': 'yes' },
      maxRedirects: 2,
      onProgress: (downloaded, total) => {
        progressEvents.push([downloaded, total])
      },
      timeout: 45_000,
    },
  )

  assert.equal(mockState.requestCalls.length, 1)
  assert.equal(mockState.requestCalls[0]?.url, 'https://example.test/asset.bin')
  assert.deepEqual(mockState.requestCalls[0]?.options, {
    ca: ['ca-pem'],
    followRedirects: false,
    headers: { 'X-Custom': 'yes' },
    maxRedirects: 2,
    method: 'GET',
    stream: true,
    timeout: 45_000,
  })

  const digests = expectedDigests(payload)
  assert.deepEqual(result, {
    headers: { 'content-length': String(payload.length), 'x-test': '1' },
    integrity: digests.integrity,
    ok: true,
    path: destPath,
    sha256: digests.sha256,
    size: payload.length,
    status: 206,
    statusText: 'Partial Content',
  })
  assert.deepEqual(progressEvents, [
    [6, 12],
    [12, 12],
  ])
  assert.deepEqual(readFileSync(destPath), payload)
})

test('httpDownloadAttempt uses createWriteStream factory only when content-length is valid', async t => {
  resetMocks()
  const dir = makeTempDir(t)
  const factoryPath = path.join(dir, 'via-factory.bin')
  const seenFactoryCalls: Array<{ path: string; size: number }> = []
  const chunksWritten: Buffer[] = []

  mockState.requestImpl = async () =>
    createStreamResponse(['abc', 'def'], {
      headers: { 'content-length': '6' },
    })

  const customResult = await httpDownloadAttempt(
    'https://example.test/factory',
    factoryPath,
    {
      createWriteStream: (targetPath, opts) => {
        seenFactoryCalls.push({ path: targetPath, size: opts.size })
        return new Writable({
          write(chunk, _encoding, cb) {
            chunksWritten.push(Buffer.from(chunk))
            cb()
          },
        })
      },
    },
  )

  assert.deepEqual(seenFactoryCalls, [{ path: factoryPath, size: 6 }])
  assert.equal(Buffer.concat(chunksWritten).toString('utf8'), 'abcdef')
  assert.equal(customResult.size, 6)

  // Missing / non-string / negative content-length falls back to regular file writer and skips onProgress
  const fallbackCases = [
    {},
    { 'content-length': ['5'] },
    { 'content-length': '-1' },
  ]
  for (const [idx, headers] of fallbackCases.entries()) {
    const dest = path.join(dir, `fallback-${idx}.bin`)
    let factoryCalled = false
    let progressCalled = false
    mockState.requestImpl = async () =>
      createStreamResponse(['data'], { headers })

    const res = await httpDownloadAttempt(
      'https://example.test/fallback',
      dest,
      {
        createWriteStream: () => {
          factoryCalled = true
          return new PassThrough()
        },
        onProgress: () => {
          progressCalled = true
        },
      },
    )
    assert.equal(factoryCalled, false)
    assert.equal(progressCalled, false)
    assert.equal(res.size, 4)
    assert.equal(readFileSync(dest, 'utf8'), 'data')
  }

  // Zero content-length uses factory with size 0 while skipping onProgress
  let zeroSizeSeen: number | undefined
  let zeroProgressCalled = false
  mockState.requestImpl = async () =>
    createStreamResponse(['z'], { headers: { 'content-length': '0' } })
  await httpDownloadAttempt(
    'https://example.test/zero-length',
    path.join(dir, 'zero.bin'),
    {
      createWriteStream: (_p, opts) => {
        zeroSizeSeen = opts.size
        return new PassThrough()
      },
      onProgress: () => {
        zeroProgressCalled = true
      },
    },
  )
  assert.equal(zeroSizeSeen, 0)
  assert.equal(zeroProgressCalled, false)
})

test('httpDownloadAttempt throws HttpResponseError on non-ok and Error when rawResponse missing', async t => {
  resetMocks()
  const dir = makeTempDir(t)
  const dest = path.join(dir, 'fail.bin')

  const badResponse: HttpResponse = {
    arrayBuffer: () => new ArrayBuffer(0),
    body: Buffer.alloc(0),
    headers: {},
    json: () => ({}),
    ok: false,
    status: 502,
    statusText: 'Bad Gateway',
    text: () => '',
  }
  mockState.requestImpl = async () => badResponse

  await assert.rejects(
    () => httpDownloadAttempt('https://example.test/bad', dest, {}),
    err =>
      err instanceof HttpResponseError &&
      err.response === badResponse &&
      err.message === 'Download failed: HTTP 502 Bad Gateway',
  )

  mockState.requestImpl = async () => ({
    ...badResponse,
    ok: true,
    rawResponse: undefined,
    status: 200,
    statusText: 'OK',
  })

  await assert.rejects(
    () => httpDownloadAttempt('https://example.test/no-raw', dest, {}),
    err =>
      err instanceof Error &&
      err.message === 'Stream response missing rawResponse',
  )
})

test('httpDownloadAttempt cleans up and rejects on fileStream error, res error, and safeDelete failure', async t => {
  resetMocks()
  const dir = makeTempDir(t)

  // 1) Destination write stream error tears down source, cleans up partial, wraps error
  const dest1 = path.join(dir, 'write-err.bin')
  writeFileSync(dest1, 'partial')
  const raw1 = new PassThrough()
  const writeErr = new Error('ENOSPC: no space left')
  mockState.requestImpl = async () => ({
    arrayBuffer: () => new ArrayBuffer(0),
    body: Buffer.alloc(0),
    headers: { 'content-length': '10' },
    json: () => ({}),
    ok: true,
    rawResponse: raw1 as unknown as HttpResponse['rawResponse'],
    status: 200,
    statusText: 'OK',
    text: () => '',
  })

  const failingWriteStream = new Writable({
    write(_chunk, _enc, cb) {
      cb(writeErr)
    },
  })

  const attempt1 = httpDownloadAttempt(
    'https://example.test/write-err',
    dest1,
    {
      createWriteStream: () => failingWriteStream,
    },
  )
  raw1.write('chunk')

  await assert.rejects(
    () => attempt1,
    err =>
      err instanceof Error &&
      err.message === 'Failed to write file: ENOSPC: no space left' &&
      err.cause === writeErr,
  )
  assert.equal(raw1.destroyed, true)

  // 2) Response stream error destroys fileStream, triggers cleanupPartial, swallows cleanup failure
  const dest2 = path.join(dir, 'res-err.bin')
  const raw2 = new PassThrough()
  const resErr = new Error('socket hang up')
  mockState.safeDeleteOverride = async () => {
    throw new Error('permission denied during cleanup')
  }
  mockState.requestImpl = async () => ({
    arrayBuffer: () => new ArrayBuffer(0),
    body: Buffer.alloc(0),
    headers: { 'content-length': '10' },
    json: () => ({}),
    ok: true,
    rawResponse: raw2 as unknown as HttpResponse['rawResponse'],
    status: 200,
    statusText: 'OK',
    text: () => '',
  })

  const attempt2 = httpDownloadAttempt(
    'https://example.test/res-err',
    dest2,
    {},
  )
  queueMicrotask(() => {
    raw2.destroy(resErr)
  })

  await assert.rejects(
    () => attempt2,
    err => err === resErr,
  )
  // Allow fire-and-forget cleanupPartial microtask to settle cleanly
  await new Promise(resolve => {
    setImmediate(resolve)
  })
})

test('httpDownload downloads atomically, cleans stale temp file, and verifies sha256 and integrity', async t => {
  resetMocks()
  const dir = makeTempDir(t)
  const destPath = path.join(dir, 'final.tar.gz')
  const payload = Buffer.from('verified payload bytes', 'utf8')
  const digests = expectedDigests(payload)

  // Force deterministic temp suffix and pre-create stale temp file
  mockState.cryptoOverride = {
    randomBytes: ((size: number) =>
      Buffer.alloc(size, 0xab)) as unknown as typeof nodeCrypto.randomBytes,
  }
  const expectedTempPath = `${destPath}.${'ab'.repeat(6)}.download`
  writeFileSync(expectedTempPath, 'stale temp bytes')

  mockState.requestImpl = async () => createStreamResponse([payload])

  const result = await httpDownload(
    'https://example.test/final.tar.gz',
    destPath,
    {
      integrity: digests.integrity,
      sha256: digests.sha256.toUpperCase(),
    },
  )

  assert.equal(result.path, destPath)
  assert.equal(result.sha256, digests.sha256)
  assert.equal(result.integrity, digests.integrity)
  assert.deepEqual(readFileSync(destPath), payload)
  assert.equal(nodeFs.existsSync(expectedTempPath), false)
})

test('httpDownload supports onProgress and logger progress callbacks', async t => {
  resetMocks()
  const dir = makeTempDir(t)

  const progressCalls: Array<[number, number]> = []
  mockState.requestImpl = async () =>
    createStreamResponse(['12345', '67890'], {
      headers: { 'content-length': '10' },
    })

  await httpDownload('https://example.test/prog', path.join(dir, 'p1.bin'), {
    onProgress: (downloaded, total) => {
      progressCalls.push([downloaded, total])
    },
  })
  assert.deepEqual(progressCalls, [
    [5, 10],
    [10, 10],
  ])

  const logMessages: string[] = []
  mockState.requestImpl = async () =>
    createStreamResponse(['1', '1234', '56789'], {
      headers: { 'content-length': '10' },
    })

  await httpDownload('https://example.test/log', path.join(dir, 'p2.bin'), {
    logger: {
      log: (msg: string) => {
        logMessages.push(msg)
      },
    } as unknown as NonNullable<Parameters<typeof httpDownload>[2]>['logger'],
    progressInterval: 50,
  })
  assert.equal(logMessages.length, 2)
  assert.ok(logMessages[0]?.includes('50%'))
  assert.ok(logMessages[1]?.includes('100%'))
})

test('httpDownload rejects on sha256 and integrity mismatches (length and content) and removes temp file', async t => {
  resetMocks()
  const dir = makeTempDir(t)
  const payload = Buffer.from('good content', 'utf8')
  const digests = expectedDigests(payload)

  mockState.cryptoOverride = {
    randomBytes: ((size: number) =>
      Buffer.alloc(size, 0xcd)) as unknown as typeof nodeCrypto.randomBytes,
  }

  const dest = path.join(dir, 'mismatch.bin')
  const tempPath = `${dest}.${'cd'.repeat(6)}.download`

  // 1) sha256 length mismatch
  mockState.requestImpl = async () => createStreamResponse([payload])
  await assert.rejects(
    () =>
      httpDownload('https://example.test/len-sha', dest, {
        sha256: 'deadbeef',
      }),
    err =>
      err instanceof Error &&
      err.message.includes('Checksum verification failed'),
  )
  assert.equal(nodeFs.existsSync(tempPath), false)
  assert.equal(nodeFs.existsSync(dest), false)

  // 2) sha256 same-length content mismatch
  const wrongSha = `${digests.sha256.startsWith('0') ? '1' : '0'}${digests.sha256.slice(1)}`
  mockState.requestImpl = async () => createStreamResponse([payload])
  await assert.rejects(
    () =>
      httpDownload('https://example.test/bad-sha', dest, {
        sha256: wrongSha,
      }),
    err =>
      err instanceof Error &&
      err.message.includes('Checksum verification failed'),
  )
  assert.equal(nodeFs.existsSync(tempPath), false)

  // 3) integrity length mismatch
  mockState.requestImpl = async () => createStreamResponse([payload])
  await assert.rejects(
    () =>
      httpDownload('https://example.test/len-int', dest, {
        integrity: 'sha512-short',
      }),
    err =>
      err instanceof Error &&
      err.message.includes('Integrity verification failed'),
  )
  assert.equal(nodeFs.existsSync(tempPath), false)

  // 4) integrity same-length content mismatch
  const lastChar = digests.integrity.endsWith('A') ? 'B' : 'A'
  const wrongIntegrity = `${digests.integrity.slice(0, -1)}${lastChar}`
  mockState.requestImpl = async () => createStreamResponse([payload])
  await assert.rejects(
    () =>
      httpDownload('https://example.test/bad-int', dest, {
        integrity: wrongIntegrity,
      }),
    err =>
      err instanceof Error &&
      err.message.includes('Integrity verification failed'),
  )
  assert.equal(nodeFs.existsSync(tempPath), false)
})

test('httpDownload retries with exponential backoff, cleans failed temp files, and throws after exhaustion', async t => {
  resetMocks()
  const dir = makeTempDir(t)
  const dest = path.join(dir, 'retry.bin')

  mockState.cryptoOverride = {
    randomBytes: ((size: number) =>
      Buffer.alloc(size, 0xef)) as unknown as typeof nodeCrypto.randomBytes,
  }
  const tempPath = `${dest}.${'ef'.repeat(6)}.download`

  let attemptCount = 0
  mockState.requestImpl = async () => {
    attemptCount++
    if (attemptCount === 1) {
      // Leave a partial temp file on disk so the catch block deletes it before retrying
      writeFileSync(tempPath, 'partial attempt 1')
      throw new Error('transient error 1')
    }
    if (attemptCount === 2) {
      throw new Error('transient error 2')
    }
    return createStreamResponse(['recovered'])
  }

  const res = await httpDownload('https://example.test/retry-ok', dest, {
    retries: 2,
    retryDelay: 100,
  })
  assert.equal(attemptCount, 3)
  assert.deepEqual(mockState.delays, [100, 200])
  assert.equal(nodeFs.existsSync(tempPath), false)
  assert.equal(readFileSync(res.path, 'utf8'), 'recovered')

  // Exhaust retries and verify fallback error when retries < 0
  resetMocks()
  mockState.requestImpl = async () => {
    throw new Error('permanent failure')
  }
  await assert.rejects(
    () =>
      httpDownload('https://example.test/retry-fail', path.join(dir, 'fail'), {
        retries: 1,
        retryDelay: 50,
      }),
    err => err instanceof Error && err.message === 'permanent failure',
  )
  assert.deepEqual(mockState.delays, [50])

  await assert.rejects(
    () =>
      httpDownload(
        'https://example.test/negative-retries',
        path.join(dir, 'neg'),
        {
          retries: -1,
        },
      ),
    err =>
      err instanceof Error && err.message === 'Download failed after retries',
  )
})
