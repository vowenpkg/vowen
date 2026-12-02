import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'

interface ManagedScannersMockState {
  agentShield: Record<string, unknown>
  fnox: Record<string, unknown>
  parsedPurl: {
    name?: string
    namespace?: string
    type: string
    version?: string
  }
  skillSpector: Record<string, unknown>
  skillSpectorBin: string
  skillSpectorCheckResult: boolean
  uv: Record<string, unknown>
  win32: boolean
  zizmor: Record<string, unknown>
}

const MOCK_KEY = Symbol.for('vowen.test.managedScannersMocks')
const mockState: ManagedScannersMockState = {
  agentShield: {
    purl: 'pkg:npm/%40vowen/agentshield@1.2.3',
    version: '1.2.3',
  },
  fnox: { version: '2.0.0' },
  parsedPurl: {
    name: 'agentshield',
    namespace: '@vowen',
    type: 'npm',
    version: '1.2.3',
  },
  skillSpector: { version: 'a'.repeat(40) },
  skillSpectorBin: '',
  skillSpectorCheckResult: true,
  uv: {
    origin: 'gh-asset',
    platforms: {},
    version: '0.5.0',
  },
  win32: false,
  zizmor: { version: '1.10.0' },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

function makeProxy(key: keyof ManagedScannersMockState): string {
  return `
    new Proxy({}, {
      get(_t, prop) { return Reflect.get(state.${key}, prop) },
      has(_t, prop) { return Reflect.has(state.${key}, prop) },
      ownKeys() { return Reflect.ownKeys(state.${key}) },
      getOwnPropertyDescriptor(_t, prop) {
        return Reflect.getOwnPropertyDescriptor(state.${key}, prop)
      },
    })
  `
}

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:managed-scanners-platform') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.managedScannersMocks')]
          export function isWin32() { return state.win32 }
        `,
      }
    }
    if (url === 'mock:managed-scanners-purl') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.managedScannersMocks')]
          export function parsePackageUrl() { return state.parsedPurl }
        `,
      }
    }
    if (url === 'mock:managed-scanners-tool-config') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.managedScannersMocks')]
          export const AGENTSHIELD = ${makeProxy('agentShield')}
          export const FNOX = ${makeProxy('fnox')}
          export const SKILLSPECTOR = ${makeProxy('skillSpector')}
          export const UV = ${makeProxy('uv')}
          export const ZIZMOR = ${makeProxy('zizmor')}
        `,
      }
    }
    if (url === 'mock:managed-scanners-skillspector') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.managedScannersMocks')]
          export function managedSkillSpectorBinary() {
            return state.skillSpectorBin
          }
          export async function runCheckSkillSpectorVersion() {
            return state.skillSpectorCheckResult
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/setup/security/lib/managed-scanners.mts',
      )
    ) {
      if (specifier === '../../../constants/platform.mts') {
        return { shortCircuit: true, url: 'mock:managed-scanners-platform' }
      }
      if (specifier === './package-url.mts') {
        return { shortCircuit: true, url: 'mock:managed-scanners-purl' }
      }
      if (specifier === './tool-config.mts') {
        return { shortCircuit: true, url: 'mock:managed-scanners-tool-config' }
      }
      if (specifier === './skillspector.mts') {
        return {
          shortCircuit: true,
          url: 'mock:managed-scanners-skillspector',
        }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  agentShieldPackageSpec,
  isPinnedAgentShieldPackage,
  managedFnoxPath,
  managedUvPath,
  managedZizmorPath,
  resolveManagedAgentShield,
  resolveManagedSkillSpector,
  resolveManagedZizmor,
} =
  await import('../../../../../../.vowen/scripts/setup/security/lib/managed-scanners.mts')
const { generateCacheKey, getVowenDlxDir, getVowenRackToolDir } =
  await import('../../../../../../.vowen/scripts/setup/security/lib/local-helpers.mts')

function withTempHome(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-managed-scanners-'))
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

function withPlatformArch(
  t: { after: (fn: () => void) => void },
  platform: NodeJS.Platform,
  arch: NodeJS.Architecture,
): void {
  const origPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const origArch = Object.getOwnPropertyDescriptor(process, 'arch')!
  Object.defineProperty(process, 'platform', {
    configurable: true,
    value: platform,
  })
  Object.defineProperty(process, 'arch', {
    configurable: true,
    value: arch,
  })
  t.after(() => {
    Object.defineProperty(process, 'platform', origPlatform)
    Object.defineProperty(process, 'arch', origArch)
  })
}

describe('managed-scanners.mts', () => {
  after(() => {
    hooks.deregister()
    delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  })

  it('builds AgentShield package spec with and without namespace or version', () => {
    mockState.agentShield = {
      purl: 'pkg:npm/%40vowen/agentshield@1.2.3',
      version: '1.2.3',
    }
    mockState.parsedPurl = {
      name: 'agentshield',
      namespace: '@vowen',
      type: 'npm',
      version: '1.2.3',
    }
    assert.equal(agentShieldPackageSpec(), '@vowen/agentshield@1.2.3')

    mockState.agentShield = { purl: 'pkg:npm/agentshield' }
    mockState.parsedPurl = { name: 'agentshield', type: 'npm' }
    assert.equal(agentShieldPackageSpec(), 'agentshield')

    mockState.parsedPurl = {
      name: 'agentshield',
      type: 'npm',
      version: '0.9.0',
    }
    assert.equal(agentShieldPackageSpec(), 'agentshield@0.9.0')
  })

  it('validates pinned AgentShield package and resolves managed invocation', t => {
    withTempHome(t)
    mockState.win32 = false
    mockState.agentShield = {
      purl: 'pkg:npm/%40vowen/agentshield@1.2.3',
      version: '1.2.3',
    }
    mockState.parsedPurl = {
      name: 'agentshield',
      namespace: '@vowen',
      type: 'npm',
      version: '1.2.3',
    }

    const spec = agentShieldPackageSpec()
    const packageDir = path.join(getVowenDlxDir(), generateCacheKey(spec))
    assert.equal(isPinnedAgentShieldPackage(packageDir), false)
    assert.equal(resolveManagedAgentShield(), undefined)

    const installedDir = path.join(
      packageDir,
      'node_modules',
      '@vowen',
      'agentshield',
    )
    mkdirSync(path.join(installedDir, 'bin'), { recursive: true })
    writeFileSync(
      path.join(installedDir, 'package.json'),
      JSON.stringify({ bin: { agentshield: 'bin/cli.js' }, version: '0.0.1' }),
    )
    assert.equal(isPinnedAgentShieldPackage(packageDir), false)

    writeFileSync(
      path.join(installedDir, 'package.json'),
      JSON.stringify({ bin: {}, version: '1.2.3' }),
    )
    assert.equal(isPinnedAgentShieldPackage(packageDir), true)
    assert.equal(resolveManagedAgentShield(), undefined)

    writeFileSync(
      path.join(installedDir, 'package.json'),
      JSON.stringify({ bin: { agentshield: 'bin/cli.js' }, version: '1.2.3' }),
    )
    assert.equal(resolveManagedAgentShield(), undefined)

    const cliPath = path.join(installedDir, 'bin', 'cli.js')
    writeFileSync(cliPath, '')
    assert.deepEqual(resolveManagedAgentShield(), {
      argsPrefix: [cliPath],
      command: process.execPath,
    })

    // Unscoped package and missing version
    mockState.agentShield = { purl: 'pkg:npm/agentshield' }
    mockState.parsedPurl = { name: 'agentshield', type: 'npm' }
    const unscopedDir = path.join(
      getVowenDlxDir(),
      generateCacheKey(agentShieldPackageSpec()),
    )
    mkdirSync(path.join(unscopedDir, 'node_modules', 'agentshield'), {
      recursive: true,
    })
    writeFileSync(
      path.join(unscopedDir, 'node_modules', 'agentshield', 'package.json'),
      JSON.stringify({ version: '1.0.0' }),
    )
    assert.equal(isPinnedAgentShieldPackage(unscopedDir), false)
  })

  it('computes fnox and zizmor paths on posix/win32 and resolves zizmor', t => {
    withTempHome(t)
    mockState.fnox = { version: '2.0.0' }
    mockState.zizmor = { version: '1.10.0' }

    mockState.win32 = true
    assert.equal(path.basename(managedFnoxPath()), 'fnox.exe')
    assert.equal(path.basename(managedZizmorPath()), 'zizmor.exe')

    mockState.win32 = false
    assert.equal(path.basename(managedFnoxPath()), 'fnox')
    const zizmorBin = managedZizmorPath()
    assert.equal(path.basename(zizmorBin), 'zizmor')
    assert.equal(resolveManagedZizmor(), undefined)

    mkdirSync(path.dirname(zizmorBin), { recursive: true })
    writeFileSync(zizmorBin, '')
    assert.deepEqual(resolveManagedZizmor(), {
      argsPrefix: [],
      command: zizmorBin,
    })
  })

  it('resolves managed uv path across origin, platform, win32-arm64 fallback, and existence checks', t => {
    withTempHome(t)
    mockState.win32 = false

    mockState.uv = { origin: 'npm', version: '0.5.0' }
    assert.equal(managedUvPath(), undefined)

    mockState.uv = { origin: 'gh-asset', version: '0.5.0' }
    assert.equal(managedUvPath(), undefined)

    mockState.uv = {
      origin: 'gh-asset',
      platforms: {
        'darwin-arm64': { asset: 'uv-aarch64-apple-darwin.tar.gz' },
      },
      version: '',
    }
    assert.equal(managedUvPath(), undefined)

    withPlatformArch(t, 'darwin', 'arm64')
    mockState.uv = {
      origin: 'gh-asset',
      platforms: {
        'linux-x64': { asset: 'uv-x86_64-unknown-linux-gnu.tar.gz' },
      },
      version: '0.5.0',
    }
    assert.equal(managedUvPath(), undefined)

    mockState.uv = {
      origin: 'gh-asset',
      platforms: {
        'darwin-arm64': { asset: 'uv-aarch64-apple-darwin.tar.gz' },
      },
      version: '0.5.0',
    }
    assert.equal(managedUvPath(), undefined)

    const expectedUv = path.join(
      getVowenRackToolDir({ tool: 'uv', version: '0.5.0' }),
      'uv-aarch64-apple-darwin',
      'uv',
    )
    mkdirSync(path.dirname(expectedUv), { recursive: true })
    writeFileSync(expectedUv, '')
    assert.equal(managedUvPath(), expectedUv)

    // win32-arm64 fallback to win32-x64
    mockState.win32 = true
    withPlatformArch(t, 'win32', 'arm64')
    mockState.uv = {
      origin: 'gh-asset',
      platforms: {
        'win32-x64': { asset: 'uv-x86_64-pc-windows-msvc.zip' },
      },
      version: '0.5.0',
    }
    const winUv = path.join(
      getVowenRackToolDir({ tool: 'uv', version: '0.5.0' }),
      'uv-x86_64-pc-windows-msvc',
      'uv.exe',
    )
    mkdirSync(path.dirname(winUv), { recursive: true })
    writeFileSync(winUv, '')
    assert.equal(managedUvPath(), winUv)

    mockState.uv = {
      origin: 'gh-asset',
      platforms: {},
      version: '0.5.0',
    }
    assert.equal(managedUvPath(), undefined)
  })

  it('resolves managed SkillSpector when version, binary, and check pass', async t => {
    const dir = withTempHome(t)
    const binPath = path.join(dir, 'skillspector')
    mockState.skillSpectorBin = binPath

    mockState.skillSpector = { version: '' }
    assert.equal(await resolveManagedSkillSpector(), undefined)

    mockState.skillSpector = { version: 'a'.repeat(40) }
    assert.equal(await resolveManagedSkillSpector(), undefined)

    writeFileSync(binPath, '')
    mockState.skillSpectorCheckResult = false
    assert.equal(await resolveManagedSkillSpector(), undefined)

    mockState.skillSpectorCheckResult = true
    assert.deepEqual(await resolveManagedSkillSpector(), {
      argsPrefix: [],
      command: binPath,
    })
  })
})
