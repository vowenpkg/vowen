import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockState {
  fails: string[]
  isMain: boolean
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const initRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-sasa-init-'))
const MOCK_KEY = Symbol.for('vowen.test.submodulesAreSparseOrAnnotated')
const state: MockState = {
  fails: [],
  isMain: true,
  logs: [],
  repoRoot: initRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const SCRIPT_PATH = path.join(
  SCRIPTS_DIR,
  'check/submodules-are-sparse-or-annotated.mts',
)
const TARGET_URL = pathToFileURL(SCRIPT_PATH).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:sasa-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:sasa-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:sasa-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:sasa-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:sasa-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.submodulesAreSparseOrAnnotated')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:sasa-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.submodulesAreSparseOrAnnotated')]
          export function getScriptLogger() {
            return {
              fail(msg) { s.fails.push(msg) },
              log(msg) { s.logs.push(msg) },
            }
          }
        `,
      }
    }
    if (url === 'mock:sasa-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.submodulesAreSparseOrAnnotated')].isMain
          }
        `,
      }
    }
    if (url === 'mock:sasa-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.submodulesAreSparseOrAnnotated')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { main, parseEntries } =
  await import('../../../../.vowen/scripts/check/submodules-are-sparse-or-annotated.mts')

const ORIGINAL_EXIT_CODE = process.exitCode

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sasa-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeGitmodules(repoRoot: string, content: string): void {
  writeFileSync(path.join(repoRoot, '.gitmodules'), content, 'utf8')
}

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(initRoot, { recursive: true, force: true })
})

describe('submodules-are-sparse-or-annotated', () => {
  afterEach(() => {
    state.setRepoRoot?.(initRoot)
    state.fails.length = 0
    state.logs.length = 0
    process.exitCode = ORIGINAL_EXIT_CODE
  })

  it('registers entrypoint with runMain when loaded as main module', () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')
    state.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
  })

  it('parses sparse, sparseMode, and fullCheckoutReason in parseEntries', () => {
    const entries = parseEntries(
      [
        '# full-checkout: whole crate needed for build',
        '[submodule "crate"]',
        '\tpath = upstream/crate',
        '[submodule "partial"]',
        '\tpath = upstream/partial',
        '\tsparse-checkout = src/',
        '\tsparse-mode = no-cone',
      ].join('\n'),
    )
    assert.deepEqual(entries, [
      {
        __proto__: null,
        fullCheckoutReason: 'whole crate needed for build',
        hasSparse: false,
        line: 2,
        name: 'crate',
        sparseMode: undefined,
      },
      {
        __proto__: null,
        fullCheckoutReason: undefined,
        hasSparse: true,
        line: 4,
        name: 'partial',
        sparseMode: 'no-cone',
      },
    ])
  })

  it('succeeds with exitCode 0 when .gitmodules is absent', t => {
    const dir = makeTempDir(t)
    state.setRepoRoot?.(dir)
    main()
    assert.equal(process.exitCode, 0)
    assert.deepEqual(state.logs, [
      'submodules-are-sparse-or-annotated: no .gitmodules; nothing to check.',
    ])
  })

  it('passes and summarizes sparse, shallow single-branch, and annotated entries', t => {
    const dir = makeTempDir(t)
    writeGitmodules(
      dir,
      [
        '[submodule "sparse-one"]',
        '\tpath = upstream/sparse-one',
        '\tsparse-checkout = lib/',
        '\tsparse-mode = no-cone',
        '[submodule "shallow-one"]',
        '\tpath = upstream/shallow-one',
        '\tshallow = true',
        '\tbranch = main',
        '# full-checkout: requires full repository fixture',
        '[submodule "annotated-one"]',
        '\tpath = upstream/annotated-one',
      ].join('\n'),
    )
    state.setRepoRoot?.(dir)
    main()
    assert.equal(process.exitCode, 0)
    assert.equal(state.fails.length, 0)
    assert.deepEqual(state.logs, [
      'submodules-are-sparse-or-annotated: 3 submodule(s) — 1 sparse, 1 shallow single-branch, 1 full-checkout-annotated.',
    ])
  })

  it('fails with exitCode 1 when entries are unoptimized or have invalid sparse-mode', t => {
    const dir = makeTempDir(t)
    writeGitmodules(
      dir,
      [
        '[submodule "plain"]',
        '\tpath = upstream/plain',
        '[submodule "cone-mode"]',
        '\tpath = upstream/cone-mode',
        '\tsparse-checkout = src/',
        '\tsparse-mode = cone',
        '[submodule "shallow-no-branch"]',
        '\tpath = upstream/shallow-no-branch',
        '\tshallow = true',
      ].join('\n'),
    )
    state.setRepoRoot?.(dir)
    main()
    assert.equal(process.exitCode, 1)
    assert.equal(state.fails.length, 4)
    assert.match(state.fails[0]!, /\[submodule "plain"\]/)
    assert.match(state.fails[1]!, /\[submodule "cone-mode"\]/)
    assert.match(state.fails[2]!, /\[submodule "shallow-no-branch"\]/)
    assert.match(state.fails[3]!, /3 un-optimized submodule\(s\)/)
  })

  it('suppresses success output when invoked with --quiet', t => {
    const dir = makeTempDir(t)
    const loaderSource = `
      import { registerHooks } from 'node:module'
      import { pathToFileURL } from 'node:url'
      const target = ${JSON.stringify(TARGET_URL)}
      registerHooks({
        resolve(specifier, context, nextResolve) {
          if (context.parentURL === target && specifier === '../paths.mts') {
            return { shortCircuit: true, url: 'mock:child-paths' }
          }
          return nextResolve(specifier, context)
        },
        load(url, context, nextLoad) {
          if (url === 'mock:child-paths') {
            return {
              format: 'module',
              shortCircuit: true,
              source: 'export const REPO_ROOT = ' + ${JSON.stringify(JSON.stringify(dir))},
            }
          }
          return nextLoad(url, context)
        },
      })
    `
    const loaderUrl = `data:text/javascript,${encodeURIComponent(loaderSource)}`
    const result = spawnSync(
      process.execPath,
      ['--import', loaderUrl, SCRIPT_PATH, '--quiet'],
      { encoding: 'utf8' },
    )
    assert.equal(result.status, 0)
    assert.equal(result.stdout, '')
  })
})
