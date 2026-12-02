import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import test from 'node:test'

type MockHandler = (
  options: Record<string, unknown>,
  request: MockClientRequest,
  deliver: (config: {
    body?: Buffer | string | undefined
    headers?: Record<string, string> | undefined
    statusCode?: number | undefined
    statusMessage?: string | undefined
  }) => void,
) => void

interface MockClientRequest extends EventEmitter {
  destroy: (err?: Error) => MockClientRequest
  setTimeout: (ms: number, onTimeout: () => void) => MockClientRequest
}

interface MockState {
  capturedRequests: Array<Record<string, unknown>>
  handler: MockHandler
  openOverride?: ((...args: unknown[]) => Promise<unknown>) | undefined
  unlinkOverride?: ((...args: unknown[]) => Promise<void>) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.assetDownloadUnitMocks')

const mockState: MockState = {
  capturedRequests: [],
  handler: (_opts, _req, deliver) => {
    deliver({ body: Buffer.from('default'), statusCode: 200 })
  },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

function createMockGet() {
  return (
    options: Record<string, unknown>,
    callback: (response: PassThrough) => void,
  ) => {
    mockState.capturedRequests.push(options)
    let destroyed = false
    let delivered = false
    let timer: ReturnType<typeof setTimeout> | undefined

    const request: MockClientRequest = Object.assign(new EventEmitter(), {
      destroy(err?: Error) {
        if (destroyed) {
          return request
        }
        destroyed = true
        if (timer) {
          clearTimeout(timer)
          timer = undefined
        }
        if (err) {
          queueMicrotask(() => request.emit('error', err))
        }
        return request
      },
      setTimeout(ms: number, onTimeout: () => void) {
        if (timer) {
          clearTimeout(timer)
        }
        timer = setTimeout(() => {
          timer = undefined
          if (!destroyed && !delivered) {
            onTimeout()
          }
        }, ms)
        timer.unref()
        return request
      },
    })

    const deliver = (config: {
      body?: Buffer | string | undefined
      headers?: Record<string, string> | undefined
      statusCode?: number | undefined
      statusMessage?: string | undefined
    }) => {
      if (destroyed || delivered) {
        return
      }
      delivered = true
      if (timer) {
        clearTimeout(timer)
        timer = undefined
      }
      const response = Object.assign(new PassThrough(), {
        headers: config.headers ?? {},
        statusCode: config.statusCode,
        statusMessage: config.statusMessage,
      })
      callback(response)
      if (config.body !== undefined) {
        response.end(config.body)
      } else {
        response.end()
      }
    }

    queueMicrotask(() => {
      if (!destroyed) {
        mockState.handler(options, request, deliver)
      }
    })
    return request
  }
}

;(mockState as unknown as Record<string, unknown>)['get'] = createMockGet()

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:asset-dl-http') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.assetDownloadUnitMocks')]
          export const get = (...args) => state.get(...args)
          export default { get }
        `,
      }
    }
    if (url === 'mock:asset-dl-fs-promises') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realFs from 'node:fs/promises'
          const state = globalThis[Symbol.for('vowen.test.assetDownloadUnitMocks')]
          export const open = (...args) =>
            state.openOverride ? state.openOverride(...args) : realFs.open(...args)
          export const rename = (...args) => realFs.rename(...args)
          export const unlink = (...args) =>
            state.unlinkOverride ? state.unlinkOverride(...args) : realFs.unlink(...args)
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/build/infra/lib/release-checksums/asset-download.mts',
      )
    ) {
      if (specifier === 'node:http' || specifier === 'node:https') {
        return { shortCircuit: true, url: 'mock:asset-dl-http' }
      }
      if (specifier === 'node:fs/promises') {
        return { shortCircuit: true, url: 'mock:asset-dl-fs-promises' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { downloadReleaseChecksumAsset } =
  await import('../../../../../../../.vowen/scripts/build/infra/lib/release-checksums/asset-download.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function sha256Hex(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

function sha512Integrity(data: Buffer): string {
  return `sha512-${createHash('sha512').update(data).digest('base64')}`
}

async function withTempDir(t: test.TestContext): Promise<string> {
  const dir = await mkdtemp(
    path.join(os.tmpdir(), 'vowen-asset-download-unit-'),
  )
  mockState.capturedRequests.length = 0
  mockState.openOverride = undefined
  mockState.unlinkOverride = undefined
  t.after(async () => {
    mockState.openOverride = undefined
    mockState.unlinkOverride = undefined
    await rm(dir, { force: true, recursive: true })
  })
  return dir
}

test('downloads over https with custom ca, headers, sha256 (uppercase), and sha512 integrity', async t => {
  const dir = await withTempDir(t)
  const dest = path.join(dir, 'asset.bin')
  const payload = Buffer.from('verified https payload')

  mockState.handler = (_opts, _req, deliver) => {
    deliver({ body: payload, statusCode: 200, statusMessage: 'OK' })
  }

  await downloadReleaseChecksumAsset(
    'https://example.invalid:8443/v1/asset?a=1',
    dest,
    {
      ca: ['-----BEGIN CERTIFICATE-----'],
      headers: { Authorization: 'Bearer token' },
      integrity: sha512Integrity(payload),
      sha256: sha256Hex(payload).toUpperCase(),
    },
  )

  assert.deepEqual(await readFile(dest), payload)
  assert.equal(mockState.capturedRequests.length, 1)
  const req = mockState.capturedRequests[0]!
  assert.equal(req['protocol'], 'https:')
  assert.equal(req['hostname'], 'example.invalid')
  assert.equal(req['port'], '8443')
  assert.equal(req['path'], '/v1/asset?a=1')
  assert.deepEqual(req['ca'], ['-----BEGIN CERTIFICATE-----'])
  assert.deepEqual(req['headers'], {
    Authorization: 'Bearer token',
    'User-Agent': 'Vowen release-checksums',
  })
})

test('rejects unsupported protocols', async t => {
  const dir = await withTempDir(t)
  await assert.rejects(
    downloadReleaseChecksumAsset(
      'ftp://example.invalid/file',
      path.join(dir, 'f'),
    ),
    /Unsupported download URL protocol: ftp:/,
  )
})

test('handles redirect policies: follows redirects, rejects exceeding maxRedirects, and rejects when followRedirects is false', async t => {
  const dir = await withTempDir(t)
  const dest = path.join(dir, 'asset.bin')
  const payload = Buffer.from('redirected bytes')

  mockState.handler = (opts, _req, deliver) => {
    if (opts['path'] === '/start') {
      deliver({
        headers: { location: 'https://cdn.example.invalid/final' },
        statusCode: 301,
      })
      return
    }
    deliver({ body: payload, statusCode: 200 })
  }

  await downloadReleaseChecksumAsset('http://example.invalid/start', dest)
  assert.deepEqual(await readFile(dest), payload)

  mockState.handler = (_opts, _req, deliver) => {
    deliver({ headers: { location: '/next' }, statusCode: 302 })
  }

  await assert.rejects(
    downloadReleaseChecksumAsset('http://example.invalid/loop', dest, {
      maxRedirects: 0,
    }),
    /Too many redirects \(exceeded maximum: 0\)/,
  )

  await assert.rejects(
    downloadReleaseChecksumAsset('http://example.invalid/no-follow', dest, {
      followRedirects: false,
    }),
    /Download failed: HTTP 302/,
  )
})

test('handles HTTP status edge cases (1xx, undefined statusCode/statusMessage) and integrity mismatches', async t => {
  const dir = await withTempDir(t)
  const dest = path.join(dir, 'asset.bin')
  const payload = Buffer.from('hello world')

  mockState.handler = (_opts, _req, deliver) => {
    deliver({ statusCode: undefined, statusMessage: undefined })
  }
  await assert.rejects(
    downloadReleaseChecksumAsset('http://example.invalid/empty', dest),
    /Download failed: HTTP 0 /,
  )

  mockState.handler = (_opts, _req, deliver) => {
    deliver({ statusCode: 102, statusMessage: 'Processing' })
  }
  await assert.rejects(
    downloadReleaseChecksumAsset('http://example.invalid/102', dest),
    /Download failed: HTTP 102 Processing/,
  )

  mockState.handler = (_opts, _req, deliver) => {
    deliver({ body: payload, statusCode: 200 })
  }

  await assert.rejects(
    downloadReleaseChecksumAsset('http://example.invalid/bad-len', dest, {
      sha256: 'abc',
    }),
    /Checksum verification failed/,
  )

  await assert.rejects(
    downloadReleaseChecksumAsset('http://example.invalid/bad-sri', dest, {
      integrity: 'sha512-invalid',
    }),
    /Integrity verification failed/,
  )
  assert.deepEqual(await readdir(dir), [])
})

test('retries with backoff on non-Error throws and handles negative retries fallback', async t => {
  const dir = await withTempDir(t)
  const dest = path.join(dir, 'asset.bin')
  const payload = Buffer.from('after retry')

  let attempt = 0
  mockState.handler = (_opts, req, deliver) => {
    attempt += 1
    if (attempt === 1) {
      queueMicrotask(() => req.emit('error', 'plain string failure'))
      return
    }
    deliver({ body: payload, statusCode: 200 })
  }

  await downloadReleaseChecksumAsset('http://example.invalid/retry', dest, {
    retries: 1,
    retryDelay: 1,
  })
  assert.equal(attempt, 2)
  assert.deepEqual(await readFile(dest), payload)

  await assert.rejects(
    downloadReleaseChecksumAsset('http://example.invalid/none', dest, {
      retries: -1,
    }),
    /Download failed after retries/,
  )
})

test('handles timeouts, missing destination parent directory, and cleanup edge cases', async t => {
  const dir = await withTempDir(t)

  // Missing parent directory -> open fails before ownsTemporary becomes true
  await assert.rejects(
    downloadReleaseChecksumAsset(
      'http://example.invalid/ok',
      path.join(dir, 'missing', 'asset.bin'),
    ),
    { code: 'ENOENT' },
  )

  // Timeout destroys request
  mockState.handler = () => {
    // Never deliver response
  }
  await assert.rejects(
    downloadReleaseChecksumAsset(
      'http://example.invalid/slow',
      path.join(dir, 'slow.bin'),
      { timeout: 10 },
    ),
    /GET request timed out after 10ms/,
  )

  // Open handle fails on request error, close rejects, unlink throws ENOENT (ignored)
  mockState.openOverride = async () => ({
    close: async () => {
      throw new Error('close failure')
    },
    fd: 1,
    sync: async () => {},
  })
  mockState.unlinkOverride = async () => {
    const err = new Error('gone') as NodeJS.ErrnoException
    err.code = 'ENOENT'
    throw err
  }
  mockState.handler = (_opts, req) => {
    queueMicrotask(() => req.emit('error', new Error('socket hang up')))
  }
  await assert.rejects(
    downloadReleaseChecksumAsset(
      'http://example.invalid/err',
      path.join(dir, 'x.bin'),
    ),
    /socket hang up/,
  )

  // unlink throws non-ENOENT -> rethrows unlink error
  mockState.unlinkOverride = async () => {
    const err = new Error('permission denied') as NodeJS.ErrnoException
    err.code = 'EACCES'
    throw err
  }
  await assert.rejects(
    downloadReleaseChecksumAsset(
      'http://example.invalid/err2',
      path.join(dir, 'y.bin'),
    ),
    /permission denied/,
  )
})
