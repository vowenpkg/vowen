import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  clearPath,
  setPath,
} from '../../../../../../../.vowen/scripts/paths/runtime.mts'

interface FsPromisesMockState {
  openOverride?:
    | ((...args: unknown[]) => Promise<{
        close: () => Promise<void>
        sync: () => Promise<void>
        writeFile: (...args: unknown[]) => Promise<void>
      }>)
    | undefined
  unlinkOverride?: ((...args: unknown[]) => Promise<void>) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.releaseChecksumsCacheFsMocks')
const mockState: FsPromisesMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cache-fs-promises') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realFs from 'node:fs/promises'
          const state = globalThis[Symbol.for('vowen.test.releaseChecksumsCacheFsMocks')]
          export const mkdir = (...args) => realFs.mkdir(...args)
          export const readFile = (...args) => realFs.readFile(...args)
          export const rename = (...args) => realFs.rename(...args)
          export const open = (...args) =>
            state.openOverride ? state.openOverride(...args) : realFs.open(...args)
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
        '/.vowen/scripts/build/infra/lib/release-checksums/cache.mts',
      ) &&
      specifier === 'node:fs/promises'
    ) {
      return { shortCircuit: true, url: 'mock:cache-fs-promises' }
    }
    return nextResolve(specifier, context)
  },
})

const { putReleaseChecksumCache, safeGetReleaseChecksumCache } =
  await import('../../../../../../../.vowen/scripts/build/infra/lib/release-checksums/cache.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function sha256Hex(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

function makeKey(hex: string): string {
  return `release-checksums:fetch-verified:sha256:${hex}`
}

async function withTempVowenHome(
  t: test.TestContext,
): Promise<{ cacheDir: string; homeDir: string }> {
  const homeDir = await mkdtemp(
    path.join(os.tmpdir(), 'vowen-release-checksums-cache-'),
  )
  setPath('socket-user-dir', homeDir)
  t.after(async () => {
    clearPath('socket-user-dir')
    mockState.openOverride = undefined
    mockState.unlinkOverride = undefined
    await rm(homeDir, { force: true, recursive: true })
  })
  return {
    cacheDir: path.join(homeDir, 'cache', 'release-checksums'),
    homeDir,
  }
}

function entryFilePath(cacheDir: string, key: string): string {
  return path.join(cacheDir, `${sha256Hex(Buffer.from(key))}.json`)
}

test('putReleaseChecksumCache and safeGetReleaseChecksumCache round-trip verified data', async t => {
  const { cacheDir } = await withTempVowenHome(t)
  const payload = Buffer.from('verified release checksums content')
  const key = makeKey(sha256Hex(payload))

  await putReleaseChecksumCache(key, payload)
  const cached = await safeGetReleaseChecksumCache(key)
  assert.deepEqual(cached, payload)

  const raw = JSON.parse(await readFile(entryFilePath(cacheDir, key), 'utf8'))
  assert.equal(raw.key, key)
  assert.equal(raw.integrity, `sha256:${sha256Hex(payload)}`)
  assert.equal(raw.data, payload.toString('base64'))
})

test('putReleaseChecksumCache rejects invalid keys and mismatched checksums', async t => {
  await withTempVowenHome(t)
  const payload = Buffer.from('hello')

  await assert.rejects(
    putReleaseChecksumCache('invalid-key', payload),
    TypeError,
  )
  await assert.rejects(
    putReleaseChecksumCache(makeKey('0'.repeat(64)), payload),
    /failed integrity validation/,
  )
})

test('safeGetReleaseChecksumCache returns undefined for missing, invalid, or tampered entries', async t => {
  const { cacheDir } = await withTempVowenHome(t)
  const payload = Buffer.from('expected bytes')
  const hex = sha256Hex(payload)
  const key = makeKey(hex)
  const file = entryFilePath(cacheDir, key)

  // Invalid key
  assert.equal(await safeGetReleaseChecksumCache('bad-key'), undefined)
  // Missing entry
  assert.equal(await safeGetReleaseChecksumCache(key), undefined)

  await mkdir(cacheDir, { recursive: true })

  // Malformed JSON
  await writeFile(file, '{not-json', 'utf8')
  assert.equal(await safeGetReleaseChecksumCache(key), undefined)

  // Mismatched entry.key
  await writeFile(
    file,
    JSON.stringify({
      data: payload.toString('base64'),
      integrity: `sha256:${hex}`,
      key: makeKey('f'.repeat(64)),
    }),
    'utf8',
  )
  assert.equal(await safeGetReleaseChecksumCache(key), undefined)

  // Mismatched entry.integrity
  await writeFile(
    file,
    JSON.stringify({
      data: payload.toString('base64'),
      integrity: `sha256:${'f'.repeat(64)}`,
      key,
    }),
    'utf8',
  )
  assert.equal(await safeGetReleaseChecksumCache(key), undefined)

  // Non-string entry.data
  await writeFile(
    file,
    JSON.stringify({
      data: 123,
      integrity: `sha256:${hex}`,
      key,
    }),
    'utf8',
  )
  assert.equal(await safeGetReleaseChecksumCache(key), undefined)

  // Tampered payload data that fails checksum check
  await writeFile(
    file,
    JSON.stringify({
      data: Buffer.from('tampered bytes').toString('base64'),
      integrity: `sha256:${hex}`,
      key,
    }),
    'utf8',
  )
  assert.equal(await safeGetReleaseChecksumCache(key), undefined)
})

test('putReleaseChecksumCache cleans up temporary file on write/close/rename failure', async t => {
  const { cacheDir } = await withTempVowenHome(t)
  const payload = Buffer.from('cleanup test')
  const key = makeKey(sha256Hex(payload))
  const file = entryFilePath(cacheDir, key)

  // Case 1: rename fails because destination is a non-empty directory (handle already closed)
  await mkdir(path.join(file, 'nested'), { recursive: true })
  await assert.rejects(putReleaseChecksumCache(key, payload))

  // Case 2: open succeeds, writeFile throws, close rejects, unlink rejects
  mockState.openOverride = async () => ({
    close: async () => {
      throw new Error('close failed')
    },
    sync: async () => {},
    writeFile: async () => {
      throw new Error('write failed')
    },
  })
  mockState.unlinkOverride = async () => {
    throw new Error('unlink failed')
  }
  await assert.rejects(putReleaseChecksumCache(key, payload), /write failed/)
})
