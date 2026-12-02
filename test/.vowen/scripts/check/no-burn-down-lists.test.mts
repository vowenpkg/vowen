import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface NoBurnDownMockState {
  errors: string[]
  gitSyncResult: { status: number; stdout: string | null | undefined }
  isMain: boolean
  lastGitCall?:
    | { args: readonly string[]; options: Record<string, unknown> }
    | undefined
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
}

const MOCK_KEY = Symbol.for('vowen.test.noBurnDownLists')
const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-no-burn-down-root-'),
)

const state: NoBurnDownMockState = {
  errors: [],
  gitSyncResult: { status: 0, stdout: '' },
  isMain: true,
  logs: [],
  repoRoot: tempRepoRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/no-burn-down-lists.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const LOGGER_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const GIT_EXEC_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'git/exec.mts')).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href
const MOCK_QUERY = '?no-burn-down-mock=1'

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (
        resolved.url === PATHS_URL ||
        resolved.url === LOGGER_URL ||
        resolved.url === GIT_EXEC_URL ||
        resolved.url === IS_MAIN_URL ||
        resolved.url === RUN_MAIN_URL
      ) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.noBurnDownLists')]
          export const REPO_ROOT = s.repoRoot
        `,
      }
    }
    if (url === `${LOGGER_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.noBurnDownLists')]
          const logger = {
            error: msg => s.errors.push(String(msg)),
            log: msg => s.logs.push(String(msg)),
          }
          export function getScriptLogger() { return logger }
        `,
      }
    }
    if (url === `${GIT_EXEC_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.noBurnDownLists')]
          export function gitSync(args, options) {
            s.lastGitCall = { args, options }
            return s.gitSyncResult
          }
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.noBurnDownLists')].isMain
          }
        `,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.noBurnDownLists')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { checkSourcePaths, findBurnDownDeclarations, main } =
  await import('../../../../.vowen/scripts/check/no-burn-down-lists.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRepoRoot, { force: true, recursive: true })
})

describe('no-burn-down-lists', () => {
  afterEach(() => {
    state.errors.length = 0
    state.logs.length = 0
    state.gitSyncResult = { status: 0, stdout: '' }
    state.lastGitCall = undefined
  })

  it('detects deferral declarations across binding keywords while ignoring prose and blessed sets', () => {
    const source = [
      '// BURN_DOWN and KNOWN_VIOLATIONS in a comment must not match',
      'const ALLOWLIST = ["a"]',
      'const EXEMPT_FILES = new Set()',
      'console.log("PENDING_MIGRATION in string")',
      'const BURNDOWN = ["a.mts"]',
      '  export const HELPER_NAME_BURN_DOWN_V2 = ["b.mts"]',
      'let KNOWN_VIOLATIONS = 1',
      'var PENDING_MIGRATION = []',
      'type TODO_LIST = string[]',
      'interface LEGACY_BURNDOWN_ENTRY {}',
      'enum MODULE_TODO_LIST_KIND {}',
    ].join('\r\n')

    assert.deepEqual(findBurnDownDeclarations(source, 'check/sample.mts'), [
      { file: 'check/sample.mts', line: 5, name: 'BURNDOWN' },
      { file: 'check/sample.mts', line: 6, name: 'HELPER_NAME_BURN_DOWN_V2' },
      { file: 'check/sample.mts', line: 7, name: 'KNOWN_VIOLATIONS' },
      { file: 'check/sample.mts', line: 8, name: 'PENDING_MIGRATION' },
      { file: 'check/sample.mts', line: 9, name: 'TODO_LIST' },
      { file: 'check/sample.mts', line: 10, name: 'LEGACY_BURNDOWN_ENTRY' },
      { file: 'check/sample.mts', line: 11, name: 'MODULE_TODO_LIST_KIND' },
    ])
    assert.deepEqual(findBurnDownDeclarations('', 'check/empty.mts'), [])
  })

  it('lists and normalizes tracked check source paths using custom or default repoRoot', () => {
    state.gitSyncResult = {
      status: 0,
      stdout:
        '.vowen\\scripts\\check\\a.mts\r\n\n.vowen/scripts/checks/b.mts\n',
    }
    assert.deepEqual(checkSourcePaths({ repoRoot: '/custom/root' }), [
      '.vowen/scripts/check/a.mts',
      '.vowen/scripts/checks/b.mts',
    ])
    assert.equal(state.lastGitCall?.options.cwd, '/custom/root')

    state.gitSyncResult = { status: 0, stdout: undefined }
    assert.deepEqual(checkSourcePaths(), [])
    assert.equal(state.lastGitCall?.options.cwd, tempRepoRoot)
  })

  it('main returns 0 on clean files (skipping unreadable paths) and 1 when burn-down lists exist', async () => {
    const cleanRel = '.vowen/scripts/check/clean.mts'
    const dirtyRel = '.vowen/scripts/check/dirty.mts'
    const missingRel = '.vowen/scripts/check/missing.mts'

    mkdirSync(path.join(tempRepoRoot, '.vowen/scripts/check'), {
      recursive: true,
    })
    writeFileSync(
      path.join(tempRepoRoot, cleanRel),
      'export const ALLOWLIST = []\n',
      'utf8',
    )
    writeFileSync(
      path.join(tempRepoRoot, dirtyRel),
      'const MY_BURN_DOWN = ["x"]\n',
      'utf8',
    )

    state.gitSyncResult = {
      status: 0,
      stdout: `${cleanRel}\n${missingRel}\n`,
    }
    assert.equal(await main(), 0)
    assert.deepEqual(state.logs, [
      '[no-burn-down-lists] no burn-down lists tracked.',
    ])
    assert.deepEqual(state.errors, [])

    state.logs.length = 0
    state.gitSyncResult = {
      status: 0,
      stdout: `${cleanRel}\n${dirtyRel}\n`,
    }
    assert.equal(await main(), 1)
    assert.equal(
      state.errors[0],
      '[no-burn-down-lists] 1 burn-down list(s) still tracked.',
    )
    assert.equal(state.errors[1], `  ${dirtyRel}:1 MY_BURN_DOWN`)
    assert.match(state.errors[2]!, /Wanted: no deferral backlog/)
  })

  it('registers CLI entrypoint with runMain when executed as main module', async () => {
    assert.equal(state.runMainCalls.length, 1)
    const [{ fn, meta }] = state.runMainCalls
    assert.match(meta.describe, /burn-down list/)
    assert.equal(meta.json, 'result')
    assert.equal(await fn(), 0)
  })
})
