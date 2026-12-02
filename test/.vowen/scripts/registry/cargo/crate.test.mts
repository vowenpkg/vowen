import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

interface LogEntry {
  level: 'fail' | 'log' | 'success' | 'warn'
  message: string
}

interface CaptureCall {
  args: string[]
  cmd: string
  cwd: string
  options: Record<string, unknown> | undefined
}

interface InheritCall {
  args: string[]
  cmd: string
  cwd: string
  env: NodeJS.ProcessEnv | undefined
}

interface CrateMockState {
  alreadyPublished: boolean
  crateSha256Value: string
  ensureTeamOwnerResult: string | undefined
  inheritCalls: InheritCall[]
  inheritHandler: (
    cmd: string,
    args: string[],
    cwd: string,
    env: NodeJS.ProcessEnv | undefined,
  ) => Promise<number>
  liveGateResult: boolean
  logs: LogEntry[]
  pkg: {
    manifestPath: string
    name: string
    repository?: string | undefined
    version: string
  }
  pinnedValue: boolean
  pinReadmeCalls: Array<Record<string, unknown>>
  publishedChecksum: string | undefined
  publishedChecksumsQueue: Array<string | undefined>
  readCargoCalls: Array<string | undefined>
  releaseGateCalls: Array<Record<string, unknown>>
  runCaptureCalls: CaptureCall[]
  runCaptureHandler: (
    cmd: string,
    args: string[],
    cwd: string,
    options: Record<string, unknown> | undefined,
  ) => Promise<{ code: number; stderr: string; stdout: string }>
  tempRoot: string
}

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-cargo-crate-test-'))
const MOCK_KEY = Symbol.for('vowen.test.cargoCrateMocks')

