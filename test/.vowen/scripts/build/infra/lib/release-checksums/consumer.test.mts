import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { getDefaultLogger } from '../../../../../../../.vowen/scripts/logger/default.mts'
import {
  clearPath,
  setPath,
} from '../../../../../../../.vowen/scripts/paths/runtime.mts'

interface ToolConfigStub {
  checksums: Record<string, string>
  tag: string
}

interface ConsumerMockState {
  downloadAssetCalls: Array<{ destPath: string; url: string }>
  downloadAssetImpl: (url: string, destPath: string) => Promise<void>
  downloadReleaseAssetCalls: Array<{
    assetName: string
    outputPath: string
    tag: string
  }>
  downloadReleaseAssetImpl: (
    tag: string,
    assetName: string,
    outputPath: string,
  ) => Promise<void>
  embedded: Record<string, ToolConfigStub> | undefined
  getLatestReleaseCalls: string[]
  getLatestReleaseImpl: (toolPrefix: string) => Promise<string | undefined>
  repoRoot: string
}

const STATE_SYMBOL = Symbol.for('vowen.test.releaseChecksums.consumer.state')

const state: ConsumerMockState = {
  downloadAssetCalls: [],
  downloadAssetImpl: async () => {
    throw new Error('unexpected downloadReleaseChecksumAsset call')
  },
  downloadReleaseAssetCalls: [],
  downloadReleaseAssetImpl: async () => {
    throw new Error('unexpected downloadReleaseAsset call')
  },
  embedded: undefined,
  getLatestReleaseCalls: [],
  getLatestReleaseImpl: async () => undefined,
  repoRoot: os.tmpdir(),
}

;(globalThis as Record<symbol, unknown>)[STATE_SYMBOL] = state

const assetDownloadMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.releaseChecksums.consumer.state')
export async function downloadReleaseChecksumAsset(url, destPath) {
  const s = globalThis[sym]
  s.downloadAssetCalls.push({ url, destPath })
  return await s.downloadAssetImpl(url, destPath)
}
`)}`

const githubReleaseMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.releaseChecksums.consumer.state')
export async function getLatestRelease(toolPrefix) {
  const s = globalThis[sym]
  s.getLatestReleaseCalls.push(toolPrefix)
  return await s.getLatestReleaseImpl(toolPrefix)
}
export async function downloadReleaseAsset(tag, assetName, outputPath) {
  const s = globalThis[sym]
  s.downloadReleaseAssetCalls.push({ tag, assetName, outputPath })
  return await s.downloadReleaseAssetImpl(tag, assetName, outputPath)
}
`)}`

const coreUrl = new URL(
  '../../../../../../../.vowen/scripts/build/infra/lib/release-checksums/core.mts',
  import.meta.url,
).href

const coreMockUrl = `data:text/javascript,${encodeURIComponent(`
import { computeFileHash, parseChecksums } from '${coreUrl}?real=1'
const sym = Symbol.for('vowen.test.releaseChecksums.consumer.state')
export { computeFileHash, parseChecksums }
export function getEmbeddedChecksums() {
  return globalThis[sym].embedded
}
`)}`

const pathsRealUrl = new URL(
  '../../../../../../../.vowen/scripts/paths.mts',
  import.meta.url,
).href

registerHooks({
  load(url, context, nextLoad) {
    if (url === pathsRealUrl) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const sym = Symbol.for('vowen.test.releaseChecksums.consumer.state')
          export const REPO_ROOT = globalThis[sym].repoRoot
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('?real=1')) {
      return nextResolve(specifier.slice(0, -'?real=1'.length), context)
    }
    const resolved = nextResolve(specifier, context)
    if (
      resolved.url.endsWith(
        '/.vowen/scripts/build/infra/lib/release-checksums/asset-download.mts',
      )
    ) {
      return { shortCircuit: true, url: assetDownloadMockUrl }
    }
    if (
      resolved.url.endsWith(
        '/.vowen/scripts/build/infra/lib/release-checksums/github-release.mts',
      )
    ) {
      return { shortCircuit: true, url: githubReleaseMockUrl }
    }
    if (
      resolved.url.endsWith(
        '/.vowen/scripts/build/infra/lib/release-checksums/core.mts',
      ) &&
      !specifier.includes('?real=1')
    ) {
      return { shortCircuit: true, url: coreMockUrl }
    }
    return resolved
  },
})

