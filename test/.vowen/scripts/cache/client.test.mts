import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { Readable } from 'node:stream'
import test from 'node:test'

import { withEnv } from '../../../../.vowen/scripts/env/rewire.mts'
import type { CacheCompressionMethod } from '../../../../.vowen/scripts/cache/tar-archive.mts'

interface ClientMockState {
  compressionMethod: CacheCompressionMethod
  createdArchivePath: string
  createdArchiveSize: number
  downloadedArgs: Array<{
    url: string
    destPath: string
    options: Record<string, unknown>
  }>
  downloadImpl: (
    url: string,
    destPath: string,
    options: Record<string, unknown>,
  ) => Promise<void>
  extractedArgs: Array<{
    archivePath: string
    method: CacheCompressionMethod
    paths: readonly string[]
  }>
  extractImpl: (
    archivePath: string,
    method: CacheCompressionMethod,
    paths: readonly string[],
  ) => Promise<void>
  httpJsonCalls: Array<{ url: string; options: Record<string, unknown> }>
  httpJsonImpl: (
    url: string,
    options: Record<string, unknown>,
  ) => Promise<unknown>
  httpRequestCalls: Array<{ url: string; options: Record<string, unknown> }>
  httpRequestImpl: (
    url: string,
    options: Record<string, unknown>,
  ) => Promise<unknown>
  removedArchives: string[]
  scratchDir: string
}

const MOCK_KEY = Symbol.for('vowen.test.cacheClientMocks')

