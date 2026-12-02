import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

const VALID_SHA = '0123456789abcdef0123456789abcdef01234567'

interface SkillSpectorMockState {
  existsPaths: Set<string> | null
  logs: Array<{ level: string; message: string }>
  pinnedUvOk: boolean
  skillspectorVersion: string
  spawnCalls: Array<{
    args: string[]
    command: string
    options: Record<string, unknown>
  }>
  spawnHandler: (
    command: string,
    args: string[],
    options: Record<string, unknown>,
  ) => Promise<{
    code: number
    exitCode: number
    stderr: string
    stdout: string
  }>
  uvBin: string | null
  win32: boolean
}

const MOCK_KEY = Symbol.for('vowen.test.skillspectorMocks')
const mockState: SkillSpectorMockState = {
  existsPaths: null,
  logs: [],
  pinnedUvOk: true,
  skillspectorVersion: VALID_SHA,
  spawnCalls: [],
  spawnHandler: async () => ({ code: 0, exitCode: 0, stderr: '', stdout: '' }),
  uvBin: '/usr/local/bin/uv',
  win32: false,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:skillspector-platform') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.skillspectorMocks')]
          export function isWin32() { return state.win32 }
        `,
      }
    }
    if (url === 'mock:skillspector-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { existsSync as realExistsSync } from 'node:fs'
          const state = globalThis[Symbol.for('vowen.test.skillspectorMocks')]
          export function existsSync(target) {
            if (state.existsPaths !== null) {
              return state.existsPaths.has(target)
            }
            return realExistsSync(target)
          }
        `,
      }
    }
    if (url === 'mock:skillspector-executable') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.skillspectorMocks')]
          export function whichSync() { return state.uvBin }
        `,
      }
    }
    if (url === 'mock:skillspector-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.skillspectorMocks')]
          export function getScriptLogger() {
            return {
              error: message => state.logs.push({ level: 'error', message: String(message) }),
              fail: message => state.logs.push({ level: 'fail', message: String(message) }),
              info: message => state.logs.push({ level: 'info', message: String(message) }),
              log: message => state.logs.push({ level: 'log', message: String(message) }),
              warn: message => state.logs.push({ level: 'warn', message: String(message) }),
            }
          }
        `,
      }
    }
    if (url === 'mock:skillspector-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.skillspectorMocks')]
          export async function spawn(command, args, options = {}) {
            state.spawnCalls.push({ command, args: [...args], options })
            return state.spawnHandler(command, [...args], options)
          }
        `,
      }
    }
    if (url === 'mock:skillspector-tool-config') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.skillspectorMocks')]
          export const SKILLSPECTOR = {
            get version() {
              return state.skillspectorVersion
            },
          }
        `,
      }
    }
    if (url === 'mock:skillspector-uv') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.skillspectorMocks')]
          export async function checkPinnedUvVersion() {
            return state.pinnedUvOk
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/setup/security/lib/skillspector.mts',
      )
    ) {
      const mapping: Record<string, string> = {
        '../../../constants/platform.mts': 'mock:skillspector-platform',
        '../../../process/script-output.mts': 'mock:skillspector-script-output',
        './child-process.mts': 'mock:skillspector-child-process',
        './executable.mts': 'mock:skillspector-executable',
        './tool-config.mts': 'mock:skillspector-tool-config',
        './uv.mts': 'mock:skillspector-uv',
        'node:fs': 'mock:skillspector-fs',
      }
      const mapped = mapping[specifier]
      if (mapped !== undefined) {
        return { shortCircuit: true, url: mapped }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  managedSkillSpectorBinary,
  managedSkillSpectorProjectDir,
  runCheckSkillSpectorVersion,
  runSetupSkillSpector,
} =
  await import('../../../../../../.vowen/scripts/setup/security/lib/skillspector.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

function resetMocks(): void {
  mockState.existsPaths = null
  mockState.logs.length = 0
  mockState.pinnedUvOk = true
  mockState.skillspectorVersion = VALID_SHA
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = async () => ({
    code: 0,
    exitCode: 0,
    stderr: '',
    stdout: '',
  })
  mockState.uvBin = '/usr/local/bin/uv'
  mockState.win32 = false
}

function setupTempVowenHome(t: test.TestContext): string {
  const tmpHome = mkdtempSync(path.join(os.tmpdir(), 'vowen-skillspector-'))
  t.after(() => rmSync(tmpHome, { recursive: true, force: true }))
  const hadVowenHome = Object.prototype.hasOwnProperty.call(
    process.env,
    'VOWEN_HOME',
  )
  const prevVowenHome = process.env['VOWEN_HOME']
  process.env['VOWEN_HOME'] = tmpHome
  t.after(() => {
    if (hadVowenHome) {
      process.env['VOWEN_HOME'] = prevVowenHome
    } else {
      delete process.env['VOWEN_HOME']
    }
  })
  return tmpHome
}

test('managedSkillSpectorProjectDir and managedSkillSpectorBinary resolve POSIX and Windows paths', () => {
  resetMocks()
  const projectDir = managedSkillSpectorProjectDir()
  assert.ok(projectDir.endsWith(path.join('security', 'skillspector')))

  mockState.win32 = false
  assert.equal(
    managedSkillSpectorBinary(),
    path.join(projectDir, '.venv', 'bin', 'skillspector'),
  )

  mockState.win32 = true
  assert.equal(
    managedSkillSpectorBinary(),
    path.join(projectDir, '.venv', 'Scripts', 'skillspector.exe'),
  )
})

test('runCheckSkillSpectorVersion validates SHA, exit code, win32 python, and errors', async () => {
  resetMocks()

  // Missing or non-40-hex commit fails closed without spawning
  mockState.skillspectorVersion = ''
  assert.equal(
    await runCheckSkillSpectorVersion('/venv/bin/skillspector'),
    false,
  )
  mockState.skillspectorVersion = 'not-a-sha'
  assert.equal(
    await runCheckSkillSpectorVersion('/venv/bin/skillspector'),
    false,
  )
  assert.equal(mockState.spawnCalls.length, 0)

  // Valid SHA with exit code 0 -> true
  mockState.skillspectorVersion = VALID_SHA
  assert.equal(
    await runCheckSkillSpectorVersion('/venv/bin/skillspector'),
    true,
  )
  assert.equal(mockState.spawnCalls[0]?.command, '/venv/bin/python')
  assert.equal(mockState.spawnCalls[0]?.args[2], VALID_SHA)

  // Windows path uses python.exe and non-zero code returns false
  mockState.win32 = true
  mockState.spawnHandler = async () => ({
    code: 1,
    exitCode: 1,
    stderr: '',
    stdout: '',
  })
  assert.equal(
    await runCheckSkillSpectorVersion(
      path.join('/venv/Scripts', 'skillspector.exe'),
    ),
    false,
  )
  assert.equal(
    mockState.spawnCalls[1]?.command,
    path.join('/venv/Scripts', 'python.exe'),
  )

  // Spawn rejection returns false
  mockState.spawnHandler = async () => {
    throw new Error('python missing')
  }
  assert.equal(
    await runCheckSkillSpectorVersion('/venv/bin/skillspector'),
    false,
  )
})

test('runSetupSkillSpector fails on missing sha, missing lockfiles, missing uv, or unpinned uv', async () => {
  resetMocks()

  // 1. Missing version
  mockState.skillspectorVersion = ''
  assert.equal(await runSetupSkillSpector(), false)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'error' && l.message.includes('missing `version`'),
    ),
  )

  // 2. Missing pyproject.toml or uv.lock
  resetMocks()
  const projectDir = managedSkillSpectorProjectDir()
  mockState.existsPaths = new Set([path.join(projectDir, 'pyproject.toml')])
  assert.equal(await runSetupSkillSpector(), false)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'error' &&
        l.message.includes('missing its pyproject.toml/uv.lock'),
    ),
  )

  // 3. uv missing from PATH
  resetMocks()
  mockState.existsPaths = new Set([
    path.join(projectDir, 'pyproject.toml'),
    path.join(projectDir, 'uv.lock'),
  ])
  mockState.uvBin = null
  assert.equal(await runSetupSkillSpector(), false)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'error' && l.message.includes('uv not on PATH'),
    ),
  )

  // 4. uv version mismatch
  resetMocks()
  mockState.existsPaths = new Set([
    path.join(projectDir, 'pyproject.toml'),
    path.join(projectDir, 'uv.lock'),
  ])
  mockState.pinnedUvOk = false
  assert.equal(await runSetupSkillSpector(), false)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'error' &&
        l.message.includes('does not match the vowen pin'),
    ),
  )
})

