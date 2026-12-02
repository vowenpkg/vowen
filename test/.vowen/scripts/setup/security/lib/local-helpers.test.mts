import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it, mock } from 'node:test'

interface HttpDownloadOptions {
  headers?: Record<string, string>
  integrity?: string
  sha256?: string
}

interface LocalHelpersMockState {
  httpHandler: (
    url: string,
    destPath: string,
    options?: HttpDownloadOptions,
  ) => Promise<{
    headers: Record<string, string>
    integrity: string
    ok: boolean
    path: string
    sha256: string
    size: number
    status: number
    statusText: string
  }>
  win32: boolean
}

const MOCK_KEY = Symbol.for('vowen.test.localHelpersMocks')
const mockState: LocalHelpersMockState = {
  httpHandler: async (_url, destPath) => {
    const body = Buffer.from('default')
    writeFileSync(destPath, body)
    return {
      headers: {},
      integrity: `sha512-${createHash('sha512').update(body).digest('base64')}`,
      ok: true,
      path: destPath,
      sha256: createHash('sha256').update(body).digest('hex'),
      size: body.length,
      status: 200,
      statusText: 'OK',
    }
  },
  win32: false,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:local-helpers-platform') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.localHelpersMocks')]
          export function isWin32() { return state.win32 }
        `,
      }
    }
    if (url === 'mock:local-helpers-http') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.localHelpersMocks')]
          export function httpDownload(url, destPath, options) {
            return state.httpHandler(url, destPath, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/setup/security/lib/local-helpers.mts',
      )
    ) {
      if (specifier === '../../../constants/platform.mts') {
        return { shortCircuit: true, url: 'mock:local-helpers-platform' }
      }
      if (specifier === './http/download.mts') {
        return { shortCircuit: true, url: 'mock:local-helpers-http' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  downloadBinary,
  ensureDlxDirSync,
  errorMessage,
  findBinaryPath,
  generateCacheKey,
  getDefaultLogger,
  getEnvValue,
  getVowenDlxDir,
  getVowenRackToolDir,
  isCI,
  safeProcessEnv,
} =
  await import('../../../../../../.vowen/scripts/setup/security/lib/local-helpers.mts')

function withTempHome(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-local-helpers-'))
  const previousHome = process.env['VOWEN_HOME']
  process.env['VOWEN_HOME'] = dir
  t.after(() => {
    if (previousHome === undefined) {
      delete process.env['VOWEN_HOME']
    } else {
      process.env['VOWEN_HOME'] = previousHome
    }
    rmSync(dir, { force: true, recursive: true })
  })
  return dir
}

describe('local-helpers.mts', () => {
  after(() => {
    hooks.deregister()
    delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  })

  it('computes dlx/rack paths, creates dlx dir, hashes specs, and checks CI env', t => {
    const home = withTempHome(t)
    assert.equal(getVowenDlxDir(), path.join(home, '_dlx'))
    assert.equal(
      getVowenRackToolDir({ tool: 'zizmor', version: '1.2.3' }),
      path.join(home, '_vowen', 'rack', 'zizmor', '1.2.3'),
    )
    ensureDlxDirSync()
    assert.equal(existsSync(getVowenDlxDir()), true)
    assert.equal(generateCacheKey('example').length, 16)
    assert.equal(generateCacheKey('example'), generateCacheKey('example'))
    assert.equal(typeof errorMessage(new Error('boom')), 'string')
    assert.equal(typeof safeProcessEnv(), 'object')

    const prevCi = process.env['CI']
    t.after(() => {
      if (prevCi === undefined) {
        delete process.env['CI']
      } else {
        process.env['CI'] = prevCi
      }
    })
    delete process.env['CI']
    assert.equal(getEnvValue('CI'), undefined)
    assert.equal(isCI(), false)
    process.env['CI'] = 'true'
    assert.equal(getEnvValue('CI'), 'true')
    assert.equal(isCI(), true)
  })

  it('logs via getDefaultLogger with and without trailing args', t => {
    const stdoutLogs: unknown[][] = []
    const stderrWrites: string[] = []
    const warnCalls: unknown[][] = []
    const errorCalls: unknown[][] = []

    mock.method(console, 'log', (...args: unknown[]) => {
      stdoutLogs.push(args)
    })
    mock.method(console, 'warn', (...args: unknown[]) => {
      warnCalls.push(args)
    })
    mock.method(console, 'error', (...args: unknown[]) => {
      errorCalls.push(args)
    })
    mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
      stderrWrites.push(String(chunk))
      return true
    })
    t.after(() => mock.restoreAll())

    const logger = getDefaultLogger()
    logger.log('hello', 1)
    logger.warn('careful')
    logger.warn('careful', 'detail')
    logger.error('broken')
    logger.error('broken', 'detail')
    logger.success('done')
    logger.success('done', 'detail')

    assert.deepEqual(stdoutLogs, [['hello', 1]])
    assert.deepEqual(stderrWrites, [
      '⚠ careful\n',
      '⚠ careful\n',
      '✖ broken\n',
      '✖ broken\n',
      '✔ done\n',
      '✔ done\n',
    ])
    assert.deepEqual(warnCalls, [['detail']])
    assert.deepEqual(errorCalls, [['detail'], ['detail']])
  })

  it('resolves binaries for string, single, multi, unscoped, win32, and rejecting invalid manifests', t => {
    const dir = withTempHome(t)
    const pkgDir = path.join(dir, 'pkg')
    const scopedInstall = path.join(pkgDir, 'node_modules', '@scope', 'tool')
    mkdirSync(path.join(scopedInstall, 'bin'), { recursive: true })

    // String bin
    mockState.win32 = false
    writeFileSync(
      path.join(scopedInstall, 'package.json'),
      JSON.stringify({ bin: 'bin/cli.js' }),
    )
    assert.equal(
      findBinaryPath(pkgDir, '@scope/tool'),
      path.join(scopedInstall, 'bin', 'cli.js'),
    )

    // Multi-bin fallback by unscoped name
    writeFileSync(
      path.join(scopedInstall, 'package.json'),
      JSON.stringify({
        bin: { other: 'bin/other.js', tool: 'bin/tool.js' },
      }),
    )
    assert.equal(
      findBinaryPath(pkgDir, '@scope/tool'),
      path.join(scopedInstall, 'bin', 'tool.js'),
    )

    // Missing bin throws
    writeFileSync(path.join(scopedInstall, 'package.json'), JSON.stringify({}))
    assert.throws(
      () => findBinaryPath(pkgDir, '@scope/tool'),
      /No unambiguous binary found/u,
    )

    // Absolute escape throws
    writeFileSync(
      path.join(scopedInstall, 'package.json'),
      JSON.stringify({ bin: '/usr/bin/evil' }),
    )
    assert.throws(
      () => findBinaryPath(pkgDir, '@scope/tool'),
      /escapes its install directory/u,
    )

    // Win32 wrapped extension and fallback
    mockState.win32 = true
    writeFileSync(
      path.join(scopedInstall, 'package.json'),
      JSON.stringify({ bin: 'bin/wincli' }),
    )
    assert.equal(
      findBinaryPath(pkgDir, '@scope/tool'),
      path.join(scopedInstall, 'bin', 'wincli'),
    )
    writeFileSync(path.join(scopedInstall, 'bin', 'wincli.cmd'), '')
    assert.equal(
      findBinaryPath(pkgDir, '@scope/tool'),
      path.join(scopedInstall, 'bin', 'wincli.cmd'),
    )
    mockState.win32 = false
  })

  it('validates inputs, integrity formats, download errors, sha256/unpinned downloads, and cache states', async t => {
    withTempHome(t)

    await assert.rejects(
      () => downloadBinary({ name: '', url: 'https://example.test/x' }),
      /Invalid binary cache name/u,
    )
    await assert.rejects(
      () => downloadBinary({ name: 'sub/bin', url: 'https://example.test/x' }),
      /Invalid binary cache name/u,
    )
    await assert.rejects(
      () =>
        downloadBinary({
          integrity: 'md5-abc',
          name: 'bin',
          url: 'https://example.test/x',
        }),
      /Unsupported binary integrity/u,
    )

    const body = Buffer.from('hello-binary')
    const sha512 = `sha512-${createHash('sha512').update(body).digest('base64')}`
    const sha256 = `sha256-${createHash('sha256').update(body).digest('base64')}`
    const sha256Hex = createHash('sha256').update(body).digest('hex')
    let mode: 'ok' | 'bad-integrity' | 'bad-bytes' | '404' = 'ok'
    let seenHeader: string | undefined

    mockState.httpHandler = async (url, destPath, options) => {
      seenHeader = options?.headers?.['x-test-header']
      if (mode === '404') {
        throw new Error(`Download failed: HTTP 404 Not Found (${url})`)
      }
      if (mode === 'bad-integrity') {
        throw new Error(`Integrity verification failed for ${url}`)
      }
      const bytes = mode === 'bad-bytes' ? Buffer.from('corrupt-bytes') : body
      writeFileSync(destPath, bytes)
      return {
        headers: {},
        integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}`,
        ok: true,
        path: destPath,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        size: bytes.length,
        status: 200,
        statusText: 'OK',
      }
    }

    // Unpinned download with custom header
    const unpinned = await downloadBinary({
      headers: { 'x-test-header': 'v1' },
      name: 'unpinned-bin',
      url: 'https://example.test/unpinned',
    })
    assert.equal(unpinned.downloaded, true)
    assert.equal(unpinned.integrity, sha512)
    assert.equal(seenHeader, 'v1')

    // Force re-download bypasses cache
    const forced = await downloadBinary({
      force: true,
      name: 'unpinned-bin',
      url: 'https://example.test/unpinned',
    })
    assert.equal(forced.downloaded, true)

    // Corrupt metadata triggers cache invalidation and re-download
    const metadataPath = path.join(
      path.dirname(unpinned.binaryPath),
      '.dlx-metadata.json',
    )
    writeFileSync(metadataPath, '{not-json')
    const afterCorruptMeta = await downloadBinary({
      name: 'unpinned-bin',
      url: 'https://example.test/unpinned',
    })
    assert.equal(afterCorruptMeta.downloaded, true)

    // Expired and future timestamps miss cache
    const oldMeta = JSON.parse(readFileSync(metadataPath, 'utf8')) as {
      integrity: string
      size: number
      timestamp: number
      url: string
    }
    writeFileSync(
      metadataPath,
      JSON.stringify({ ...oldMeta, timestamp: Date.now() - 8 * 86_400_000 }),
    )
    const afterExpired = await downloadBinary({
      name: 'unpinned-bin',
      url: 'https://example.test/unpinned',
    })
    assert.equal(afterExpired.downloaded, true)

    writeFileSync(
      metadataPath,
      JSON.stringify({ ...oldMeta, timestamp: Date.now() + 60_000 }),
    )
    const afterFuture = await downloadBinary({
      name: 'unpinned-bin',
      url: 'https://example.test/unpinned',
    })
    assert.equal(afterFuture.downloaded, true)

    // SHA-256 pin download, cache hit, and tampered cache mismatch
    const sha256Res = await downloadBinary({
      integrity: sha256,
      name: 'sha256-bin',
      url: 'https://example.test/sha256',
    })
    assert.equal(sha256Res.downloaded, true)
    assert.equal(sha256Hex.length, 64)
    const sha256Cached = await downloadBinary({
      integrity: sha256,
      name: 'sha256-bin',
      url: 'https://example.test/sha256',
    })
    assert.equal(sha256Cached.downloaded, false)
    writeFileSync(sha256Res.binaryPath, 'tampered')
    await assert.rejects(
      () =>
        downloadBinary({
          integrity: sha256,
          name: 'sha256-bin',
          url: 'https://example.test/sha256',
        }),
      /SHA-256 mismatch/u,
    )

    // Post-download verifyDigests catches sha512 mismatch if httpDownload returns wrong bytes
    mode = 'bad-bytes'
    await assert.rejects(
      () =>
        downloadBinary({
          integrity: sha512,
          name: 'bad-sha512-bytes',
          url: 'https://example.test/bad-bytes',
        }),
      /Integrity mismatch: expected sha512-/u,
    )

    // httpDownload throwing Integrity verification failed maps to Integrity mismatch
    mode = 'bad-integrity'
    await assert.rejects(
      () =>
        downloadBinary({
          integrity: sha512,
          name: 'bad-sha512-bin',
          url: 'https://example.test/bad',
        }),
      /Integrity mismatch: expected sha512-/u,
    )

    // Server returns 404 -> generic download error
    mode = '404'
    await assert.rejects(
      () =>
        downloadBinary({
          integrity: sha512,
          name: 'missing-bin',
          url: 'https://example.test/404',
        }),
      /Failed to download binary from/u,
    )
  })

  it('handles lock contention, stale lock cleanup, touch timer, exit cleanup, and non-EEXIST mkdir errors', async t => {
    withTempHome(t)
    const body = Buffer.from('slow-binary')
    let delayMs = 0

    mockState.httpHandler = async (_url, destPath) => {
      if (delayMs > 0) {
        await new Promise(resolve => setTimeout(resolve, delayMs))
      }
      writeFileSync(destPath, body)
      return {
        headers: {},
        integrity: `sha512-${createHash('sha512').update(body).digest('base64')}`,
        ok: true,
        path: destPath,
        sha256: createHash('sha256').update(body).digest('hex'),
        size: body.length,
        status: 200,
        statusText: 'OK',
      }
    }

    // 1. Stale lock is cleaned up and download succeeds
    const staleUrl = 'https://example.test/stale'
    const staleEntryDir = path.join(
      getVowenDlxDir(),
      generateCacheKey(`${staleUrl}:stale-bin`),
    )
    const staleLock = path.join(staleEntryDir, 'concurrency.lock')
    mkdirSync(staleLock, { recursive: true })
    const past = new Date(Date.now() - 10_000)
    utimesSync(staleLock, past, past)

    const staleRes = await downloadBinary({
      name: 'stale-bin',
      url: staleUrl,
    })
    assert.equal(staleRes.downloaded, true)

    // 2. Active lock held past 4 retries throws Lock already exists
    const busyUrl = 'https://example.test/busy'
    const busyEntryDir = path.join(
      getVowenDlxDir(),
      generateCacheKey(`${busyUrl}:busy-bin`),
    )
    const busyLock = path.join(busyEntryDir, 'concurrency.lock')
    mkdirSync(busyLock, { recursive: true })
    await assert.rejects(
      () => downloadBinary({ name: 'busy-bin', url: busyUrl }),
      /Lock already exists/u,
    )
    rmSync(busyLock, { force: true, recursive: true })

    // 3. Non-EEXIST mkdir error (EACCES on read-only entryDir) rethrows
    const roUrl = 'https://example.test/ro'
    const roEntryDir = path.join(
      getVowenDlxDir(),
      generateCacheKey(`${roUrl}:ro-bin`),
    )
    mkdirSync(roEntryDir, { recursive: true })
    chmodSync(roEntryDir, 0o555)
    t.after(() => {
      try {
        chmodSync(roEntryDir, 0o755)
      } catch {}
    })
    await assert.rejects(() => downloadBinary({ name: 'ro-bin', url: roUrl }))
    chmodSync(roEntryDir, 0o755)

    // 4. Slow download exercises lock touchTimer (> 2000ms) and exit cleanup listener
    delayMs = 2250
    const exitListeners: Array<() => void> = []
    const origOnce = process.once.bind(process)
    mock.method(
      process,
      'once',
      (event: string | symbol, listener: (...args: unknown[]) => void) => {
        if (event === 'exit') {
          exitListeners.push(listener as () => void)
          return process
        }
        return origOnce(event, listener)
      },
    )
    t.after(() => mock.restoreAll())

    const slowUrl = 'https://example.test/slow'
    const slowEntryDir = path.join(
      getVowenDlxDir(),
      generateCacheKey(`${slowUrl}:slow-bin`),
    )
    const slowLock = path.join(slowEntryDir, 'concurrency.lock')
    const slowRes = await downloadBinary({
      name: 'slow-bin',
      url: slowUrl,
    })
    assert.equal(slowRes.downloaded, true)
    assert.equal(statSync(slowRes.binaryPath).size, body.length)
    assert.equal(exitListeners.length, 1)
    mkdirSync(slowLock, { recursive: true })
    exitListeners[0]!()
    assert.equal(existsSync(slowLock), false)
    exitListeners[0]!()
  })
})
