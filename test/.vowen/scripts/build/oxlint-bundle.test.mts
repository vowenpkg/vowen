import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

const TEMP_ROOT = mkdtempSync(path.join(os.tmpdir(), 'vowen-oxlint-bundle-'))
const TEMP_PLUGIN_DIR = path.join(
  TEMP_ROOT,
  '.config',
  'vowen',
  'oxlint-plugin',
)
const TEMP_BUNDLE_PATH = path.join(
  TEMP_ROOT,
  '.config',
  'vowen',
  'oxlint-plugin.generated.mjs',
)
const SCRIPT_PATH = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts/build/oxlint-bundle.mts',
)

interface SpawnSyncCall {
  command: string
  args: readonly string[]
  options: Record<string, unknown>
}

interface MockState {
  logs: string[]
  errors: string[]
  spawnCalls: SpawnSyncCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => { status: number | null }
  win32: boolean
}

const MOCK_KEY = Symbol.for('vowen.test.oxlintBundleMocks')
const mockState: MockState = {
  logs: [],
  errors: [],
  spawnCalls: [],
  spawnHandler: () => ({ status: 0 }),
  win32: false,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:oxlint-bundle-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export const REPO_ROOT = ${JSON.stringify(TEMP_ROOT)}
          export const OXLINT_PLUGIN_DIR = ${JSON.stringify(TEMP_PLUGIN_DIR)}
          export const OXLINT_PLUGIN_BUNDLE_PATH = ${JSON.stringify(TEMP_BUNDLE_PATH)}
        `,
      }
    }
    if (url === 'mock:oxlint-bundle-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.oxlintBundleMocks')]
          export function spawnSync(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:oxlint-bundle-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.oxlintBundleMocks')]
          export function getScriptLogger() {
            return {
              log: message => state.logs.push(message),
              error: message => state.errors.push(message),
            }
          }
          export function scriptStdio(stdio) {
            return stdio
          }
        `,
      }
    }
    if (url === 'mock:oxlint-bundle-platform') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.oxlintBundleMocks')]
          export function isWin32() {
            return state.win32
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/build/oxlint-bundle.mts')
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:oxlint-bundle-paths' }
      }
      if (specifier === 'node:child_process') {
        return { shortCircuit: true, url: 'mock:oxlint-bundle-child-process' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:oxlint-bundle-script-output' }
      }
      if (specifier === '../constants/platform.mts') {
        return { shortCircuit: true, url: 'mock:oxlint-bundle-platform' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  ROLLDOWN_BIN,
  ROLLDOWN_CONFIG,
  isBundleStale,
  latestSourceMtime,
  main,
} = await import('../../../../.vowen/scripts/build/oxlint-bundle.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(TEMP_ROOT, { recursive: true, force: true })
})

function resetTempWorkspace(): void {
  rmSync(path.join(TEMP_ROOT, '.config'), { recursive: true, force: true })
  rmSync(path.join(TEMP_ROOT, 'node_modules'), { recursive: true, force: true })
  mockState.logs.length = 0
  mockState.errors.length = 0
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = () => ({ status: 0 })
  mockState.win32 = false
}

test('latestSourceMtime returns 0 for missing directories and finds newest nested mtime', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-oxlint-mtime-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.equal(latestSourceMtime(path.join(dir, 'does-not-exist')), 0)

  const nestedDir = path.join(dir, 'rules', 'sub')
  mkdirSync(nestedDir, { recursive: true })
  const olderFile = path.join(dir, 'index.mts')
  const newerFile = path.join(nestedDir, 'rule.mts')
  const middleFile = path.join(dir, 'middle.mts')

  writeFileSync(olderFile, 'export const a = 1\n')
  writeFileSync(newerFile, 'export const b = 2\n')
  writeFileSync(middleFile, 'export const c = 3\n')

  utimesSync(olderFile, new Date(10_000), new Date(10_000))
  utimesSync(newerFile, new Date(50_000), new Date(50_000))
  utimesSync(middleFile, new Date(20_000), new Date(20_000))

  assert.equal(latestSourceMtime(dir), 50_000)
})

test('isBundleStale handles missing, stale, equal, and newer bundle timestamps', () => {
  assert.equal(isBundleStale({ bundleMtime: undefined, sourceMtime: 0 }), true)
  assert.equal(isBundleStale({ bundleMtime: 100, sourceMtime: 200 }), true)
  assert.equal(isBundleStale({ bundleMtime: 200, sourceMtime: 200 }), false)
  assert.equal(isBundleStale({ bundleMtime: 300, sourceMtime: 200 }), false)
})