test('runSetupSkillSpector handles uv sync failure, missing binary, version failure, and success', async t => {
  const tmpHome = setupTempVowenHome(t)
  const projectDir = managedSkillSpectorProjectDir()
  const baseFiles = [
    path.join(projectDir, 'pyproject.toml'),
    path.join(projectDir, 'uv.lock'),
  ]

  // 1. uv sync throws
  resetMocks()
  mockState.existsPaths = new Set(baseFiles)
  mockState.spawnHandler = async () => {
    throw new Error('sync boom')
  }
  assert.equal(await runSetupSkillSpector(), false)
  assert.ok(
    mockState.logs.some(
      l =>
        l.level === 'error' &&
        l.message.includes('uv sync --locked failed: sync boom'),
    ),
  )

  // 2. uv sync succeeds with empty stdout, but binary absent
  resetMocks()
  mockState.existsPaths = new Set(baseFiles)
  assert.equal(await runSetupSkillSpector(), false)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'error' && l.message.includes('entry point is absent'),
    ),
  )

  // 3. Binary exists, uv sync prints stdout, but version check fails
  resetMocks()
  const venvBin = managedSkillSpectorBinary()
  mockState.existsPaths = new Set([...baseFiles, venvBin])
  let callIndex = 0
  mockState.spawnHandler = async () => {
    callIndex += 1
    if (callIndex === 1) {
      return {
        code: 0,
        exitCode: 0,
        stderr: '',
        stdout: 'Audited 5 packages\n',
      }
    }
    return { code: 1, exitCode: 1, stderr: '', stdout: '' }
  }
  assert.equal(await runSetupSkillSpector(), false)
  assert.ok(
    mockState.logs.some(
      l => l.level === 'log' && l.message === 'Audited 5 packages',
    ),
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'error' && l.message.includes('--version check failed'),
    ),
  )

  // 4. Full success path
  resetMocks()
  mockState.existsPaths = new Set([...baseFiles, venvBin])
  assert.equal(await runSetupSkillSpector(), true)
  assert.equal(mockState.spawnCalls.length, 2)
  assert.equal(
    mockState.spawnCalls[0]?.options['env'] &&
      (mockState.spawnCalls[0].options['env'] as Record<string, string>)[
        'UV_CACHE_DIR'
      ],
    path.join(tmpHome, '_dlx', '_uv-cache'),
  )
  assert.ok(
    mockState.logs.some(
      l => l.level === 'log' && l.message === `Installed at: ${venvBin}`,
    ),
  )
})
