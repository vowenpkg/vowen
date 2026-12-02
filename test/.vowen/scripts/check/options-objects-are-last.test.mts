import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockState {
  debugs: Array<[string, string]>
  fails: string[]
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  scriptArgs: string[]
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.optionsObjectsAreLast')
const tempRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-options-objects-are-last-'),
)

const state: MockState = {
  debugs: [],
  fails: [],
  isMain: true,
  repoRoot: tempRoot,
  runMainCalls: [],
  scriptArgs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/options-objects-are-last.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const OUTPUT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const DEBUG_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'check/debug.mts')).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href
const MOCK_QUERY = '?options-objects-are-last-mock=1'

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (
        resolved.url === PATHS_URL ||
        resolved.url === OUTPUT_URL ||
        resolved.url === DEBUG_URL ||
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
          const s = globalThis[Symbol.for('vowen.test.optionsObjectsAreLast')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === `${OUTPUT_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.optionsObjectsAreLast')]
          const logger = {
            fail: msg => s.fails.push(String(msg)),
          }
          export function getScriptArgs() { return s.scriptArgs }
          export function getScriptLogger() { return logger }
        `,
      }
    }
    if (url === `${DEBUG_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.optionsObjectsAreLast')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.optionsObjectsAreLast')].isMain
          }
        `,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.optionsObjectsAreLast')]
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
  bracketDepthDelta,
  collectViolations,
  isTrailingScalarParam,
  main,
  paramListEnd,
  SCAN_GLOBS,
  scanTrailingParams,
  splitTopLevelParams,
  stringLiteralEnd,
  TRAILING_SCALAR_BASELINE,
} =
  await import('../../../../.vowen/scripts/check/options-objects-are-last.mts')

function writeScript(root: string, relPath: string, content: string): void {
  const fullPath = path.join(root, relPath)
  mkdirSync(path.dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, content, 'utf8')
}

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { force: true, recursive: true })
})