const mockState: CrateMockState = {
  alreadyPublished: false,
  crateSha256Value: 'a'.repeat(64),
  ensureTeamOwnerResult: undefined,
  inheritCalls: [],
  inheritHandler: async () => 0,
  liveGateResult: true,
  logs: [],
  pkg: {
    manifestPath: path.join(tempRoot, 'Cargo.toml'),
    name: 'vowen-test-crate',
    repository: 'https://github.com/example-org/vowen',
    version: '0.1.0',
  },
  pinnedValue: false,
  pinReadmeCalls: [],
  publishedChecksum: undefined,
  publishedChecksumsQueue: [],
  readCargoCalls: [],
  releaseGateCalls: [],
  runCaptureCalls: [],
  runCaptureHandler: async () => ({ code: 0, stderr: '', stdout: '' }),
  tempRoot,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:crate-shared-base') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoCrateMocks')]
          export const rootPath = state.tempRoot
          export const logger = {
            log: message => state.logs.push({ level: 'log', message }),
            warn: message => state.logs.push({ level: 'warn', message }),
            fail: message => state.logs.push({ level: 'fail', message }),
            success: message => state.logs.push({ level: 'success', message }),
          }
          export function runCapture(cmd, args, cwd, options) {
            state.runCaptureCalls.push({ cmd, args, cwd, options })
            return state.runCaptureHandler(cmd, args, cwd, options)
          }
          export function runInherit(cmd, args, cwd, env) {
            state.inheritCalls.push({ cmd, args, cwd, env })
            return state.inheritHandler(cmd, args, cwd, env)
          }
        `,
      }
    }
    if (url === 'mock:crate-pin-readme') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoCrateMocks')]
          export async function withPinnedReadme(config, fn) {
            state.pinReadmeCalls.push(config)
            return await fn(state.pinnedValue)
          }
        `,
      }
    }
    if (url === 'mock:crate-release') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoCrateMocks')]
          export async function releaseBehindLiveGate(config) {
            state.releaseGateCalls.push(config)
            await config.isLive()
            await config.packAssets()
            return state.liveGateResult
          }
        `,
      }
    }
    if (url === 'mock:crate-registry') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoCrateMocks')]
          export async function isAlreadyPublished() {
            return state.alreadyPublished
          }
          export async function fetchPublishedCrateChecksum() {
            if (state.publishedChecksumsQueue.length > 0) {
              return state.publishedChecksumsQueue.shift()
            }
            return state.publishedChecksum
          }
        `,
      }
    }
    if (url === 'mock:crate-trusted-token') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.cargoCrateMocks')]
          export async function ensureTeamOwner() {
            return state.ensureTeamOwnerResult
          }
        `,
      }
    }
    if (url === 'mock:crate-cargo-shared') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import path from 'node:path'
          const state = globalThis[Symbol.for('vowen.test.cargoCrateMocks')]
          export function cratePath(name, version) {
            return path.join(state.tempRoot, 'target', 'package', name + '-' + version + '.crate')
          }
          export function crateSha256() {
            return state.crateSha256Value
          }
          export async function readCargoPackage(packageName) {
            state.readCargoCalls.push(packageName)
            return state.pkg
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/registry/cargo/crate.mts')
    ) {
      const map: Record<string, string> = {
        '../pin-readme.mts': 'mock:crate-pin-readme',
        '../release.mts': 'mock:crate-release',
        '../shared.mts': 'mock:crate-shared-base',
        './registry.mts': 'mock:crate-registry',
        './shared.mts': 'mock:crate-cargo-shared',
        './trusted-token.mts': 'mock:crate-trusted-token',
      }
      const mapped = map[specifier]
      if (mapped) {
        return { shortCircuit: true, url: mapped }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  currentHeadSha,
  finalizePublishedCrateRelease,
  packCrate,
  packCrateAssets,
  runDirect,
  writeCrateReleaseAssets,
} = await import('../../../../../.vowen/scripts/registry/cargo/crate.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
})

function resetMocks(): void {
  const pkgDir = path.join(tempRoot, 'target', 'package')
  rmSync(pkgDir, { recursive: true, force: true })
  mkdirSync(pkgDir, { recursive: true })

  mockState.alreadyPublished = false
  mockState.crateSha256Value = 'a'.repeat(64)
  mockState.ensureTeamOwnerResult = undefined
  mockState.inheritCalls.length = 0
  mockState.inheritHandler = async () => 0
  mockState.liveGateResult = true
  mockState.logs.length = 0
  mockState.pkg = {
    manifestPath: path.join(tempRoot, 'Cargo.toml'),
    name: 'vowen-test-crate',
    repository: 'https://github.com/example-org/vowen',
    version: '0.1.0',
  }
  mockState.pinnedValue = false
  mockState.pinReadmeCalls.length = 0
  mockState.publishedChecksum = undefined
  mockState.publishedChecksumsQueue.length = 0
  mockState.readCargoCalls.length = 0
  mockState.releaseGateCalls.length = 0
  mockState.runCaptureCalls.length = 0
  mockState.runCaptureHandler = async () => ({
    code: 0,
    stderr: '',
    stdout: '',
  })
}

function writeFakeCrate(name = 'vowen-test-crate', version = '0.1.0'): string {
  const filePath = path.join(
    tempRoot,
    'target',
    'package',
    `${name}-${version}.crate`,
  )
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, 'fake-crate-archive-bytes')
  return filePath
}

test('packCrate builds cargo package args and checks exit code and output file', async () => {
  resetMocks()
  mockState.runCaptureHandler = async () => {
    writeFakeCrate('demo', '1.2.3')
    return { code: 0, stderr: '', stdout: '' }
  }

  const packed = await packCrate('demo', '1.2.3', {
    allowDirty: true,
    locked: true,
  })
  assert.equal(
    packed,
    path.join(tempRoot, 'target', 'package', 'demo-1.2.3.crate'),
  )
  assert.deepEqual(mockState.runCaptureCalls[0]?.args, [
    'package',
    '--package',
    'demo',
    '--locked',
    '--allow-dirty',
  ])
  assert.equal(
    (
      mockState.runCaptureCalls[0]?.options?.['env'] as Record<string, string>
    )?.['MBX_REMOTE_URL'],
    '',
  )

  resetMocks()
  mockState.runCaptureHandler = async () => ({
    code: 0,
    stderr: '',
    stdout: '',
  })
  assert.equal(await packCrate('demo', '1.2.3', { locked: false }), undefined)
  assert.deepEqual(mockState.runCaptureCalls[0]?.args, [
    'package',
    '--package',
    'demo',
  ])

  resetMocks()
  mockState.runCaptureHandler = async () => {
    writeFakeCrate('demo', '1.2.3')
    return { code: 1, stderr: 'err', stdout: '' }
  }
  assert.equal(await packCrate('demo', '1.2.3', { locked: true }), undefined)
})

test('writeCrateReleaseAssets and packCrateAssets compute checksums and throw on failed pack', async () => {
  resetMocks()
  const crateFile = writeFakeCrate('asset-pkg', '0.2.0')
  const expectedBytes = readFileSync(crateFile)
  const expectedSha1 = crypto
    .createHash('sha1')
    .update(expectedBytes)
    .digest('hex')
  const expectedSha512 = crypto
    .createHash('sha512')
    .update(expectedBytes)
    .digest('base64')

  mockState.runCaptureHandler = async () => ({
    code: 0,
    stderr: '',
    stdout: '',
  })
  const assets = await packCrateAssets('asset-pkg', '0.2.0', {
    allowDirty: true,
  })
  const checksumsPath = path.join(path.dirname(crateFile), 'checksums.txt')
  assert.deepEqual(assets, [crateFile, checksumsPath])
  assert.equal(
    readFileSync(checksumsPath, 'utf8'),
    `sha1: ${expectedSha1}  asset-pkg-0.2.0.crate\nsha512-base64: ${expectedSha512}  asset-pkg-0.2.0.crate\n`,
  )
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'log' && l.message.includes(`Crate sha1 ${expectedSha1}`),
    ),
  )

  resetMocks()
  mockState.runCaptureHandler = async () => ({
    code: 1,
    stderr: '',
    stdout: '',
  })
  await assert.rejects(
    () => packCrateAssets('asset-pkg', '0.2.0'),
    /Cargo release assets are unavailable\. Where: asset-pkg@0\.2\.0/,
  )

  // Also test writeCrateReleaseAssets directly
  const directCrate = writeFakeCrate('direct-asset', '0.3.0')
  const directAssets = await writeCrateReleaseAssets(directCrate)
  assert.equal(directAssets.length, 2)
})

test('finalizePublishedCrateRelease validates ownership, live checksums, and delegates to live gate', async () => {
  resetMocks()
  mockState.ensureTeamOwnerResult = 'missing vowen team'
  await assert.rejects(
    () =>
      finalizePublishedCrateRelease({
        archivePath: '/tmp/unused.crate',
        name: 'my-crate',
        sha256: 'abc',
        version: '0.1.0',
      }),
    /Cargo release ownership is incomplete\. Where: my-crate@0\.1\.0\. Saw missing vowen team/,
  )

  resetMocks()
  const crateFile = writeFakeCrate('my-crate', '0.1.0')
  mockState.publishedChecksum = 'abc'
  mockState.liveGateResult = true
  const ok = await finalizePublishedCrateRelease({
    archivePath: crateFile,
    name: 'my-crate',
    sha256: 'abc',
    version: '0.1.0',
  })
  assert.equal(ok, true)
  assert.equal(mockState.releaseGateCalls.length, 1)

  // Check isLive() returning false when publishedSha is missing
  resetMocks()
  const crateFile2 = writeFakeCrate('my-crate', '0.1.0')
  mockState.publishedChecksum = undefined
  mockState.liveGateResult = false
  const prevReleaseHook = mockState.releaseGateCalls
  // Exercise isLive() directly via captured config
  await finalizePublishedCrateRelease({
    archivePath: crateFile2,
    name: 'my-crate',
    sha256: 'abc',
    version: '0.1.0',
  })
  const gateConfig = prevReleaseHook[0] as {
    isLive: () => Promise<boolean>
  }
  const liveResult = await gateConfig.isLive()
  assert.equal(liveResult, false)

  // Check isLive() throwing on checksum mismatch
  mockState.publishedChecksum = 'different-sha'
  await assert.rejects(
    () => gateConfig.isLive(),
    /Crates\.io archive checksum for my-crate@0\.1\.0 differs from the verified archive/,
  )
})

test('currentHeadSha normalizes valid 40-char SHA and throws on git failure or bad SHA', async () => {
  resetMocks()
  mockState.runCaptureHandler = async () => ({
    code: 0,
    stderr: '',
    stdout: `  ${'ABCDEF0123'.repeat(4)}  \n`,
  })
  assert.equal(await currentHeadSha(), 'abcdef0123'.repeat(4))

  resetMocks()
  mockState.runCaptureHandler = async () => ({
    code: 128,
    stderr: 'fatal',
    stdout: '',
  })
  await assert.rejects(
    () => currentHeadSha(),
    /Could not identify the Cargo release commit\. Saw no SHA/,
  )

  resetMocks()
  mockState.runCaptureHandler = async () => ({
    code: 0,
    stderr: '',
    stdout: 'not-a-sha',
  })
  await assert.rejects(
    () => currentHeadSha(),
    /Could not identify the Cargo release commit\. Saw not-a-sha/,
  )
})

test('runDirect handles pack failure and already-published verification branches', async t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  // 1. Pack fails
  resetMocks()
  process.exitCode = undefined
  mockState.runCaptureHandler = async cmd => {
    if (cmd === 'git') {
      return { code: 0, stderr: '', stdout: 'a'.repeat(40) }
    }
    return { code: 1, stderr: '', stdout: '' }
  }
  await runDirect({ dryRun: false, packageName: 'vowen-test-crate' })
  assert.equal(process.exitCode, 1)
  assert.deepEqual(mockState.readCargoCalls, ['vowen-test-crate'])
  assert.ok(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('Could not package'),
    ),
  )

  // 2. Already published, checksum mismatch (undefined -> "no checksum")
  resetMocks()
  process.exitCode = undefined
  mockState.alreadyPublished = true
  mockState.publishedChecksum = undefined
  mockState.runCaptureHandler = async cmd => {
    if (cmd === 'git') {
      return { code: 0, stderr: '', stdout: 'b'.repeat(40) }
    }
    writeFakeCrate()
    return { code: 0, stderr: '', stdout: '' }
  }
  await runDirect({ dryRun: false })
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('Saw no checksum'),
    ),
  )

  // 3. Already published, checksum mismatch (string)
  resetMocks()
  process.exitCode = undefined
  mockState.alreadyPublished = true
  mockState.publishedChecksum = 'wrong-sha'
  mockState.runCaptureHandler = async cmd => {
    if (cmd === 'git') {
      return { code: 0, stderr: '', stdout: 'b'.repeat(40) }
    }
    writeFakeCrate()
    return { code: 0, stderr: '', stdout: '' }
  }
  await runDirect({ dryRun: false })
  assert.equal(process.exitCode, 1)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'fail' && l.message.includes('Saw wrong-sha'),
    ),
  )

  // 4. Already published, checksum matches, dryRun or deferFinalization returns early
  for (const cfg of [
    { dryRun: true },
    { deferFinalization: true, dryRun: false },
  ]) {
    resetMocks()
    process.exitCode = undefined
    mockState.alreadyPublished = true
    mockState.publishedChecksum = mockState.crateSha256Value
    mockState.runCaptureHandler = async cmd => {
      if (cmd === 'git') {
        return { code: 0, stderr: '', stdout: 'c'.repeat(40) }
      }
      writeFakeCrate()
      return { code: 0, stderr: '', stdout: '' }
    }
    await runDirect(cfg)
    assert.equal(process.exitCode, undefined)
    assert.equal(mockState.releaseGateCalls.length, 0)
  }

  // 5. Already published, checksum matches, finalize returns false -> exitCode = 1
  resetMocks()
  process.exitCode = undefined
  mockState.alreadyPublished = true
  mockState.publishedChecksum = mockState.crateSha256Value
  mockState.liveGateResult = false
  mockState.runCaptureHandler = async cmd => {
    if (cmd === 'git') {
      return { code: 0, stderr: '', stdout: 'd'.repeat(40) }
    }
    writeFakeCrate()
    return { code: 0, stderr: '', stdout: '' }
  }
  await runDirect({ dryRun: false })
  assert.equal(process.exitCode, 1)
  assert.equal(mockState.releaseGateCalls.length, 1)
})

test('runDirect handles publish dry-run, failure recovery, deferFinalization, and release gate', async t => {
  const prevExitCode = process.exitCode
  t.after(() => {
    process.exitCode = prevExitCode
  })

  // 1. Fresh dry-run with pinned README
  resetMocks()
  process.exitCode = undefined
  mockState.pinnedValue = true
  mockState.runCaptureHandler = async cmd => {
    if (cmd === 'git') {
      return { code: 0, stderr: '', stdout: 'e'.repeat(40) }
    }
    writeFakeCrate()
    return { code: 0, stderr: '', stdout: '' }
  }
  await runDirect({ dryRun: true })
  assert.equal(process.exitCode, undefined)
  assert.deepEqual(mockState.inheritCalls[0]?.args, [
    'publish',
    '--package',
    'vowen-test-crate',
    '--locked',
    '--allow-dirty',
    '--dry-run',
  ])
  assert.ok(
    mockState.logs.some(
      l => l.level === 'success' && l.message.includes('Dry-run complete'),
    ),
  )

  // 2. cargo publish exits non-zero and crates.io does NOT confirm checksum
  resetMocks()
  process.exitCode = undefined
  mockState.publishedChecksum = 'mismatch'
  mockState.inheritHandler = async () => 101
  mockState.runCaptureHandler = async cmd => {
    if (cmd === 'git') {
      return { code: 0, stderr: '', stdout: 'f'.repeat(40) }
    }
    writeFakeCrate()
    return { code: 0, stderr: '', stdout: '' }
  }
  await runDirect({ dryRun: false })
  assert.equal(process.exitCode, 101)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'fail' &&
        l.message.includes(
          'cargo publish exited 101; crates.io does not confirm',
        ),
    ),
  )

  // 3. cargo publish exits non-zero, crates.io confirms checksum, deferFinalization = true
  resetMocks()
  process.exitCode = undefined
  mockState.publishedChecksum = mockState.crateSha256Value
  mockState.inheritHandler = async () => 101
  mockState.runCaptureHandler = async cmd => {
    if (cmd === 'git') {
      return { code: 0, stderr: '', stdout: '1'.repeat(40) }
    }
    writeFakeCrate()
    return { code: 0, stderr: '', stdout: '' }
  }
  await runDirect({ deferFinalization: true, dryRun: false })
  assert.equal(process.exitCode, undefined)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'warn' &&
        l.message.includes('crates.io confirms the exact archive'),
    ),
  )
  assert.equal(mockState.releaseGateCalls.length, 0)

  // 4. Fresh publish succeeds and finalization returns true then false
  resetMocks()
  process.exitCode = undefined
  mockState.publishedChecksum = mockState.crateSha256Value
  mockState.liveGateResult = true
  mockState.runCaptureHandler = async cmd => {
    if (cmd === 'git') {
      return { code: 0, stderr: '', stdout: '2'.repeat(40) }
    }
    writeFakeCrate()
    return { code: 0, stderr: '', stdout: '' }
  }
  await runDirect({ dryRun: false })
  assert.equal(process.exitCode, undefined)
  assert.equal(mockState.releaseGateCalls.length, 1)

  resetMocks()
  process.exitCode = undefined
  mockState.publishedChecksum = mockState.crateSha256Value
  mockState.liveGateResult = false
  mockState.runCaptureHandler = async cmd => {
    if (cmd === 'git') {
      return { code: 0, stderr: '', stdout: '3'.repeat(40) }
    }
    writeFakeCrate()
    return { code: 0, stderr: '', stdout: '' }
  }
  await runDirect({ dryRun: false })
  assert.equal(process.exitCode, 1)
})
