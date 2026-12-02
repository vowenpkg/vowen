import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface MinterMockState {
  isMainModule: (importMetaUrl: string) => boolean
  loggerCalls: Array<{ level: string; message: string }>
  repoRoot: string
  runMainCalls: Array<{
    fn: () => number
    meta: { describe: string; help: string; json: string }
  }>
}

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/app-token-minters-are-identical.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.appTokenMintersAreIdentical.mocks')

const tmpBase = mkdtempSync(path.join(os.tmpdir(), 'vowen-app-token-minters-'))

const state: MinterMockState = {
  isMainModule: () => true,
  loggerCalls: [],
  repoRoot: tmpBase,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.appTokenMintersAreIdentical.mocks')]
export function getScriptLogger() {
  return {
    info(message) { state.loggerCalls.push({ level: 'info', message }) },
    log(message) { state.loggerCalls.push({ level: 'log', message }) },
    warn(message) { state.loggerCalls.push({ level: 'warn', message }) },
    error(message) { state.loggerCalls.push({ level: 'error', message }) },
    fail(message) { state.loggerCalls.push({ level: 'fail', message }) },
  }
}
`)

const PATHS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.appTokenMintersAreIdentical.mocks')]
export const REPO_ROOT = state.repoRoot
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.appTokenMintersAreIdentical.mocks')]
export function isMainModule(importMetaUrl) {
  return state.isMainModule(importMetaUrl)
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.appTokenMintersAreIdentical.mocks')]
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
  rmSync(tmpBase, { force: true, recursive: true })
})

const mod =
  await import('../../../../.vowen/scripts/check/app-token-minters-are-identical.mts')

test('collectMinters handles missing dirs, nested files, and broken symlinks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-collect-minters-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  assert.deepEqual(mod.collectMinters(path.join(dir, 'absent')), [])

  const nestedA = path.join(dir, 'action-a')
  const nestedB = path.join(dir, 'nested', 'action-b')
  mkdirSync(nestedA, { recursive: true })
  mkdirSync(nestedB, { recursive: true })

  const minterA = path.join(nestedA, 'mint-app-installation-token.mjs')
  const minterB = path.join(nestedB, 'mint-app-installation-token.mjs')
  writeFileSync(minterA, 'export const v = 1\n')
  writeFileSync(minterB, 'export const v = 1\n')
  writeFileSync(path.join(nestedA, 'other.mjs'), '// ignored\n')
  symlinkSync(path.join(dir, 'does-not-exist'), path.join(dir, 'broken-link'))

  assert.deepEqual(
    mod.collectMinters(dir).toSorted(),
    [minterA, minterB].toSorted(),
  )
})

test('findDrift returns drifted paths only when copies differ', () => {
  assert.deepEqual(mod.findDrift([]), [])
  assert.deepEqual(
    mod.findDrift([{ content: 'same', relPath: 'a/mint.mjs' }]),
    [],
  )
  assert.deepEqual(
    mod.findDrift([
      { content: 'same', relPath: 'a/mint.mjs' },
      { content: 'same', relPath: 'b/mint.mjs' },
    ]),
    [],
  )
  assert.deepEqual(
    mod.findDrift([
      { content: 'ref', relPath: 'a/mint.mjs' },
      { content: 'ref', relPath: 'b/mint.mjs' },
      { content: 'old', relPath: 'c/mint.mjs' },
    ]),
    ['c/mint.mjs'],
  )
})

test('runCheck returns 0 when identical and logs fail + returns 1 on drift', () => {
  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.equal(
    entry.meta.describe,
    'checks that every co-located app-token minter copy is byte-identical',
  )
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.help, /app-token-minters-are-identical\.mts/u)

  // Empty tmpBase has 0 copies -> returns 0 via entrypoint callback too.
  state.loggerCalls = []
  assert.equal(entry.fn(), 0)
  assert.equal(state.loggerCalls.length, 0)

  const liveMinter = path.join(
    tmpBase,
    '.github',
    'actions',
    'alpha',
    'mint-app-installation-token.mjs',
  )
  const templateMinter = path.join(
    tmpBase,
    'template',
    'base',
    'universal',
    '.github',
    'actions',
    'beta',
    'mint-app-installation-token.mjs',
  )
  mkdirSync(path.dirname(liveMinter), { recursive: true })
  mkdirSync(path.dirname(templateMinter), { recursive: true })

  writeFileSync(liveMinter, 'console.log("v1")\n')
  writeFileSync(templateMinter, 'console.log("v1")\n')
  state.loggerCalls = []
  assert.equal(mod.runCheck(tmpBase), 0)
  assert.equal(state.loggerCalls.length, 0)

  writeFileSync(templateMinter, 'console.log("v2")\n')
  state.loggerCalls = []
  assert.equal(mod.runCheck(tmpBase), 1)
  assert.equal(state.loggerCalls.length, 1)
  assert.equal(state.loggerCalls[0]!.level, 'fail')
  assert.match(
    state.loggerCalls[0]!.message,
    /reference: \.github\/actions\/alpha\/mint-app-installation-token\.mjs/u,
  )
  assert.match(
    state.loggerCalls[0]!.message,
    /drifted:\s+template\/base\/universal\/\.github\/actions\/beta\/mint-app-installation-token\.mjs/u,
  )
})

test('CLI responds to --describe', () => {
  const result = spawnSync(process.execPath, [SCRIPT_PATH, '--describe'], {
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /byte-identical/u)
})
