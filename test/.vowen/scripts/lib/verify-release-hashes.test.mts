import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ChildResult } from '../../../../.vowen/scripts/process/child-process.mts'
import type { RegistryVersionInfo } from '../../../../.vowen/scripts/registry/npm/registry.mts'
import type {
  HashSource,
  TarballDigest,
} from '../../../../.vowen/scripts/lib/verify-release-hashes.mts'

const TARGET_MODULE_URL = new URL(
  '../../../../.vowen/scripts/lib/verify-release-hashes.mts',
  import.meta.url,
).href

const MOCK_CHILD_PROCESS_URL = `${
  pathToFileURL(
    new URL(
      '../../../../.vowen/scripts/process/child-process.mts',
      import.meta.url,
    ).pathname,
  ).href
}?vowen-verify-hashes-child-mock`

const MOCK_REGISTRY_URL = `${
  pathToFileURL(
    new URL(
      '../../../../.vowen/scripts/registry/npm/registry.mts',
      import.meta.url,
    ).pathname,
  ).href
}?vowen-verify-hashes-registry-mock`

const MOCK_KEY = Symbol.for('vowen.verifyReleaseHashes.test.mockState')

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown> | undefined
}

interface RegistryCall {
  name: string
  variant: 'abbreviated' | 'full' | undefined
}

interface MockState {
  registryCalls: RegistryCall[]
  registryImpl: (
    name: string,
    variant?: 'abbreviated' | 'full',
  ) => Promise<Record<string, RegistryVersionInfo>>
  spawnCalls: SpawnCall[]
  spawnImpl: (
    command: string,
    args: readonly string[],
    options?: Record<string, unknown>,
  ) => Promise<Partial<ChildResult>>
}

