import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface SpawnSyncMockResult {
  readonly error?: Error
  readonly stderr: Buffer | string
  readonly stdout: Buffer | string
}

interface LauncherMockState {
  mapsContent: Error | string
  spawnHandler: () => SpawnSyncMockResult
}

const MOCK_KEY = Symbol.for('vowen.statusline.launcher.test.mocks')

function createDefaultState(): LauncherMockState {
  return {
    mapsContent: '',
    spawnHandler: () => ({ stderr: '', stdout: '' }),
  }
}

const mockState = createDefaultState()
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'statusline/launcher.mts'),
).href
const CHILD_PROCESS_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/child-process.mts'),
).href
const MOCK_QUERY = '?statusline-launcher-mock=1'

const MOCK_MODULES = new Map<string, string>([
  [
    'node:fs',
    `
import { existsSync as realExistsSync, readFileSync as realReadFileSync } from 'node:fs'
const s = () => globalThis[Symbol.for('vowen.statusline.launcher.test.mocks')]
export function existsSync(filePath) {
  return realExistsSync(filePath)
}
export function readFileSync(filePath, encoding) {
  if (filePath === '/proc/self/maps') {
    const content = s().mapsContent
    if (content instanceof Error) {
      throw content
    }
    return content
  }
  return realReadFileSync(filePath, encoding)
}
`,
  ],
  [
    CHILD_PROCESS_URL,
    `
const s = () => globalThis[Symbol.for('vowen.statusline.launcher.test.mocks')]
export function spawnSync() {
  const res = s().spawnHandler()
  if (res.error) {
    throw res.error
  }
  return {
    code: 0,
    signal: null,
    stderr: res.stderr,
    stdout: res.stdout,
  }
}
`,
  ],
])

const hooks = registerHooks({
  load(url, context, nextLoad) {
    const baseUrl = url.endsWith(MOCK_QUERY)
      ? url.slice(0, -MOCK_QUERY.length)
      : ''
    const source = MOCK_MODULES.get(baseUrl)
    if (source !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (MOCK_MODULES.has(resolved.url)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
})

const { resolveStatuslineRender } =
  await import('../../../../.vowen/scripts/statusline/launcher.mts')
const { STATUSLINE_RENDER_REL_DIR, statuslineRenderFileName } =
  await import('../../../../.vowen/scripts/statusline/render.mts')

function overrideHost(
  platform: NodeJS.Platform,
  arch: NodeJS.Architecture,
): () => void {
  const platformDesc = Object.getOwnPropertyDescriptor(process, 'platform')
  const archDesc = Object.getOwnPropertyDescriptor(process, 'arch')
  Object.defineProperty(process, 'platform', {
    configurable: true,
    value: platform,
  })
  Object.defineProperty(process, 'arch', {
    configurable: true,
    value: arch,
  })
  return () => {
    if (platformDesc) {
      Object.defineProperty(process, 'platform', platformDesc)
    }
    if (archDesc) {
      Object.defineProperty(process, 'arch', archDesc)
    }
  }
}

describe('statusline/launcher', () => {
  after(() => {
    delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
    hooks.deregister()
  })

  beforeEach(() => {
    Object.assign(mockState, createDefaultState())
  })

  it('resolves staged binary on darwin/arm64 and returns undefined when absent', t => {
    const tmpDir = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-statusline-launcher-'),
    )
    const restoreHost = overrideHost('darwin', 'arm64')
    t.after(() => {
      restoreHost()
      rmSync(tmpDir, { recursive: true, force: true })
    })

    assert.equal(resolveStatuslineRender(tmpDir), undefined)

    const binaryPath = path.join(
      tmpDir,
      STATUSLINE_RENDER_REL_DIR,
      statuslineRenderFileName('darwin', 'arm64'),
    )
    mkdirSync(path.dirname(binaryPath), { recursive: true })
    writeFileSync(binaryPath, '')

    assert.equal(resolveStatuslineRender(tmpDir), binaryPath)
  })

  it('detects glibc vs musl on linux via ldd output and /proc/self/maps fallback', t => {
    const tmpDir = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-statusline-launcher-linux-'),
    )
    const restoreHost = overrideHost('linux', 'x64')
    t.after(() => {
      restoreHost()
      rmSync(tmpDir, { recursive: true, force: true })
    })

    const binaryPath = path.join(
      tmpDir,
      STATUSLINE_RENDER_REL_DIR,
      statuslineRenderFileName('linux', 'x64'),
    )
    mkdirSync(path.dirname(binaryPath), { recursive: true })
    writeFileSync(binaryPath, '')

    // ldd stdout reports musl -> no musl binary in STATUSLINE_RENDER -> undefined
    mockState.spawnHandler = () => ({
      stderr: Buffer.from(''),
      stdout: 'musl libc (x86_64)',
    })
    assert.equal(resolveStatuslineRender(tmpDir), undefined)

    // ldd stderr reports GNU libc (non-string stdout) -> glibc -> binary found
    mockState.spawnHandler = () => ({
      stderr: 'ldd (GNU libc) 2.39',
      stdout: Buffer.from(''),
    })
    assert.equal(resolveStatuslineRender(tmpDir), binaryPath)

    // ldd throws, /proc/self/maps reports ld-musl -> musl -> undefined
    mockState.spawnHandler = () => ({
      error: new Error('ENOENT'),
      stderr: '',
      stdout: '',
    })
    mockState.mapsContent = '7f000000-7f001000 r-xp /lib/ld-musl-x86_64.so.1'
    assert.equal(resolveStatuslineRender(tmpDir), undefined)

    // ldd inconclusive, /proc/self/maps throws -> treated as non-musl -> binary found
    mockState.spawnHandler = () => ({
      stderr: '',
      stdout: 'unknown ldd',
    })
    mockState.mapsContent = new Error('ENOENT')
    assert.equal(resolveStatuslineRender(tmpDir), binaryPath)
  })

  it('returns undefined for unsupported platform or architecture combinations', t => {
    const tmpDir = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-statusline-launcher-unsupported-'),
    )
    const restoreHost = overrideHost('freebsd', 'x64')
    t.after(() => {
      restoreHost()
      rmSync(tmpDir, { recursive: true, force: true })
    })

    assert.equal(resolveStatuslineRender(tmpDir), undefined)
  })
})
