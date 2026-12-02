import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface LoggerCall {
  level: 'error' | 'fail' | 'group' | 'groupEnd' | 'info' | 'log' | 'warn'
  message?: string
}

interface SyncAdditionsMockState {
  debugCalls: Array<{ args: unknown[]; namespaces: string }>
  loggerCalls: LoggerCall[]
  manifestDir: string
  repoRoot: string
  runMainCalls: Array<{
    fn: () => number
    meta: { describe: string; help: string; json: string }
  }>
  scriptArgs: string[]
}

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/sync-additions-are-justified.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.syncAdditionsAreJustified.mocks')

const initialTmpDir = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-sync-additions-init-'),
)

const state: SyncAdditionsMockState = {
  debugCalls: [],
  loggerCalls: [],
  manifestDir: initialTmpDir,
  repoRoot: initialTmpDir,
  runMainCalls: [],
  scriptArgs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.syncAdditionsAreJustified.mocks')]
export function getScriptArgs() {
  return state.scriptArgs
}
export function getScriptLogger() {
  return {
    error(message) { state.loggerCalls.push({ level: 'error', message }) },
    fail(message) { state.loggerCalls.push({ level: 'fail', message }) },
    group() { state.loggerCalls.push({ level: 'group' }) },
    groupEnd() { state.loggerCalls.push({ level: 'groupEnd' }) },
    info(message) { state.loggerCalls.push({ level: 'info', message }) },
    log(message) { state.loggerCalls.push({ level: 'log', message }) },
    warn(message) { state.loggerCalls.push({ level: 'warn', message }) },
  }
}
`)

const DEBUG_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.syncAdditionsAreJustified.mocks')]
export function debugNs(namespaces, ...args) {
  state.debugCalls.push({ args, namespaces })
}
`)