const mockState: MockState = {
  registryCalls: [],
  registryImpl: async () => ({}),
  spawnCalls: [],
  spawnImpl: async () => ({ code: 0, signal: null, stderr: '', stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

registerHooks({
  load(url, context, nextLoad) {
    if (url === MOCK_CHILD_PROCESS_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const state = globalThis[Symbol.for('vowen.verifyReleaseHashes.test.mockState')]
export function spawn(command, args = [], options = {}) {
  state.spawnCalls.push({ command, args, options })
  return state.spawnImpl(command, args, options)
}
`,
      }
    }
    if (url === MOCK_REGISTRY_URL) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const state = globalThis[Symbol.for('vowen.verifyReleaseHashes.test.mockState')]
export async function fetchVersionTrustInfo(name, variant) {
  state.registryCalls.push({ name, variant })
  return await state.registryImpl(name, variant)
}
`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_MODULE_URL) {
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: MOCK_CHILD_PROCESS_URL }
      }
      if (specifier === '../registry/npm/registry.mts') {
        return { shortCircuit: true, url: MOCK_REGISTRY_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  ReleaseHashMismatchError,
  compareHashSources,
  defaultFetchGitHubAssetDigest,
  defaultFetchRegistryDigest,
  hashBuffer,
  hashTarball,
  verifyReleaseHashes,
} = await import('../../../../.vowen/scripts/lib/verify-release-hashes.mts')

function resetMocks(): void {
  mockState.spawnCalls.length = 0
  mockState.registryCalls.length = 0
  mockState.spawnImpl = async () => ({
    code: 0,
    signal: null,
    stderr: '',
    stdout: '',
  })
  mockState.registryImpl = async () => ({})
}

function getDirArg(args: readonly string[]): string {
  const idx = args.indexOf('--dir')
  assert.notEqual(idx, -1)
  const dir = args[idx + 1]
  assert.ok(dir)
  return dir
}

test('hashBuffer and hashTarball compute sha512 SRI integrity and sha1 hex shasum', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-verify-hashes-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const payload = Buffer.from('tarball-payload-bytes', 'utf8')
  const expected: TarballDigest = {
    integrity: `sha512-${crypto.createHash('sha512').update(payload).digest('base64')}`,
    shasum: crypto.createHash('sha1').update(payload).digest('hex'),
  }

  assert.deepEqual(hashBuffer(payload), expected)

  const tarballPath = path.join(dir, 'pkg-1.0.0.tgz')
  writeFileSync(tarballPath, payload)
  assert.deepEqual(hashTarball(tarballPath), expected)
})

test('compareHashSources handles count, integrity preference, shasum fallback, and insufficiency', () => {
  assert.deepEqual(compareHashSources([]), {
    algorithm: undefined,
    digest: undefined,
    disagreeing: [],
    ok: false,
    reason: 'need at least 2 hash sources to compare, got 0',
  })

  assert.deepEqual(
    compareHashSources([
      { integrity: 'sha512-aaa', label: 'local pack', shasum: '111' },
    ]),
    {
      algorithm: undefined,
      digest: undefined,
      disagreeing: [],
      ok: false,
      reason: 'need at least 2 hash sources to compare, got 1',
    },
  )

  assert.deepEqual(
    compareHashSources([
      { integrity: 'sha512-aaa', label: 'local pack', shasum: '111' },
      { integrity: 'sha512-aaa', label: 'GitHub release', shasum: '111' },
      { integrity: 'sha512-aaa', label: 'npm registry', shasum: '111' },
    ]),
    {
      algorithm: 'integrity',
      digest: 'sha512-aaa',
      disagreeing: [],
      ok: true,
      reason: undefined,
    },
  )

  // Integrity mismatch must fail immediately without falling back to matching shasum.
  assert.deepEqual(
    compareHashSources([
      { integrity: 'sha512-aaa', label: 'local pack', shasum: '111' },
      { integrity: 'sha512-bbb', label: 'GitHub release', shasum: '111' },
      { integrity: 'sha512-aaa', label: 'npm registry', shasum: '111' },
    ]),
    {
      algorithm: 'integrity',
      digest: 'sha512-aaa',
      disagreeing: ['GitHub release'],
      ok: false,
      reason: 'integrity of GitHub release differs from local pack',
    },
  )

  assert.deepEqual(
    compareHashSources([
      { integrity: 'sha512-aaa', label: 'local pack', shasum: '111' },
      { integrity: undefined, label: 'GitHub release', shasum: '111' },
      { integrity: undefined, label: 'npm registry', shasum: '111' },
    ]),
    {
      algorithm: 'shasum',
      digest: '111',
      disagreeing: [],
      ok: true,
      reason: undefined,
    },
  )

  assert.deepEqual(
    compareHashSources([
      { integrity: 'sha512-aaa', label: 'local pack', shasum: '111' },
      { integrity: undefined, label: 'GitHub release', shasum: '222' },
    ]),
    {
      algorithm: 'shasum',
      digest: '111',
      disagreeing: ['GitHub release'],
      ok: false,
      reason: 'shasum of GitHub release differs from local pack',
    },
  )

  const disjoint: HashSource[] = [
    { integrity: 'sha512-aaa', label: 'local pack', shasum: undefined },
    { integrity: undefined, label: 'GitHub release', shasum: '111' },
    { integrity: undefined, label: 'npm registry', shasum: undefined },
  ]
  assert.deepEqual(compareHashSources(disjoint), {
    algorithm: undefined,
    digest: undefined,
    disagreeing: ['npm registry'],
    ok: false,
    reason:
      'no single hash algorithm is present on every source (need integrity OR shasum on all)',
  })
})

test('verifyReleaseHashes passes with custom fetchers and throws ReleaseHashMismatchError on divergence', async () => {
  const okResult = await verifyReleaseHashes({
    cwd: '/tmp/repo',
    fetchGitHubAssetDigest: async () => ({
      integrity: 'sha512-match',
      label: 'GitHub release',
      shasum: 'abc',
    }),
    fetchRegistryDigest: async () => ({
      integrity: 'sha512-match',
      label: 'npm registry',
      shasum: 'abc',
    }),
    hashLocalTarball: () => ({
      integrity: 'sha512-match',
      shasum: 'abc',
    }),
    localTarball: '/tmp/repo/pkg-1.0.0.tgz',
    name: 'pkg',
    tag: 'v1.0.0',
    version: '1.0.0',
  })
  assert.equal(okResult.ok, true)
  assert.equal(okResult.algorithm, 'integrity')

  await assert.rejects(
    () =>
      verifyReleaseHashes({
        cwd: '/tmp/repo',
        fetchGitHubAssetDigest: async () => ({
          integrity: undefined,
          label: 'GitHub release',
          shasum: 'only-shasum',
        }),
        fetchRegistryDigest: async () => ({
          integrity: undefined,
          label: 'npm registry',
          shasum: undefined,
        }),
        hashLocalTarball: () => ({
          integrity: 'sha512-local',
          shasum: 'local-sha',
        }),
        localTarball: '/tmp/repo/pkg-1.0.0.tgz',
        name: 'pkg',
        tag: 'v1.0.0',
        version: '1.0.0',
      }),
    error => {
      assert.ok(error instanceof ReleaseHashMismatchError)
      assert.equal(error.name, 'ReleaseHashMismatchError')
      assert.equal(error.comparison.ok, false)
      assert.match(error.message, /pkg@1\.0\.0/)
      assert.match(error.message, /\(integrity\/shasum\)/)
      assert.match(error.message, /local pack: sha512-local/)
      assert.match(error.message, /GitHub release: only-shasum/)
      assert.match(error.message, /npm registry: \(none\)/)
      assert.match(error.message, /Fix: reject the staged publish/)
      return true
    },
  )
})

test('verifyReleaseHashes uses default hashTarball and default fetchers when overrides are omitted', async t => {
  resetMocks()
  const workDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-verify-default-'))
  t.after(() => rmSync(workDir, { force: true, recursive: true }))

  const payload = Buffer.from('same-release-tarball', 'utf8')
  const digest = hashBuffer(payload)
  const localTarball = path.join(workDir, 'pkg-2.0.0.tgz')
  writeFileSync(localTarball, payload)

  let downloadDir = ''
  t.after(() => {
    if (downloadDir) {
      rmSync(downloadDir, { force: true, recursive: true })
    }
  })

  mockState.spawnImpl = async (_command, args) => {
    downloadDir = getDirArg(args)
    writeFileSync(path.join(downloadDir, 'pkg-2.0.0.tgz'), payload)
    return { code: 0, signal: null, stderr: '', stdout: '' }
  }
  mockState.registryImpl = async () => ({
    '2.0.0': {
      integrity: digest.integrity,
      shasum: digest.shasum,
    },
  })

  const comparison = await verifyReleaseHashes({
    cwd: workDir,
    localTarball,
    name: 'pkg',
    tag: 'v2.0.0',
    version: '2.0.0',
  })

  assert.equal(comparison.ok, true)
  assert.equal(comparison.algorithm, 'integrity')
  assert.equal(comparison.digest, digest.integrity)
  assert.equal(mockState.spawnCalls.length, 1)
  assert.equal(mockState.spawnCalls[0]?.command, 'gh')
  assert.deepEqual(mockState.registryCalls, [
    { name: 'pkg', variant: 'abbreviated' },
  ])
})

test('defaultFetchRegistryDigest maps present and missing version entries', async () => {
  resetMocks()
  mockState.registryImpl = async () => ({
    '1.2.3': {
      integrity: 'sha512-reg',
      shasum: 'reg-sha',
    },
  })

  assert.deepEqual(await defaultFetchRegistryDigest('demo', '1.2.3'), {
    integrity: 'sha512-reg',
    label: 'npm registry',
    shasum: 'reg-sha',
  })

  assert.deepEqual(await defaultFetchRegistryDigest('demo', '9.9.9'), {
    integrity: undefined,
    label: 'npm registry',
    shasum: undefined,
  })
})

test('defaultFetchGitHubAssetDigest handles fallback filename, empty download, non-zero exit, null code, and spawn rejection', async t => {
  const dirsToClean: string[] = []
  t.after(() => {
    for (const d of dirsToClean) {
      rmSync(d, { force: true, recursive: true })
    }
  })

  // Fallback to files[0] when downloaded filename differs from assetName.
  resetMocks()
  const payload = Buffer.from('gh-fallback-bytes', 'utf8')
  mockState.spawnImpl = async (_command, args) => {
    const dir = getDirArg(args)
    dirsToClean.push(dir)
    writeFileSync(path.join(dir, 'unexpected-name.tgz'), payload)
    return { code: 0 }
  }
  const fallbackResult = await defaultFetchGitHubAssetDigest({
    assetName: 'expected.tgz',
    cwd: '/tmp',
    tag: 'v1.0.0',
  })
  assert.deepEqual(fallbackResult, {
    label: 'GitHub release',
    ...hashBuffer(payload),
  })

  // Empty download directory throws explicit error.
  resetMocks()
  mockState.spawnImpl = async (_command, args) => {
    dirsToClean.push(getDirArg(args))
    return { code: 0 }
  }
  await assert.rejects(
    () =>
      defaultFetchGitHubAssetDigest({
        assetName: 'expected.tgz',
        cwd: '/tmp',
        tag: 'v1.0.0',
      }),
    /The GitHub release download produced no file/,
  )

  // Non-zero exit code throws explicit error.
  resetMocks()
  mockState.spawnImpl = async (_command, args) => {
    dirsToClean.push(getDirArg(args))
    return { code: 2 }
  }
  await assert.rejects(
    () =>
      defaultFetchGitHubAssetDigest({
        assetName: 'expected.tgz',
        cwd: '/tmp',
        tag: 'v1.0.0',
      }),
    /gh exited 2/,
  )

  // Null exit code falls back to 1.
  resetMocks()
  mockState.spawnImpl = async (_command, args) => {
    dirsToClean.push(getDirArg(args))
    return { code: null }
  }
  await assert.rejects(
    () =>
      defaultFetchGitHubAssetDigest({
        assetName: 'expected.tgz',
        cwd: '/tmp',
        tag: 'v1.0.0',
      }),
    /gh exited 1/,
  )

  // Rejected spawn promise is caught and reported as exit code 1.
  resetMocks()
  mockState.spawnImpl = async (_command, args) => {
    dirsToClean.push(getDirArg(args))
    throw new Error('spawn gh ENOENT')
  }
  await assert.rejects(
    () =>
      defaultFetchGitHubAssetDigest({
        assetName: 'expected.tgz',
        cwd: '/tmp',
        tag: 'v1.0.0',
      }),
    /gh exited 1/,
  )
})
