import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type { CargoBlazeInvocation } from '../../../../.vowen/scripts/build/blaze.mts'
import type { Platform } from '../../../../.vowen/scripts/external-tools/manager.mts'

interface CargoMockState {
  blazeResult: CargoBlazeInvocation | undefined
  installResult: {
    binPath?: string | undefined
    error?: string | undefined
    success: boolean
  }
  platform: Platform
  warns: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.build.cargoMocks')
const mockState: CargoMockState = {
  blazeResult: undefined,
  installResult: { success: false },
  platform: 'darwin-arm64',
  warns: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const CARGO_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'build/cargo.mts')).href
const BLAZE_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'build/blaze.mts')).href
const MANAGER_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'external-tools/manager.mts'),
).href
const SCRIPT_OUTPUT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href

const MOCK_URLS = new Map<string, { mockUrl: string; source: string }>([
  [
    MANAGER_URL,
    {
      mockUrl: 'mock:cargo-test-manager',
      source: `
import * as real from '${MANAGER_URL}'
const state = globalThis[Symbol.for('vowen.test.build.cargoMocks')]
export const pickPlatformEntry = real.pickPlatformEntry
export function getCurrentPlatform() {
  return state.platform
}
export async function installTool() {
  return state.installResult
}
`,
    },
  ],
  [
    SCRIPT_OUTPUT_URL,
    {
      mockUrl: 'mock:cargo-test-script-output',
      source: `
const state = globalThis[Symbol.for('vowen.test.build.cargoMocks')]
export function getScriptLogger() {
  return {
    warn(message) {
      state.warns.push(message)
    },
  }
}
`,
    },
  ],
  [
    BLAZE_URL,
    {
      mockUrl: 'mock:cargo-test-blaze',
      source: `
const state = globalThis[Symbol.for('vowen.test.build.cargoMocks')]
export async function resolveCargoBlazeInvocation() {
  return state.blazeResult
}
`,
    },
  ],
])

const MOCK_BY_URL = new Map(
  [...MOCK_URLS.values()].map(entry => [entry.mockUrl, entry.source]),
)

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === CARGO_URL) {
      const resolved = nextResolve(specifier, context)
      const entry = MOCK_URLS.get(resolved.url)
      if (entry) {
        return { ...resolved, shortCircuit: true, url: entry.mockUrl }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const source = MOCK_BY_URL.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
})

const { resolveCargoBuildInvocation } =
  await import('../../../../.vowen/scripts/build/cargo.mts')

function resetMocks(): void {
  mockState.platform = 'darwin-arm64'
  mockState.installResult = { success: false }
  mockState.blazeResult = undefined
  mockState.warns.length = 0
}

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-build-cargo-'))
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

function validMbxTool(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    origin: 'gh-asset',
    platforms: {
      'darwin-arm64': {
        asset: 'mbx-aarch64-apple-darwin.tar.gz',
        integrity: 'sha512-abc',
      },
    },
    repository: 'github:jdx/mr-boxington',
    tag: 'v1.30.0',
    version: '1.30.0',
    ...overrides,
  }
}

test('resolveCargoBuildInvocation rejects invalid mbx manifest entries', async t => {
  resetMocks()
  const dir = makeTempDir(t)

  writeManifest(dir, {})
  await assert.rejects(
    () => resolveCargoBuildInvocation(['build'], { env: {}, repoRoot: dir }),
    /MBX pin is invalid\./,
  )

  writeManifest(dir, { mbx: { origin: 'system', version: '1.0.0' } })
  await assert.rejects(
    () => resolveCargoBuildInvocation(['build'], { env: {}, repoRoot: dir }),
    /MBX pin is invalid\./,
  )

  writeManifest(dir, { mbx: validMbxTool({ version: undefined }) })
  await assert.rejects(
    () => resolveCargoBuildInvocation(['build'], { env: {}, repoRoot: dir }),
    /MBX pin is invalid\./,
  )
})

test('resolveCargoBuildInvocation falls back to cargo when platform asset is missing and handles sccache env', async t => {
  resetMocks()
  const dir = makeTempDir(t)
  writeManifest(dir, { mbx: validMbxTool() })
  mockState.platform = 'win32-arm64'

  const res = await resolveCargoBuildInvocation(['build', '--locked'], {
    env: {
      CARGO_BUILD_RUSTC_WRAPPER: 'C:\\tools\\SCCACHE.EXE',
      PATH: '/usr/bin',
    },
    repoRoot: dir,
  })

  assert.equal(res.bin, 'cargo')
  assert.deepEqual(res.args, ['build', '--locked'])
  assert.equal(res.engine, 'cargo')
  assert.equal(res.env['SCCACHE_IDLE_TIMEOUT'], '0')
  assert.equal(res.env['MBX_INCREMENTAL'], undefined)
  assert.equal(mockState.warns.length, 1)
  assert.match(mockState.warns[0]!, /win32-arm64/)

  const preserved = await resolveCargoBuildInvocation(['build'], {
    env: {
      RUSTC_WRAPPER: '/usr/local/bin/ccache',
      SCCACHE_IDLE_TIMEOUT: '600',
    },
    repoRoot: dir,
  })
  assert.equal(preserved.env['SCCACHE_IDLE_TIMEOUT'], '600')
})

test('resolveCargoBuildInvocation throws when mbx install fails and returns blaze or mbx invocations', async t => {
  resetMocks()
  const dir = makeTempDir(t)
  writeManifest(dir, { mbx: validMbxTool() })

  mockState.installResult = { error: 'checksum mismatch', success: false }
  await assert.rejects(
    () => resolveCargoBuildInvocation(['build'], { env: {}, repoRoot: dir }),
    /MBX installation failed\..*Saw checksum mismatch;/,
  )

  mockState.installResult = { success: true }
  await assert.rejects(
    () => resolveCargoBuildInvocation(['build'], { env: {}, repoRoot: dir }),
    /MBX installation failed\..*Saw no executable path;/,
  )

  mockState.installResult = { binPath: '/tmp/tools/mbx', success: true }
  mockState.blazeResult = {
    args: ['build', '--workspace'],
    bin: '/tmp/shim/cargo',
    engine: 'blaze',
    env: { MBX_BLAZE: '1', RUSTC_WRAPPER: '/opt/bin/sccache/' },
  }

  const blazeRes = await resolveCargoBuildInvocation(['build', '--workspace'], {
    env: {},
    mode: 'dev',
    repoRoot: dir,
  })
  assert.equal(blazeRes.engine, 'blaze')
  assert.equal(blazeRes.bin, '/tmp/shim/cargo')
  assert.equal(blazeRes.env['MBX_BLAZE'], '1')
  assert.equal(blazeRes.env['MBX_INCREMENTAL'], '1')
  assert.equal(blazeRes.env['MBX_EAGER_INCREMENTAL'], '0')
  assert.equal(blazeRes.env['MBX_LEARNED_INCREMENTAL'], '0')
  assert.equal(blazeRes.env['SCCACHE_IDLE_TIMEOUT'], '0')

  mockState.blazeResult = undefined
  const mbxRes = await resolveCargoBuildInvocation(['build', '--release'], {
    env: { PATH: '/bin' },
    repoRoot: dir,
  })
  assert.equal(mbxRes.engine, 'mbx')
  assert.equal(mbxRes.bin, '/tmp/tools/mbx')
  assert.deepEqual(mbxRes.args, ['build', '--release'])
  assert.equal(mbxRes.env['MBX_INCREMENTAL'], '1')
  assert.equal(mbxRes.env['SCCACHE_IDLE_TIMEOUT'], undefined)
})