describe('options-objects-are-last', () => {
  afterEach(() => {
    state.debugs.length = 0
    state.fails.length = 0
    state.scriptArgs = []
    state.setRepoRoot?.(tempRoot)
    process.exitCode = undefined
  })

  it('exports expected scan globs and baseline entries', () => {
    assert.deepEqual(SCAN_GLOBS, [
      'scripts/**/*.mts',
      'template/base/universal/scripts/**/*.mts',
    ])
    assert.ok(TRAILING_SCALAR_BASELINE.length > 0)
  })

  it('finds string literal ends across quotes, escapes, and unterminated literals', () => {
    assert.equal(stringLiteralEnd('"abc"', 0), 5)
    assert.equal(stringLiteralEnd(String.raw`'a\'b'`, 0), 6)
    assert.equal(stringLiteralEnd('`x\\`y`', 0), 6)
    assert.equal(stringLiteralEnd('"unterminated', 0), 14)
  })

  it('computes bracket depth deltas', () => {
    for (const ch of ['(', '[', '{']) {
      assert.equal(bracketDepthDelta(ch), 1)
    }
    for (const ch of [')', ']', '}']) {
      assert.equal(bracketDepthDelta(ch), -1)
    }
    assert.equal(bracketDepthDelta('a'), 0)
  })

  it('finds param list end while skipping strings and nested brackets', () => {
    const sig = '(a = "x)", b: { c: [number] }) => void'
    assert.equal(paramListEnd(sig, 0), 30)
    assert.equal(paramListEnd('(a, (b)', 0), -1)
    assert.equal(paramListEnd("(a = 'x')", 0), 9)
    assert.equal(paramListEnd('(a = `x`)', 0), 9)
  })

  it('splits top-level parameters ignoring nested commas, generics, and strings', () => {
    assert.deepEqual(
      splitTopLevelParams(
        'a: Record<string, string>, b: (x: number) => void, c = "a,b", ',
      ),
      ['a: Record<string, string>', ' b: (x: number) => void', ' c = "a,b"'],
    )
    assert.deepEqual(splitTopLevelParams('a: number, b: string'), [
      'a: number',
      ' b: string',
    ])
    assert.deepEqual(splitTopLevelParams('   '), [])
  })

  it('classifies trailing parameters accurately', () => {
    assert.equal(isTrailingScalarParam('   '), false)
    assert.equal(isTrailingScalarParam('{ a, b }: Opts = {}'), false)
    assert.equal(isTrailingScalarParam('required: string'), false)
    assert.equal(isTrailingScalarParam('cb: (v: string) => boolean'), false)
    assert.equal(isTrailingScalarParam('...rest: string[]'), false)
    assert.equal(isTrailingScalarParam('options?: { a?: number }'), false)
    assert.equal(isTrailingScalarParam('opts = {}'), false)
    assert.equal(isTrailingScalarParam('cfg?: MyCfg'), false)
    assert.equal(isTrailingScalarParam('config?: unknown'), false)
    assert.equal(isTrailingScalarParam('params?: unknown'), false)
    assert.equal(isTrailingScalarParam('settings?: unknown'), false)
    assert.equal(isTrailingScalarParam('bag?: { a?: number }'), false)
    assert.equal(isTrailingScalarParam('bag?: Record<string, string>'), false)
    assert.equal(isTrailingScalarParam('bag?: Partial<Foo>'), false)
    assert.equal(isTrailingScalarParam('env?: NodeJS.ProcessEnv'), false)
    assert.equal(isTrailingScalarParam('bag?: MyOptions'), false)
    assert.equal(isTrailingScalarParam('bag?: MyConfig'), false)
    assert.equal(isTrailingScalarParam('bag?: MyParams'), false)
    assert.equal(isTrailingScalarParam('bag?: MySettings'), false)

    assert.equal(isTrailingScalarParam('limit?: number'), true)
    assert.equal(isTrailingScalarParam('flag = false'), true)
    assert.equal(isTrailingScalarParam('cb?: (v: string) => boolean'), true)
  })

  it('scans exported functions and skips unbalanced or clean signatures', () => {
    const text = [
      'export function empty() {}',
      'export function broken(a: string',
      'export function clean(a: string, opts?: { b?: number }) {}',
      'export async function badAsync(a: string, count = 1) {}',
      'export function badOptional(a: string, quiet?: boolean) {}',
    ].join('\n')

    assert.deepEqual(
      scanTrailingParams({ relPath: 'scripts/a.mts', text }).map(v => ({
        detail: v.detail,
        relPath: v.relPath,
      })),
      [
        {
          detail:
            '`badAsync` ends on an optional scalar — fold it into a trailing options object (`{ ... }`), so call sites read as labeled bags',
          relPath: 'scripts/a.mts',
        },
        {
          detail:
            '`badOptional` ends on an optional scalar — fold it into a trailing options object (`{ ... }`), so call sites read as labeled bags',
          relPath: 'scripts/a.mts',
        },
      ],
    )
  })

  it('collectViolations handles unreadable entries, non-exports, baseline hits, stale entries, and mirror paths', t => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-opts-collect-'))
    t.after(() => rmSync(root, { force: true, recursive: true }))

    mkdirSync(path.join(root, 'scripts/dir.mts'), { recursive: true })
    writeScript(root, 'scripts/no-export.mts', 'const x = 1\n')
    writeScript(
      root,
      'scripts/bad.mts',
      'export function badFn(flag = true) {}\n',
    )
    writeScript(
      root,
      'scripts/repo/anti-vowen-tooling.mts',
      'export function antiVowenDeps(x?: string) {}\n',
    )
    writeScript(
      root,
      'template/base/universal/scripts/repo/bundle-release.mts',
      'export function deriveTag(a: string) {}\nexport function main(a: string) {}\n',
    )

    const result = collectViolations({ root })
    assert.equal(result.scanned, 3)
    assert.deepEqual(
      result.violations.map(v => ({ detail: v.detail, relPath: v.relPath })),
      [
        {
          detail:
            '`badFn` ends on an optional scalar — fold it into a trailing options object (`{ ... }`), so call sites read as labeled bags',
          relPath: 'scripts/bad.mts',
        },
      ],
    )
    assert.deepEqual(result.staleBaseline, [
      'scripts/repo/bundle-release.mts#deriveTag',
      'scripts/repo/bundle-release.mts#main',
    ])
  })

  it('main reports violations, stale baselines, and clean checks respecting --quiet', t => {
    const cleanRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-opts-clean-'))
    t.after(() => rmSync(cleanRoot, { force: true, recursive: true }))
    writeScript(
      cleanRoot,
      'scripts/ok.mts',
      'export function ok(opts?: { dry?: boolean }) {}\n',
    )

    state.setRepoRoot?.(cleanRoot)
    main()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(state.fails, [])
    assert.deepEqual(state.debugs, [
      [
        'vowen:check',
        'Trailing params are options objects — 1 script file(s) checked.',
      ],
    ])

    state.debugs.length = 0
    state.scriptArgs = ['--quiet']
    main()
    assert.deepEqual(state.debugs, [])
    assert.equal(process.exitCode, undefined)

    const dirtyRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-opts-dirty-'))
    t.after(() => rmSync(dirtyRoot, { force: true, recursive: true }))
    writeScript(dirtyRoot, 'scripts/bad.mts', 'export function bad(x = 1) {}\n')
    writeScript(
      dirtyRoot,
      'scripts/repo/anti-vowen-tooling.mts',
      'export function antiVowenDeps() {}\n',
    )

    state.setRepoRoot?.(dirtyRoot)
    state.scriptArgs = []
    main()
    assert.equal(process.exitCode, 1)
    assert.equal(state.fails.length, 3)
    assert.match(state.fails[0]!, /What: a dangling trailing param/)
    assert.match(state.fails[1]!, /baseline entries that no longer violate/)
    assert.match(
      state.fails[2]!,
      /scripts\/repo\/anti-vowen-tooling\.mts#antiVowenDeps/,
    )
  })

  it('registers CLI entrypoint with runMain when executed as main module', () => {
    assert.equal(state.runMainCalls.length, 1)
    const [{ fn, meta }] = state.runMainCalls
    assert.match(meta.describe, /trailing optional params/)
    assert.equal(meta.json, 'result')
    fn()
    assert.equal(process.exitCode, undefined)
  })
})
