import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface SelfDescribingMockState {
  debugs: Array<[string, string]>
  errors: string[]
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.entryScriptsAreSelfDescribing')
const globals = globalThis as Record<PropertyKey, unknown>

const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-entry-self-describing-root-'),
)

const state: SelfDescribingMockState = {
  debugs: [],
  errors: [],
  isMain: true,
  repoRoot: tempRepoRoot,
  runMainCalls: [],
}
globals[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/entry-scripts-are-self-describing.mts'),
).href

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:self-desc-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:self-desc-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:self-desc-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:self-desc-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:self-desc-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:self-desc-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.entryScriptsAreSelfDescribing')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:self-desc-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.entryScriptsAreSelfDescribing')]
          export function getScriptLogger() {
            return {
              error: msg => s.errors.push(String(msg)),
              fail: msg => s.errors.push(String(msg)),
              warn: msg => s.errors.push(String(msg)),
              info: () => {},
              log: () => {},
            }
          }
        `,
      }
    }
    if (url === 'mock:self-desc-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.entryScriptsAreSelfDescribing')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:self-desc-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.entryScriptsAreSelfDescribing')].isMain
          }
        `,
      }
    }
    if (url === 'mock:self-desc-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.entryScriptsAreSelfDescribing')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { classifyEntrySource, main, scan } =
  await import('../../../../.vowen/scripts/check/entry-scripts-are-self-describing.mts')

after(() => {
  hook.deregister()
  rmSync(tempRepoRoot, { recursive: true, force: true })
  delete globals[MOCK_KEY]
})

function writeRepoFile(
  repoRoot: string,
  relPath: string,
  content: string,
): void {
  const abs = path.join(repoRoot, relPath)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
}

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(
    path.join(os.tmpdir(), 'vowen-entry-self-describing-'),
  )
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

