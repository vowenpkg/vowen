import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { tarExecutable } from '../../../../.vowen/scripts/archives/tar-executable.mts'
import type { RunResult } from '../../../../.vowen/scripts/util/multi-package-publish-verify.mts'
import type { PackAppTriplet } from '../../../../.vowen/scripts/util/pack-app-triplets.mts'
import type { SourceAllowlistEntry } from '../../../../.vowen/scripts/util/source-allowlist.mts'

interface MirrorLockMockState {
  failWriteManifest: boolean
}

const MOCK_KEY = Symbol.for('vowen.test.multiPackagePublishMocks')
const mockState: MirrorLockMockState = {
  failWriteManifest: false,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const resolveUrl = (rel: string): string =>
  pathToFileURL(fileURLToPath(new URL(rel, import.meta.url))).href

const MULTI_PKG_URL = resolveUrl(
  '../../../../.vowen/scripts/util/multi-package-publish.mts',
)
const MIRROR_LOCK_URL = resolveUrl(
  '../../../../.vowen/scripts/fs/mirror-lock.mts',
)

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === MULTI_PKG_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === MIRROR_LOCK_URL) {
        return { shortCircuit: true, url: 'mock:multi-pkg-mirror-lock' }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:multi-pkg-mirror-lock') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as real from ${JSON.stringify(MIRROR_LOCK_URL)};
          const state = globalThis[Symbol.for('vowen.test.multiPackagePublishMocks')];
          export function writeThroughMirrorLock(filePath, data) {
            if (state.failWriteManifest && filePath.endsWith('package.json')) {
              throw new Error('simulated mirror-lock write failure');
            }
            return real.writeThroughMirrorLock(filePath, data);
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  MultiPackageStageError,
  downloadReleaseAssets,
  extractTailArchive,
  placeTailBinary,
  readReleaseChecksums,
  resolveTripletAsset,
  stageMultiPackagePublish,
  stampTailManifestVersion,
  verifiedTripletAssetSha,
} = await import('../../../../.vowen/scripts/util/multi-package-publish.mts')

test.after(() => {
  hooks.deregister()
})

function sha256Hex(content: Buffer | string): string {
  return crypto.createHash('sha256').update(content).digest('hex')
}

function makeTempDir(t: test.TestContext, prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeEntry(
  overrides: Partial<SourceAllowlistEntry> = {},
): SourceAllowlistEntry {
  return {
    attestationSubject:
      'https://github.com/example-org/acorn/.github/workflows/release.yml@refs/tags/acorn-*',
    binaryName: 'acorn',
    familyId: 'example-acorn',
    kind: 'cli',
    namePrefix: 'example-acorn-',
    sourceRepo: 'example-org/acorn',
    tagPattern: /^acorn-\d+\.\d+\.\d+(?:-[\w.]+)?$/,
    targetScope: '@vowen-bin',
    triplets: ['darwin-arm64', 'linux-x64', 'win32-x64'],
    workflowPath: '.github/workflows/release.yml',
    ...overrides,
  }
}

function makeConfig(
  rootDir: string,
  overrides: Partial<Parameters<typeof stageMultiPackagePublish>[0]> = {},
): Parameters<typeof stageMultiPackagePublish>[0] {
  const entry = makeEntry()
  return {
    allowlist: [entry],
    binaryPathInTail: (triplet: PackAppTriplet) =>
      triplet.startsWith('win32-') ? 'bin/acorn.exe' : 'bin/acorn',
    releaseTag: 'acorn-1.2.3',
    sourceRepo: 'example-org/acorn',
    stagingDir: path.join(rootDir, 'staging'),
    tailDirFor: (triplet: PackAppTriplet) =>
      path.join(rootDir, 'packages', `example-acorn-${triplet}`),
    ...overrides,
  }
}

test('MultiPackageStageError preserves message, stage, and optional triplet', () => {
  const withoutTriplet = new MultiPackageStageError(
    'missing row',
    'allowlist-miss',
  )
  assert.ok(withoutTriplet instanceof Error)
  assert.equal(withoutTriplet.name, 'MultiPackageStageError')
  assert.equal(withoutTriplet.message, 'missing row')
  assert.equal(withoutTriplet.stage, 'allowlist-miss')
  assert.equal(withoutTriplet.triplet, undefined)

  const withTriplet = new MultiPackageStageError(
    'hash mismatch',
    'sha-mismatch',
    'darwin-arm64',
  )
  assert.equal(withTriplet.stage, 'sha-mismatch')
  assert.equal(withTriplet.triplet, 'darwin-arm64')
})

test('downloadReleaseAssets passes gh release download args and throws on non-zero exit', async t => {
  const rootDir = makeTempDir(t, 'mpp-download-')
  const config = makeConfig(rootDir)
  mkdirSync(config.stagingDir, { recursive: true })

  const calls: Array<{
    args: readonly string[]
    cmd: string
    cwd: string
  }> = []
  await downloadReleaseAssets(config, async (cmd, args, cwd) => {
    calls.push({ args, cmd, cwd })
    return { code: 0, stderr: '', stdout: '' }
  })

  assert.deepEqual(calls, [
    {
      args: [
        'release',
        'download',
        'acorn-1.2.3',
        '--repo',
        'example-org/acorn',
        '--dir',
        config.stagingDir,
      ],
      cmd: 'gh',
      cwd: config.stagingDir,
    },
  ])

  await assert.rejects(
    () =>
      downloadReleaseAssets(config, async () => ({
        code: 2,
        stderr: 'release not found',
        stdout: '',
      })),
    err => {
      assert.ok(err instanceof MultiPackageStageError)
      assert.equal(err.stage, 'download')
      assert.match(err.message, /exit 2.*release not found/)
      return true
    },
  )
})

test('readReleaseChecksums reads default or custom manifest and fails when missing', t => {
  const rootDir = makeTempDir(t, 'mpp-sums-')
  const config = makeConfig(rootDir)
  mkdirSync(config.stagingDir, { recursive: true })

  const defaultEntry = makeEntry()
  assert.throws(
    () => readReleaseChecksums(config, defaultEntry),
    err => {
      assert.ok(err instanceof MultiPackageStageError)
      assert.equal(err.stage, 'sha-list-missing')
      assert.match(err.message, /SHA256SUMS/)
      return true
    },
  )

  const hashA = 'a'.repeat(64)
  writeFileSync(
    path.join(config.stagingDir, 'SHA256SUMS'),
    `${hashA}  example-acorn-darwin-arm64.tgz\n`,
  )
  const defaultResult = readReleaseChecksums(config, defaultEntry)
  assert.equal(defaultResult.checksumsAsset, 'SHA256SUMS')
  assert.equal(defaultResult.sums.get('example-acorn-darwin-arm64.tgz'), hashA)

  const customEntry = makeEntry({ checksumsAsset: 'checksums.txt' })
  const hashB = 'b'.repeat(64)
  writeFileSync(
    path.join(config.stagingDir, 'checksums.txt'),
    `${hashB}  example-acorn-linux-x64.tar.gz\n`,
  )
  const customResult = readReleaseChecksums(config, customEntry)
  assert.equal(customResult.checksumsAsset, 'checksums.txt')
  assert.equal(customResult.sums.get('example-acorn-linux-x64.tar.gz'), hashB)
})

test('resolveTripletAsset locates archives, cli raw binaries, and throws with expected names', t => {
  const rootDir = makeTempDir(t, 'mpp-resolve-')
  const config = makeConfig(rootDir)
  mkdirSync(config.stagingDir, { recursive: true })

  const cliEntry = makeEntry({ kind: 'cli' })
  const napiEntry = makeEntry({ kind: 'napi' })

  // Archive .tgz and .tar.gz
  const tgzPath = path.join(config.stagingDir, 'example-acorn-darwin-arm64.tgz')
  const tarGzPath = path.join(
    config.stagingDir,
    'example-acorn-linux-x64.tar.gz',
  )
  writeFileSync(tgzPath, 'tgz-bytes')
  writeFileSync(tarGzPath, 'targz-bytes')

  assert.deepEqual(resolveTripletAsset(config, cliEntry, 'darwin-arm64'), {
    archiveName: 'example-acorn-darwin-arm64.tgz',
    assetName: 'example-acorn-darwin-arm64.tgz',
    assetPath: tgzPath,
  })
  assert.deepEqual(resolveTripletAsset(config, cliEntry, 'linux-x64'), {
    archiveName: 'example-acorn-linux-x64.tar.gz',
    assetName: 'example-acorn-linux-x64.tar.gz',
    assetPath: tarGzPath,
  })

  // Raw binary fallback for cli (win32 .exe and non-win32)
  const winRawPath = path.join(config.stagingDir, 'acorn-win32-x64.exe')
  const linuxArmRawPath = path.join(config.stagingDir, 'acorn-linux-arm64')
  writeFileSync(winRawPath, 'exe-bytes')
  writeFileSync(linuxArmRawPath, 'elf-bytes')

  assert.deepEqual(resolveTripletAsset(config, cliEntry, 'win32-x64'), {
    archiveName: undefined,
    assetName: 'acorn-win32-x64.exe',
    assetPath: winRawPath,
  })
  assert.deepEqual(resolveTripletAsset(config, cliEntry, 'linux-arm64'), {
    archiveName: undefined,
    assetName: 'acorn-linux-arm64',
    assetPath: linuxArmRawPath,
  })

  // NAPI ignores raw binaries and requires an archive
  assert.throws(
    () => resolveTripletAsset(config, napiEntry, 'win32-x64'),
    err => {
      assert.ok(err instanceof MultiPackageStageError)
      assert.equal(err.stage, 'download')
      assert.equal(err.triplet, 'win32-x64')
      assert.match(err.message, /acorn-win32-x64\.exe/)
      return true
    },
  )

  // Missing non-win32 asset omits .exe suffix in error message
  assert.throws(
    () => resolveTripletAsset(config, cliEntry, 'darwin-x64'),
    err => {
      assert.ok(err instanceof MultiPackageStageError)
      assert.equal(err.stage, 'download')
      assert.equal(err.triplet, 'darwin-x64')
      assert.match(err.message, /acorn-darwin-x64\)\./)
      return true
    },
  )
})

test('verifiedTripletAssetSha validates checksums and reports missing or mismatched entries', t => {
  const rootDir = makeTempDir(t, 'mpp-verify-sha-')
  mkdirSync(rootDir, { recursive: true })
  const assetPath = path.join(rootDir, 'example-acorn-darwin-arm64.tgz')
  writeFileSync(assetPath, 'hello-binary')
  const actualSha = sha256Hex('hello-binary')

  const asset = {
    archiveName: 'example-acorn-darwin-arm64.tgz',
    assetName: 'example-acorn-darwin-arm64.tgz',
    assetPath,
  }

  // Missing entry in sums
  assert.throws(
    () =>
      verifiedTripletAssetSha(
        asset,
        {
          checksumsAsset: 'SHA256SUMS',
          sums: new Map(),
          sumsPath: path.join(rootDir, 'SHA256SUMS'),
        },
        'darwin-arm64',
      ),
    err => {
      assert.ok(err instanceof MultiPackageStageError)
      assert.equal(err.stage, 'sha-mismatch')
      assert.equal(err.triplet, 'darwin-arm64')
      assert.match(err.message, /not listed in SHA256SUMS/)
      return true
    },
  )

  // Mismatched hash
  assert.throws(
    () =>
      verifiedTripletAssetSha(
        asset,
        {
          checksumsAsset: 'SHA256SUMS',
          sums: new Map([[asset.assetName, '0'.repeat(64)]]),
          sumsPath: path.join(rootDir, 'SHA256SUMS'),
        },
        'darwin-arm64',
      ),
    err => {
      assert.ok(err instanceof MultiPackageStageError)
      assert.equal(err.stage, 'sha-mismatch')
      assert.equal(err.triplet, 'darwin-arm64')
      assert.match(err.message, /sha256 mismatch/)
      return true
    },
  )

  // Matching hash
  const verified = verifiedTripletAssetSha(
    asset,
    {
      checksumsAsset: 'SHA256SUMS',
      sums: new Map([[asset.assetName, actualSha]]),
      sumsPath: path.join(rootDir, 'SHA256SUMS'),
    },
    'darwin-arm64',
  )
  assert.equal(verified, actualSha)
})

test('extractTailArchive handles raw binaries, tar failures, missing/wrong manifest, and success', async t => {
  const rootDir = makeTempDir(t, 'mpp-extract-')
  const config = makeConfig(rootDir)
  mkdirSync(config.stagingDir, { recursive: true })

  // Raw binary skips extraction
  const rawResult = await extractTailArchive(
    config,
    async () => {
      throw new Error('should not invoke command for raw binary')
    },
    {
      archiveName: undefined,
      assetName: 'acorn-linux-x64',
      assetPath: path.join(config.stagingDir, 'acorn-linux-x64'),
    },
    '@vowen-bin/example-acorn-linux-x64',
    'linux-x64',
  )
  assert.equal(rawResult, '')

  const asset = {
    archiveName: 'example-acorn-darwin-arm64.tgz',
    assetName: 'example-acorn-darwin-arm64.tgz',
    assetPath: path.join(config.stagingDir, 'example-acorn-darwin-arm64.tgz'),
  }

  // Tar command failure
  await assert.rejects(
    () =>
      extractTailArchive(
        config,
        async (cmd, args) => {
          assert.equal(cmd, tarExecutable())
          assert.equal(args[0], '-xzf')
          return { code: 1, stderr: 'corrupt tar', stdout: '' }
        },
        asset,
        '@vowen-bin/example-acorn-darwin-arm64',
        'darwin-arm64',
      ),
    err => {
      assert.ok(err instanceof MultiPackageStageError)
      assert.equal(err.stage, 'archive-extract')
      assert.equal(err.triplet, 'darwin-arm64')
      assert.match(err.message, /tar extract failed.*corrupt tar/)
      return true
    },
  )

  // Missing package.json after extract
  await assert.rejects(
    () =>
      extractTailArchive(
        config,
        async () => ({ code: 0, stderr: '', stdout: '' }),
        asset,
        '@vowen-bin/example-acorn-darwin-arm64',
        'darwin-arm64',
      ),
    err => {
      assert.ok(err instanceof MultiPackageStageError)
      assert.equal(err.stage, 'archive-extract')
      assert.equal(err.triplet, 'darwin-arm64')
      assert.match(err.message, /no package\.json/)
      return true
    },
  )

  // Name mismatch in extracted package.json
  await assert.rejects(
    () =>
      extractTailArchive(
        config,
        async (_cmd, args) => {
          const extractDir = args[3]!
          writeFileSync(
            path.join(extractDir, 'package.json'),
            JSON.stringify({ name: '@wrong/pkg' }),
          )
          return { code: 0, stderr: '', stdout: '' }
        },
        asset,
        '@vowen-bin/example-acorn-darwin-arm64',
        'darwin-arm64',
      ),
    err => {
      assert.ok(err instanceof MultiPackageStageError)
      assert.equal(err.stage, 'name-conformance')
      assert.equal(err.triplet, 'darwin-arm64')
      assert.match(err.message, /name mismatch/)
      return true
    },
  )

  // Valid extraction
  const extractDir = await extractTailArchive(
    config,
    async (_cmd, args) => {
      const targetDir = args[3]!
      writeFileSync(
        path.join(targetDir, 'package.json'),
        JSON.stringify({ name: '@vowen-bin/example-acorn-darwin-arm64' }),
      )
      return { code: 0, stderr: '', stdout: '' }
    },
    asset,
    '@vowen-bin/example-acorn-darwin-arm64',
    'darwin-arm64',
  )
  assert.equal(extractDir, path.join(config.stagingDir, 'extract-darwin-arm64'))
})

test('stampTailManifestVersion validates name, writes stamped version, and wraps write errors', t => {
  const rootDir = makeTempDir(t, 'mpp-stamp-')
  const manifestPath = path.join(rootDir, 'package.json')
  t.after(() => {
    mockState.failWriteManifest = false
  })

  writeFileSync(
    manifestPath,
    JSON.stringify({ name: '@other/pkg', version: '0.0.0' }),
  )
  assert.throws(
    () =>
      stampTailManifestVersion(
        manifestPath,
        '@vowen-bin/example-acorn-darwin-arm64',
        '1.2.3',
        'darwin-arm64',
      ),
    err => {
      assert.ok(err instanceof MultiPackageStageError)
      assert.equal(err.stage, 'name-conformance')
      assert.equal(err.triplet, 'darwin-arm64')
      return true
    },
  )

  writeFileSync(
    manifestPath,
    JSON.stringify({
      name: '@vowen-bin/example-acorn-darwin-arm64',
      private: false,
      version: '0.0.0',
    }),
  )
  chmodSync(manifestPath, 0o444)

  stampTailManifestVersion(
    manifestPath,
    '@vowen-bin/example-acorn-darwin-arm64',
    '1.2.3',
    'darwin-arm64',
  )
  assert.equal(
    readFileSync(manifestPath, 'utf8'),
    `${JSON.stringify(
      {
        name: '@vowen-bin/example-acorn-darwin-arm64',
        private: false,
        version: '1.2.3',
      },
      undefined,
      2,
    )}\n`,
  )

  // Write failure wraps into MultiPackageStageError('manifest-write')
  mockState.failWriteManifest = true
  assert.throws(
    () =>
      stampTailManifestVersion(
        manifestPath,
        '@vowen-bin/example-acorn-darwin-arm64',
        '1.2.4',
        'darwin-arm64',
      ),
    err => {
      assert.ok(err instanceof MultiPackageStageError)
      assert.equal(err.stage, 'manifest-write')
      assert.equal(err.triplet, 'darwin-arm64')
      assert.match(err.message, /simulated mirror-lock write failure/)
      return true
    },
  )
})

test('placeTailBinary copies raw binaries with 0755, copies archive binaries, and rejects missing binary', t => {
  const rootDir = makeTempDir(t, 'mpp-place-')
  const rawSource = path.join(rootDir, 'acorn-linux-x64')
  const rawDest = path.join(rootDir, 'tail-raw', 'bin', 'acorn')
  mkdirSync(path.dirname(rawDest), { recursive: true })
  writeFileSync(rawSource, 'raw-elf')

  placeTailBinary(
    {
      archiveName: undefined,
      assetName: 'acorn-linux-x64',
      assetPath: rawSource,
    },
    '',
    'bin/acorn',
    rawDest,
    'linux-x64',
  )
  assert.equal(readFileSync(rawDest, 'utf8'), 'raw-elf')
  assert.equal(statSync(rawDest).mode & 0o777, 0o755)

  const extractDir = path.join(rootDir, 'extracted')
  mkdirSync(extractDir, { recursive: true })
  const archiveAsset = {
    archiveName: 'example-acorn-darwin-arm64.tgz',
    assetName: 'example-acorn-darwin-arm64.tgz',
    assetPath: path.join(rootDir, 'example-acorn-darwin-arm64.tgz'),
  }
  const archiveDest = path.join(rootDir, 'tail-archive', 'bin', 'acorn')
  mkdirSync(path.dirname(archiveDest), { recursive: true })

  assert.throws(
    () =>
      placeTailBinary(
        archiveAsset,
        extractDir,
        'bin/acorn',
        archiveDest,
        'darwin-arm64',
      ),
    err => {
      assert.ok(err instanceof MultiPackageStageError)
      assert.equal(err.stage, 'archive-extract')
      assert.equal(err.triplet, 'darwin-arm64')
      return true
    },
  )

  mkdirSync(path.join(extractDir, 'bin'), { recursive: true })
  writeFileSync(path.join(extractDir, 'bin', 'acorn'), 'mach-o-bin')
  placeTailBinary(
    archiveAsset,
    extractDir,
    'bin/acorn',
    archiveDest,
    'darwin-arm64',
  )
  assert.equal(readFileSync(archiveDest, 'utf8'), 'mach-o-bin')
})

test('stageMultiPackagePublish rejects allowlist miss, bad tag version, unexpected triplet, attestation failure, and missing tail dir', async t => {
  const rootDir = makeTempDir(t, 'mpp-stage-errors-')

  // Allowlist miss (also covers default runCommand fallback safely before any spawn)
  await assert.rejects(
    () =>
      stageMultiPackagePublish(
        makeConfig(rootDir, { releaseTag: 'unrelated-1.0.0' }),
      ),
    err => {
      assert.ok(err instanceof MultiPackageStageError)
      assert.equal(err.stage, 'allowlist-miss')
      return true
    },
  )

  // Tag matches allowlist pattern, but extractVersionFromTag returns undefined
  await assert.rejects(
    () =>
      stageMultiPackagePublish(
        makeConfig(rootDir, {
          allowlist: [makeEntry({ tagPattern: /^acorn-noversion$/ })],
          releaseTag: 'acorn-noversion',
          runCommand: async () => ({ code: 0, stderr: '', stdout: '' }),
        }),
      ),
    err => {
      assert.ok(err instanceof MultiPackageStageError)
      assert.equal(err.stage, 'tag-version-parse')
      return true
    },
  )

  // Attestation failure on checksums manifest
  await assert.rejects(
    () =>
      stageMultiPackagePublish(
        makeConfig(rootDir, {
          runCommand: async (cmd, args) => {
            if (cmd === 'gh' && args[0] === 'release') {
              writeFileSync(path.join(rootDir, 'staging', 'SHA256SUMS'), '')
              return { code: 0, stderr: '', stdout: '' }
            }
            return { code: 1, stderr: 'bad manifest sig', stdout: '' }
          },
        }),
      ),
    err => {
      assert.ok(err instanceof MultiPackageStageError)
      assert.equal(err.stage, 'attestation')
      return true
    },
  )

  // Triplet not in allowlist entry's triplets set
  await assert.rejects(
    () =>
      stageMultiPackagePublish(
        makeConfig(rootDir, {
          runCommand: async (cmd, args) => {
            if (cmd === 'gh' && args[0] === 'release') {
              writeFileSync(path.join(rootDir, 'staging', 'SHA256SUMS'), '')
            }
            return { code: 0, stderr: '', stdout: '' }
          },
          tripletsFilter: ['linux-arm64'],
        }),
      ),
    err => {
      assert.ok(err instanceof MultiPackageStageError)
      assert.equal(err.stage, 'triplet-conformance')
      assert.equal(err.triplet, 'linux-arm64')
      return true
    },
  )

  // Missing consumer tail directory
  await assert.rejects(
    () =>
      stageMultiPackagePublish(
        makeConfig(rootDir, {
          runCommand: async (cmd, args) => {
            const stagingDir = path.join(rootDir, 'staging')
            if (cmd === 'gh' && args[0] === 'release') {
              const rawBytes = Buffer.from('raw-bin')
              writeFileSync(
                path.join(stagingDir, 'acorn-darwin-arm64'),
                rawBytes,
              )
              writeFileSync(
                path.join(stagingDir, 'SHA256SUMS'),
                `${sha256Hex(rawBytes)}  acorn-darwin-arm64\n`,
              )
            }
            return { code: 0, stderr: '', stdout: '' }
          },
          tripletsFilter: ['darwin-arm64'],
        }),
      ),
    err => {
      assert.ok(err instanceof MultiPackageStageError)
      assert.equal(err.stage, 'tail-dir-missing')
      assert.equal(err.triplet, 'darwin-arm64')
      return true
    },
  )
})

test('stageMultiPackagePublish stages napi archives, cli raw binaries, and supports dryRun', async t => {
  const rootDir = makeTempDir(t, 'mpp-stage-ok-')

  // 1. Archive-based NAPI family using date-shortsha + custom checksums file
  const napiEntry = makeEntry({
    binaryName: 'yoga',
    checksumsAsset: 'checksums.txt',
    familyId: 'stuie-yoga',
    kind: 'napi',
    namePrefix: 'stuie-yoga-',
    tagPattern: /^yoga-\d{8}-[0-9a-f]+$/,
    targetScope: '@vowen-addon',
    triplets: ['darwin-arm64', 'linux-x64'],
    versionScheme: 'date-shortsha',
  })

  for (const triplet of napiEntry.triplets) {
    const tailDir = path.join(rootDir, 'napi-tails', `stuie-yoga-${triplet}`)
    mkdirSync(tailDir, { recursive: true })
    writeFileSync(
      path.join(tailDir, 'package.json'),
      JSON.stringify({
        name: `@vowen-addon/stuie-yoga-${triplet}`,
        version: '0.0.0',
      }),
    )
  }

  const archivePayloads: Record<string, { bin: string; name: string }> = {
    'stuie-yoga-darwin-arm64.tgz': {
      bin: 'darwin-arm64-addon-bytes',
      name: '@vowen-addon/stuie-yoga-darwin-arm64',
    },
    'stuie-yoga-linux-x64.tar.gz': {
      bin: 'linux-x64-addon-bytes',
      name: '@vowen-addon/stuie-yoga-linux-x64',
    },
  }

  const napiStagingDir = path.join(rootDir, 'napi-staging')
  // Pre-seed stale file to verify Stage 3 resets stagingDir
  mkdirSync(napiStagingDir, { recursive: true })
  writeFileSync(path.join(napiStagingDir, 'stale.txt'), 'stale')

  const napiCommand = async (
    cmd: string,
    args: readonly string[],
  ): Promise<RunResult> => {
    if (cmd === 'gh' && args[0] === 'release') {
      const lines: string[] = []
      for (const [assetName] of Object.entries(archivePayloads)) {
        const assetContent = `archive:${assetName}`
        writeFileSync(path.join(napiStagingDir, assetName), assetContent)
        lines.push(`${sha256Hex(assetContent)}  ${assetName}`)
      }
      writeFileSync(
        path.join(napiStagingDir, 'checksums.txt'),
        `${lines.join('\n')}\n`,
      )
      return { code: 0, stderr: '', stdout: '' }
    }
    if (cmd === 'gh' && args[0] === 'attestation') {
      return { code: 0, stderr: '', stdout: '' }
    }
    if (cmd === tarExecutable()) {
      const archiveBase = path.basename(args[1]!)
      const extractDir = args[3]!
      const payload = archivePayloads[archiveBase]!
      writeFileSync(
        path.join(extractDir, 'package.json'),
        JSON.stringify({ name: payload.name }),
      )
      writeFileSync(path.join(extractDir, 'yoga.node'), payload.bin)
      return { code: 0, stderr: '', stdout: '' }
    }
    return { code: 1, stderr: `unexpected command ${cmd}`, stdout: '' }
  }

  // First run dryRun: true
  const dryResult = await stageMultiPackagePublish({
    allowlist: [napiEntry],
    binaryPathInTail: () => 'yoga.node',
    dryRun: true,
    releaseTag: 'yoga-20260507-f1e66a5',
    runCommand: napiCommand,
    sourceRepo: 'example-org/acorn',
    stagingDir: napiStagingDir,
    tailDirFor: triplet =>
      path.join(rootDir, 'napi-tails', `stuie-yoga-${triplet}`),
  })
  assert.equal(dryResult.version, '20260507.0.0-f1e66a5')
  assert.equal(dryResult.tails.length, 2)
  assert.equal(existsSync(path.join(napiStagingDir, 'stale.txt')), false)
  // Consumer files untouched during dryRun
  assert.equal(
    JSON.parse(
      readFileSync(
        path.join(
          rootDir,
          'napi-tails',
          'stuie-yoga-darwin-arm64',
          'package.json',
        ),
        'utf8',
      ),
    ).version,
    '0.0.0',
  )
  assert.equal(
    existsSync(
      path.join(rootDir, 'napi-tails', 'stuie-yoga-darwin-arm64', 'yoga.node'),
    ),
    false,
  )

  // Real stage run (dryRun omitted)
  const napiResult = await stageMultiPackagePublish({
    allowlist: [napiEntry],
    binaryPathInTail: () => 'yoga.node',
    releaseTag: 'yoga-20260507-f1e66a5',
    runCommand: napiCommand,
    sourceRepo: 'example-org/acorn',
    stagingDir: napiStagingDir,
    tailDirFor: triplet =>
      path.join(rootDir, 'napi-tails', `stuie-yoga-${triplet}`),
  })
  assert.equal(napiResult.tails.length, 2)
  assert.equal(
    readFileSync(napiResult.tails[0]!.stagedBinary, 'utf8'),
    'darwin-arm64-addon-bytes',
  )
  assert.equal(
    readFileSync(napiResult.tails[1]!.stagedBinary, 'utf8'),
    'linux-x64-addon-bytes',
  )
  assert.equal(
    JSON.parse(readFileSync(napiResult.tails[0]!.stagedManifest, 'utf8'))
      .version,
    '20260507.0.0-f1e66a5',
  )

  // 2. Raw-binary CLI family with tripletsFilter
  const cliEntry = makeEntry({ triplets: ['darwin-arm64', 'win32-x64'] })
  const winTailDir = path.join(rootDir, 'cli-tails', 'example-acorn-win32-x64')
  mkdirSync(winTailDir, { recursive: true })
  writeFileSync(
    path.join(winTailDir, 'package.json'),
    JSON.stringify({
      name: '@vowen-bin/example-acorn-win32-x64',
      version: '0.0.0',
    }),
  )
  const cliStagingDir = path.join(rootDir, 'cli-staging')
  const cliResult = await stageMultiPackagePublish({
    allowlist: [cliEntry],
    binaryPathInTail: triplet =>
      triplet.startsWith('win32-') ? 'bin/acorn.exe' : 'bin/acorn',
    releaseTag: 'acorn-2.0.0-rc.1',
    runCommand: async (cmd, args) => {
      if (cmd === 'gh' && args[0] === 'release') {
        writeFileSync(
          path.join(cliStagingDir, 'acorn-win32-x64.exe'),
          'mz-pe-binary',
        )
        writeFileSync(
          path.join(cliStagingDir, 'SHA256SUMS'),
          `${sha256Hex('mz-pe-binary')}  acorn-win32-x64.exe\n`,
        )
      }
      return { code: 0, stderr: '', stdout: '' }
    },
    sourceRepo: 'example-org/acorn',
    stagingDir: cliStagingDir,
    tailDirFor: triplet =>
      path.join(rootDir, 'cli-tails', `example-acorn-${triplet}`),
    tripletsFilter: ['win32-x64'],
  })

  assert.equal(cliResult.version, '2.0.0-rc.1')
  assert.equal(cliResult.tails.length, 1)
  assert.equal(cliResult.tails[0]!.triplet, 'win32-x64')
  assert.equal(
    readFileSync(cliResult.tails[0]!.stagedBinary, 'utf8'),
    'mz-pe-binary',
  )
  assert.equal(statSync(cliResult.tails[0]!.stagedBinary).mode & 0o777, 0o755)
})
