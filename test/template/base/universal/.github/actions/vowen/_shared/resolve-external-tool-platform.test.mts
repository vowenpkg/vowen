import assert from 'node:assert/strict'
import * as realFs from 'node:fs'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'

interface MockProcessState {
  arch: string
  platform: string
  report: {
    getReport?: () => { header?: { glibcVersionRuntime?: unknown } }
  } | null
}

interface MockFsState {
  dirs: Map<string, string[] | Error> | null
}

const mockProcessKey = '__vowenTestPlatformMockProcess__'
const mockFsKey = '__vowenTestPlatformMockFs__'

const mockProcessState: MockProcessState = {
  arch: process.arch,
  platform: process.platform,
  report: {
    getReport: () => ({ header: {} }),
  },
}

const mockFsState: MockFsState = {
  dirs: null,
}

;(globalThis as Record<string, unknown>)[mockProcessKey] = {
  get arch() {
    return mockProcessState.arch
  },
  get platform() {
    return mockProcessState.platform
  },
  get report() {
    return mockProcessState.report
  },
}

;(globalThis as Record<string, unknown>)[mockFsKey] = {
  existsSync(target: string) {
    if (mockFsState.dirs !== null) {
      return mockFsState.dirs.has(target)
    }
    return realFs.existsSync(target)
  },
  readdirSync(target: string) {
    if (mockFsState.dirs !== null) {
      const entry = mockFsState.dirs.get(target)
      if (entry instanceof Error) {
        throw entry
      }
      if (entry) {
        return entry
      }
      throw new Error(`ENOENT: ${target}`)
    }
    return realFs.readdirSync(target)
  },
  readFileSync(
    target: realFs.PathOrFileDescriptor,
    options?: BufferEncoding | { encoding?: BufferEncoding | null },
  ) {
    return realFs.readFileSync(
      target,
      options as Parameters<typeof realFs.readFileSync>[1],
    )
  },
}

