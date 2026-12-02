import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import {
  SOAK_DAYS,
  SOAK_MINUTES,
} from '../../../../.vowen/scripts/constants/soak.mts'
import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockState {
  categoryViolations: string[]
  debugCalls: Array<{ ns: string; args: unknown[] }>
  gitSync: (
    args: readonly string[],
    opts?: unknown,
  ) => { status: number | null; stdout: string }
  isMain: boolean
  logs: {
    fail: string[]
  }
  repoRoot: string
  runMainCalls: Array<{ fn: () => void; meta: ScriptMeta }>
}

const MOCK_KEY = Symbol.for('vowen.test.soakTimeIsConsistent')
const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-soak-time-'))

const state: MockState = {
  categoryViolations: [],
  debugCalls: [],
  gitSync: () => ({ status: 0, stdout: '' }),
  isMain: true,
  logs: {
    fail: [],
  },
  repoRoot: tempRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/soak-time-is-consistent.mts'),
).href
const SCRIPT_OUTPUT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const GIT_EXEC_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'git/exec.mts')).href
const DEBUG_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'check/debug.mts')).href
const CATEGORIES_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'update/categories.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href

const MOCK_QUERY = '?soak-time-mock=1'
const MOCKED_URLS = new Set([
  SCRIPT_OUTPUT_URL,
  GIT_EXEC_URL,
  DEBUG_URL,
  CATEGORIES_URL,
  PATHS_URL,
  IS_MAIN_URL,
  RUN_MAIN_URL,
])

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (MOCKED_URLS.has(resolved.url)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${SCRIPT_OUTPUT_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.soakTimeIsConsistent')]
          const logger = {
            fail: msg => s.logs.fail.push(String(msg)),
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
          const s = globalThis[Symbol.for('vowen.test.soakTimeIsConsistent')]
          export function gitSync(args, opts) { return s.gitSync(args, opts) }
        `,
      }
    }
    if (url === `${DEBUG_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.soakTimeIsConsistent')]
          export function debugNs(ns, ...args) { s.debugCalls.push({ ns, args }) }
        `,
      }
    }
    if (url === `${CATEGORIES_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.soakTimeIsConsistent')]
          export function findUpdateCategoryPolicyViolations() {
            return [...s.categoryViolations]
          }
        `,
      }
    }
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.soakTimeIsConsistent')]
          export const REPO_ROOT = s.repoRoot
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.soakTimeIsConsistent')]
          export function isMainModule() { return s.isMain }
        `,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.soakTimeIsConsistent')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  extractNpmrcMinReleaseAge,
  extractPnpmMinimumReleaseAge,
  findDuplicateSoakConstants,
  findSoakInconsistencies,
  main,
} = await import('../../../../.vowen/scripts/check/soak-time-is-consistent.mts')

const PNPM_PATH = path.join(tempRoot, 'pnpm-workspace.yaml')
const NPMRC_PATH = path.join(tempRoot, '.npmrc')
const CLEAN_TS_PATH = path.join(tempRoot, 'clean.mts')
const DUP_TS_PATH = path.join(tempRoot, 'duplicate.mts')

function resetState(): void {
  rmSync(PNPM_PATH, { force: true })
  rmSync(NPMRC_PATH, { force: true })
  rmSync(CLEAN_TS_PATH, { force: true })
  rmSync(DUP_TS_PATH, { force: true })
  state.categoryViolations = []
  state.debugCalls = []
  state.gitSync = () => ({ status: 0, stdout: '' })
  state.logs.fail = []
  process.exitCode = undefined
}

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
})

describe('soak-time-is-consistent', () => {
  afterEach(() => {
    resetState()
  })

  it('extractPnpmMinimumReleaseAge and extractNpmrcMinReleaseAge parse values and tolerate comments', () => {
    assert.equal(
      extractPnpmMinimumReleaseAge('minimumReleaseAge: 10080\n'),
      10_080,
    )
    assert.equal(
      extractPnpmMinimumReleaseAge('minimumReleaseAge: 1440 # 1 day\n'),
      1440,
    )
    assert.equal(
      extractPnpmMinimumReleaseAge('packages:\n  - packages/*\n'),
      undefined,
    )

    assert.equal(extractNpmrcMinReleaseAge('min-release-age=7\n'), 7)
    assert.equal(
      extractNpmrcMinReleaseAge('min-release-age=3 # inline comment\n'),
      3,
    )
    assert.equal(
      extractNpmrcMinReleaseAge('min-release-age=5 ; ini comment\n'),
      5,
    )
    assert.equal(extractNpmrcMinReleaseAge('ignore-scripts=true\n'), undefined)
  })

  it('findSoakInconsistencies reports matched, mismatched, and missing surfaces', () => {
    assert.deepEqual(
      findSoakInconsistencies({
        npmrcDays: SOAK_DAYS,
        pnpmMinutes: SOAK_MINUTES,
        soakDays: SOAK_DAYS,
        soakMinutes: SOAK_MINUTES,
      }),
      [],
    )

    assert.deepEqual(
      findSoakInconsistencies({
        npmrcDays: undefined,
        pnpmMinutes: undefined,
        soakDays: 7,
        soakMinutes: 10_080,
      }),
      [
        'pnpm-workspace.yaml minimumReleaseAge is (missing), wanted 10080 (SOAK_DAYS 7 × 1440 minutes).',
        '.npmrc min-release-age is (missing), wanted 7 (SOAK_DAYS).',
      ],
    )

    assert.deepEqual(
      findSoakInconsistencies({
        npmrcDays: 3,
        pnpmMinutes: 1440,
        soakDays: 7,
        soakMinutes: 10_080,
      }),
      [
        'pnpm-workspace.yaml minimumReleaseAge is 1440, wanted 10080 (SOAK_DAYS 7 × 1440 minutes).',
        '.npmrc min-release-age is 3, wanted 7 (SOAK_DAYS).',
      ],
    )
  })

  it('findDuplicateSoakConstants detects non-canonical redeclarations and ignores canonical/test files', () => {
    const duplicates = findDuplicateSoakConstants({
      '.vowen/scripts/constants/soak.mts': 'export const SOAK_DAYS = 7\n',
      'test/example.test.mts': 'const SOAK_DAYS = 7\n',
      'z/other.mts': 'var SOAK_MINUTES = 10080\n',
      'a/redeclared.mts': 'const SOAK_DAYS = 7\n',
      'b/import-only.mts': 'import { SOAK_DAYS } from "./soak.mts"\n',
    })
    assert.deepEqual(duplicates, ['a/redeclared.mts', 'z/other.mts'])
  })

  it('main handles consistent surfaces, --quiet, missing files, duplicate constants, category violations, and git ls-files failure', () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')
    assert.match(state.runMainCalls[0]!.meta.describe, /soak window/)

    const savedArgv = process.argv
    try {
      // 1. Both files consistent, clean tracked TS file -> debugNs called via runMain entrypoint.
      writeFileSync(PNPM_PATH, `minimumReleaseAge: ${SOAK_MINUTES}\n`, 'utf8')
      writeFileSync(NPMRC_PATH, `min-release-age=${SOAK_DAYS}\n`, 'utf8')
      writeFileSync(CLEAN_TS_PATH, 'export const ok = 1\n', 'utf8')
      state.gitSync = () => ({ status: 0, stdout: `${CLEAN_TS_PATH}\n` })
      process.argv = ['node', 'script.mts']

      state.runMainCalls[0]!.fn()
      assert.equal(state.logs.fail.length, 0)
      assert.equal(process.exitCode, undefined)
      assert.equal(state.debugCalls.length, 1)
      assert.equal(state.debugCalls[0]!.ns, 'vowen:check')

      // 2. Consistent with --quiet -> no debugNs call.
      state.debugCalls = []
      process.argv = ['node', 'script.mts', '--quiet']
      main()
      assert.equal(state.debugCalls.length, 0)
      assert.equal(state.logs.fail.length, 0)

      // 3. Missing data files + duplicate constant + category policy violation -> fails with exitCode = 1.
      resetState()
      writeFileSync(DUP_TS_PATH, 'const SOAK_DAYS = 99\n', 'utf8')
      state.gitSync = () => ({ status: 0, stdout: `${DUP_TS_PATH}\n` })
      state.categoryViolations = ['demo category violation']
      process.argv = ['node', 'script.mts']
      main()

      assert.equal(process.exitCode, 1)
      assert.equal(state.logs.fail.length, 1)
      assert.match(state.logs.fail[0]!, /minimumReleaseAge is \(missing\)/)
      assert.match(state.logs.fail[0]!, /min-release-age is \(missing\)/)
      assert.match(state.logs.fail[0]!, /demo category violation/)
      assert.match(
        state.logs.fail[0]!,
        /soak constants are redeclared in .*duplicate\.mts/,
      )

      // 4. git ls-files non-zero status -> throws explicit error.
      resetState()
      writeFileSync(PNPM_PATH, `minimumReleaseAge: ${SOAK_MINUTES}\n`, 'utf8')
      writeFileSync(NPMRC_PATH, `min-release-age=${SOAK_DAYS}\n`, 'utf8')
      state.gitSync = () => ({ status: 128, stdout: '' })
      assert.throws(() => main(), /git ls-files failed/)
    } finally {
      process.argv = savedArgv
    }
  })
})