describe('entry-scripts-are-self-describing', () => {
  afterEach(() => {
    state.debugs = []
    state.errors = []
    state.setRepoRoot!(tempRepoRoot)
    rmSync(tempRepoRoot, { recursive: true, force: true })
    mkdirSync(tempRepoRoot, { recursive: true })
  })

  it('classifies compliant entries, library modules, and all four defect kinds', () => {
    // Library with functions/classes/arrows and non-guard if/expression -> undefined
    assert.equal(
      classifyEntrySource(`
        class Helper { run() { return 1 } }
        const arrow = () => new Helper()
        const fnExpr = function() { return arrow() }
        function named() { return fnExpr() }
        if (named()) { console.log('ok') }
      `),
      undefined,
    )

    // Same library marked as an explicit entry with no guard -> 'no-run-main'
    assert.equal(
      classifyEntrySource('export function helper() { return 1 }', {
        entry: true,
      }),
      'no-run-main',
    )

    // Runs pipeline at import time -> 'runs-on-import'
    assert.equal(
      classifyEntrySource(`
        export async function main() { return 0 }
        void main()
      `),
      'runs-on-import',
    )

    // Guard present without runMain -> 'no-run-main'
    assert.equal(
      classifyEntrySource(`
        function main() { return 0 }
        if (isMainModule(import.meta.url)) {
          main()
        }
      `),
      'no-run-main',
    )

    // Guard present with runMain missing ScriptMeta -> 'no-meta'
    assert.equal(
      classifyEntrySource(`
        import { runMain } from '../process/main/run.mts'
        function main() { return 0 }
        if (isMainModule(import.meta.url)) {
          runMain(() => main())
        }
      `),
      'no-meta',
    )

    // Both 'no-run-main' and 'no-meta' guards -> worst defect 'no-run-main' wins
    assert.equal(
      classifyEntrySource(`
        import { runMain } from '../process/main/run.mts'
        function main() { return 0 }
        if (isMainModule(import.meta.url)) {
          main()
        }
        if (import.meta.main) {
          runMain(() => main())
        }
      `),
      'no-run-main',
    )

    // Short-circuit guard compliant
    assert.equal(
      classifyEntrySource(`
        import { runMain } from '../process/main/run.mts'
        function main() { return 0 }
        isMainModule(import.meta.url) && runMain(() => main(), SCRIPT_META)
      `),
      undefined,
    )

    // Top-level bare runMain compliant
    assert.equal(
      classifyEntrySource(`
        import { runMain } from '../process/main/run.mts'
        function main() { return 0 }
        runMain(() => main(), SCRIPT_META)
      `),
      undefined,
    )

    // Shadowed runMain (local declaration or wrong import) -> 'no-json'
    assert.equal(
      classifyEntrySource(`
        function runMain(_fn: unknown, _meta: unknown) {}
        function main() { return 0 }
        if (isMainModule(import.meta.url)) {
          runMain(() => main(), SCRIPT_META)
        }
      `),
      'no-json',
    )
  })

  it('scans discovered temp-repo scripts and explicit entries', t => {
    const dir = makeTempDir(t)
    writeRepoFile(
      dir,
      'package.json',
      JSON.stringify({ scripts: { ok: 'node scripts/ok.mts' } }),
    )
    writeRepoFile(
      dir,
      'scripts/ok.mts',
      [
        "import { isMainModule } from './is-main.mts'",
        "import { runMain } from '../process/main/run.mts'",
        'export function main() { return 0 }',
        'if (isMainModule(import.meta.url)) {',
        '  runMain(() => main(), { describe: "ok", help: "ok" })',
        '}',
      ].join('\n'),
    )
    writeRepoFile(
      dir,
      'scripts/missing-meta.mts',
      [
        '#!/usr/bin/env node',
        "import { runMain } from '../process/main/run.mts'",
        'export function main() { return 0 }',
        'if (isMainModule(import.meta.url)) {',
        '  runMain(() => main())',
        '}',
      ].join('\n'),
    )

    assert.deepEqual(scan(dir), [
      { file: 'scripts/missing-meta.mts', kind: 'no-meta' },
    ])

    assert.deepEqual(
      scan(dir, [
        { file: 'scripts/missing-text.mts', text: undefined, parseable: true },
        {
          file: 'scripts/unparseable.mts',
          text: 'const = ;',
          parseable: false,
        },
        {
          file: 'scripts/compliant.mts',
          text: [
            "import { runMain } from '../process/main/run.mts'",
            'if (isMainModule(import.meta.url)) { runMain(main, META) }',
          ].join('\n'),
          parseable: true,
        },
      ]),
      [
        { file: 'scripts/missing-text.mts', kind: 'no-run-main' },
        { file: 'scripts/unparseable.mts', kind: 'no-run-main' },
      ],
    )
  })

  it('logs all defect categories in main() and wires runMain entrypoint', () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]?.meta.json, 'result')

    // Clean run via captured runMain callback (uses mocked REPO_ROOT = tempRepoRoot)
    writeRepoFile(
      tempRepoRoot,
      'scripts/clean.mts',
      [
        "import { runMain } from '../process/main/run.mts'",
        'function main() { return 0 }',
        'if (isMainModule(import.meta.url)) {',
        '  runMain(() => main(), META)',
        '}',
      ].join('\n'),
    )
    assert.equal(state.runMainCalls[0]!.fn(), 0)
    assert.deepEqual(state.debugs, [
      ['vowen:check', 'every vowen/repo CLI entry self-describes'],
    ])
    assert.deepEqual(state.errors, [])

    // Failing run exercising all four defect groups
    const exitCode = main({
      entries: [
        {
          file: 'scripts/a-no-run-main.mts',
          parseable: true,
          text: 'if (isMainModule(import.meta.url)) { main() }',
        },
        {
          file: 'scripts/b-no-meta.mts',
          parseable: true,
          text: [
            "import { runMain } from '../process/main/run.mts'",
            'if (isMainModule(import.meta.url)) { runMain(() => main()) }',
          ].join('\n'),
        },
        {
          file: 'scripts/c-on-import.mts',
          parseable: true,
          text: 'function main() {}\nmain()\n',
        },
        {
          file: 'scripts/d-no-json.mts',
          parseable: true,
          text: [
            "import { runMain } from './local-run.mts'",
            'if (isMainModule(import.meta.url)) { runMain(() => main(), META) }',
          ].join('\n'),
        },
      ],
    })
    assert.equal(exitCode, 1)
    assert.ok(
      state.errors.some(msg => msg.includes('scripts/a-no-run-main.mts')),
    )
    assert.ok(state.errors.some(msg => msg.includes('scripts/b-no-meta.mts')))
    assert.ok(state.errors.some(msg => msg.includes('scripts/c-on-import.mts')))
    assert.ok(state.errors.some(msg => msg.includes('scripts/d-no-json.mts')))
    assert.ok(
      state.errors.some(msg => msg.includes('never call the shared runner')),
    )
    assert.ok(state.errors.some(msg => msg.includes('pass no ScriptMeta')))
    assert.ok(
      state.errors.some(msg =>
        msg.includes('start their work at module scope'),
      ),
    )
    assert.ok(
      state.errors.some(msg =>
        msg.includes('call a runMain that is not the shared runner'),
      ),
    )
  })
})