const consumerRootDir = mkdtempSync(
  path.join(os.tmpdir(), 'release-checksums-consumer-root-'),
)
state.repoRoot = consumerRootDir

const { clearChecksumCache, fetchVerified, readReleaseChecksumsTxt } =
  await import('../../../../../../../.vowen/scripts/build/infra/lib/release-checksums/consumer.mts')

test.after(() => {
  rmSync(consumerRootDir, { force: true, recursive: true })
})

const repoConfig = { owner: 'SocketDev', repo: 'vowen-tools' }

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex')
}

function setupTestState(t: test.TestContext): {
  cacheHome: string
  infoLogs: string[]
  tempDir: string
  warnLogs: string[]
} {
  const baseDir = mkdtempSync(
    path.join(os.tmpdir(), 'release-checksums-consumer-'),
  )
  const cacheHome = path.join(baseDir, 'vowen-home')
  const tempDir = path.join(baseDir, 'temp')
  mkdirSync(cacheHome, { recursive: true })
  mkdirSync(tempDir, { recursive: true })

  setPath('socket-user-dir', cacheHome)
  clearChecksumCache()
  state.downloadAssetCalls = []
  state.downloadAssetImpl = async () => {
    throw new Error('unexpected downloadReleaseChecksumAsset call')
  }
  state.downloadReleaseAssetCalls = []
  state.downloadReleaseAssetImpl = async () => {
    throw new Error('unexpected downloadReleaseAsset call')
  }
  state.embedded = undefined
  state.getLatestReleaseCalls = []
  state.getLatestReleaseImpl = async () => undefined

  const logger = getDefaultLogger()
  const infoLogs: string[] = []
  const warnLogs: string[] = []
  t.mock.method(logger, 'info', (msg: unknown) => {
    infoLogs.push(String(msg))
    return logger
  })
  t.mock.method(logger, 'warn', (msg: unknown) => {
    warnLogs.push(String(msg))
    return logger
  })

  t.after(() => {
    clearPath('socket-user-dir')
    clearChecksumCache()
    rmSync(baseDir, { force: true, recursive: true })
  })

  return { cacheHome, infoLogs, tempDir, warnLogs }
}

test('fetchVerified rejects malformed integrity pins', async t => {
  setupTestState(t)

  await assert.rejects(
    fetchVerified('https://example.test/asset.bin', {
      integrity: 'sha256:NOT_HEX',
      transport: async () => {},
    }),
    /Malformed integrity pin for download/,
  )
})

test('fetchVerified downloads, verifies, caches, and serves subsequent hits from cache', async t => {
  setupTestState(t)
  const payload = Buffer.from('verified-asset-bytes')
  const integrity = `sha256:${sha256Hex(payload)}`
  let transportCalls = 0

  const first = await fetchVerified('https://example.test/asset.bin', {
    integrity,
    transport: async (_url, destPath) => {
      transportCalls += 1
      writeFileSync(destPath, payload)
    },
  })
  assert.deepEqual(first, payload)
  assert.equal(transportCalls, 1)

  const second = await fetchVerified('https://example.test/asset.bin', {
    integrity,
    transport: async () => {
      throw new Error('should not be called on cache hit')
    },
  })
  assert.deepEqual(second, payload)
  assert.equal(transportCalls, 1)
})

test('fetchVerified uses default downloader transport when omitted', async t => {
  setupTestState(t)
  const payload = Buffer.from('default-transport-bytes')
  const integrity = `sha256:${sha256Hex(payload)}`
  state.downloadAssetImpl = async (_url, destPath) => {
    writeFileSync(destPath, payload)
  }

  const result = await fetchVerified('https://example.test/default.bin', {
    integrity,
  })
  assert.deepEqual(result, payload)
  assert.equal(state.downloadAssetCalls.length, 1)
})

