import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface FailSoftMockState {
  debugs: Array<[string, string]>
  errors: string[]
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.entryScriptsAreFailSoft')
const globals = globalThis as Record<PropertyKey, unknown>

const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-entry-fail-soft-root-'),
)

const state: FailSoftMockState = {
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
  path.join(SCRIPTS_DIR, 'check/entry-scripts-are-fail-soft.mts'),
).href

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:fail-soft-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:fail-soft-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:fail-soft-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:fail-soft-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:fail-soft-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:fail-soft-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.entryScriptsAreFailSoft')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:fail-soft-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.entryScriptsAreFailSoft')]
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
    if (url === 'mock:fail-soft-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.entryScriptsAreFailSoft')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:fail-soft-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.entryScriptsAreFailSoft')].isMain
          }
        `,
      }
    }
    if (url === 'mock:fail-soft-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.entryScriptsAreFailSoft')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  firstEntrySnippet,
  firstUnguardedMainSnippet,
  hasUnguardedMainInvocation,
  isCrashProneEntry,
  main,
  scan,
} =
  await import('../../../../.vowen/scripts/check/entry-scripts-are-fail-soft.mts')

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
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-entry-fail-soft-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

describe('entry-scripts-are-fail-soft', () => {
  afterEach(() => {
    state.debugs = []
    state.errors = []
    state.setRepoRoot!(tempRepoRoot)
    rmSync(tempRepoRoot, { recursive: true, force: true })
    mkdirSync(tempRepoRoot, { recursive: true })
  })

  it('detects crash-prone async IIFE entrypoints and ignores safe variants', () => {
    // No entry guard -> not flagged
    assert.equal(
      isCrashProneEntry(`
        async function main() { return 0 }
        void (async () => { process.exitCode = await main() })()
      `),
      false,
    )

    // Uses shared runner -> safe
    assert.equal(
      isCrashProneEntry(`
        if (isMainModule(import.meta.url)) {
          runMain(() => main(), META)
        }
        void (async () => { await main() })()
      `),
      false,
    )
    assert.equal(
      isCrashProneEntry(`
        if (import.meta.main) {
          runMainMinimalAsync(main, META)
        }
      `),
      false,
    )

    // Async IIFE inside guard that does not call main() -> safe
    assert.equal(
      isCrashProneEntry(`
        if (isMainModule(import.meta.url)) {
          void (async () => { await helper() })()
        }
      `),
      false,
    )

    // Async IIFE calling main() with try/catch inside body -> safe
    assert.equal(
      isCrashProneEntry(`
        if (isMainModule(import.meta.url)) {
          void (async () => {
            try {
              process.exitCode = await main()
            } catch (err) {
              console.error(err)
            }
          })()
        }
      `),
      false,
    )

    // Async IIFE calling main() with .catch() inside body -> safe
    assert.equal(
      isCrashProneEntry(`
        if (isMainModule(import.meta.url)) {
          void (async () => {
            await main().catch(() => { process.exitCode = 1 })
          })()
        }
      `),
      false,
    )

    // Async IIFE calling main() with .catch() chained on IIFE result -> safe
    assert.equal(
      isCrashProneEntry(`
        if (isMainModule(import.meta.url)) {
          (async () => {
            process.exitCode = await main()
          })().catch(() => { process.exitCode = 1 })
        }
      `),
      false,
    )

    // Sync main() inside guard -> safe
    assert.equal(
      isCrashProneEntry(`
        if (isMainModule(import.meta.url)) {
          process.exitCode = main()
        }
      `),
      false,
    )

    // Bare async IIFE calling main() inside guard -> crash-prone!
    const crashProneSource = `
      if (isMainModule(import.meta.url)) {
        void (async () => {
          process.exitCode = await main()
        })()
      }
    `
    assert.equal(isCrashProneEntry(crashProneSource), true)
    assert.equal(firstEntrySnippet(crashProneSource), 'void (async () => {')
    assert.equal(firstEntrySnippet('const x = 1'), '(async IIFE)')
  })

  it('detects unguarded module-scope main() invocations across supported shapes', () => {
    // Pure helper without main() -> false
    assert.equal(
      hasUnguardedMainInvocation(`
        export function helper() { return 1 }
        helper()
      `),
      false,
    )

    // Guarded main() (indented inside if) -> false
    assert.equal(
      hasUnguardedMainInvocation(`
        export async function main() { return 0 }
        if (isMainModule(import.meta.url)) {
          runMain(main, META)
        }
      `),
      false,
    )

    const unguardedShapes = [
      {
        code: `function main() {}\nmain()\n`,
        snippet: 'main()',
      },
      {
        code: `async function main() {}\nvoid main()\n`,
        snippet: 'void main()',
      },
      {
        code: `export async function main() { return 0 }\nprocess.exitCode = await main()\n`,
        snippet: 'process.exitCode = await main()',
      },
      {
        code: `function main() { return 0 }\nrunMain(main)\n`,
        snippet: 'runMain(main)',
      },
      {
        code: `async function main() {}\nvoid (async () => {\n  await main()\n})()\n`,
        snippet: 'void (async () => {',
      },
      {
        code: `function main() { return 1 }\nexport const result = main()\n`,
        snippet: 'export const result = main()',
      },
      {
        code: `function main() {}\ntry {\n  main()\n} catch {}\n`,
        snippet: 'try {',
      },
    ]

    for (const shape of unguardedShapes) {
      assert.equal(hasUnguardedMainInvocation(shape.code), true)
      assert.equal(firstUnguardedMainSnippet(shape.code), shape.snippet)
    }

    assert.equal(firstUnguardedMainSnippet('const x = 1'), 'main()')
  })

  it('scans provided entries and temp-repo discovered entries without mutating real repo', t => {
    const dir = makeTempDir(t)
    writeRepoFile(
      dir,
      'package.json',
      JSON.stringify({ scripts: { check: 'node scripts/good.mts' } }),
    )
    writeRepoFile(
      dir,
      'scripts/good.mts',
      [
        "import { isMainModule } from './is-main.mts'",
        "import { runMain } from './run.mts'",
        'export function main() { return 0 }',
        "const SCRIPT_META = { describe: 'ok', help: 'ok', json: 'result' }",
        'if (isMainModule(import.meta.url)) {',
        '  runMain(() => main(), SCRIPT_META)',
        '}',
      ].join('\n'),
    )
    writeRepoFile(
      dir,
      'scripts/bad.mts',
      [
        '#!/usr/bin/env node',
        'export async function main() { return 0 }',
        'if (isMainModule(import.meta.url)) {',
        '  void (async () => {',
        '    await main()',
        '  })()',
        '}',
      ].join('\n'),
    )

    const discoveredFindings = scan(dir)
    assert.deepEqual(discoveredFindings, [
      {
        file: 'scripts/bad.mts',
        kind: 'crash-prone',
        snippet: 'void (async () => {',
      },
    ])

    const explicitFindings = scan(dir, [
      { file: 'scripts/unparseable.mts', text: undefined, parseable: false },
      { file: 'scripts/empty-parseable.mts', text: undefined, parseable: true },
      {
        file: 'scripts/unguarded.mts',
        text: 'function main() {}\nmain()\n',
        parseable: true,
      },
    ])
    assert.deepEqual(explicitFindings, [
      {
        file: 'scripts/unparseable.mts',
        kind: 'crash-prone',
        snippet: 'Entry source is missing or unparseable.',
      },
      {
        file: 'scripts/unguarded.mts',
        kind: 'unguarded-main',
        snippet: 'main()',
      },
    ])
  })

  it('handles clean and failing main() runs and entrypoint wiring', () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]?.meta.json, 'result')

    // Clean run via captured runMain callback (uses mocked REPO_ROOT = tempRepoRoot)
    writeRepoFile(
      tempRepoRoot,
      'scripts/clean.mts',
      [
        'function main() { return 0 }',
        'if (isMainModule(import.meta.url)) {',
        '  runMain(() => main(), META)',
        '}',
      ].join('\n'),
    )
    assert.equal(state.runMainCalls[0]!.fn(), 0)
    assert.deepEqual(state.debugs, [
      ['vowen:check', 'every vowen/repo CLI entry is fail-soft'],
    ])
    assert.deepEqual(state.errors, [])

    // Failing run with both crash-prone and unguarded-main findings
    const exitCode = main({
      entries: [
        {
          file: 'scripts/crash.mts',
          parseable: true,
          text: [
            'if (isMainModule(import.meta.url)) {',
            '  void (async () => {',
            '    await main()',
            '  })()',
            '}',
          ].join('\n'),
        },
        {
          file: 'scripts/unguarded.mts',
          parseable: true,
          text: 'function main() {}\nmain()\n',
        },
      ],
    })
    assert.equal(exitCode, 1)
    assert.ok(
      state.errors.some(msg =>
        msg.includes(
          '1 entrypoint(s) can crash with a raw unhandled-rejection stack',
        ),
      ),
    )
    assert.ok(
      state.errors.some(msg =>
        msg.includes('scripts/crash.mts: void (async () => {'),
      ),
    )
    assert.ok(
      state.errors.some(msg =>
        msg.includes(
          '1 entrypoint(s) invoke main() unconditionally at module scope',
        ),
      ),
    )
    assert.ok(
      state.errors.some(msg => msg.includes('scripts/unguarded.mts: main()')),
    )
  })
})
