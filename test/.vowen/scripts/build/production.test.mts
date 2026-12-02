import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

const TEMP_ROOT = mkdtempSync(path.join(os.tmpdir(), 'vowen-production-build-'))
const TEMP_PACKAGE_JSON = path.join(TEMP_ROOT, 'package.json')
const SCRIPT_PATH = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts/build/production.mts',
)

interface SpawnCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface MockState {
  args: string[]
  logs: string[]
  gitSyncCalls: Array<{
    args: readonly string[]
    options: Record<string, unknown>
  }>
  gitSyncHandler: (
    args: readonly string[],
    options: Record<string, unknown>,
  ) => { status: number | null; stdout: string }
  spawnCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => Promise<{ code: number | null }>
  win32: boolean
}

const MOCK_KEY = Symbol.for('vowen.test.productionBuildMocks')
const mockState: MockState = {
  args: [],
  logs: [],
  gitSyncCalls: [],
  gitSyncHandler: () => ({ status: 0, stdout: 'src/index.mts\0' }),
  spawnCalls: [],
  spawnHandler: async () => ({ code: 0 }),
  win32: false,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:production-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export const REPO_ROOT = ${JSON.stringify(TEMP_ROOT)}
          export const PACKAGE_JSON = ${JSON.stringify(TEMP_PACKAGE_JSON)}
        `,
      }
    }
    if (url === 'mock:production-git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.productionBuildMocks')]
          export function gitSync(args, options = {}) {
            state.gitSyncCalls.push({ args, options })
            return state.gitSyncHandler(args, options)
          }
        `,
      }
    }
    if (url === 'mock:production-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.productionBuildMocks')]
          export function spawn(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:production-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.productionBuildMocks')]
          export function getScriptArgs() {
            return state.args
          }
          export function getScriptLogger() {
            return {
              info: message => state.logs.push(message),
            }
          }
          export function scriptStdio(stdio) {
            return stdio
          }
        `,
      }
    }
    if (url === 'mock:production-platform') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.productionBuildMocks')]
          export function isWin32() {
            return state.win32
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/build/production.mts')) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:production-paths' }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:production-git' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:production-child-process' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:production-script-output' }
      }
      if (specifier === '../constants/platform.mts') {
        return { shortCircuit: true, url: 'mock:production-platform' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  resolveProductionBuildScripts,
  runProductionBuild,
  validateProductionBuildModes,
} = await import('../../../../.vowen/scripts/build/production.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(TEMP_ROOT, { recursive: true, force: true })
})

function resetMocks(): void {
  mockState.args = []
  mockState.logs.length = 0
  mockState.gitSyncCalls.length = 0
  mockState.gitSyncHandler = () => ({ status: 0, stdout: 'src/index.mts\0' })
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = async () => ({ code: 0 })
  mockState.win32 = false
}

test('validateProductionBuildModes throws only when entry and entry:prod commands match', () => {
  validateProductionBuildModes(
    { build: 'vite build --mode dev', 'build:prod': 'vite build' },
    ['build'],
  )
  validateProductionBuildModes({ build: 123, 'build:prod': 'vite build' }, [
    'build',
  ])

  assert.throws(
    () =>
      validateProductionBuildModes(
        {
          'build:native': 'cargo build ',
          'build:native:prod': ' cargo build',
        },
        ['build:native'],
      ),
    { message: /Release compiler mode is ambiguous/ },
  )
})

test('resolveProductionBuildScripts handles JS, compiler, and error scenarios', () => {
  assert.deepEqual(
    resolveProductionBuildScripts(['src/index.mts'], {
      scripts: { build: 'tsc' },
    }),
    ['build'],
  )

  assert.deepEqual(
    resolveProductionBuildScripts(['src/index.mts'], {
      scripts: { build: 'tsc', 'build:prod': 'tsc --noEmit' },
    }),
    ['build:prod'],
  )

  assert.deepEqual(
    resolveProductionBuildScripts(['Cargo.toml'], {
      scripts: {
        build: 'node build.mjs',
        'build:native': 'cargo build',
        'build:native:prod': 'cargo build --release',
      },
    }),
    ['build', 'build:native:prod'],
  )

  // Compiler repo with build:prod and no build:native/build:perry validates ['build']
  assert.deepEqual(
    resolveProductionBuildScripts(['Cargo.toml'], {
      scripts: {
        build: 'node build.mjs --dev',
        'build:prod': 'node build.mjs --prod',
      },
    }),
    ['build:prod'],
  )

  // Missing scripts or missing build:prod in compiler repo throws
  assert.throws(() => resolveProductionBuildScripts(['src/index.mts'], {}), {
    message: /Release build is unavailable/,
  })
  assert.throws(
    () =>
      resolveProductionBuildScripts(['Cargo.toml'], {
        scripts: { build: 'cargo build' },
      }),
    { message: /Release build is unavailable/ },
  )

  // Missing :prod variant for a declared compiler build entry throws
  assert.throws(
    () =>
      resolveProductionBuildScripts(['src/index.mts'], {
        scripts: { build: 'tsc', 'build:perry': 'perry build' },
      }),
    { message: /Release compiler build is unavailable.*build:perry:prod/ },
  )
})

test('runProductionBuild handles dry-run, git failure, spawn failures, and success', async () => {
  resetMocks()
  writeFileSync(
    TEMP_PACKAGE_JSON,
    JSON.stringify({
      scripts: {
        build: 'tsc',
        'build:prod': 'tsc --prod',
        'build:native': 'cargo build',
        'build:native:prod': 'cargo build --release',
      },
    }),
  )

  // Git failure throws
  mockState.gitSyncHandler = () => ({ status: 128, stdout: '' })
  await assert.rejects(() => runProductionBuild(), {
    message: /Release compiler inventory failed/,
  })

  // Dry-run logs commands without spawning
  resetMocks()
  mockState.args = ['--dry-run']
  mockState.gitSyncHandler = () => ({ status: 0, stdout: 'Cargo.toml\0' })
  assert.equal(await runProductionBuild(), 0)
  assert.deepEqual(mockState.logs, [
    'pnpm run build:prod',
    'pnpm run build:native:prod',
  ])
  assert.equal(mockState.spawnCalls.length, 0)

  // Real run succeeds and forwards shell flag
  resetMocks()
  mockState.win32 = true
  assert.equal(await runProductionBuild(), 0)
  assert.equal(mockState.spawnCalls.length, 2)
  assert.deepEqual(mockState.spawnCalls[0]?.args, ['run', 'build:prod'])
  assert.equal(mockState.spawnCalls[0]?.options['shell'], true)
  assert.deepEqual(mockState.spawnCalls[1]?.args, ['run', 'build:native:prod'])

  // Non-zero exit stops early and returns code
  resetMocks()
  mockState.spawnHandler = async () => ({ code: 2 })
  assert.equal(await runProductionBuild(), 2)
  assert.equal(mockState.spawnCalls.length, 1)

  // Null exit code falls back to 1
  resetMocks()
  mockState.spawnHandler = async () => ({ code: null })
  assert.equal(await runProductionBuild(), 1)
})

test('CLI entrypoint handles --describe --json under isMainModule', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-production-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const preloadPath = path.join(dir, 'preload.mjs')
  const scriptUrl = pathToFileURL(SCRIPT_PATH).href
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const target = ${JSON.stringify(scriptUrl)}
registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:production-cli-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: [
          'export const REPO_ROOT = ' + JSON.stringify(${JSON.stringify(dir)}),
          'export const PACKAGE_JSON = ' + JSON.stringify(${JSON.stringify(path.join(dir, 'package.json'))}),
        ].join('\\n'),
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === target && specifier === '../paths.mts') {
      return { shortCircuit: true, url: 'mock:production-cli-paths' }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const describeRun = nodeSpawnSync(
    process.execPath,
    ['--import', preloadPath, SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const parsed = JSON.parse(describeRun.stdout) as { name: string }
  assert.equal(parsed.name, 'production.mts')
})
