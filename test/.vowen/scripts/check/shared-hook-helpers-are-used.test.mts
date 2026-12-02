import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface SharedHookMockState {
  debugCalls: Array<{ args: unknown[]; namespaces: string }>
  isMain: boolean
  loggerCalls: Array<{ level: string; message?: string }>
  repoRoot: string
  runMainCalls: Array<{ fn: () => void; meta: ScriptMeta }>
}

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/shared-hook-helpers-are-used.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.sharedHookHelpersAreUsed.mocks')

const initialTmpRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-shared-hook-helpers-init-'),
)

const state: SharedHookMockState = {
  debugCalls: [],
  isMain: true,
  loggerCalls: [],
  repoRoot: initialTmpRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const FS_MOCK_URL = inlineModule(`
import * as realFs from 'node:fs'
import path from 'node:path'
const state = globalThis[Symbol.for('vowen.test.sharedHookHelpersAreUsed.mocks')]
const virtualRoot = ${JSON.stringify(initialTmpRoot)}
function remap(targetPath) {
  const abs = path.resolve(String(targetPath))
  if (abs === virtualRoot || abs.startsWith(virtualRoot + path.sep)) {
    const rel = abs.slice(virtualRoot.length).replace(/^[/\\\\]/, '')
    return path.join(state.repoRoot, rel)
  }
  return abs
}
export function existsSync(targetPath) {
  return realFs.existsSync(remap(targetPath))
}
export function readdirSync(targetPath) {
  return realFs.readdirSync(remap(targetPath))
}
export function statSync(targetPath) {
  return realFs.statSync(remap(targetPath))
}
export function readFileSync(targetPath, encoding) {
  return realFs.readFileSync(remap(targetPath), encoding)
}
`)

const PATHS_MOCK_URL = inlineModule(`
import path from 'node:path'
export const REPO_ROOT = ${JSON.stringify(initialTmpRoot)}
export const TEST_REPO_DIR = path.join(REPO_ROOT, 'test', 'repo')
export const HOOK_TEST_DIRS = [
  path.join(TEST_REPO_DIR, 'integration', 'hooks'),
  path.join(TEST_REPO_DIR, 'integration', 'hooks-shared'),
  path.join(TEST_REPO_DIR, 'unit', 'hooks'),
  path.join(TEST_REPO_DIR, 'unit', 'hooks-shared'),
]
export const LINT_RULE_TEST_DIRS = [
  path.join(TEST_REPO_DIR, 'unit', 'lint-rules'),
  path.join(TEST_REPO_DIR, 'integration', 'lint-rules'),
]
`)

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.sharedHookHelpersAreUsed.mocks')]
export function getScriptLogger() {
  return {
    log(message) { state.loggerCalls.push({ level: 'log', message }) },
    warn(message) { state.loggerCalls.push({ level: 'warn', message }) },
  }
}
`)

const DEBUG_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.sharedHookHelpersAreUsed.mocks')]
export function debugNs(namespaces, ...args) {
  state.debugCalls.push({ namespaces, args })
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.sharedHookHelpersAreUsed.mocks')]
export function isMainModule() {
  return state.isMain
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.sharedHookHelpersAreUsed.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: FS_MOCK_URL }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: PATHS_MOCK_URL }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: DEBUG_MOCK_URL }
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

const {
  collectConsumerText,
  exportedSymbols,
  findDeadExports,
  main,
  symbolIsUsed,
} =
  await import('../../../../.vowen/scripts/check/shared-hook-helpers-are-used.mts')

const savedArgv = [...process.argv]

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
  rmSync(initialTmpRoot, { force: true, recursive: true })
})

afterEach(() => {
  state.debugCalls = []
  state.loggerCalls = []
  state.repoRoot = initialTmpRoot
  process.argv = [...savedArgv]
})

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-shared-hook-helpers-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

function writeFile(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

describe('shared-hook-helpers-are-used', () => {
  it('extracts exported declaration names while skipping default and re-exports', () => {
    const src = [
      'export function alpha() {}',
      'export async function beta() {}',
      'export const GAMMA = 1',
      'export interface Delta {}',
      'export type Epsilon = string',
      'export class Zeta {}',
      'export let eta = 2',
      'export default function ignored() {}',
      "export * from './other.mts'",
      'export { alpha as renamed }',
    ].join('\n')

    assert.deepEqual(exportedSymbols(src), [
      'alpha',
      'beta',
      'GAMMA',
      'Delta',
      'Epsilon',
      'Zeta',
      'eta',
    ])
  })

  it('matches whole-word symbol names and escapes regex metacharacters', () => {
    assert.equal(symbolIsUsed('readStdin', 'import { readStdinX }'), false)
    assert.equal(symbolIsUsed('readStdin', 'const v = readStdin()'), true)
    assert.equal(symbolIsUsed('foo$bar', 'use foo$bar here'), true)
  })

  it('returns empty dead exports and empty consumer text when hooks dir does not exist', t => {
    state.repoRoot = makeTempDir(t)
    assert.deepEqual(findDeadExports(), [])
    assert.equal(collectConsumerText('missing.mts'), '')
  })

  it('collects consumer text across hooks, _shared, and relocated tests while excluding target module', t => {
    const root = makeTempDir(t)
    state.repoRoot = root

    // _shared modules + non-.mts file
    writeFile(
      path.join(root, '.claude/hooks/vowen/_shared/target.mts'),
      'export function selfOnlyTarget() {}\nexport function usedElsewhere() {}',
    )
    writeFile(
      path.join(root, '.claude/hooks/vowen/_shared/helper.mts'),
      "import { usedElsewhere } from './target.mts'\nexport function helperFn() { return usedElsewhere() }\nexport function unusedHelper() {}",
    )
    writeFile(
      path.join(root, '.claude/hooks/vowen/_shared/no-exports.mts'),
      'const internalOnly = 1\nvoid internalOnly',
    )
    writeFile(
      path.join(root, '.claude/hooks/vowen/_shared/README.md'),
      'selfOnlyTarget unusedHelper',
    )

    // Hook dirs: regular file at root (ignored), _dist (ignored), hook with index + test, hook without index/test
    writeFile(
      path.join(root, '.claude/hooks/vowen/stray-file.txt'),
      'unusedHelper',
    )
    writeFile(
      path.join(root, '.claude/hooks/vowen/_dist/bundle.mts'),
      'unusedHelper',
    )
    writeFile(
      path.join(root, '.claude/hooks/vowen/my-hook/index.mts'),
      'import { helperFn } from "../_shared/helper.mts"\nhelperFn()',
    )
    writeFile(
      path.join(root, '.claude/hooks/vowen/my-hook/test/my-hook.test.mts'),
      'export const testUsed = "fromHookTest"',
    )
    writeFile(
      path.join(root, '.claude/hooks/vowen/my-hook/test/fixture.json'),
      '{"unusedHelper": true}',
    )
    mkdirSync(path.join(root, '.claude/hooks/vowen/empty-hook'), {
      recursive: true,
    })

    // Relocated tests under test/repo/ (only some subdirs exist, plus non-.mts ignored)
    writeFile(
      path.join(root, '.claude/hooks/vowen/_shared/relocated.mts'),
      'export function usedInRelocatedTest() {}',
    )
    writeFile(
      path.join(root, 'test/repo/unit/hooks-shared/relocated.test.mts'),
      'usedInRelocatedTest()',
    )
    writeFile(
      path.join(root, 'test/repo/unit/hooks-shared/notes.txt'),
      'unusedHelper',
    )

    const consumerText = collectConsumerText('target.mts')
    assert.equal(symbolIsUsed('selfOnlyTarget', consumerText), false)
    assert.equal(symbolIsUsed('helperFn', consumerText), true)
    assert.equal(symbolIsUsed('fromHookTest', consumerText), true)
    assert.equal(symbolIsUsed('usedInRelocatedTest', consumerText), true)

    assert.deepEqual(findDeadExports(), [
      { module: 'helper.mts', symbol: 'unusedHelper' },
      { module: 'target.mts', symbol: 'selfOnlyTarget' },
    ])
  })

  it('registers runMain when run as main module and logs debug message when clean', t => {
    const root = makeTempDir(t)
    state.repoRoot = root
    writeFile(
      path.join(root, '.claude/hooks/vowen/_shared/live.mts'),
      'export function liveFn() {}',
    )
    writeFile(
      path.join(root, '.claude/hooks/vowen/hook-a/index.mts'),
      'liveFn()',
    )

    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')

    process.argv = ['node', SCRIPT_PATH]
    state.runMainCalls[0]!.fn()

    assert.deepEqual(state.loggerCalls, [])
    assert.equal(state.debugCalls.length, 1)
    assert.equal(state.debugCalls[0]!.namespaces, 'vowen:check')
    assert.match(
      String(state.debugCalls[0]!.args[0]),
      /no unreferenced _shared\/ exports/,
    )
  })

  it('suppresses debug output with --quiet when no dead exports exist', t => {
    state.repoRoot = makeTempDir(t)
    process.argv = ['node', SCRIPT_PATH, '--quiet']

    main()

    assert.deepEqual(state.debugCalls, [])
    assert.deepEqual(state.loggerCalls, [])
  })

  it('warns and logs advisory guidance when dead exports are found', t => {
    const root = makeTempDir(t)
    state.repoRoot = root
    writeFile(
      path.join(root, '.claude/hooks/vowen/_shared/orphan.mts'),
      'export const ORPHAN_CONST = 42',
    )

    process.argv = ['node', SCRIPT_PATH]
    main()

    assert.deepEqual(state.debugCalls, [])
    assert.equal(state.loggerCalls.length, 3)
    assert.equal(state.loggerCalls[0]!.level, 'warn')
    assert.match(
      state.loggerCalls[0]!.message ?? '',
      /1 _shared\/ export\(s\) with no in-repo consumer/,
    )
    assert.equal(state.loggerCalls[1]!.level, 'warn')
    assert.match(
      state.loggerCalls[1]!.message ?? '',
      /_shared\/orphan\.mts → `ORPHAN_CONST`/,
    )
    assert.equal(state.loggerCalls[2]!.level, 'log')
    assert.match(
      state.loggerCalls[2]!.message ?? '',
      /Confirm each is truly unused/,
    )
  })
})
