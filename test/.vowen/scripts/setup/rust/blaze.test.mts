import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { Logger } from '../../../../../.vowen/scripts/logger/logger.mts'
import type {
  RunCommand,
  RunCommandOptions,
  RunCommandResult,
} from '../../../../../.vowen/scripts/setup/ecosystems.mts'

interface BlazeMockState {
  currentPlatform: string
  installToolResult: {
    binPath: string | undefined
    error?: string | undefined
    success: boolean
  }
  installToolCalls: Array<{ name: string; tool: unknown }>
  pickPlatformOverride: boolean
  pickPlatformResult: { asset: string; integrity: string } | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.setupBlazeMocks')
const mockState: BlazeMockState = {
  currentPlatform: 'darwin-arm64',
  installToolCalls: [],
  installToolResult: { binPath: undefined, success: false },
  pickPlatformOverride: false,
  pickPlatformResult: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const blazeUrl = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/setup/rust/blaze.mts'),
).href
const managerUrl = pathToFileURL(
  path.resolve(process.cwd(), '.vowen/scripts/external-tools/manager.mts'),
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:blaze-manager') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realManager from ${JSON.stringify(managerUrl)}
          const state = globalThis[Symbol.for('vowen.test.setupBlazeMocks')]
          export function getCurrentPlatform() {
            return state.currentPlatform
          }
          export function pickPlatformEntry(platforms, hostPlatform) {
            if (state.pickPlatformOverride) {
              return state.pickPlatformResult
            }
            return realManager.pickPlatformEntry(platforms, hostPlatform)
          }
          export async function installTool(name, tool) {
            state.installToolCalls.push({ name, tool })
            return state.installToolResult
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === blazeUrl &&
      specifier === '../../external-tools/manager.mts'
    ) {
      return { shortCircuit: true, url: 'mock:blaze-manager' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  blazeRuntimeEnvironment,
  mbxCargoShimPath,
  resolveBlazeBundlePaths,
  setupBlazeBundle,
  validateBlazeRustcIdentity,
  validateMbxCargoShimTarget,
} = await import('../../../../../.vowen/scripts/setup/rust/blaze.mts')

function createMockLogger(): {
  readonly fails: string[]
  readonly logger: Logger
  readonly logs: string[]
} {
  const logs: string[] = []
  const fails: string[] = []
  const logger = {
    fail(message: string) {
      fails.push(message)
    },
    log(message: string) {
      logs.push(message)
    },
  } as unknown as Logger
  return { fails, logger, logs }
}

function createBlazeBundleFixture(
  t: { after: (fn: () => void) => void },
  options: { rustcIdentity?: string } = {},
): {
  blazeBin: string
  bundleDir: string
  mbxBin: string
  rootDir: string
  toolchainBin: string
} {
  const rootDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-blaze-bundle-'))
  t.after(() => rmSync(rootDir, { recursive: true, force: true }))
  const bundleDir = path.join(rootDir, 'bundle')
  const toolchainDir = path.join(bundleDir, 'toolchain')
  const toolchainBin = path.join(toolchainDir, 'bin')
  const rustSrc = path.join(
    toolchainDir,
    'lib',
    'rustlib',
    'src',
    'rust',
    'library',
  )
  mkdirSync(toolchainBin, { recursive: true })
  mkdirSync(rustSrc, { recursive: true })

  for (const name of [
    'blaze',
    'cargo-blaze',
    'ra-jit',
    'ra-jit-rustc',
    'ra-jit-rustc-first',
    'cargo-ra-jit',
    'mbx',
    ...(process.platform === 'linux' ? ['blaze-proc-macro-srv'] : []),
  ]) {
    writeFileSync(path.join(bundleDir, name), '#!/bin/sh\n', 'utf8')
  }
  for (const bin of ['rustc', 'rustdoc', 'cargo']) {
    writeFileSync(path.join(toolchainBin, bin), '#!/bin/sh\n', 'utf8')
  }
  writeFileSync(
    path.join(bundleDir, 'rustc-version.txt'),
    `${options.rustcIdentity ?? 'rustc 1.90.0-blaze'}\n`,
    'utf8',
  )

  return {
    blazeBin: path.join(bundleDir, 'blaze'),
    bundleDir,
    mbxBin: path.join(bundleDir, 'mbx'),
    rootDir,
    toolchainBin,
  }
}

function writeSetupToolsManifest(
  t: { after: (fn: () => void) => void },
  tools: Record<string, unknown>,
): string {
  const repoRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-blaze-repo-'))
  t.after(() => rmSync(repoRoot, { recursive: true, force: true }))
  const manifestDir = path.join(repoRoot, '.vowen', 'scripts', 'setup')
  mkdirSync(manifestDir, { recursive: true })
  writeFileSync(
    path.join(manifestDir, 'external-tools.json'),
    JSON.stringify({ tools }, null, 2),
    'utf8',
  )
  return repoRoot
}

function withProcessPlatform(
  t: { after: (fn: () => void) => void },
  descriptor: PropertyDescriptor,
): void {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')
  t.after(() => {
    if (original) {
      Object.defineProperty(process, 'platform', original)
    }
  })
  Object.defineProperty(process, 'platform', {
    ...descriptor,
    configurable: true,
  })
}

describe('blaze.mts', () => {
  it('computes mbxCargoShimPath across platforms', () => {
    assert.equal(
      mbxCargoShimPath('/Users/alice', 'darwin'),
      path.join(
        '/Users/alice',
        'Library',
        'Application Support',
        'mbx',
        'bin',
        'cargo',
      ),
    )
    assert.equal(
      mbxCargoShimPath('/home/alice', 'linux', '/xdg/data'),
      path.join('/xdg/data', 'mbx', 'bin', 'cargo'),
    )
    assert.equal(
      mbxCargoShimPath('/home/alice', 'linux'),
      path.join('/home/alice', '.local', 'share', 'mbx', 'bin', 'cargo'),
    )
    assert.equal(mbxCargoShimPath('/Users/alice', 'win32'), undefined)
  })

  it('resolves valid Blaze bundle paths and builds runtime environment', t => {
    const fixture = createBlazeBundleFixture(t)
    const bundle = resolveBlazeBundlePaths(fixture.blazeBin)
    assert.equal(bundle.root, realpathSync(fixture.bundleDir))
    assert.equal(bundle.rustcIdentity, 'rustc 1.90.0-blaze')
    assert.equal(
      bundle.rustc,
      realpathSync(path.join(fixture.toolchainBin, 'rustc')),
    )

    const cargoShim = path.join(fixture.rootDir, 'shim', 'cargo')
    const envWithPath = blazeRuntimeEnvironment({
      bundle,
      cargoShim,
      mbxBin: fixture.mbxBin,
      env: { KEEP: '1', PATH: '/usr/bin' },
    })
    assert.equal(envWithPath['MBX_BLAZE'], '1')
    assert.equal(envWithPath['KEEP'], '1')
    assert.equal(envWithPath['RUSTC'], bundle.rustc)
    assert.equal(envWithPath['RUSTDOC'], bundle.rustdoc)
    assert.equal(envWithPath['CARGO'], bundle.cargo)
    assert.equal(envWithPath['RUST_SRC_PATH'], bundle.rustSrc)
    assert.equal(envWithPath['RUSTUP_TOOLCHAIN'], bundle.toolchain)
    assert.ok(envWithPath['PATH']?.endsWith(`${path.delimiter}/usr/bin`))

    const envWithoutPath = blazeRuntimeEnvironment({
      bundle,
      cargoShim,
      mbxBin: fixture.mbxBin,
      env: {},
    })
    assert.equal(
      envWithoutPath['PATH'],
      [
        path.dirname(cargoShim),
        bundle.root,
        path.join(bundle.toolchain, 'bin'),
        path.dirname(fixture.mbxBin),
      ].join(path.delimiter),
    )
  })

  it('rejects malformed or escaping Blaze bundle layouts', t => {
    const mismatch = createBlazeBundleFixture(t)
    const otherBin = path.join(mismatch.bundleDir, 'blaze-other')
    writeFileSync(otherBin, '#!/bin/sh\n', 'utf8')
    assert.throws(
      () => resolveBlazeBundlePaths(otherBin),
      /Installed Blaze binary does not match the bundle root/,
    )

    const nonRegular = createBlazeBundleFixture(t)
    rmSync(path.join(nonRegular.bundleDir, 'cargo-blaze'))
    mkdirSync(path.join(nonRegular.bundleDir, 'cargo-blaze'))
    assert.throws(
      () => resolveBlazeBundlePaths(nonRegular.blazeBin),
      /Blaze bundle file is not regular: cargo-blaze/,
    )

    const escapingFile = createBlazeBundleFixture(t)
    const outsideFile = path.join(escapingFile.rootDir, 'outside.txt')
    writeFileSync(outsideFile, 'outside', 'utf8')
    rmSync(path.join(escapingFile.bundleDir, 'mbx'))
    symlinkSync(outsideFile, path.join(escapingFile.bundleDir, 'mbx'))
    assert.throws(
      () => resolveBlazeBundlePaths(escapingFile.blazeBin),
      /Blaze bundle file escapes its root: mbx/,
    )

    const escapingToolchain = createBlazeBundleFixture(t)
    const outsideDir = path.join(escapingToolchain.rootDir, 'outside-tc')
    mkdirSync(outsideDir, { recursive: true })
    rmSync(path.join(escapingToolchain.bundleDir, 'toolchain'), {
      recursive: true,
      force: true,
    })
    symlinkSync(outsideDir, path.join(escapingToolchain.bundleDir, 'toolchain'))
    assert.throws(
      () => resolveBlazeBundlePaths(escapingToolchain.blazeBin),
      /Blaze toolchain escapes its bundle root/,
    )

    const badRustSrc = createBlazeBundleFixture(t)
    const rustSrcPath = path.join(
      badRustSrc.bundleDir,
      'toolchain',
      'lib',
      'rustlib',
      'src',
      'rust',
      'library',
    )
    rmSync(rustSrcPath, { recursive: true, force: true })
    writeFileSync(rustSrcPath, 'not-a-directory', 'utf8')
    assert.throws(
      () => resolveBlazeBundlePaths(badRustSrc.blazeBin),
      /Bundled rust-src escapes its bundle root or is missing/,
    )
  })

  it('validates rustc identity and MBX cargo shim target', t => {
    validateBlazeRustcIdentity('  rustc 1.90.0  ', 'rustc 1.90.0')
    assert.throws(
      () => validateBlazeRustcIdentity('rustc 1.89.0', 'rustc 1.90.0'),
      /Bundled rustc identity does not match/,
    )
    assert.throws(
      () => validateBlazeRustcIdentity('rustc 1.90.0', ''),
      /Bundled rustc identity does not match/,
    )

    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-blaze-shim-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const shimDir = path.join(dir, 'mbx-bin')
    mkdirSync(shimDir, { recursive: true })
    const cargoShim = path.join(shimDir, 'cargo')
    const targetFile = path.join(shimDir, 'mbx-target')
    const mbxBin = path.join(dir, 'mbx')
    const otherBin = path.join(dir, 'other-mbx')
    writeFileSync(mbxBin, '#!/bin/sh\n', 'utf8')
    writeFileSync(otherBin, '#!/bin/sh\n', 'utf8')

    assert.throws(
      () => validateMbxCargoShimTarget(cargoShim, mbxBin),
      /MBX Cargo shim target does not match the bundled MBX/,
    )

    writeFileSync(targetFile, 'relative/mbx\n', 'utf8')
    assert.throws(
      () => validateMbxCargoShimTarget(cargoShim, mbxBin),
      /MBX Cargo shim target does not match the bundled MBX/,
    )

    writeFileSync(targetFile, path.join(dir, 'missing-mbx'), 'utf8')
    assert.throws(
      () => validateMbxCargoShimTarget(cargoShim, mbxBin),
      /MBX Cargo shim target does not match the bundled MBX/,
    )

    writeFileSync(targetFile, otherBin, 'utf8')
    assert.throws(
      () => validateMbxCargoShimTarget(cargoShim, mbxBin),
      /MBX Cargo shim target does not match the bundled MBX/,
    )

    writeFileSync(targetFile, `${mbxBin}\n`, 'utf8')
    validateMbxCargoShimTarget(cargoShim, mbxBin)
  })

  it('skips when platform is unsupported or manifest has no Blaze bundle', async t => {
    withProcessPlatform(t, { value: 'win32' })
    const { logger } = createMockLogger()
    const unsupported = await setupBlazeBundle({ logger })
    assert.deepEqual(unsupported, {
      ok: true,
      skipped: true,
      reason: 'no Blaze bundle for this platform',
    })

    withProcessPlatform(t, { value: 'darwin' })

    const noBlazeRepo = writeSetupToolsManifest(t, {})
    assert.deepEqual(
      await setupBlazeBundle({ logger, repoRoot: noBlazeRepo }),
      { ok: true, skipped: true },
    )

    const nonBundleRepo = writeSetupToolsManifest(t, {
      blaze: {
        origin: 'gh-asset',
        repository: 'github:example/blaze',
        tag: 'v1.0.0',
        platforms: {
          'darwin-arm64': {
            asset: 'blaze.tar.gz',
            integrity: 'sha512-abc',
          },
        },
      },
    })
    assert.deepEqual(
      await setupBlazeBundle({ logger, repoRoot: nonBundleRepo }),
      { ok: true, skipped: true },
    )

    const missingPlatformRepo = writeSetupToolsManifest(t, {
      blaze: {
        origin: 'gh-asset',
        repository: 'github:example/blaze',
        tag: 'blaze-bundle-v1.0.0',
        platforms: {
          'win32-x64': {
            asset: 'blaze.zip',
            integrity: 'sha512-abc',
          },
        },
      },
    })
    mockState.currentPlatform = 'darwin-arm64'
    mockState.pickPlatformOverride = false
    assert.deepEqual(
      await setupBlazeBundle({ logger, repoRoot: missingPlatformRepo }),
      {
        ok: true,
        skipped: true,
        reason: 'no Blaze bundle for this platform',
      },
    )
  })

  it('reports failures from installTool, incomplete bundle, rustc check, mbx setup, and shim validation', async t => {
    withProcessPlatform(t, { value: 'darwin' })
    mockState.currentPlatform = 'darwin-arm64'
    mockState.pickPlatformOverride = false

    const repoRoot = writeSetupToolsManifest(t, {
      blaze: {
        origin: 'gh-asset',
        repository: 'github:example/blaze',
        tag: 'blaze-bundle-v1.0.0',
        platforms: {
          'darwin-arm64': {
            asset: 'blaze.tar.gz',
            integrity: 'sha512-abc',
          },
        },
      },
    })

    // 1. installTool fails with explicit error and fallback error
    const { fails, logger } = createMockLogger()
    mockState.installToolResult = {
      binPath: undefined,
      error: 'download failed',
      success: false,
    }
    assert.deepEqual(await setupBlazeBundle({ logger, repoRoot }), {
      ok: false,
      skipped: false,
      reason: 'download failed',
    })
    mockState.installToolResult = {
      binPath: undefined,
      success: false,
    }
    assert.deepEqual(await setupBlazeBundle({ logger, repoRoot }), {
      ok: false,
      skipped: false,
      reason: 'no installed bundle path',
    })
    assert.equal(fails.length, 2)

    // 2. incomplete bundle path throws in resolveBlazeBundlePaths
    const emptyDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-blaze-empty-'))
    t.after(() => rmSync(emptyDir, { recursive: true, force: true }))
    mockState.installToolResult = {
      binPath: path.join(emptyDir, 'blaze'),
      success: true,
    }
    const incomplete = await setupBlazeBundle({ logger, repoRoot })
    assert.equal(incomplete.ok, false)
    assert.equal(incomplete.skipped, false)
    assert.ok(incomplete.reason)

    // 3. rustc identity mismatch
    const fixture = createBlazeBundleFixture(t, {
      rustcIdentity: 'rustc 1.90.0-blaze',
    })
    mockState.installToolResult = { binPath: fixture.blazeBin, success: true }
    const badRustc = await setupBlazeBundle({
      env: { HOME: fixture.rootDir, PATH: '/usr/bin' },
      logger,
      repoRoot,
      runCommand: async () => ({ exitCode: 0, stderr: '', stdout: 'wrong' }),
    })
    assert.deepEqual(badRustc, {
      ok: false,
      skipped: false,
      reason: 'bundled rustc version does not match the bundle manifest',
    })

    // 4. platform switches before shim calculation -> no MBX Cargo shim
    let rustcChecked = false
    withProcessPlatform(t, {
      get() {
        return rustcChecked ? 'win32' : 'darwin'
      },
    })
    const noShim = await setupBlazeBundle({
      env: { HOME: fixture.rootDir, PATH: '/usr/bin' },
      logger,
      platform: 'darwin',
      repoRoot,
      runCommand: async () => {
        rustcChecked = true
        return {
          exitCode: 0,
          stderr: '',
          stdout: 'rustc 1.90.0-blaze\n',
        }
      },
    })
    assert.deepEqual(noShim, {
      ok: true,
      skipped: true,
      reason: 'no MBX Cargo shim for this platform',
    })

    // 5. mbx setup fails or shim does not exist
    withProcessPlatform(t, { value: 'darwin' })
    const failedMbx = await setupBlazeBundle({
      env: { HOME: fixture.rootDir, PATH: '/usr/bin' },
      logger,
      repoRoot,
      runCommand: async (_cmd, args) => {
        if (args[0] === '-Vv') {
          return { exitCode: 0, stderr: '', stdout: 'rustc 1.90.0-blaze\n' }
        }
        return { exitCode: 2, stderr: 'boom', stdout: '' }
      },
    })
    assert.deepEqual(failedMbx, {
      ok: false,
      skipped: false,
      reason: 'MBX Cargo shim setup failed with exit 2',
    })

    // 6. mbx setup exits 0 and creates shim, but mbx-target is missing/invalid
    const shimPath = mbxCargoShimPath(fixture.rootDir, 'darwin')!
    mkdirSync(path.dirname(shimPath), { recursive: true })
    writeFileSync(shimPath, '#!/bin/sh\n', 'utf8')
    const invalidTarget = await setupBlazeBundle({
      env: { HOME: fixture.rootDir, PATH: '/usr/bin' },
      logger,
      repoRoot,
      runCommand: async () => ({
        exitCode: 0,
        stderr: '',
        stdout: 'rustc 1.90.0-blaze\n',
      }),
    })
    assert.deepEqual(invalidTarget, {
      ok: false,
      skipped: false,
      reason: 'MBX Cargo shim target does not match the bundled MBX.',
    })
  })

  it('strips MISE_* env vars, validates shim target, and succeeds', async t => {
    withProcessPlatform(t, { value: 'darwin' })
    mockState.currentPlatform = 'darwin-arm64'
    mockState.pickPlatformOverride = false

    const repoRoot = writeSetupToolsManifest(t, {
      blaze: {
        origin: 'gh-asset',
        repository: 'github:example/blaze',
        tag: 'blaze-bundle-v1.0.0',
        platforms: {
          'darwin-arm64': {
            asset: 'blaze.tar.gz',
            integrity: 'sha512-abc',
          },
        },
      },
    })
    const fixture = createBlazeBundleFixture(t, {
      rustcIdentity: 'rustc 1.90.0-blaze',
    })
    mockState.installToolResult = { binPath: fixture.blazeBin, success: true }

    const shimPath = mbxCargoShimPath(fixture.rootDir, 'darwin')!
    mkdirSync(path.dirname(shimPath), { recursive: true })
    writeFileSync(shimPath, '#!/bin/sh\n', 'utf8')
    writeFileSync(
      path.join(path.dirname(shimPath), 'mbx-target'),
      fixture.mbxBin,
      'utf8',
    )

    const calls: Array<{
      args: readonly string[]
      command: string
      options: RunCommandOptions | undefined
    }> = []
    const runCommand: RunCommand = async (
      command,
      args,
      options,
    ): Promise<RunCommandResult> => {
      calls.push({ args, command, options })
      return { exitCode: 0, stderr: '', stdout: 'rustc 1.90.0-blaze\n' }
    }

    const { logger, logs } = createMockLogger()
    const result = await setupBlazeBundle({
      env: {
        HOME: fixture.rootDir,
        KEEP_VAR: 'yes',
        MISE_DATA_DIR: '/tmp/mise',
        MISE_SHELL: 'zsh',
        PATH: '/usr/bin',
      },
      logger,
      repoRoot,
      runCommand,
    })

    assert.deepEqual(result, { ok: true, skipped: false })
    assert.equal(calls.length, 2)
    assert.deepEqual(calls[0]?.args, ['-Vv'])
    assert.deepEqual(calls[1]?.args, ['setup', '--yes'])
    assert.equal(calls[1]?.options?.env?.['KEEP_VAR'], 'yes')
    assert.equal(calls[1]?.options?.env?.['MISE_DATA_DIR'], undefined)
    assert.equal(calls[1]?.options?.env?.['MISE_SHELL'], undefined)
    assert.ok(
      logs.some(line =>
        line.includes('configured the MBX Cargo shim for Blaze'),
      ),
    )
  })

  it('unregisters hooks on completion', () => {
    hooks.deregister()
    assert.ok(true)
  })
})
