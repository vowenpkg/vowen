import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface LoggerCall {
  level: 'error' | 'fail' | 'info' | 'log' | 'warn'
  message: string
}

interface SyncedTreesMockState {
  loggerCalls: LoggerCall[]
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
  setRepoRoot: (dir: string) => void
}

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/synced-vowen-trees-have-no-tests.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.syncedVowenTreesHaveNoTests.mocks')

const initialTmpDir = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-synced-trees-init-'),
)

const state: SyncedTreesMockState = {
  loggerCalls: [],
  runMainCalls: [],
  setRepoRoot: () => {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.syncedVowenTreesHaveNoTests.mocks')]
export function getScriptLogger() {
  return {
    error(message) { state.loggerCalls.push({ level: 'error', message }) },
    fail(message) { state.loggerCalls.push({ level: 'fail', message }) },
    info(message) { state.loggerCalls.push({ level: 'info', message }) },
    log(message) { state.loggerCalls.push({ level: 'log', message }) },
    warn(message) { state.loggerCalls.push({ level: 'warn', message }) },
  }
}
`)

const PATHS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.syncedVowenTreesHaveNoTests.mocks')]
export let REPO_ROOT = ${JSON.stringify(initialTmpDir)}
state.setRepoRoot = (dir) => {
  REPO_ROOT = dir
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
export function isMainModule() {
  return true
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.syncedVowenTreesHaveNoTests.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: PATHS_MOCK_URL }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: MAIN_RUN_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
  rmSync(initialTmpDir, { force: true, recursive: true })
})

const mod =
  await import('../../../../.vowen/scripts/check/synced-vowen-trees-have-no-tests.mts')

describe('synced-vowen-trees-have-no-tests', () => {
  beforeEach(() => {
    state.loggerCalls = []
    state.setRepoRoot(initialTmpDir)
  })

  it('findSyncedTreeTests finds nested test files and skips ignored dirs, non-tests, and broken paths', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-synced-find-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    // Empty root has no synced trees.
    assert.deepEqual(mod.findSyncedTreeTests(dir), [])

    // Create synced trees under both template/base/universal and repo root.
    const hooksDir = path.join(dir, '.claude', 'hooks', 'vowen')
    const nestedDir = path.join(hooksDir, 'nested')
    const gitDir = path.join(hooksDir, '.git')
    const nmDir = path.join(hooksDir, 'node_modules')
    mkdirSync(nestedDir, { recursive: true })
    mkdirSync(gitDir, { recursive: true })
    mkdirSync(nmDir, { recursive: true })

    writeFileSync(path.join(hooksDir, 'helper.mts'), 'export {}\n')
    writeFileSync(path.join(nestedDir, 'alpha.test.mts'), 'export {}\n')
    writeFileSync(path.join(gitDir, 'ignored.test.mts'), 'export {}\n')
    writeFileSync(path.join(nmDir, 'ignored.test.js'), 'export {}\n')

    // Dangling symlink triggers statSync catch branch.
    symlinkSync(
      path.join(dir, 'does-not-exist'),
      path.join(hooksDir, 'dangling.test.mts'),
    )

    // Regular file at synced tree path triggers readdirSync catch branch.
    writeFileSync(path.join(dir, '.git-hooks'), 'not a directory\n')

    // Test file under template/base/universal synced tree.
    const templatePluginDir = path.join(
      dir,
      'template',
      'base',
      'universal',
      '.config',
      'oxlint-plugin',
    )
    mkdirSync(templatePluginDir, { recursive: true })
    writeFileSync(path.join(templatePluginDir, 'rule.test.ts'), 'export {}\n')

    assert.deepEqual(mod.findSyncedTreeTests(dir), [
      '.claude/hooks/vowen/nested/alpha.test.mts',
      'template/base/universal/.config/oxlint-plugin/rule.test.ts',
    ])
  })

  it('main logs OK without --quiet and suppresses output with --quiet', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-synced-ok-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))
    state.setRepoRoot(dir)

    const prevArgv = process.argv
    const prevExitCode = process.exitCode
    t.after(() => {
      process.argv = prevArgv
      process.exitCode = prevExitCode
    })

    process.argv = ['node', SCRIPT_PATH]
    process.exitCode = undefined
    mod.main()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(state.loggerCalls, [
      {
        level: 'log',
        message: 'synced-vowen-trees-have-no-tests: OK (no co-located tests).',
      },
    ])

    state.loggerCalls = []
    process.argv = ['node', SCRIPT_PATH, '--quiet']
    mod.main()
    assert.deepEqual(state.loggerCalls, [])
  })

  it('main logs offenders and sets exitCode 2 when co-located tests exist', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-synced-fail-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))
    state.setRepoRoot(dir)

    const pluginDir = path.join(dir, '.config', 'oxlint-plugin')
    mkdirSync(pluginDir, { recursive: true })
    writeFileSync(path.join(pluginDir, 'bad.test.mts'), 'export {}\n')

    const prevArgv = process.argv
    const prevExitCode = process.exitCode
    t.after(() => {
      process.argv = prevArgv
      process.exitCode = prevExitCode
    })

    process.argv = ['node', SCRIPT_PATH]
    process.exitCode = undefined
    mod.main()
    assert.equal(process.exitCode, 2)
    assert.equal(state.loggerCalls.length, 1)
    assert.equal(state.loggerCalls[0]?.level, 'error')
    assert.match(
      state.loggerCalls[0]?.message ?? '',
      /1 test file\(s\) co-located in a synced tree/u,
    )
    assert.match(
      state.loggerCalls[0]?.message ?? '',
      /\.config\/oxlint-plugin\/bad\.test\.mts/u,
    )
  })

  it('registers entrypoint with runMain and invokes main callback', t => {
    assert.equal(state.runMainCalls.length, 1)
    const entry = state.runMainCalls[0]!
    assert.match(entry.meta.describe, /co-located trees ship no test files/u)
    assert.match(entry.meta.help, /synced-vowen-trees-have-no-tests\.mts/u)
    assert.equal(entry.meta.json, 'result')

    const prevArgv = process.argv
    const prevExitCode = process.exitCode
    t.after(() => {
      process.argv = prevArgv
      process.exitCode = prevExitCode
    })
    process.argv = ['node', SCRIPT_PATH, '--quiet']
    process.exitCode = undefined
    entry.fn()
    assert.equal(process.exitCode, undefined)
  })

  it('CLI responds to --describe', () => {
    const result = spawnSync(process.execPath, [SCRIPT_PATH, '--describe'], {
      encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /co-located trees/u)
  })
})
