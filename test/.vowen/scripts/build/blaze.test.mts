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
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type { Platform } from '../../../../.vowen/scripts/external-tools/manager.mts'

interface BlazeMockState {
  installResult: {
    binPath?: string | undefined
    error?: string | undefined
    success: boolean
  }
  platform: Platform
  spawnCalls: Array<{
    args: readonly string[]
    command: string
    options: Record<string, unknown>
  }>
  spawnResult: {
    code: number | null
    signal: NodeJS.Signals | null
    stderr: string
    stdout: string
  }
}

const MOCK_KEY = Symbol.for('vowen.test.build.blazeMocks')
const mockState: BlazeMockState = {
  installResult: { success: false },
  platform: 'darwin-arm64',
  spawnCalls: [],
  spawnResult: { code: 0, signal: null, stderr: '', stdout: '' },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const BLAZE_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'build/blaze.mts')).href
const MANAGER_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'external-tools/manager.mts'),
).href
const CHILD_PROCESS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/child-process.mts'),
).href

const MOCK_QUERY = '?blaze-test-mock=1'
const WRAPPER_SOURCES = new Map<string, string>([
  [
    `${MANAGER_URL}${MOCK_QUERY}`,
    `
import * as real from '${MANAGER_URL}'
const state = globalThis[Symbol.for('vowen.test.build.blazeMocks')]
export const pickPlatformEntry = real.pickPlatformEntry
export function getCurrentPlatform() {
  return state.platform
}
export async function installTool() {
  return state.installResult
}
`,
  ],
  [
    `${CHILD_PROCESS_URL}${MOCK_QUERY}`,
    `
const state = globalThis[Symbol.for('vowen.test.build.blazeMocks')]
export function spawn(command, args = [], options = {}) {
  state.spawnCalls.push({ command, args, options })
  return Promise.resolve({ ...state.spawnResult, process: {} })
}
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === BLAZE_URL) {
      const resolved = nextResolve(specifier, context)
      if (WRAPPER_SOURCES.has(`${resolved.url}${MOCK_QUERY}`)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const source = WRAPPER_SOURCES.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
})

const { cargoBlazeEligible, resolveCargoBlazeInvocation } =
  await import('../../../../.vowen/scripts/build/blaze.mts')

function resetMocks(): void {
  mockState.platform = 'darwin-arm64'
  mockState.installResult = { success: false }
  mockState.spawnCalls.length = 0
  mockState.spawnResult = {
    code: 0,
    signal: null,
    stderr: '',
    stdout: '',
  }
}

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-build-blaze-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function writeManifest(repoRoot: string, tools: Record<string, unknown>): void {
  const manifestPath = path.join(
    repoRoot,
    '.vowen',
    'scripts',
    'setup',
    'external-tools.json',
  )
  mkdirSync(path.dirname(manifestPath), { recursive: true })
  writeFileSync(manifestPath, JSON.stringify({ tools }, null, 2))
}

function validBlazeTool(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    origin: 'gh-asset',
    platforms: {
      'darwin-arm64': {
        asset: 'blaze-darwin-arm64.tar.gz',
        integrity: 'sha512-abc',
      },
      'linux-arm64': {
        asset: 'blaze-linux-arm64.tar.gz',
        integrity: 'sha512-def',
      },
      'linux-x64': {
        asset: 'blaze-linux-x64.tar.gz',
        integrity: 'sha512-ghi',
      },
    },
    repository: 'github:example-org/blaze',
    tag: 'blaze-bundle-1.0.0',
    version: '1.0.0',
    ...overrides,
  }
}

function writeToolchain(
  repoRoot: string,
  channel = 'nightly-2026-10-25',
): void {
  writeFileSync(
    path.join(repoRoot, 'rust-toolchain.toml'),
    `[toolchain]\nchannel = "${channel}"\n`,
  )
}

function createBlazeBundle(
  baseDir: string,
  rustcIdentity = 'rustc 1.90.0-nightly',
): {
  blazeBin: string
  mbxBin: string
  rustcBin: string
} {
  const bundleRoot = path.join(baseDir, 'bundle')
  const toolchainBin = path.join(bundleRoot, 'toolchain', 'bin')
  const rustSrc = path.join(
    bundleRoot,
    'toolchain',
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
    'blaze-proc-macro-srv',
  ]) {
    writeFileSync(path.join(bundleRoot, name), '')
  }
  for (const name of ['rustc', 'rustdoc', 'cargo']) {
    writeFileSync(path.join(toolchainBin, name), '')
  }
  writeFileSync(
    path.join(bundleRoot, 'rustc-version.txt'),
    `${rustcIdentity}\n`,
  )

  return {
    blazeBin: path.join(bundleRoot, 'blaze'),
    mbxBin: path.join(bundleRoot, 'mbx'),
    rustcBin: path.join(toolchainBin, 'rustc'),
  }
}

function createCargoShim(
  homeDir: string,
  targetMbxBin: string | undefined,
  xdgDataHome?: string,
): string {
  const shimDir =
    process.platform === 'darwin'
      ? path.join(homeDir, 'Library', 'Application Support', 'mbx', 'bin')
      : path.join(
          xdgDataHome ?? path.join(homeDir, '.local', 'share'),
          'mbx',
          'bin',
        )
  mkdirSync(shimDir, { recursive: true })
  const cargoShim = path.join(shimDir, 'cargo')
  writeFileSync(cargoShim, '')
  if (targetMbxBin !== undefined) {
    writeFileSync(path.join(shimDir, 'mbx-target'), `${targetMbxBin}\n`)
  }
  return cargoShim
}

test('cargoBlazeEligible checks mode, CI env, platform, toolchain, subcommand, and release flags', () => {
  const devConfig = { env: {}, mode: 'dev' as const, repoRoot: '/tmp/repo' }

  assert.equal(
    cargoBlazeEligible(['build', '--workspace'], devConfig, 'darwin-arm64'),
    true,
  )
  assert.equal(cargoBlazeEligible(['build'], devConfig, 'linux-x64'), true)
  assert.equal(cargoBlazeEligible(['build'], devConfig, 'linux-arm64'), true)

  assert.equal(
    cargoBlazeEligible(
      ['build'],
      { ...devConfig, mode: 'prod' },
      'darwin-arm64',
    ),
    false,
  )
  assert.equal(
    cargoBlazeEligible(
      ['build'],
      { ...devConfig, env: { CI: 'true' } },
      'darwin-arm64',
    ),
    false,
  )
  assert.equal(
    cargoBlazeEligible(
      ['build'],
      { ...devConfig, env: { GITHUB_ACTIONS: 'true' } },
      'darwin-arm64',
    ),
    false,
  )
  assert.equal(cargoBlazeEligible(['build'], devConfig, 'win32-x64'), false)
  assert.equal(cargoBlazeEligible(['build'], devConfig, 'darwin-x64'), false)
  assert.equal(
    cargoBlazeEligible(['+nightly', 'build'], devConfig, 'darwin-arm64'),
    false,
  )
  assert.equal(cargoBlazeEligible(['check'], devConfig, 'darwin-arm64'), false)
  assert.equal(cargoBlazeEligible([], devConfig, 'darwin-arm64'), false)

  for (const flag of [
    '--release',
    '-r',
    '--target',
    '--target=x86_64-unknown-linux-gnu',
    '--profile',
    '--profile=release',
  ]) {
    assert.equal(
      cargoBlazeEligible(['build', flag], devConfig, 'darwin-arm64'),
      false,
    )
  }
})

test('resolveCargoBlazeInvocation returns undefined when ineligible or manifest has no verified blaze tool', async t => {
  resetMocks()
  const dir = makeTempDir(t)

  assert.equal(
    await resolveCargoBlazeInvocation(
      ['check'],
      { env: {}, mode: 'dev', repoRoot: dir },
      '/tmp/mbx',
    ),
    undefined,
  )

  writeManifest(dir, {})
  assert.equal(
    await resolveCargoBlazeInvocation(
      ['build'],
      { env: {}, mode: 'dev', repoRoot: dir },
      '/tmp/mbx',
    ),
    undefined,
  )

  writeManifest(dir, {
    blaze: { origin: 'system', version: '1.0.0' },
  })
  assert.equal(
    await resolveCargoBlazeInvocation(
      ['build'],
      { env: {}, mode: 'dev', repoRoot: dir },
      '/tmp/mbx',
    ),
    undefined,
  )

  writeManifest(dir, {
    blaze: validBlazeTool({ version: undefined }),
  })
  assert.equal(
    await resolveCargoBlazeInvocation(
      ['build'],
      { env: {}, mode: 'dev', repoRoot: dir },
      '/tmp/mbx',
    ),
    undefined,
  )

  writeManifest(dir, {
    blaze: validBlazeTool({
      platforms: {
        'linux-x64': { asset: 'blaze.tar.gz', integrity: 'sha512-abc' },
      },
    }),
  })
  assert.equal(
    await resolveCargoBlazeInvocation(
      ['build'],
      { env: {}, mode: 'dev', repoRoot: dir },
      '/tmp/mbx',
    ),
    undefined,
  )

  writeManifest(dir, {
    blaze: validBlazeTool({ tag: 'v1.0.0' }),
  })
  assert.equal(
    await resolveCargoBlazeInvocation(
      ['build'],
      { env: {}, mode: 'dev', repoRoot: dir },
      '/tmp/mbx',
    ),
    undefined,
  )
})

test('resolveCargoBlazeInvocation validates toolchain, install, bundle, wrappers, compiler, and shim', async t => {
  resetMocks()
  const dir = makeTempDir(t)
  writeManifest(dir, { blaze: validBlazeTool() })

  writeToolchain(dir, '1.88.0')
  await assert.rejects(
    () =>
      resolveCargoBlazeInvocation(
        ['build'],
        { env: {}, mode: 'dev', repoRoot: dir },
        '/tmp/mbx',
      ),
    /Blaze compiler mismatch\./,
  )

  writeToolchain(dir, 'nightly-2026-10-25')
  mockState.installResult = { error: 'download failed', success: false }
  await assert.rejects(
    () =>
      resolveCargoBlazeInvocation(
        ['build'],
        { env: {}, mode: 'dev', repoRoot: dir },
        '/tmp/mbx',
      ),
    /Saw download failed;/,
  )

  mockState.installResult = { success: true }
  await assert.rejects(
    () =>
      resolveCargoBlazeInvocation(
        ['build'],
        { env: {}, mode: 'dev', repoRoot: dir },
        '/tmp/mbx',
      ),
    /Saw no executable path;/,
  )

  const brokenBundle = path.join(dir, 'broken-blaze')
  writeFileSync(brokenBundle, '')
  mockState.installResult = { binPath: brokenBundle, success: true }
  await assert.rejects(
    () =>
      resolveCargoBlazeInvocation(
        ['build'],
        { env: {}, mode: 'dev', repoRoot: dir },
        '/tmp/mbx',
      ),
    /Blaze bundle is incomplete\./,
  )

  const bundle = createBlazeBundle(dir)
  mockState.installResult = { binPath: bundle.blazeBin, success: true }

  await assert.rejects(
    () =>
      resolveCargoBlazeInvocation(
        ['build'],
        {
          env: { RUSTC_WRAPPER: 'sccache', RUSTC_WORKSPACE_WRAPPER: 'other' },
          mode: 'dev',
          repoRoot: dir,
        },
        '/tmp/mbx',
      ),
    /Blaze wrapper conflict\. Where: RUSTC_WRAPPER, RUSTC_WORKSPACE_WRAPPER\./,
  )

  await assert.rejects(
    () =>
      resolveCargoBlazeInvocation(
        ['build'],
        {
          env: { RUSTC: path.join(dir, 'does-not-exist-rustc') },
          mode: 'dev',
          repoRoot: dir,
        },
        '/tmp/mbx',
      ),
    /Blaze compiler conflict\. Where: RUSTC\./,
  )

  const otherRustc = path.join(dir, 'other-rustc')
  writeFileSync(otherRustc, '')
  await assert.rejects(
    () =>
      resolveCargoBlazeInvocation(
        ['build'],
        {
          env: { RUSTC: otherRustc },
          mode: 'dev',
          repoRoot: dir,
        },
        '/tmp/mbx',
      ),
    /Blaze compiler conflict\. Where: RUSTC\./,
  )

  mockState.spawnResult = { code: 2, signal: null, stderr: 'bad', stdout: '' }
  await assert.rejects(
    () =>
      resolveCargoBlazeInvocation(
        ['build'],
        { env: {}, mode: 'dev', repoRoot: dir },
        '/tmp/mbx',
      ),
    /Blaze compiler failed\..*Saw exit 2;/,
  )

  mockState.spawnResult = {
    code: 0,
    signal: null,
    stderr: '',
    stdout: 'rustc 1.80.0',
  }
  await assert.rejects(
    () =>
      resolveCargoBlazeInvocation(
        ['build'],
        { env: {}, mode: 'dev', repoRoot: dir },
        '/tmp/mbx',
      ),
    /Blaze compiler identity mismatch\./,
  )

  mockState.spawnResult = {
    code: 0,
    signal: null,
    stderr: '',
    stdout: 'rustc 1.90.0-nightly\n',
  }
  await assert.rejects(
    () =>
      resolveCargoBlazeInvocation(
        ['build'],
        { env: {}, mode: 'dev', repoRoot: dir },
        '/tmp/mbx',
      ),
    /Blaze MBX shim is missing\./,
  )

  const homeNoShim = path.join(dir, 'home-no-shim')
  mkdirSync(homeNoShim, { recursive: true })
  await assert.rejects(
    () =>
      resolveCargoBlazeInvocation(
        ['build'],
        { env: { HOME: homeNoShim }, mode: 'dev', repoRoot: dir },
        '/tmp/mbx',
      ),
    /Blaze MBX shim is missing\./,
  )

  const homeWrongTarget = path.join(dir, 'home-wrong-target')
  createCargoShim(homeWrongTarget, otherRustc)
  await assert.rejects(
    () =>
      resolveCargoBlazeInvocation(
        ['build'],
        { env: { HOME: homeWrongTarget }, mode: 'dev', repoRoot: dir },
        '/tmp/mbx',
      ),
    /Blaze MBX shim target mismatch\./,
  )

  const homeValid = path.join(dir, 'home-valid')
  const cargoShim = createCargoShim(homeValid, bundle.mbxBin)
  const rustcSymlink = path.join(dir, 'rustc-link')
  symlinkSync(bundle.rustcBin, rustcSymlink)
  const mbxDir = path.join(dir, 'mbx-bin')
  mkdirSync(mbxDir, { recursive: true })
  const mbxBin = path.join(mbxDir, 'mbx')
  writeFileSync(mbxBin, '')

  const invocation = await resolveCargoBlazeInvocation(
    ['build', '--workspace'],
    {
      env: {
        HOME: homeValid,
        PATH: '/usr/bin',
        RUSTC: rustcSymlink,
      },
      mode: 'dev',
      repoRoot: dir,
    },
    mbxBin,
  )

  assert.ok(invocation)
  assert.equal(invocation.bin, cargoShim)
  assert.deepEqual(invocation.args, ['build', '--workspace'])
  assert.equal(invocation.engine, 'blaze')
  assert.equal(invocation.env['MBX_BLAZE'], '1')
  assert.equal(invocation.env['RUSTC'], realpathSync(bundle.rustcBin))
  assert.equal(mockState.spawnCalls.length > 0, true)
  const lastSpawn = mockState.spawnCalls.at(-1)!
  assert.equal(lastSpawn.command, realpathSync(bundle.rustcBin))
  assert.deepEqual(lastSpawn.args, ['-Vv'])
})