const targetSuffix =
  '/template/base/universal/.github/actions/vowen/_shared/resolve-external-tool-platform.mts'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier === 'node:process' || specifier === 'node:fs') &&
      context.parentURL?.includes(targetSuffix)
    ) {
      return {
        shortCircuit: true,
        url: `mock:platform-${specifier.slice(5)}`,
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:platform-process') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `export default globalThis['${mockProcessKey}']`,
      }
    }
    if (url === 'mock:platform-fs') {
      return {
        shortCircuit: true,
        format: 'module',
        source: `const fsMock = globalThis['${mockFsKey}']
export const existsSync = (...args) => fsMock.existsSync(...args)
export const readdirSync = (...args) => fsMock.readdirSync(...args)
export const readFileSync = (...args) => fsMock.readFileSync(...args)`,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  GO_OS_ARCH,
  canonicalPlatformKey,
  readVersionFromFile,
  resolveGoAssetFromManifest,
  resolvePlatformEntry,
} =
  await import('../../../../../../../../template/base/universal/.github/actions/vowen/_shared/resolve-external-tool-platform.mts')

function resetMocks(t: { after: (fn: () => void) => void }): void {
  const prevArch = mockProcessState.arch
  const prevPlatform = mockProcessState.platform
  const prevReport = mockProcessState.report
  const prevDirs = mockFsState.dirs
  t.after(() => {
    mockProcessState.arch = prevArch
    mockProcessState.platform = prevPlatform
    mockProcessState.report = prevReport
    mockFsState.dirs = prevDirs
  })
}

describe('resolve-external-tool-platform', () => {
  it('exports expected GO_OS_ARCH mappings', () => {
    assert.deepEqual(GO_OS_ARCH['darwin-arm64'], {
      arch: 'arm64',
      os: 'darwin',
    })
    assert.deepEqual(GO_OS_ARCH['darwin-x64'], {
      arch: 'amd64',
      os: 'darwin',
    })
    assert.deepEqual(GO_OS_ARCH['linux-arm64'], {
      arch: 'arm64',
      os: 'linux',
    })
    assert.deepEqual(GO_OS_ARCH['linux-arm64-musl'], {
      arch: 'arm64',
      os: 'linux',
    })
    assert.deepEqual(GO_OS_ARCH['linux-x64'], {
      arch: 'amd64',
      os: 'linux',
    })
    assert.deepEqual(GO_OS_ARCH['linux-x64-musl'], {
      arch: 'amd64',
      os: 'linux',
    })
    assert.deepEqual(GO_OS_ARCH['win32-arm64'], {
      arch: 'arm64',
      os: 'windows',
    })
    assert.deepEqual(GO_OS_ARCH['win32-x64'], {
      arch: 'amd64',
      os: 'windows',
    })
  })

  it('canonicalPlatformKey resolves darwin, win32, and throws on unsupported arch or platform', t => {
    resetMocks(t)

    mockProcessState.platform = 'darwin'
    mockProcessState.arch = 'arm64'
    assert.equal(canonicalPlatformKey(), 'darwin-arm64')

    mockProcessState.platform = 'win32'
    mockProcessState.arch = 'x64'
    assert.equal(canonicalPlatformKey(), 'win32-x64')

    mockProcessState.arch = 'ia32'
    assert.throws(() => canonicalPlatformKey(), /unsupported arch: ia32/)

    mockProcessState.arch = 'x64'
    mockProcessState.platform = 'freebsd'
    assert.throws(() => canonicalPlatformKey(), /unsupported platform: freebsd/)
  })

  it('canonicalPlatformKey detects linux glibc and musl via report and ld-musl files', t => {
    resetMocks(t)
    mockProcessState.platform = 'linux'
    mockProcessState.arch = 'x64'

    mockProcessState.report = {
      getReport: () => ({ header: { glibcVersionRuntime: 'musl' } }),
    }
    assert.equal(canonicalPlatformKey(), 'linux-x64-musl')

    mockProcessState.report = {
      getReport: () => ({ header: { glibcVersionRuntime: '2.39' } }),
    }
    assert.equal(canonicalPlatformKey(), 'linux-x64')

    mockProcessState.report = null
    mockFsState.dirs = new Map([['/lib64', ['ld-musl-x86_64.so.1']]])
    assert.equal(canonicalPlatformKey(), 'linux-x64-musl')

    mockFsState.dirs = new Map([
      ['/lib', ['libc.so.6']],
      ['/lib64', new Error('EACCES')],
    ])
    assert.equal(canonicalPlatformKey(), 'linux-x64')
  })

  it('resolvePlatformEntry returns direct hit, musl-to-glibc fallback, or undefined', () => {
    const platforms = {
      'darwin-arm64': { asset: 'tool-darwin.tar.gz', integrity: 'sha256-a' },
      'linux-x64': { asset: 'tool-linux.tar.gz', integrity: 'sha256-b' },
    }

    assert.deepEqual(
      { ...resolvePlatformEntry(platforms, 'darwin-arm64') },
      {
        entry: { asset: 'tool-darwin.tar.gz', integrity: 'sha256-a' },
        fallbackKey: undefined,
      },
    )

    assert.deepEqual(
      { ...resolvePlatformEntry(platforms, 'linux-x64-musl') },
      {
        entry: { asset: 'tool-linux.tar.gz', integrity: 'sha256-b' },
        fallbackKey: 'linux-x64',
      },
    )

    assert.deepEqual(
      { ...resolvePlatformEntry(platforms, 'linux-arm64-musl') },
      {
        entry: undefined,
        fallbackKey: undefined,
      },
    )

    assert.deepEqual(
      { ...resolvePlatformEntry(platforms, 'win32-x64') },
      {
        entry: undefined,
        fallbackKey: undefined,
      },
    )
  })

  it('readVersionFromFile extracts go.mod version or returns empty string', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-go-mod-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    assert.equal(readVersionFromFile(''), '')
    assert.equal(readVersionFromFile(path.join(dir, 'missing.mod')), '')

    const patchMod = path.join(dir, 'patch.mod')
    writeFileSync(patchMod, 'module example.com/app\n\ngo 1.24.2\n')
    assert.equal(readVersionFromFile(patchMod), '1.24.2')

    const minorMod = path.join(dir, 'minor.mod')
    writeFileSync(minorMod, 'module example.com/app\ngo 1.23\n')
    assert.equal(readVersionFromFile(minorMod), '1.23')

    const noGoMod = path.join(dir, 'empty.mod')
    writeFileSync(noGoMod, 'module example.com/app\n')
    assert.equal(readVersionFromFile(noGoMod), '')
  })

  it('resolveGoAssetFromManifest resolves matching archive and rejects invalid manifests', () => {
    const manifest = [
      {
        version: 'go1.24.2',
        stable: false,
        files: [
          {
            os: 'linux',
            arch: 'amd64',
            kind: 'archive',
            filename: 'go1.24.2.rc1.linux-amd64.tar.gz',
            sha256: 'deadbeef',
          },
        ],
      },
      {
        version: 'go1.24.2',
        stable: true,
        files: [
          {
            os: 'linux',
            arch: 'amd64',
            kind: 'installer',
            filename: 'go1.24.2.linux-amd64.pkg',
            sha256: '1111',
          },
          {
            os: 'linux',
            arch: 'amd64',
            kind: 'archive',
            filename: 'go1.24.2.linux-amd64.tar.gz',
            sha256: 'abcd1234',
          },
          {
            os: 'windows',
            arch: 'amd64',
            kind: 'archive',
            filename: 'go1.24.2.windows-amd64.zip',
            sha256: '',
          },
        ],
      },
      {
        version: 'go1.24.1',
        stable: true,
        files: undefined,
      },
    ]

    assert.deepEqual(
      { ...resolveGoAssetFromManifest(manifest, '1.24.2', 'linux-x64-musl') },
      {
        asset: 'https://go.dev/dl/go1.24.2.linux-amd64.tar.gz',
        integrity: 'sha256-abcd1234',
        version: '1.24.2',
      },
    )

    assert.throws(
      () => resolveGoAssetFromManifest(manifest, '1.24.2', 'freebsd-x64'),
      /go: no os\/arch mapping for freebsd-x64/,
    )

    assert.throws(
      () =>
        resolveGoAssetFromManifest({ not: 'an-array' }, '1.24.2', 'linux-x64'),
      /go\.dev manifest has no stable release 'go1\.24\.2'/,
    )

    assert.throws(
      () => resolveGoAssetFromManifest(manifest, '1.99.0', 'linux-x64'),
      /go\.dev manifest has no stable release 'go1\.99\.0'/,
    )

    assert.throws(
      () => resolveGoAssetFromManifest(manifest, '1.24.2', 'win32-x64'),
      /go\.dev release go1\.24\.2 has no archive for windows-amd64/,
    )

    assert.throws(
      () => resolveGoAssetFromManifest(manifest, '1.24.1', 'linux-x64'),
      /go\.dev release go1\.24\.1 has no archive for linux-amd64/,
    )
  })
})