const PATHS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.syncAdditionsAreJustified.mocks')]
export const REPO_ROOT = state.repoRoot
export function resolveSyncScaffoldingManifestDir() {
  return state.manifestDir
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
export function isMainModule() {
  return true
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.syncAdditionsAreJustified.mocks')]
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
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: DEBUG_MOCK_URL }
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
  await import('../../../../.vowen/scripts/check/sync-additions-are-justified.mts')

describe('sync-additions-are-justified', () => {
  beforeEach(() => {
    state.debugCalls = []
    state.loggerCalls = []
    state.manifestDir = initialTmpDir
    state.scriptArgs = []
  })

  it('findSyncViolations handles non-objects, non-array channels, exempt entries, and violations', () => {
    assert.deepEqual(mod.findSyncViolations(null), [])
    assert.deepEqual(mod.findSyncViolations('not-an-object'), [])
    assert.deepEqual(mod.findSyncViolations({ mirror: 'not-an-array' }), [])

    assert.deepEqual(
      mod.findSyncViolations({
        extras: [
          undefined,
          { path: 'untracked', tracked: false },
          { hybrid: true, path: 'hybrid-file', tracked: true },
          { path: 'valid-extra', tracked: true, trackedReason: 'git' },
          { tracked: true },
        ],
        mirror: [
          { path: 'missing-reason', tracked: true },
          { path: 'unknown-reason', tracked: true, trackedReason: 'custom' },
        ],
        optional: [
          { tracked: true, trackedReason: 'bogus' },
          { path: 'valid-opt', tracked: true, trackedReason: 'github-actions' },
        ],
      }),
      [
        { channel: 'extras', path: '(unnamed)', problem: 'missing' },
        { channel: 'mirror', path: 'missing-reason', problem: 'missing' },
        {
          channel: 'mirror',
          path: 'unknown-reason',
          problem: 'unknown',
          saw: 'custom',
        },
        {
          channel: 'optional',
          path: '(unnamed)',
          problem: 'unknown',
          saw: 'bogus',
        },
      ],
    )
  })

  it('violationReport formats missing and unknown reader violations', () => {
    const missing = mod.violationReport({
      channel: 'mirror',
      path: '.npmrc',
      problem: 'missing',
    })
    assert.match(missing, /names no reader/u)
    assert.match(missing, /bundle\.json, mirror channel/u)
    assert.match(missing, /dep-0/u)

    const unknown = mod.violationReport({
      channel: 'extras',
      path: 'foo.txt',
      problem: 'unknown',
      saw: 'vibes',
    })
    assert.match(unknown, /names an unknown reader/u)
    assert.match(unknown, /trackedReason "vibes"/u)
    assert.match(unknown, /extras channel/u)
  })

  it('main skips cleanly when bundle.json is absent (default and --quiet)', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sync-absent-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))
    state.manifestDir = dir

    assert.equal(mod.main({ argv: [] }), 0)
    assert.deepEqual(state.loggerCalls, [
      {
        level: 'log',
        message:
          '[sync-additions-are-justified] no bundle.json here — the sync source is vowen-only.',
      },
    ])

    state.loggerCalls = []
    assert.equal(mod.main({ argv: ['--quiet'] }), 0)
    assert.deepEqual(state.loggerCalls, [])
  })

  it('main passes on valid bundle.json across default, --quiet, and --self-test', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sync-valid-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))
    state.manifestDir = dir
    writeFileSync(
      path.join(dir, 'bundle.json'),
      JSON.stringify({
        mirror: [
          { path: '.npmrc', tracked: true, trackedReason: 'dep-0' },
          { hybrid: {}, path: 'hybrid.json', tracked: true },
        ],
      }),
    )

    // No options argument exercises getScriptArgs() default.
    assert.equal(mod.main(), 0)
    assert.deepEqual(state.debugCalls, [
      {
        args: [
          '[sync-additions-are-justified] every tracked sync entry names a sanctioned reader.',
        ],
        namespaces: 'vowen:check',
      },
    ])

    state.debugCalls = []
    assert.equal(mod.main({ argv: ['--quiet'] }), 0)
    assert.deepEqual(state.debugCalls, [])

    state.debugCalls = []
    assert.equal(mod.main({ argv: ['--self-test'] }), 0)
    assert.deepEqual(state.debugCalls, [
      {
        args: [
          '[sync-additions-are-justified] every tracked sync entry names a sanctioned reader. Self-test passed.',
        ],
        namespaces: 'vowen:check',
      },
    ])
  })

  it('main fails when --self-test planted entry goes undetected', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sync-selftest-fail-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))
    state.manifestDir = dir
    writeFileSync(path.join(dir, 'bundle.json'), JSON.stringify({ mirror: [] }))

    const origIsArray = Array.isArray
    t.mock.method(Array, 'isArray', (value: unknown) => {
      if (
        origIsArray(value) &&
        value.length === 1 &&
        (value[0] as { path?: string } | undefined)?.path === 'planted/entry'
      ) {
        return false
      }
      return origIsArray(value)
    })

    assert.equal(mod.main({ argv: ['--self-test'] }), 1)
    assert.equal(state.loggerCalls.length, 1)
    assert.equal(state.loggerCalls[0]?.level, 'error')
    assert.match(state.loggerCalls[0]?.message ?? '', /SELF-TEST FAILED/u)
  })

  it('main fails and reports all violations in bundle.json', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sync-invalid-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))
    state.manifestDir = dir
    writeFileSync(
      path.join(dir, 'bundle.json'),
      JSON.stringify({
        extras: [{ path: 'bad.txt', tracked: true, trackedReason: 'unknown' }],
        mirror: [{ path: 'no-reason.txt', tracked: true }],
      }),
    )

    assert.equal(mod.main({ argv: [] }), 1)
    assert.deepEqual(
      state.loggerCalls.map(call => call.level),
      ['error', 'group', 'fail', 'fail', 'groupEnd'],
    )
    assert.match(state.loggerCalls[2]?.message ?? '', /bad\.txt/u)
    assert.match(state.loggerCalls[3]?.message ?? '', /no-reason\.txt/u)
  })

  it('registers entrypoint with runMain and invokes main callback', t => {
    assert.equal(state.runMainCalls.length, 1)
    const entry = state.runMainCalls[0]!
    assert.match(entry.meta.describe, /sanctioned reader/u)
    assert.match(entry.meta.help, /sync-additions-are-justified\.mts/u)
    assert.equal(entry.meta.json, 'result')

    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sync-runmain-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))
    state.manifestDir = dir

    assert.equal(entry.fn(), 0)
  })

  it('CLI responds to --describe', () => {
    const result = spawnSync(process.execPath, [SCRIPT_PATH, '--describe'], {
      encoding: 'utf8',
    })
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /sanctioned reader/u)
  })
})
