import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import test from 'node:test'

interface DownloadMockState {
  failSafeDelete: boolean
  mockAttempt:
    | ((
        url: string,
        options: Record<string, unknown>,
      ) => Promise<Record<string, unknown>>)
    | null
  randomHex: string | null
  sleepCalls: number[]
}

const STATE_KEY = Symbol.for('vowen.test.setupSecurityHttpDownloadMocks')
const mockState: DownloadMockState = {
  failSafeDelete: false,
  mockAttempt: null,
  randomHex: null,
  sleepCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[STATE_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:download-safe-delete') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { safeDelete as realSafeDelete } from '${new URL('../../../../../../../.vowen/scripts/fs/safe.mts', import.meta.url).href}'
          const state = globalThis[Symbol.for('vowen.test.setupSecurityHttpDownloadMocks')]
          export async function safeDelete(target, options) {
            if (state.failSafeDelete) {
              throw new Error('mock safeDelete failure')
            }
            return realSafeDelete(target, options)
          }
        `,
      }
    }
    if (url === 'mock:download-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import {
            getCrypto as realGetCrypto,
            getFs as realGetFs,
          } from '${new URL('../../../../../../../packages/pasta/src/http-request/shared.mts', import.meta.url).href}'
          const state = globalThis[Symbol.for('vowen.test.setupSecurityHttpDownloadMocks')]
          export function getCrypto() {
            const real = realGetCrypto()
            if (!state.randomHex) {
              return real
            }
            return {
              ...real,
              randomBytes(size) {
                if (state.randomHex) {
                  return Buffer.from(state.randomHex, 'hex').subarray(0, size)
                }
                return real.randomBytes(size)
              },
            }
          }
          export function getFs() {
            return realGetFs()
          }
        `,
      }
    }
    if (url === 'mock:download-timers') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupSecurityHttpDownloadMocks')]
          export function getNodeTimersPromises() {
            return {
              async setTimeout(ms) {
                state.sleepCalls.push(ms)
                await new Promise(resolve => setTimeout(resolve, 10))
              },
            }
          }
        `,
      }
    }
    if (url === 'mock:download-request') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.setupSecurityHttpDownloadMocks')]
          export async function httpRequestAttempt(url, options) {
            if (state.mockAttempt) {
              return state.mockAttempt(url, options)
            }
            throw new Error('mockAttempt not configured for ' + url)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/setup/security/lib/http/download.mts',
      )
    ) {
      if (specifier === '../../../../fs/safe.mts') {
        return { shortCircuit: true, url: 'mock:download-safe-delete' }
      }
      if (
        specifier ===
        '../../../../../../packages/pasta/src/http-request/shared.mts'
      ) {
        return { shortCircuit: true, url: 'mock:download-shared' }
      }
      if (
        specifier ===
        '../../../../../../packages/pasta/src/node/timers/promises.mts'
      ) {
        return { shortCircuit: true, url: 'mock:download-timers' }
      }
      if (specifier === './request.mts') {
        return { shortCircuit: true, url: 'mock:download-request' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { httpDownload, httpDownloadAttempt } =
  await import('../../../../../../../.vowen/scripts/setup/security/lib/http/download.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[STATE_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.failSafeDelete = false
  mockState.mockAttempt = null
  mockState.randomHex = null
  mockState.sleepCalls.length = 0
}

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-http-download-'))
  t.after(() => {
    resetMocks()
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function sha256Hex(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex')
}

function sha512Sri(content: string | Buffer): string {
  return `sha512-${createHash('sha512').update(content).digest('base64')}`
}

function streamResponse(
  chunks: Array<string | Buffer>,
  headers: Record<string, string> = {},
): Record<string, unknown> {
  const rawResponse = new PassThrough()
  queueMicrotask(() => {
    for (const chunk of chunks) {
      rawResponse.write(chunk)
    }
    rawResponse.end()
  })
  return {
    headers,
    ok: true,
    rawResponse,
    status: 200,
    statusText: 'OK',
  }
}

test('httpDownload downloads, verifies sha256 & integrity, logs progress, and removes stale temp files', async t => {
  resetMocks()
  const dir = makeTempDir(t)
  const payload = 'hello download world!'
  const destPath = path.join(dir, 'artifact.bin')

  mockState.randomHex = 'aabbccddeeff'
  const staleTemp = `${destPath}.aabbccddeeff.download`
  writeFileSync(staleTemp, 'stale data')

  mockState.mockAttempt = async () =>
    streamResponse(
      [payload.slice(0, 5), payload.slice(5, 12), payload.slice(12)],
      { 'content-length': String(payload.length) },
    )

  const logs: string[] = []
  const result = await httpDownload('https://example.invalid/file', destPath, {
    integrity: sha512Sri(payload),
    logger: {
      log(msg: unknown) {
        logs.push(String(msg))
      },
    } as never,
    progressInterval: 20,
    sha256: sha256Hex(payload).toUpperCase(),
  })

  assert.equal(result.ok, true)
  assert.equal(result.path, destPath)
  assert.equal(result.size, payload.length)
  assert.equal(result.sha256, sha256Hex(payload))
  assert.equal(result.integrity, sha512Sri(payload))
  assert.equal(readFileSync(destPath, 'utf8'), payload)
  assert.equal(existsSync(staleTemp), false)
  assert.ok(logs.some(line => line.includes('Progress:')))
})

test('httpDownload invokes custom onProgress and handles logger progress throttling', async t => {
  resetMocks()
  const dir = makeTempDir(t)

  mockState.mockAttempt = async () =>
    streamResponse(['ab', 'cd'], { 'content-length': '4' })

  const progressCalls: Array<[number, number]> = []
  const dest1 = path.join(dir, 'with-progress.bin')
  await httpDownload('https://example.invalid/data', dest1, {
    onProgress: (downloaded, total) => progressCalls.push([downloaded, total]),
  })
  assert.deepEqual(progressCalls, [
    [2, 4],
    [4, 4],
  ])

  const logs: string[] = []
  const dest2 = path.join(dir, 'logger-throttle.bin')
  mockState.mockAttempt = async () =>
    streamResponse(['a', 'b', 'c', 'd'], { 'content-length': '4' })
  await httpDownload('https://example.invalid/throttle', dest2, {
    logger: {
      log(msg: unknown) {
        logs.push(String(msg))
      },
    } as never,
    progressInterval: 50,
  })
  assert.equal(readFileSync(dest2, 'utf8'), 'abcd')
  assert.equal(logs.length, 2)
})

test('httpDownload rejects on sha256 length/value mismatch and integrity length/value mismatch', async t => {
  resetMocks()
  const dir = makeTempDir(t)
  const payload = 'verify-me'
  mockState.mockAttempt = async () =>
    streamResponse([payload], { 'content-length': String(payload.length) })

  await assert.rejects(
    () =>
      httpDownload(
        'https://example.invalid/a',
        path.join(dir, 'bad-sha-len.bin'),
        {
          sha256: 'deadbeef',
        },
      ),
    /Checksum verification failed/,
  )

  await assert.rejects(
    () =>
      httpDownload(
        'https://example.invalid/b',
        path.join(dir, 'bad-sha-val.bin'),
        {
          sha256: '0'.repeat(64),
        },
      ),
    /Checksum verification failed/,
  )

  await assert.rejects(
    () =>
      httpDownload(
        'https://example.invalid/c',
        path.join(dir, 'bad-sri-len.bin'),
        {
          integrity: 'sha512-short',
        },
      ),
    /Integrity verification failed/,
  )

  const validSri = sha512Sri(payload)
  const flipped =
    validSri.slice(0, -2) + (validSri.endsWith('A=') ? 'B=' : 'A=')
  await assert.rejects(
    () =>
      httpDownload(
        'https://example.invalid/d',
        path.join(dir, 'bad-sri-val.bin'),
        {
          integrity: flipped,
        },
      ),
    /Integrity verification failed/,
  )

  assert.deepEqual(
    readdirSync(dir).filter(name => name.endsWith('.download')),
    [],
  )
})

test('httpDownload retries with exponential backoff and cleans temp files between attempts', async t => {
  resetMocks()
  const dir = makeTempDir(t)
  const destPath = path.join(dir, 'retried.bin')

  let calls = 0
  mockState.mockAttempt = async () => {
    calls += 1
    if (calls < 3) {
      return {
        headers: {},
        ok: false,
        status: 503,
        statusText: 'Service Unavailable',
      }
    }
    return streamResponse(['success'], { 'content-length': '7' })
  }

  const result = await httpDownload('https://example.invalid/retry', destPath, {
    retries: 2,
    retryDelay: 50,
  })
  assert.equal(result.size, 7)
  assert.equal(readFileSync(destPath, 'utf8'), 'success')
  assert.deepEqual(mockState.sleepCalls, [50, 100])
})

test('httpDownload cleans temp file on failed retry attempt and throws fallback error when retries < 0', async t => {
  resetMocks()
  const dir = makeTempDir(t)
  const destPath = path.join(dir, 'retry-stream-fail.bin')

  let attemptCount = 0
  mockState.mockAttempt = async () => {
    attemptCount += 1
    const rawResponse = new PassThrough()
    queueMicrotask(() => {
      rawResponse.write('abc')
      if (attemptCount === 1) {
        rawResponse.destroy(new Error('mid-stream failure'))
      } else {
        rawResponse.end()
      }
    })
    return {
      headers: { 'content-length': '3' },
      ok: true,
      rawResponse,
      status: 200,
      statusText: 'OK',
    }
  }

  const okRes = await httpDownload('https://example.invalid/x', destPath, {
    retries: 1,
    retryDelay: 25,
  })
  assert.equal(okRes.size, 3)
  assert.equal(readFileSync(destPath, 'utf8'), 'abc')
  assert.deepEqual(mockState.sleepCalls, [25])

  await assert.rejects(
    () =>
      httpDownload('https://example.invalid/x', path.join(dir, 'never.bin'), {
        retries: -1,
      }),
    /Download failed after retries/,
  )
})

test('httpDownload removes tempPath in catch block when rename fails after write', async t => {
  resetMocks()
  const dir = makeTempDir(t)
  const destDir = mkdtempSync(path.join(dir, 'target-dir-'))

  mockState.mockAttempt = async () =>
    streamResponse(['data'], { 'content-length': '4' })

  await assert.rejects(() =>
    httpDownload('https://example.invalid/file', destDir),
  )
  assert.deepEqual(
    readdirSync(dir).filter(name => name.endsWith('.download')),
    [],
  )
})

test('httpDownloadAttempt handles non-ok HTTP status, missing rawResponse, custom createWriteStream, fileStream error, and res error', async t => {
  resetMocks()
  const dir = makeTempDir(t)

  // 1. Non-ok HTTP status throws HttpResponseError
  mockState.mockAttempt = async () => ({
    headers: {},
    ok: false,
    status: 404,
    statusText: 'Not Found',
  })
  await assert.rejects(
    () =>
      httpDownloadAttempt(
        'https://example.invalid/404',
        path.join(dir, '404.bin'),
        {},
      ),
    /Download failed: HTTP 404/,
  )

  // 2. Missing rawResponse throws defensive error
  mockState.mockAttempt = async () => ({
    headers: {},
    ok: true,
    rawResponse: undefined,
    status: 200,
    statusText: 'OK',
  })
  await assert.rejects(
    () =>
      httpDownloadAttempt(
        'https://example.invalid/x',
        path.join(dir, 'x.bin'),
        {},
      ),
    /Stream response missing rawResponse/,
  )

  // 3. Custom createWriteStream receives size when content-length is valid
  const customSizes: number[] = []
  const customDest = path.join(dir, 'custom.bin')
  mockState.mockAttempt = async () =>
    streamResponse(['12345'], { 'content-length': '5' })
  const customChunks: Buffer[] = []
  const customResult = await httpDownloadAttempt(
    'https://example.invalid/custom',
    customDest,
    {
      createWriteStream: (_p, opts) => {
        if (opts?.size !== undefined) {
          customSizes.push(opts.size)
        }
        return new Writable({
          write(chunk, _enc, cb) {
            customChunks.push(Buffer.from(chunk))
            cb()
          },
        })
      },
    },
  )
  assert.deepEqual(customSizes, [5])
  assert.equal(Buffer.concat(customChunks).toString(), '12345')
  assert.equal(customResult.size, 5)

  // 4. fileStream error triggers unpipe/destroy/cleanupPartial (even if safeDelete fails)
  mockState.failSafeDelete = true
  mockState.mockAttempt = async () => {
    const rawResponse = new PassThrough()
    queueMicrotask(() => {
      rawResponse.write('chunk')
    })
    return {
      headers: { 'content-length': '5' },
      ok: true,
      rawResponse,
      status: 200,
      statusText: 'OK',
    }
  }
  await assert.rejects(
    () =>
      httpDownloadAttempt(
        'https://example.invalid/err',
        path.join(dir, 'err.bin'),
        {
          createWriteStream: () =>
            new Writable({
              write(_chunk, _enc, cb) {
                cb(new Error('disk full'))
              },
            }),
        },
      ),
    /Failed to write file: disk full/,
  )

  // 5. res.on('error') rejects cleanly
  mockState.failSafeDelete = false
  mockState.mockAttempt = async () => {
    const rawResponse = new PassThrough()
    queueMicrotask(() => {
      rawResponse.destroy(new Error('socket reset'))
    })
    return {
      headers: { 'content-length': 'invalid' },
      ok: true,
      rawResponse,
      status: 200,
      statusText: 'OK',
    }
  }
  await assert.rejects(
    () =>
      httpDownloadAttempt(
        'https://example.invalid/res-err',
        path.join(dir, 'res-err.bin'),
        {},
      ),
    /socket reset/,
  )

  // Allow fire-and-forget cleanupPartial microtasks to settle before dir cleanup
  await new Promise(resolve => setTimeout(resolve, 20))
})