test('fetchVerified wraps transport failures and rejects integrity mismatches without caching', async t => {
  setupTestState(t)
  const payload = Buffer.from('expected-bytes')
  const integrity = `sha256:${sha256Hex(payload)}`

  await assert.rejects(
    fetchVerified('https://example.test/fail.bin', {
      integrity,
      transport: async () => {
        throw new Error('socket hang up')
      },
    }),
    /Download failed with no cached copy to fall back on[\s\S]*socket hang up/,
  )

  await assert.rejects(
    fetchVerified('https://example.test/mismatch.bin', {
      integrity,
      transport: async (_url, destPath) => {
        writeFileSync(destPath, Buffer.from('tampered-bytes'))
      },
    }),
    /Downloaded bytes failed integrity verification and were not cached/,
  )

  // Confirm tampered bytes were not cached.
  let calledAgain = false
  const good = await fetchVerified('https://example.test/mismatch.bin', {
    integrity,
    transport: async (_url, destPath) => {
      calledAgain = true
      writeFileSync(destPath, payload)
    },
  })
  assert.equal(calledAgain, true)
  assert.deepEqual(good, payload)
})

test('readReleaseChecksumsTxt uses embedded checksums, respects quiet, and memoizes in memory', async t => {
  const { infoLogs, tempDir } = setupTestState(t)
  state.embedded = {
    lief: {
      checksums: { 'lief.tgz': 'sha256-abc=' },
      tag: 'lief-v1',
    },
  }

  const first = await readReleaseChecksumsTxt({
    repoConfig,
    tempDir,
    tool: 'lief',
  })
  assert.deepEqual(first, {
    checksums: { 'lief.tgz': 'sha256-abc=' },
    source: 'embedded',
    tag: 'lief-v1',
  })
  assert.equal(infoLogs.length, 1)

  // Subsequent hit uses in-memory cache without re-logging.
  const second = await readReleaseChecksumsTxt({
    releaseTag: 'lief-v1',
    repoConfig,
    tempDir,
    tool: 'lief',
  })
  assert.equal(second, first)
  assert.equal(infoLogs.length, 1)

  clearChecksumCache()
  infoLogs.length = 0
  const quietResult = await readReleaseChecksumsTxt({
    quiet: true,
    releaseTag: 'lief-v1',
    repoConfig,
    tempDir,
    tool: 'lief',
  })
  assert.deepEqual(quietResult, first)
  assert.equal(infoLogs.length, 0)
})

test('readReleaseChecksumsTxt returns empty network result when no latest tag exists', async t => {
  const { tempDir, warnLogs } = setupTestState(t)

  const loud = await readReleaseChecksumsTxt({
    repoConfig,
    tempDir,
    tool: 'missingtool',
  })
  assert.deepEqual(loud, { checksums: {}, source: 'network', tag: '' })
  assert.equal(warnLogs.length, 1)

  warnLogs.length = 0
  const quiet = await readReleaseChecksumsTxt({
    quiet: true,
    repoConfig,
    tempDir,
    tool: 'missingtool',
  })
  assert.deepEqual(quiet, { checksums: {}, source: 'network', tag: '' })
  assert.equal(warnLogs.length, 0)
})

test('readReleaseChecksumsTxt downloads checksums.txt, reuses tag cache, and reads on-disk cache', async t => {
  const { infoLogs, tempDir } = setupTestState(t)
  const h1 = 'a'.repeat(64)
  const h2 = 'b'.repeat(64)
  state.getLatestReleaseImpl = async () => 'node-v2'
  state.downloadReleaseAssetImpl = async (_tag, _asset, outputPath) => {
    writeFileSync(outputPath, `${h1}  node-linux.tgz\n`)
  }

  // Pinned releaseTag downloads and caches under node:node-v2 only.
  const pinned = await readReleaseChecksumsTxt({
    releaseTag: 'node-v2',
    repoConfig,
    tempDir,
    tool: 'node',
  })
  assert.deepEqual(pinned, {
    checksums: Object.assign(Object.create(null), { 'node-linux.tgz': h1 }),
    source: 'network',
    tag: 'node-v2',
  })
  assert.equal(state.downloadReleaseAssetCalls.length, 1)
  assert.equal(infoLogs.length, 2)

  // Unpinned resolves latest -> hits tagCached (node:node-v2) without re-downloading.
  const unpinned = await readReleaseChecksumsTxt({
    repoConfig,
    tempDir,
    tool: 'node',
  })
  assert.equal(unpinned, pinned)
  assert.equal(state.downloadReleaseAssetCalls.length, 1)

  // Clear in-memory cache; embedded tag with preferEmbedded: false reads on-disk checksums.txt.
  clearChecksumCache()
  state.embedded = {
    node: {
      checksums: { 'node.tgz': 'sha256-old=' },
      tag: 'node-v1',
    },
  }
  writeFileSync(
    path.join(tempDir, 'node-checksums-node-v1.txt'),
    `${h2}  node-v1.tgz\n`,
  )
  // Pinned releaseTag differing from embedded tag skips embedded and reads from disk.
  writeFileSync(
    path.join(tempDir, 'node-checksums-node-v3.txt'),
    `${h2}  node-v3.tgz\n`,
  )
  const pinnedMismatch = await readReleaseChecksumsTxt({
    releaseTag: 'node-v3',
    repoConfig,
    tempDir,
    tool: 'node',
  })
  assert.deepEqual(pinnedMismatch, {
    checksums: Object.assign(Object.create(null), { 'node-v3.tgz': h2 }),
    source: 'network',
    tag: 'node-v3',
  })
  const fromDisk = await readReleaseChecksumsTxt({
    preferEmbedded: false,
    repoConfig,
    tempDir,
    tool: 'node',
  })
  assert.deepEqual(fromDisk, {
    checksums: Object.assign(Object.create(null), { 'node-v1.tgz': h2 }),
    source: 'network',
    tag: 'node-v1',
  })
  assert.equal(state.downloadReleaseAssetCalls.length, 1)
})