test('main --check reports missing, stale, and current bundles', t => {
  resetTempWorkspace()
  const originalArgv = process.argv
  const originalExitCode = process.exitCode
  t.after(() => {
    process.argv = originalArgv
    process.exitCode = originalExitCode
    resetTempWorkspace()
  })

  process.argv = ['node', 'oxlint-bundle.mts', '--check']

  // Missing bundle -> exitCode 2
  process.exitCode = undefined
  main()
  assert.equal(process.exitCode, 2)
  assert.match(mockState.errors[0] ?? '', /stale or missing/)

  // Stale bundle -> exitCode 2
  mockState.errors.length = 0
  mkdirSync(TEMP_PLUGIN_DIR, { recursive: true })
  const srcFile = path.join(TEMP_PLUGIN_DIR, 'plugin.mts')
  writeFileSync(srcFile, 'export default {}\n')
  writeFileSync(TEMP_BUNDLE_PATH, 'export default {}\n')
  utimesSync(TEMP_BUNDLE_PATH, new Date(10_000), new Date(10_000))
  utimesSync(srcFile, new Date(20_000), new Date(20_000))

  process.exitCode = undefined
  main()
  assert.equal(process.exitCode, 2)
  assert.match(mockState.errors[0] ?? '', /stale or missing/)

  // Current bundle -> logs current, exitCode remains unset
  mockState.errors.length = 0
  mockState.logs.length = 0
  utimesSync(TEMP_BUNDLE_PATH, new Date(30_000), new Date(30_000))

  process.exitCode = undefined
  main()
  assert.equal(process.exitCode, undefined)
  assert.deepEqual(mockState.logs, [
    '.config/oxlint-plugin.generated.mjs is current.',
  ])
})

test('main build mode handles missing rolldown, spawn failures, missing output, and success', t => {
  resetTempWorkspace()
  const originalArgv = process.argv
  const originalExitCode = process.exitCode
  t.after(() => {
    process.argv = originalArgv
    process.exitCode = originalExitCode
    resetTempWorkspace()
  })

  process.argv = ['node', 'oxlint-bundle.mts']

  // Missing rolldown binary -> exitCode 2
  process.exitCode = undefined
  main()
  assert.equal(process.exitCode, 2)
  assert.match(mockState.errors[0] ?? '', /rolldown binary not found/)

  // Create fake rolldown binary
  mkdirSync(path.dirname(ROLLDOWN_BIN), { recursive: true })
  writeFileSync(ROLLDOWN_BIN, '')

  // Non-zero exit code from rolldown
  mockState.errors.length = 0
  mockState.spawnHandler = () => ({ status: 3 })
  process.exitCode = undefined
  main()
  assert.equal(process.exitCode, 3)
  assert.equal(mockState.spawnCalls.length, 1)
  assert.deepEqual(mockState.spawnCalls[0]?.args, ['-c', ROLLDOWN_CONFIG])
  assert.equal(mockState.spawnCalls[0]?.options['shell'], false)
  assert.match(mockState.errors[0] ?? '', /rolldown build failed \(exit 3\)/)

  // Null exit status falls back to exitCode 1
  mockState.errors.length = 0
  mockState.win32 = true
  mockState.spawnHandler = () => ({ status: null })
  process.exitCode = undefined
  main()
  assert.equal(process.exitCode, 1)
  assert.equal(mockState.spawnCalls[1]?.options['shell'], true)
  assert.match(mockState.errors[0] ?? '', /rolldown build failed \(exit null\)/)

  // Status 0 but output bundle missing -> exitCode 1
  mockState.errors.length = 0
  mockState.win32 = false
  mockState.spawnHandler = () => ({ status: 0 })
  process.exitCode = undefined
  main()
  assert.equal(process.exitCode, 1)
  assert.match(mockState.errors[0] ?? '', /is missing/)

  // Status 0 and output bundle created -> success
  mockState.errors.length = 0
  mockState.logs.length = 0
  mockState.spawnHandler = () => {
    mkdirSync(path.dirname(TEMP_BUNDLE_PATH), { recursive: true })
    writeFileSync(TEMP_BUNDLE_PATH, 'export default {}\n')
    return { status: 0 }
  }
  process.exitCode = undefined
  main()
  assert.equal(process.exitCode, undefined)
  assert.match(
    mockState.logs[0] ?? '',
    /Built \.config\/vowen\/oxlint-plugin\.generated\.mjs\./,
  )
})

test('CLI entrypoint handles --describe --json under isMainModule', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-oxlint-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const preloadPath = path.join(dir, 'preload.mjs')
  const scriptUrl = pathToFileURL(SCRIPT_PATH).href
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
const target = ${JSON.stringify(scriptUrl)}
registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:oxlint-cli-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: [
          'export const REPO_ROOT = ' + JSON.stringify(${JSON.stringify(dir)}),
          'export const OXLINT_PLUGIN_DIR = ' + JSON.stringify(${JSON.stringify(path.join(dir, 'plugin'))}),
          'export const OXLINT_PLUGIN_BUNDLE_PATH = ' + JSON.stringify(${JSON.stringify(path.join(dir, 'bundle.mjs'))}),
        ].join('\\n'),
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === target && specifier === '../paths.mts') {
      return { shortCircuit: true, url: 'mock:oxlint-cli-paths' }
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
  assert.equal(parsed.name, 'oxlint-bundle.mts')
})
