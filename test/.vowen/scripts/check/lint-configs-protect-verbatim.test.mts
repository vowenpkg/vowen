import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface VerbatimMockState {
  debugs: Array<[string, string]>
  errors: string[]
  fails: string[]
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
}

const MOCK_KEY = Symbol.for('vowen.test.lintConfigsProtectVerbatim')
const globals = globalThis as Record<PropertyKey, unknown>

const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-lint-verbatim-root-'),
)

const state: VerbatimMockState = {
  debugs: [],
  errors: [],
  fails: [],
  isMain: true,
  repoRoot: tempRepoRoot,
  runMainCalls: [],
}
globals[MOCK_KEY] = state

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../.vowen/scripts/check/lint-configs-protect-verbatim.mts',
  ),
).href

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:verbatim-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:verbatim-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:verbatim-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:verbatim-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:verbatim-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:verbatim-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.lintConfigsProtectVerbatim')]
          export const REPO_ROOT = s.repoRoot
        `,
      }
    }
    if (url === 'mock:verbatim-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.lintConfigsProtectVerbatim')]
          export function getScriptLogger() {
            return {
              fail: msg => s.fails.push(String(msg)),
              error: msg => s.errors.push(String(msg)),
            }
          }
        `,
      }
    }
    if (url === 'mock:verbatim-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.lintConfigsProtectVerbatim')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:verbatim-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.lintConfigsProtectVerbatim')].isMain
          }
        `,
      }
    }
    if (url === 'mock:verbatim-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.lintConfigsProtectVerbatim')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  PROTECTED_VERBATIM_GLOBS,
  findReexposedVerbatim,
  main,
  reexposedVerbatim,
} =
  await import('../../../../.vowen/scripts/check/lint-configs-protect-verbatim.mts')

after(() => {
  hook.deregister()
  rmSync(tempRepoRoot, { recursive: true, force: true })
  delete globals[MOCK_KEY]
})

beforeEach(() => {
  state.debugs = []
  state.errors = []
  state.fails = []
  rmSync(tempRepoRoot, { recursive: true, force: true })
  mkdirSync(tempRepoRoot, { recursive: true })
})

function writeRepoFile(root: string, rel: string, content: string): void {
  const abs = path.join(root, rel)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
}

describe('reexposedVerbatim', () => {
  it('returns empty when no negation pattern exists', () => {
    assert.deepEqual(
      reexposedVerbatim(['**/upstream/**', '**/wasm_exec.js']),
      [],
    )
  })

  it('returns empty when protected globs follow the last negation', () => {
    assert.deepEqual(
      reexposedVerbatim([
        '**/upstream/**',
        '!**/template/**',
        '**/upstream/**',
        '**/wasm_exec.js',
      ]),
      [],
    )
  })

  it('flags protected globs whose last occurrence precedes the last negation', () => {
    assert.deepEqual(
      reexposedVerbatim([
        '**/upstream/**',
        '**/wasm_exec.js',
        '!**/template/**',
      ]),
      [...PROTECTED_VERBATIM_GLOBS],
    )
  })
})

describe('findReexposedVerbatim', () => {
  it('skips missing configs, invalid JSON, and non-array ignorePatterns', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-verbatim-find-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    assert.deepEqual(findReexposedVerbatim(dir), [])

    writeRepoFile(dir, '.config/oxlintrc.json', '{invalid-json')
    writeRepoFile(
      dir,
      '.config/repo/oxlintrc.json',
      JSON.stringify({ ignorePatterns: 'not-an-array' }),
    )
    assert.deepEqual(findReexposedVerbatim(dir), [])
  })

  it('reports offending configs with their re-exposed globs', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-verbatim-offend-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    writeRepoFile(
      dir,
      '.config/repo/oxlintrc.dogfood.json',
      JSON.stringify({ ignorePatterns: ['**/upstream/**', '!**/template/**'] }),
    )
    writeRepoFile(
      dir,
      '.config/repo/oxlintrc.json',
      JSON.stringify({
        ignorePatterns: ['!**/template/**', '**/wasm_exec.js'],
      }),
    )

    assert.deepEqual(findReexposedVerbatim(dir), [
      '.config/repo/oxlintrc.dogfood.json: **/upstream/**',
    ])
  })
})

describe('main', () => {
  it('returns 0 and logs debugNs unless --quiet is passed', t => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')

    const prevArgv = [...process.argv]
    const prevExit = process.exitCode
    t.after(() => {
      process.argv = prevArgv
      process.exitCode = prevExit
    })

    process.argv = ['node', 'script.mts']
    process.exitCode = undefined
    assert.equal(state.runMainCalls[0]!.fn(), 0)
    assert.equal(process.exitCode, undefined)
    assert.equal(state.debugs.length, 1)

    state.debugs = []
    process.argv = ['node', 'script.mts', '--quiet']
    assert.equal(main(), 0)
    assert.equal(state.debugs.length, 0)
  })

  it('logs errors, sets exitCode = 1, and returns 1 when offenders exist', t => {
    const prevExit = process.exitCode
    t.after(() => {
      process.exitCode = prevExit
    })

    writeRepoFile(
      tempRepoRoot,
      '.config/oxlintrc.json',
      JSON.stringify({
        ignorePatterns: ['**/wasm_exec.js', '!**/template/**'],
      }),
    )
    process.exitCode = undefined

    assert.equal(main(), 1)
    assert.equal(process.exitCode, 1)
    assert.equal(state.fails.length, 2)
    assert.match(
      state.fails[1]!,
      /\.config\/oxlintrc\.json: \*\*\/wasm_exec\.js/,
    )
    assert.equal(state.errors.length, 2)
  })
})
