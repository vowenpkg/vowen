import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface SortedMockState {
  debugs: Array<[string, string]>
  errors: string[]
  fails: string[]
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.externalToolsAreSorted')
const state: SortedMockState = {
  debugs: [],
  errors: [],
  fails: [],
  isMain: true,
  repoRoot: '',
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/external-tools-are-sorted.mts'),
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:sorted-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:sorted-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:sorted-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:sorted-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:sorted-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:sorted-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.externalToolsAreSorted')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:sorted-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.externalToolsAreSorted')]
          export function getScriptLogger() {
            return {
              fail: msg => s.fails.push(msg),
              error: msg => s.errors.push(msg),
              warn: () => {},
              info: () => {},
              log: () => {},
            }
          }
        `,
      }
    }
    if (url === 'mock:sorted-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.externalToolsAreSorted')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:sorted-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.externalToolsAreSorted')].isMain
          }
        `,
      }
    }
    if (url === 'mock:sorted-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.externalToolsAreSorted')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { main, scanSort } =
  await import('../../../../.vowen/scripts/check/external-tools-are-sorted.mts')

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sorted-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

function writeText(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

describe('external-tools-are-sorted', () => {
  const originalArgv = [...process.argv]
  const originalExitCode = process.exitCode

  afterEach(() => {
    state.debugs = []
    state.errors = []
    state.fails = []
    process.argv = [...originalArgv]
    process.exitCode = originalExitCode
  })

  it('scanSort skips missing, invalid-JSON, and non-object tools manifests while detecting out-of-order keys', t => {
    const repoRoot = makeTempDir(t)

    // Missing manifests are skipped cleanly.
    assert.deepEqual(scanSort(repoRoot), [])

    // Invalid JSON is skipped cleanly.
    writeText(
      path.join(repoRoot, '.config/external-tools.json'),
      '{ invalid json',
    )
    // Non-object / null tools is skipped cleanly.
    writeText(
      path.join(repoRoot, '.config/repo/external-tools.json'),
      JSON.stringify({ tools: null }),
    )
    // Sorted manifest passes.
    writeText(
      path.join(repoRoot, '.vowen/scripts/setup/external-tools.json'),
      JSON.stringify({ tools: { alpha: {}, beta: {}, gamma: {} } }),
    )
    assert.deepEqual(scanSort(repoRoot), [])

    // Unsorted manifest reports first out-of-order key.
    writeText(
      path.join(repoRoot, '.vowen/scripts/setup/security/external-tools.json'),
      JSON.stringify({ tools: { alpha: {}, zeta: {}, beta: {} } }),
    )
    assert.deepEqual(scanSort(repoRoot), [
      {
        file: '.vowen/scripts/setup/security/external-tools.json',
        firstOutOfOrder: 'zeta',
        expectedAt: 1,
        foundAt: 2,
      },
    ])
  })

  it('main() wires runMain and reports pass, --quiet, and unsorted failures', t => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')

    const cleanRoot = makeTempDir(t)
    writeText(
      path.join(cleanRoot, '.config/repo/external-tools.json'),
      JSON.stringify({ tools: { alpha: {}, beta: {} } }),
    )
    state.setRepoRoot!(cleanRoot)
    process.argv = ['node', 'external-tools-are-sorted.mts']
    process.exitCode = undefined
    state.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(state.fails, [])
    assert.equal(state.debugs.length, 1)
    assert.equal(state.debugs[0]![0], 'vowen:check')
    assert.match(state.debugs[0]![1], /alphanumerically sorted/)

    state.debugs = []
    process.argv = ['node', 'external-tools-are-sorted.mts', '--quiet']
    main()
    assert.equal(state.debugs.length, 0)
    assert.deepEqual(state.fails, [])

    const dirtyRoot = makeTempDir(t)
    writeText(
      path.join(dirtyRoot, '.config/repo/external-tools.json'),
      JSON.stringify({ tools: { zed: {}, alpha: {} } }),
    )
    state.setRepoRoot!(dirtyRoot)
    process.argv = ['node', 'external-tools-are-sorted.mts']
    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, 1)
    assert.equal(state.fails.length, 2)
    assert.match(state.fails[0]!, /tool keys are not alphanumerically sorted/)
    assert.match(state.fails[1]!, /"zed" at index 0, expected at index 1/)
    assert.equal(state.errors.length, 1)
    assert.match(state.errors[0]!, /sort\.mts --apply/)
  })
})

after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})