test('readReleaseChecksumsTxt uses default tempDir and recovers when cached file is unreadable', async t => {
  setupTestState(t)
  const h1 = 'c'.repeat(64)
  const buildTemp = path.join(consumerRootDir, 'build', 'temp')
  mkdirSync(path.join(buildTemp, 'toolx-checksums-toolx-v1.txt'), {
    recursive: true,
  })

  state.getLatestReleaseImpl = async () => 'toolx-v1'
  state.downloadReleaseAssetImpl = async (_tag, _asset, outputPath) => {
    // Replace directory collision at outputPath with actual checksums.txt file.
    rmSync(outputPath, { force: true, recursive: true })
    writeFileSync(outputPath, `${h1}  toolx.tgz\n`)
  }

  const result = await readReleaseChecksumsTxt({
    quiet: true,
    repoConfig,
    tool: 'toolx',
  })
  assert.deepEqual(result, {
    checksums: Object.assign(Object.create(null), { 'toolx.tgz': h1 }),
    source: 'network',
    tag: 'toolx-v1',
  })
})

test('readReleaseChecksumsTxt handles download failures with and without embedded fallback', async t => {
  const { tempDir, warnLogs } = setupTestState(t)
  state.embedded = {
    toolA: {
      checksums: { 'a.tgz': 'sha256-fallback=' },
      tag: 'toolA-v1',
    },
    toolEmpty: {
      checksums: {},
      tag: 'toolEmpty-v1',
    },
  }
  state.downloadReleaseAssetImpl = async () => {
    throw new Error('503 service unavailable')
  }

  // With embedded fallback (loud).
  const fallbackResult = await readReleaseChecksumsTxt({
    preferEmbedded: false,
    repoConfig,
    tempDir,
    tool: 'toolA',
  })
  assert.deepEqual(fallbackResult, {
    checksums: { 'a.tgz': 'sha256-fallback=' },
    source: 'embedded',
    tag: 'toolA-v1',
  })
  assert.equal(warnLogs.length, 1)
  assert.match(warnLogs[0]!, /Network fetch failed, using embedded checksums/)

  // Without embedded fallback (empty checksums, loud and quiet).
  warnLogs.length = 0
  const noFallback = await readReleaseChecksumsTxt({
    releaseTag: 'toolEmpty-v2',
    repoConfig,
    tempDir,
    tool: 'toolEmpty',
  })
  assert.deepEqual(noFallback, {
    checksums: {},
    source: 'network',
    tag: 'toolEmpty-v2',
  })
  assert.equal(warnLogs.length, 1)
  assert.match(warnLogs[0]!, /Failed to download checksums\.txt/)

  warnLogs.length = 0
  const noFallbackQuiet = await readReleaseChecksumsTxt({
    quiet: true,
    releaseTag: 'toolEmpty-v2',
    repoConfig,
    tempDir,
    tool: 'toolEmpty',
  })
  assert.deepEqual(noFallbackQuiet, {
    checksums: {},
    source: 'network',
    tag: 'toolEmpty-v2',
  })
  assert.equal(warnLogs.length, 0)
})