const mockState: ClientMockState = {
  compressionMethod: 'gzip',
  createdArchivePath: '',
  createdArchiveSize: 16,
  downloadedArgs: [],
  downloadImpl: async () => {},
  extractedArgs: [],
  extractImpl: async () => {},
  httpJsonCalls: [],
  httpJsonImpl: async () => ({}),
  httpRequestCalls: [],
  httpRequestImpl: async () => ({
    body: Buffer.alloc(0),
    headers: {},
    ok: true,
    status: 200,
    statusText: 'OK',
  }),
  removedArchives: [],
  scratchDir: os.tmpdir(),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cache-http-request') {
      const realHttpUrl = new URL(
        '../../../../.vowen/scripts/http-request.mts',
        import.meta.url,
      ).href
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export {
            httpBytes,
            HttpResponseError,
            httpText,
          } from ${JSON.stringify(realHttpUrl)}
          const state = globalThis[Symbol.for('vowen.test.cacheClientMocks')]
          export async function httpJson(url, options = {}) {
            state.httpJsonCalls.push({ url, options })
            return await state.httpJsonImpl(url, options)
          }
          export async function httpRequest(url, options = {}) {
            state.httpRequestCalls.push({ url, options })
            return await state.httpRequestImpl(url, options)
          }
        `,
      }
    }
    if (url === 'mock:cache-http-download') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cacheClientMocks')]
          export async function httpDownload(url, destPath, options = {}) {
            state.downloadedArgs.push({ url, destPath, options })
            return await state.downloadImpl(url, destPath, options)
          }
        `,
      }
    }
    if (url === 'mock:cache-tar-archive') {
      const realTarUrl = new URL(
        '../../../../.vowen/scripts/cache/tar-archive.mts',
        import.meta.url,
      ).href
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export * from ${JSON.stringify(realTarUrl)}
          const state = globalThis[Symbol.for('vowen.test.cacheClientMocks')]
          export async function detectCompressionMethod() {
            return state.compressionMethod
          }
          export function createCacheScratchDirectory() {
            return state.scratchDir
          }
          export function removeArchiveQuietly(archivePath) {
            state.removedArchives.push(archivePath)
          }
          export async function extractCacheArchive(archivePath, method, paths) {
            state.extractedArgs.push({ archivePath, method, paths })
            return await state.extractImpl(archivePath, method, paths)
          }
          export async function createCacheArchive() {
            return {
              archivePath: state.createdArchivePath,
              sizeBytes: state.createdArchiveSize,
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    const parent = context.parentURL
    if (
      parent?.endsWith('/.vowen/scripts/cache/client.mts') ||
      parent?.endsWith('/.vowen/scripts/cache/twirp.mts')
    ) {
      if (specifier === '../http-request.mts') {
        return { shortCircuit: true, url: 'mock:cache-http-request' }
      }
    }
    if (parent?.endsWith('/.vowen/scripts/cache/client.mts')) {
      if (specifier === '../http-request/download/download.mts') {
        return { shortCircuit: true, url: 'mock:cache-http-download' }
      }
      if (specifier === './tar-archive.mts') {
        return { shortCircuit: true, url: 'mock:cache-tar-archive' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { HttpResponseError } =
  await import('../../../../.vowen/scripts/http-request.mts')
const {
  assertCacheReservationResponse,
  CACHE_KEY_MAX_LENGTH,
  CACHE_KEYS_MAX_COUNT,
  CACHE_SAVE_SKIPPED,
  CACHE_SINGLE_UPLOAD_MAX_BYTES,
  CACHE_UPLOAD_TIMEOUT_MS,
  CACHE_VERSION_SALT,
  cacheVersion,
  isCacheReservationConflictError,
  reserveConflictError,
  restoreCache,
  saveCache,
  uploadCacheArchive,
  validateCacheKey,
  validateCacheKeySet,
  validateCachePaths,
} = await import('../../../../.vowen/scripts/cache/client.mts')
const { readCreateCacheEntryResponse } =
  await import('../../../../.vowen/scripts/cache/twirp.mts')
const { runCacheSave } =
  await import('../../../../.vowen/scripts/cache/save.mts')

function resetMockState() {
  mockState.compressionMethod = 'gzip'
  mockState.createdArchivePath = ''
  mockState.createdArchiveSize = 16
  mockState.downloadedArgs = []
  mockState.downloadImpl = async () => {}
  mockState.extractedArgs = []
  mockState.extractImpl = async () => {}
  mockState.httpJsonCalls = []
  mockState.httpJsonImpl = async () => ({})
  mockState.httpRequestCalls = []
  mockState.httpRequestImpl = async (_url, options) => {
    const body = options['body']
    if (body instanceof Readable) {
      await new Promise<void>((resolve, reject) => {
        body.once('close', resolve)
        body.once('error', reject)
        body.resume()
      })
    }
    return {
      body: Buffer.alloc(0),
      headers: {},
      ok: true,
      status: 200,
      statusText: 'OK',
    }
  }
  mockState.removedArchives = []
  mockState.scratchDir = os.tmpdir()
}

function responseError(status: number, body: unknown) {
  const bytes = Buffer.from(JSON.stringify(body))
  const response = {
    arrayBuffer: () => Uint8Array.from(bytes).buffer,
    body: bytes,
    headers: {},
    json: <T,>() => JSON.parse(bytes.toString('utf8')) as T,
    ok: false,
    status,
    statusText: 'test response',
    text: () => bytes.toString('utf8'),
  }
  return new HttpResponseError(response)
}

function withActionsServiceEnv(
  t: { after(cb: () => void): void },
  url = 'https://results.example.test',
  token = 'runtime-token',
) {
  const prevUrl = process.env['ACTIONS_RESULTS_URL']
  const prevToken = process.env['ACTIONS_RUNTIME_TOKEN']
  process.env['ACTIONS_RESULTS_URL'] = url
  process.env['ACTIONS_RUNTIME_TOKEN'] = token
  t.after(() => {
    if (prevUrl === undefined) {
      delete process.env['ACTIONS_RESULTS_URL']
    } else {
      process.env['ACTIONS_RESULTS_URL'] = prevUrl
    }
    if (prevToken === undefined) {
      delete process.env['ACTIONS_RUNTIME_TOKEN']
    } else {
      process.env['ACTIONS_RUNTIME_TOKEN'] = prevToken
    }
  })
}

test('reservation classifier accepts explicit conflict status or protocol code only', () => {
  assert.equal(isCacheReservationConflictError(responseError(409, {})), true)
  assert.equal(
    isCacheReservationConflictError(
      responseError(400, { code: 'already_exists', msg: 'reserved' }),
    ),
    true,
  )
  assert.equal(
    isCacheReservationConflictError(
      responseError(400, { code: 'aborted', message: 'aborted by peer' }),
    ),
    true,
  )
  assert.equal(
    isCacheReservationConflictError(
      responseError(400, { code: 'permission_denied', msg: 'denied' }),
    ),
    false,
  )
  assert.equal(
    isCacheReservationConflictError(
      responseError(403, { msg: 'cache write denied: policy' }),
    ),
    false,
  )
  assert.equal(
    isCacheReservationConflictError(
      responseError(409, { message: 'cache write denied: policy' }),
    ),
    false,
  )
  assert.equal(isCacheReservationConflictError(responseError(400, null)), false)
  assert.equal(
    isCacheReservationConflictError(responseError(400, ['not-an-object'])),
    false,
  )
  assert.equal(
    isCacheReservationConflictError(
      responseError(400, { code: 409, message: 500 }),
    ),
    false,
  )
  const invalidJsonResponse = new HttpResponseError({
    arrayBuffer: () => new ArrayBuffer(0),
    body: Buffer.from('{bad'),
    headers: {},
    json: () => {
      throw new SyntaxError('Unexpected token')
    },
    ok: false,
    status: 500,
    statusText: 'Bad JSON',
    text: () => '{bad',
  })
  assert.equal(isCacheReservationConflictError(invalidJsonResponse), false)
  assert.equal(
    isCacheReservationConflictError(new Error('network down')),
    false,
  )
})

test('reservation response classifies conflict, denial, unknown failure, and missing URL', () => {
  assert.throws(
    () =>
      assertCacheReservationResponse(
        'key',
        readCreateCacheEntryResponse({ ok: false, code: 'aborted' }),
      ),
    (error: Error) =>
      error.name === 'ReserveCacheError' &&
      error.message.includes('service code aborted'),
  )
  assert.throws(
    () =>
      assertCacheReservationResponse(
        'key',
        readCreateCacheEntryResponse({
          ok: false,
          code: 'already_exists',
          message: 'already reserved',
        }),
      ),
    (error: Error) =>
      error.name === 'ReserveCacheError' &&
      error.message.includes('already reserved'),
  )
  assert.throws(
    () =>
      assertCacheReservationResponse(
        'key',
        readCreateCacheEntryResponse({
          ok: false,
          message: 'cache write denied: token is read only',
        }),
      ),
    (error: Error) =>
      error.name === 'Error' && error.message.startsWith('cache write denied:'),
  )
  assert.throws(
    () =>
      assertCacheReservationResponse(
        'key',
        readCreateCacheEntryResponse({ ok: false, message: 'service failed' }),
      ),
    /service failed/,
  )
  assert.throws(
    () =>
      assertCacheReservationResponse(
        'key',
        readCreateCacheEntryResponse({ ok: true }),
      ),
    /no signed upload URL/,
  )
  assert.throws(
    () =>
      assertCacheReservationResponse(
        'key',
        readCreateCacheEntryResponse({ ok: false }),
      ),
    /ok=false with no detail/,
  )
  assert.doesNotThrow(() =>
    assertCacheReservationResponse(
      'key',
      readCreateCacheEntryResponse({
        ok: true,
        signed_upload_url: 'https://upload.test',
      }),
    ),
  )
})

test('save CLI distinguishes a true conflict from service and network failures', async () => {
  const conflicts: string[] = []
  const conflictCode = await runCacheSave(['--path', 'cache', '--key', 'key'], {
    loadModule: async () => ({
      restoreCache: async () => undefined,
      saveCache: async () => {
        throw reserveConflictError('key', 'HTTP 409')
      },
    }),
    log: message => conflicts.push(message),
  })
  assert.equal(conflictCode, 0)
  assert.match(conflicts[0]!, /already exists/)

  for (const failure of [
    responseError(403, { msg: 'cache write denied: read-only token' }),
    responseError(503, { msg: 'temporarily unavailable' }),
    new Error('network connection failed'),
  ]) {
    const warnings: string[] = []
    const code = await runCacheSave(['--path', 'cache', '--key', 'key'], {
      loadModule: async () => ({
        restoreCache: async () => undefined,
        saveCache: async () => {
          throw failure
        },
      }),
      log: message => warnings.push(message),
    })
    assert.equal(code, 0)
    assert.match(warnings[0]!, /cache save skipped/)
    assert.doesNotMatch(warnings[0]!, /already exists/)
  }
})

test('validateCachePaths rejects empty lists, blank entries, and filesystem roots including symlinks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cache-paths-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.throws(() => validateCachePaths([]), /No cache paths given/)
  assert.throws(() => validateCachePaths(['   ']), /Unsafe cache path/)
  assert.throws(() => validateCachePaths(['/']), /Unsafe cache path/)
  assert.throws(() => validateCachePaths(['C:\\']), /Unsafe cache path/)

  const rootLink = path.join(dir, 'root-link')
  symlinkSync('/', rootLink)
  assert.throws(() => validateCachePaths([rootLink]), /Unsafe cache path/)

  const existingSubdir = path.join(dir, 'existing')
  writeFileSync(existingSubdir, 'ok')
  assert.doesNotThrow(() =>
    validateCachePaths([existingSubdir, path.join(dir, 'not-created-yet')]),
  )
})

test('validateCacheKey and validateCacheKeySet enforce length, comma, and count limits', () => {
  assert.doesNotThrow(() => validateCacheKey('a'.repeat(CACHE_KEY_MAX_LENGTH)))
  assert.throws(
    () => validateCacheKey('a'.repeat(CACHE_KEY_MAX_LENGTH + 1)),
    /The cache key is too long/,
  )
  assert.throws(
    () => validateCacheKey('key,with,comma'),
    /The cache key contains a comma/,
  )

  const maxKeys = Array.from(
    { length: CACHE_KEYS_MAX_COUNT },
    (_, i) => `k-${i}`,
  )
  assert.doesNotThrow(() => validateCacheKeySet(maxKeys))
  assert.throws(
    () => validateCacheKeySet([...maxKeys, 'k-extra']),
    /Too many cache keys/,
  )
  assert.throws(
    () => validateCacheKeySet(['ok-key', 'bad,key']),
    /contains a comma/,
  )
})

test('cacheVersion matches upstream sha256 composition across platforms and options', () => {
  const expectedLinux = crypto
    .createHash('sha256')
    .update(`a|b|${CACHE_VERSION_SALT}`)
    .digest('hex')
  assert.equal(cacheVersion(['a', 'b'], { platform: 'linux' }), expectedLinux)

  const expectedWin = crypto
    .createHash('sha256')
    .update(`a|zstd-without-long|windows-only|${CACHE_VERSION_SALT}`)
    .digest('hex')
  assert.equal(
    cacheVersion(['a'], {
      compressionMethod: 'zstd-without-long',
      platform: 'win32',
    }),
    expectedWin,
  )

  const expectedCrossOs = crypto
    .createHash('sha256')
    .update(`a|zstd-without-long|${CACHE_VERSION_SALT}`)
    .digest('hex')
  assert.equal(
    cacheVersion(['a'], {
      compressionMethod: 'zstd-without-long',
      crossOsArchive: true,
      platform: 'win32',
    }),
    expectedCrossOs,
  )

  assert.match(cacheVersion(['a']), /^[0-9a-f]{64}$/)
})

test('uploadCacheArchive enforces single-put size limit and sends expected PUT request', async t => {
  resetMockState()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cache-upload-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const archivePath = path.join(dir, 'cache.tgz')
  writeFileSync(archivePath, 'archive-bytes')

  await assert.rejects(
    () =>
      uploadCacheArchive(
        'https://blob.test/put',
        archivePath,
        CACHE_SINGLE_UPLOAD_MAX_BYTES + 1,
      ),
    /too large for a single upload/,
  )
  assert.equal(mockState.httpRequestCalls.length, 0)

  await uploadCacheArchive('https://blob.test/put', archivePath, 13)
  assert.equal(mockState.httpRequestCalls.length, 1)
  const call = mockState.httpRequestCalls[0]!
  assert.equal(call.url, 'https://blob.test/put')
  assert.equal(call.options['method'], 'PUT')
  assert.equal(call.options['throwOnError'], true)
  assert.equal(call.options['timeout'], CACHE_UPLOAD_TIMEOUT_MS)
  assert.deepEqual(call.options['headers'], {
    'content-length': '13',
    'x-ms-blob-type': 'BlockBlob',
  })
})

test('restoreCache handles mode skip, 404 miss, non-404 errors, incomplete response, hit, and cleanup on failure', async t => {
  resetMockState()
  withActionsServiceEnv(t)
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cache-restore-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mockState.scratchDir = dir

  const skipped = await withEnv({ ACTIONS_CACHE_MODE: 'write-only' }, () =>
    restoreCache([path.join(dir, 'target')], 'k1'),
  )
  assert.equal(skipped, undefined)
  assert.equal(mockState.httpJsonCalls.length, 0)

  mockState.httpJsonImpl = async () => {
    throw responseError(404, { msg: 'not found' })
  }
  const miss404 = await withEnv({ ACTIONS_CACHE_MODE: undefined }, () =>
    restoreCache([path.join(dir, 'target')], 'k1'),
  )
  assert.equal(miss404, undefined)

  mockState.httpJsonImpl = async () => {
    throw responseError(500, { msg: 'internal error' })
  }
  await assert.rejects(
    () =>
      withEnv({ ACTIONS_CACHE_MODE: undefined }, () =>
        restoreCache([path.join(dir, 'target')], 'k1'),
      ),
    HttpResponseError,
  )

  mockState.httpJsonImpl = async () => ({ ok: false })
  const notOk = await withEnv({ ACTIONS_CACHE_MODE: undefined }, () =>
    restoreCache([path.join(dir, 'target')], 'k1', ['k-']),
  )
  assert.equal(notOk, undefined)

  mockState.httpJsonImpl = async () => ({ ok: true, matched_key: 'k1' })
  const noUrl = await withEnv({ ACTIONS_CACHE_MODE: undefined }, () =>
    restoreCache([path.join(dir, 'target')], 'k1'),
  )
  assert.equal(noUrl, undefined)

  mockState.removedArchives = []
  mockState.httpJsonImpl = async () => ({
    ok: true,
    matched_key: 'k-matched',
    signed_download_url: 'https://blob.test/archive.tgz',
  })
  const matched = await withEnv({ ACTIONS_CACHE_MODE: undefined }, () =>
    restoreCache([path.join(dir, 'target')], 'k1', ['k-']),
  )
  assert.equal(matched, 'k-matched')
  assert.equal(mockState.downloadedArgs.length, 1)
  assert.equal(
    mockState.downloadedArgs[0]!.url,
    'https://blob.test/archive.tgz',
  )
  assert.equal(mockState.extractedArgs.length, 1)
  assert.deepEqual(mockState.removedArchives, [path.join(dir, 'cache.tgz')])

  mockState.removedArchives = []
  mockState.extractImpl = async () => {
    throw new Error('corrupt archive')
  }
  await assert.rejects(
    () =>
      withEnv({ ACTIONS_CACHE_MODE: undefined }, () =>
        restoreCache([path.join(dir, 'target')], 'k1'),
      ),
    /corrupt archive/,
  )
  assert.deepEqual(mockState.removedArchives, [path.join(dir, 'cache.tgz')])
})

test('saveCache handles mode skip, conflicts, errors, finalize failures, happy path, and cleanup', async t => {
  resetMockState()
  withActionsServiceEnv(t)
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-cache-save-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const archivePath = path.join(dir, 'cache.tgz')
  writeFileSync(archivePath, 'payload-bytes')
  mockState.createdArchivePath = archivePath
  mockState.createdArchiveSize = 13

  const skipped = await withEnv({ ACTIONS_CACHE_MODE: 'read' }, () =>
    saveCache([dir], 'k-skip'),
  )
  assert.equal(skipped, CACHE_SAVE_SKIPPED)
  assert.equal(mockState.httpJsonCalls.length, 0)

  // 409 / already_exists from CreateCacheEntry -> ReserveCacheError + cleanup
  mockState.removedArchives = []
  mockState.httpJsonImpl = async () => {
    throw responseError(409, { code: 'already_exists', msg: 'exists' })
  }
  await assert.rejects(
    () =>
      withEnv({ ACTIONS_CACHE_MODE: undefined }, () =>
        saveCache([dir], 'k-conflict'),
      ),
    (err: Error) => err.name === 'ReserveCacheError',
  )
  assert.deepEqual(mockState.removedArchives, [archivePath])

  // Non-conflict error from CreateCacheEntry -> rethrows original error + cleanup
  mockState.removedArchives = []
  mockState.httpJsonImpl = async () => {
    throw responseError(500, { msg: 'server boom' })
  }
  await assert.rejects(
    () =>
      withEnv({ ACTIONS_CACHE_MODE: undefined }, () =>
        saveCache([dir], 'k-500'),
      ),
    HttpResponseError,
  )
  assert.deepEqual(mockState.removedArchives, [archivePath])

  // Finalize ok=false with message
  mockState.removedArchives = []
  mockState.httpJsonImpl = async url => {
    if (url.endsWith('/CreateCacheEntry')) {
      return { ok: true, signed_upload_url: 'https://blob.test/up' }
    }
    return { ok: false, message: 'finalize failed' }
  }
  await assert.rejects(
    () =>
      withEnv({ ACTIONS_CACHE_MODE: undefined }, () =>
        saveCache([dir], 'k-fin-msg'),
      ),
    /Finalizing the cache upload failed.*finalize failed/,
  )
  assert.deepEqual(mockState.removedArchives, [archivePath])

  // Finalize ok=false without message
  mockState.httpJsonImpl = async url => {
    if (url.endsWith('/CreateCacheEntry')) {
      return { ok: true, signed_upload_url: 'https://blob.test/up' }
    }
    return { ok: false }
  }
  await assert.rejects(
    () =>
      withEnv({ ACTIONS_CACHE_MODE: undefined }, () =>
        saveCache([dir], 'k-fin-nomsg'),
      ),
    /ok=false with no detail/,
  )

  // Finalize ok=true without valid entryId
  mockState.httpJsonImpl = async url => {
    if (url.endsWith('/CreateCacheEntry')) {
      return { ok: true, signed_upload_url: 'https://blob.test/up' }
    }
    return { ok: true, entry_id: 'not-a-number' }
  }
  await assert.rejects(
    () =>
      withEnv({ ACTIONS_CACHE_MODE: undefined }, () =>
        saveCache([dir], 'k-fin-noid'),
      ),
    /carries no valid entry id/,
  )

  // Happy path
  mockState.removedArchives = []
  mockState.httpRequestCalls = []
  mockState.httpJsonCalls = []
  mockState.httpJsonImpl = async url => {
    if (url.endsWith('/CreateCacheEntry')) {
      return { ok: true, signed_upload_url: 'https://blob.test/up-ok' }
    }
    return { ok: true, entry_id: '4242' }
  }
  const entryId = await withEnv({ ACTIONS_CACHE_MODE: undefined }, () =>
    saveCache([dir], 'k-success'),
  )
  assert.equal(entryId, 4242)
  assert.equal(mockState.httpRequestCalls.length, 1)
  assert.equal(mockState.httpJsonCalls.length, 2)
  assert.deepEqual(mockState.removedArchives, [archivePath])

  hooks.deregister()
})
