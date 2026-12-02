import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test, { mock } from 'node:test'

import type { GhAssetOriginType } from '../../../../.vowen/scripts/lib/external-tools-schema.mts'

const VALID_SHA512 =
  'sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=='

interface ManagerMockState {
  libc: 'glibc' | 'musl' | undefined
  win32: boolean
  repoRoot: string
  commands: Set<string>
  downloadImpl: (
    url: string,
    destPath: string,
    options: unknown,
  ) => Promise<unknown>
  spawnImpl: (
    command: string,
    args: readonly string[],
    options?: unknown,
  ) => Promise<{ code: number; stdout: string; stderr: string }>
  installPreservedImpl: (config: unknown) => Promise<void>
}

const tempHome = mkdtempSync(path.join(os.tmpdir(), 'vowen-manager-home-'))
const tempDefaultRepo = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-manager-repo-'),
)

const MOCK_KEY = Symbol.for('vowen.test.externalToolsManagerMocks')
const mockState: ManagerMockState = {
  libc: undefined,
  win32: false,
  repoRoot: tempDefaultRepo,
  commands: new Set(),
  downloadImpl: async (_url, destPath) => {
    writeFileSync(destPath, 'archive-bytes', 'utf8')
    return { path: destPath, size: 13 }
  },
  spawnImpl: async () => ({ code: 0, stdout: '', stderr: '' }),
  installPreservedImpl: async () => {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const homedirMock = mock.method(os, 'homedir', () => tempHome)

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:manager-platform') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.externalToolsManagerMocks')]
          export function getLibc() { return state.libc }
          export function isWin32() { return state.win32 }
        `,
      }
    }
    if (url === 'mock:manager-download') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.externalToolsManagerMocks')]
          export async function httpDownload(url, destPath, options) {
            return await state.downloadImpl(url, destPath, options)
          }
        `,
      }
    }
    if (url === 'mock:manager-spawn') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.externalToolsManagerMocks')]
          export async function spawn(command, args, options) {
            return await state.spawnImpl(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:manager-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.externalToolsManagerMocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:manager-ecosystems') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.externalToolsManagerMocks')]
          export function defaultCommandExists(name) {
            return state.commands.has(name)
          }
        `,
      }
    }
    if (url === 'mock:manager-preserved') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.externalToolsManagerMocks')]
          export function archiveBinaryName(name) {
            return state.win32 && !name.endsWith('.exe') ? name + '.exe' : name
          }
          export async function installPreservedArchive(config) {
            return await state.installPreservedImpl(config)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/external-tools/manager.mts')
    ) {
      const map: Record<string, string> = {
        '../constants/platform.mts': 'mock:manager-platform',
        '../http-request/download/download.mts': 'mock:manager-download',
        './child-process.mts': 'mock:manager-spawn',
        '../paths.mts': 'mock:manager-paths',
        '../setup/ecosystems.mts': 'mock:manager-ecosystems',
        './preserved-archive.mts': 'mock:manager-preserved',
      }
      if (map[specifier]) {
        return { shortCircuit: true, url: map[specifier] }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  ensureTool,
  flattenExtractedBinary,
  getCurrentPlatform,
  getToolBinPath,
  getToolDir,
  installTool,
  isToolInstalled,
  listAvailableTools,
  loadToolsConfig,
  pickPlatformEntry,
  releaseAssetUrl,
  runTool,
  toSriString,
} = await import('../../../../.vowen/scripts/external-tools/manager.mts')

test.after(() => {
  homedirMock.mock.restore()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempHome, { recursive: true, force: true })
  rmSync(tempDefaultRepo, { recursive: true, force: true })
})

function resetState(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-manager-case-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  rmSync(path.join(tempDefaultRepo, '.config'), {
    recursive: true,
    force: true,
  })
  rmSync(path.join(tempHome, '.vowen'), { recursive: true, force: true })
  mockState.libc = undefined
  mockState.win32 = false
  mockState.commands.clear()
  mockState.downloadImpl = async (_url, destPath) => {
    writeFileSync(destPath, 'archive-bytes', 'utf8')
    return { path: destPath, size: 13 }
  }
  mockState.spawnImpl = async () => ({ code: 0, stdout: '', stderr: '' })
  mockState.installPreservedImpl = async () => {}
  return dir
}

function withProcessPlatform<T>(
  platform: NodeJS.Platform,
  arch: NodeJS.Architecture,
  fn: () => T,
): T {
  const prevPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const prevArch = Object.getOwnPropertyDescriptor(process, 'arch')!
  Object.defineProperty(process, 'platform', {
    value: platform,
    configurable: true,
  })
  Object.defineProperty(process, 'arch', {
    value: arch,
    configurable: true,
  })
  try {
    return fn()
  } finally {
    Object.defineProperty(process, 'platform', prevPlatform)
    Object.defineProperty(process, 'arch', prevArch)
  }
}

function writeConfig(
  repoRoot: string,
  scope: 'vowen' | 'repo',
  tools: Record<string, unknown>,
): string {
  const configPath = path.join(
    repoRoot,
    '.config',
    scope,
    'external-tools.json',
  )
  mkdirSync(path.dirname(configPath), { recursive: true })
  writeFileSync(configPath, JSON.stringify({ tools }, null, 2), 'utf8')
  return configPath
}

function makeGhTool(
  overrides: Partial<GhAssetOriginType> = {},
): GhAssetOriginType {
  return {
    origin: 'gh-asset',
    repository: 'github:owner/tool',
    version: '1.2.3',
    tag: 'v1.2.3',
    platforms: {
      'darwin-arm64': {
        asset: 'tool-darwin-arm64.tar.gz',
        integrity: VALID_SHA512,
      },
    },
    ...overrides,
  } as GhAssetOriginType
}

test('getCurrentPlatform maps darwin, linux (glibc/musl), win32, and throws on unsupported', t => {
  resetState(t)

  assert.equal(
    withProcessPlatform('darwin', 'arm64', () => getCurrentPlatform()),
    'darwin-arm64',
  )
  assert.equal(
    withProcessPlatform('darwin', 'x64', () => getCurrentPlatform()),
    'darwin-x64',
  )

  mockState.libc = 'glibc'
  assert.equal(
    withProcessPlatform('linux', 'arm64', () => getCurrentPlatform()),
    'linux-arm64',
  )

  mockState.libc = 'musl'
  assert.equal(
    withProcessPlatform('linux', 'x64', () => getCurrentPlatform()),
    'linux-x64-musl',
  )

  assert.equal(
    withProcessPlatform('win32', 'arm64', () => getCurrentPlatform()),
    'win32-arm64',
  )
  assert.equal(
    withProcessPlatform('win32', 'x64', () => getCurrentPlatform()),
    'win32-x64',
  )

  assert.throws(
    () => withProcessPlatform('freebsd', 'x64', () => getCurrentPlatform()),
    /Unsupported platform: freebsd-x64/,
  )
})

test('pickPlatformEntry handles exact, linux musl fallback, requiredFiles, and missing platforms', () => {
  const platforms = {
    'linux-x64-musl': {
      asset: 'tool-x64-musl.tar.gz',
      integrity: { value: VALID_SHA512, src: 'https://example.invalid' },
      requiredFiles: ['LICENSE'],
    },
    'linux-arm64': {
      asset: 'tool-arm64.tar.gz',
      integrity: VALID_SHA512,
    },
    'darwin-arm64': {
      asset: 'tool-darwin.tar.gz',
      integrity: VALID_SHA512,
    },
  }

  assert.deepEqual(pickPlatformEntry(platforms, 'linux-x64'), {
    asset: 'tool-x64-musl.tar.gz',
    integrity: VALID_SHA512,
    requiredFiles: ['LICENSE'],
  })
  assert.deepEqual(pickPlatformEntry(platforms, 'linux-arm64'), {
    asset: 'tool-arm64.tar.gz',
    integrity: VALID_SHA512,
  })
  assert.equal(
    pickPlatformEntry(
      { 'linux-arm64-musl': { asset: 'm.tar.gz', integrity: VALID_SHA512 } },
      'linux-arm64',
    )?.asset,
    'm.tar.gz',
  )
  assert.deepEqual(pickPlatformEntry(platforms, 'darwin-arm64'), {
    asset: 'tool-darwin.tar.gz',
    integrity: VALID_SHA512,
  })
  assert.equal(pickPlatformEntry(platforms, 'win32-x64'), undefined)
  assert.equal(toSriString(VALID_SHA512), VALID_SHA512)
  assert.equal(toSriString({ value: VALID_SHA512 }), VALID_SHA512)
})

test('loadToolsConfig loads vowen and repo manifests, skips non-managed origins, and rejects duplicates', t => {
  const repoRoot = resetState(t)

  assert.equal(loadToolsConfig().tools.size, 0)

  writeConfig(repoRoot, 'vowen', {
    sysTool: { origin: 'system', version: '1.0.0' },
    npmTool: {
      origin: 'npm',
      version: '1.0.0',
      integrity: VALID_SHA512,
    },
  })
  writeConfig(repoRoot, 'repo', {
    ghTool: makeGhTool(),
  })

  const loaded = loadToolsConfig({ repoRoot })
  assert.deepEqual([...loaded.tools.keys()], ['sysTool', 'ghTool'])

  writeConfig(repoRoot, 'repo', {
    sysTool: { origin: 'system', version: '2.0.0' },
  })
  assert.throws(
    () => loadToolsConfig({ repoRoot }),
    /External tool is declared twice/,
  )
})

test('getToolDir, getToolBinPath, isToolInstalled, and releaseAssetUrl resolve expected values', t => {
  resetState(t)

  const expectedDir = path.join(tempHome, '.vowen', '_tools', 'mytool', '1.0.0')
  assert.equal(getToolDir('mytool', '1.0.0'), expectedDir)
  assert.equal(
    getToolBinPath('mytool', '1.0.0', 'mybin'),
    path.join(expectedDir, 'mybin'),
  )
  assert.equal(isToolInstalled('mytool', '1.0.0', 'mybin'), false)

  mkdirSync(expectedDir, { recursive: true })
  writeFileSync(path.join(expectedDir, 'mybin'), 'bin', 'utf8')
  assert.equal(isToolInstalled('mytool', '1.0.0', 'mybin'), true)

  assert.equal(
    releaseAssetUrl(makeGhTool(), 'tool.tar.gz'),
    'https://github.com/owner/tool/releases/download/v1.2.3/tool.tar.gz',
  )
  assert.throws(
    () => releaseAssetUrl(makeGhTool({ tag: '' }), 'tool.tar.gz'),
    /missing its explicit release tag/,
  )
})

test('flattenExtractedBinary handles existing binary, missing binary, and nested extraction', t => {
  const dir = resetState(t)

  const binPath = path.join(dir, 'tool')
  assert.equal(flattenExtractedBinary(dir, 'tool', binPath), false)

  const nestedDir = path.join(dir, 'extract', 'sub')
  mkdirSync(nestedDir, { recursive: true })
  writeFileSync(path.join(nestedDir, 'tool'), 'binary', 'utf8')

  const dest = path.join(dir, 'out', 'tool')
  assert.equal(
    flattenExtractedBinary(path.join(dir, 'extract'), 'tool', dest),
    true,
  )
  assert.equal(existsSync(dest), true)
  assert.equal(
    flattenExtractedBinary(path.join(dir, 'extract'), 'tool', dest),
    true,
  )
})

test('installTool and ensureTool handle system, missing platform, preserve layout, tar.gz, zip, and failures', async t => {
  const toolsRoot = resetState(t)

  // System origin: absent then present.
  assert.deepEqual(
    await installTool('git', { origin: 'system', version: '2.40.0' }),
    {
      success: false,
      binPath: undefined,
      error:
        'git is not installed — it has no vowen-managed download (OS package only)',
    },
  )
  mockState.commands.add('git')
  assert.deepEqual(
    await installTool('git', { origin: 'system', version: '2.40.0' }),
    { success: true, binPath: 'git' },
  )

  // Missing platform entry for current host.
  const noPlatform = await withProcessPlatform('darwin', 'arm64', () =>
    installTool(
      'other',
      makeGhTool({
        platforms: {
          'win32-x64': { asset: 'other.zip', integrity: VALID_SHA512 },
        },
      }),
    ),
  )
  assert.equal(noPlatform.success, false)
  assert.match(
    noPlatform.error ?? '',
    /No other binary for platform darwin-arm64/,
  )

  // archiveLayout: 'preserve' success & failure.
  const preserveCalls: unknown[] = []
  mockState.installPreservedImpl = async cfg => {
    preserveCalls.push(cfg)
  }
  const preserveTool = makeGhTool({
    version: undefined,
    tag: 'v9.0.0',
    binaryName: 'custom-bin',
    archiveLayout: 'preserve',
    archivePrefixes: ['lib/'],
    requiredBinaries: ['helper'],
    platforms: {
      'darwin-arm64': {
        asset: 'preserve.tar.gz',
        integrity: VALID_SHA512,
        requiredFiles: ['LICENSE'],
      },
    },
  } as Partial<GhAssetOriginType>)
  const preserveOk = await withProcessPlatform('darwin', 'arm64', () =>
    installTool('preserve', preserveTool, { toolsRoot }),
  )
  assert.equal(preserveOk.success, true)
  assert.equal(
    preserveOk.binPath,
    path.join(toolsRoot, 'preserve', 'v9.0.0', 'custom-bin'),
  )
  assert.equal(preserveCalls.length, 1)

  mockState.installPreservedImpl = async () => {
    throw new Error('preserve boom')
  }
  const preserveErr = await withProcessPlatform('darwin', 'arm64', () =>
    installTool('preserve', preserveTool),
  )
  assert.equal(preserveErr.success, false)
  assert.match(preserveErr.error ?? '', /preserve boom/)

  // Non-preserve tar.gz download + extract + flatten + chmod + cache hit.
  const spawnCalls: Array<{ command: string; args: readonly string[] }> = []
  mockState.spawnImpl = async (command, args) => {
    spawnCalls.push({ command, args })
    if (command === 'tar') {
      const destDir = args[3]!
      mkdirSync(path.join(destDir, 'nested'), { recursive: true })
      writeFileSync(path.join(destDir, 'nested', 'mytool'), 'exe', 'utf8')
    } else if (command === 'unzip') {
      const destDir = args[3]!
      writeFileSync(path.join(destDir, 'ztool'), 'exe', 'utf8')
    } else if (command === 'powershell') {
      const cmdArg = args[1]!
      const match = /-DestinationPath '([^']+)'/.exec(cmdArg)
      writeFileSync(path.join(match![1]!, 'wtool.exe'), 'exe', 'utf8')
    }
    return { code: 0, stdout: '', stderr: '' }
  }

  const tarTool = makeGhTool()
  const tarRes = await withProcessPlatform('darwin', 'arm64', () =>
    installTool('mytool', tarTool, { toolsRoot }),
  )
  assert.equal(tarRes.success, true)
  assert.equal(spawnCalls[0]?.command, 'tar')
  assert.equal(statSync(tarRes.binPath!).mode & 0o111, 0o111)

  // Already cached binPath returns immediately without downloading.
  mockState.downloadImpl = async () => {
    throw new Error('should not download cached binary')
  }
  const cachedRes = await withProcessPlatform('darwin', 'arm64', () =>
    installTool('mytool', tarTool, { toolsRoot }),
  )
  assert.equal(cachedRes.success, true)

  // Restore download mock and test POSIX zip (unzip) and win32 zip (powershell).
  mockState.downloadImpl = async (_url, destPath) => {
    writeFileSync(destPath, 'zip-bytes', 'utf8')
    return { path: destPath, size: 9 }
  }
  const zipTool = makeGhTool({
    platforms: {
      'darwin-arm64': { asset: 'ztool.zip', integrity: VALID_SHA512 },
      'win32-x64': { asset: 'wtool.zip', integrity: VALID_SHA512 },
    },
  })
  const unzipRes = await withProcessPlatform('darwin', 'arm64', () =>
    installTool('ztool', zipTool, { toolsRoot }),
  )
  assert.equal(unzipRes.success, true)
  assert.equal(spawnCalls.at(-1)?.command, 'unzip')

  mockState.win32 = true
  const winRes = await withProcessPlatform('win32', 'x64', () =>
    installTool('wtool', zipTool, { toolsRoot }),
  )
  assert.equal(winRes.success, true)
  assert.equal(spawnCalls.at(-1)?.command, 'powershell')
  mockState.win32 = false

  // Extracted archive missing binary.
  mockState.spawnImpl = async () => ({ code: 0, stdout: '', stderr: '' })
  const missingBin = await withProcessPlatform('darwin', 'arm64', () =>
    installTool('missing-bin', tarTool, { toolsRoot }),
  )
  assert.equal(missingBin.success, false)
  assert.match(missingBin.error ?? '', /found no "missing-bin"/)

  // Download failure caught cleanly.
  mockState.downloadImpl = async () => {
    throw new Error('network blocked')
  }
  const dlErr = await withProcessPlatform('darwin', 'arm64', () =>
    installTool('dl-err', tarTool, { toolsRoot }),
  )
  assert.equal(dlErr.success, false)
  assert.match(dlErr.error ?? '', /network blocked/)

  // ensureTool missing vs configured.
  const repoRoot = resetState(t)
  assert.deepEqual(await ensureTool('absent', { repoRoot }), {
    available: false,
    binPath: undefined,
    error: 'Tool not configured: absent',
  })

  writeConfig(repoRoot, 'repo', {
    git: { origin: 'system', version: '2.40.0' },
  })
  mockState.commands.add('git')
  assert.deepEqual(await ensureTool('git', { repoRoot }), {
    available: true,
    binPath: 'git',
    error: undefined,
  })
})

test('runTool handles default options, custom options, and spawn errors', async t => {
  const cwd = resetState(t)

  mockState.spawnImpl = async () => ({
    code: 0,
    stdout: 'ok\n',
    stderr: '',
  })
  assert.deepEqual(await runTool('echo', ['hi']), {
    status: 0,
    stdout: 'ok\n',
    stderr: '',
  })
  assert.deepEqual(await runTool('echo', ['hi'], { cwd, stdio: 'pipe' }), {
    status: 0,
    stdout: 'ok\n',
    stderr: '',
  })

  mockState.spawnImpl = async () => {
    throw Object.assign(new Error('exit 2'), {
      code: 2,
      stdout: 'out',
      stderr: 'err',
    })
  }
  assert.deepEqual(await runTool('fail', []), {
    status: 2,
    stdout: 'out',
    stderr: 'err',
  })

  mockState.spawnImpl = async () => {
    throw new Error('ENOENT')
  }
  assert.deepEqual(await runTool('missing', []), {
    status: 1,
    stdout: undefined,
    stderr: undefined,
  })
})

test('listAvailableTools reports system and gh-asset installation states', t => {
  resetState(t)
  mockState.commands.add('git')

  writeConfig(tempDefaultRepo, 'repo', {
    git: { origin: 'system', version: '2.40.0' },
    make: { origin: 'system', version: '4.0.0' },
    installedTool: makeGhTool({
      version: undefined,
      tag: 'v2.0.0',
      platforms: {
        'darwin-arm64': {
          asset: 'installedTool.tar.gz',
          integrity: VALID_SHA512,
        },
      },
    }),
    missingPlatformTool: makeGhTool({
      platforms: {
        'win32-x64': { asset: 'missing.zip', integrity: VALID_SHA512 },
      },
    }),
  })

  const installedBin = getToolBinPath(
    'installedTool',
    'v2.0.0',
    'installedTool',
  )
  mkdirSync(path.dirname(installedBin), { recursive: true })
  writeFileSync(installedBin, 'bin', 'utf8')
  chmodSync(installedBin, 0o755)

  const items = withProcessPlatform('darwin', 'arm64', () =>
    listAvailableTools(),
  )
  assert.deepEqual(items, [
    {
      name: 'git',
      version: '2.40.0',
      installed: true,
      platform: 'darwin-arm64',
    },
    {
      name: 'make',
      version: '4.0.0',
      installed: false,
      platform: 'darwin-arm64',
    },
    {
      name: 'installedTool',
      version: 'v2.0.0',
      installed: true,
      platform: 'darwin-arm64',
    },
    {
      name: 'missingPlatformTool',
      version: '1.2.3',
      installed: false,
      platform: 'darwin-arm64',
    },
  ])
})
