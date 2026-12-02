import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

interface MockState {
  debugCalls: Array<{ args: unknown[]; ns: string }>
  errors: string[]
  fails: string[]
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: unknown }>
  setRepoRoot?: ((root: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.backendRoutingIsLegal')

const state: MockState = {
  debugCalls: [],
  errors: [],
  fails: [],
  isMain: true,
  repoRoot: '',
  runMainCalls: [],
}

;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const hooks = registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL?.includes(
        '/.vowen/scripts/check/backend-routing-is-legal.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:backend-routing-paths' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:backend-routing-debug' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:backend-routing-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:backend-routing-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:backend-routing-run-main' }
      }
    }
    return nextResolve(specifier, ctx)
  },
  load(url, ctx, nextLoad) {
    if (url === 'mock:backend-routing-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.backendRoutingIsLegal')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:backend-routing-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function debugNs(ns, ...args) {
            globalThis[Symbol.for('vowen.test.backendRoutingIsLegal')].debugCalls.push({ ns, args })
          }
        `,
      }
    }
    if (url === 'mock:backend-routing-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.backendRoutingIsLegal')]
          export function getScriptLogger() {
            return {
              log: () => {},
              info: () => {},
              warn: msg => s.errors.push(msg),
              error: msg => s.errors.push(msg),
              fail: msg => s.fails.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:backend-routing-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.backendRoutingIsLegal')].isMain
          }
        `,
      }
    }
    if (url === 'mock:backend-routing-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function runMain(fn, meta) {
            globalThis[Symbol.for('vowen.test.backendRoutingIsLegal')].runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, ctx)
  },
})

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

const mod =
  await import('../../../../.vowen/scripts/check/backend-routing-is-legal.mts')
const { lineOf, main, scanRouting } = mod

function createTempRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'backend-routing-test-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

test('lineOf computes 1-based line numbers for arbitrary offsets', () => {
  const sample = 'first\nsecond\nthird'
  assert.equal(lineOf(sample, 0), 1)
  assert.equal(lineOf(sample, 6), 2)
  assert.equal(lineOf(sample, 13), 3)
  assert.equal(lineOf(sample, 999), 3)
})

test('scanRouting accepts known non-hybrid backends and flags unknown or hybrid entries', () => {
  assert.deepEqual(
    scanRouting(
      "const order = { preferenceOrder: ['codex', 'claude'] }",
      'a.mts',
    ),
    [],
  )
  assert.deepEqual(scanRouting('const x = 1', 'empty.mts'), [])

  const source = [
    'const first = {',
    "  preferenceOrder: ['codex', 'opencode'],",
    '}',
    'const second = {',
    "  preferenceOrder: ['kimi'],",
    '}',
  ].join('\n')

  const violations = scanRouting(source, 'scripts/review.mts')
  assert.equal(violations.length, 2)
  assert.equal(violations[0]!.file, 'scripts/review.mts')
  assert.equal(violations[0]!.line, 2)
  assert.match(violations[0]!.detail, /hybrid backend "opencode"/)
  assert.equal(violations[1]!.line, 5)
  assert.match(violations[1]!.detail, /unknown backend "kimi"/)
})

test('main scans temp repo, skips unreadable entries, logs debug or violations, and sets exitCode', t => {
  const prevExitCode = process.exitCode
  const prevArgv = [...process.argv]
  t.after(() => {
    process.exitCode = prevExitCode
    process.argv = prevArgv
  })

  assert.equal(state.runMainCalls.length, 1)

  // Clean repo (with a directory ending in .mts so readFileSync throws EISDIR -> catch continue)
  const cleanRoot = createTempRepo(t)
  mkdirSync(path.join(cleanRoot, 'scripts/dir.mts'), { recursive: true })
  mkdirSync(path.join(cleanRoot, '.claude/skills/review'), { recursive: true })
  writeFileSync(
    path.join(cleanRoot, 'scripts/ok.mts'),
    "export const cfg = { preferenceOrder: ['claude', 'codex'] }\n",
  )
  writeFileSync(
    path.join(cleanRoot, '.claude/skills/review/run.mts'),
    "export const cfg = { preferenceOrder: ['codex'] }\n",
  )

  state.setRepoRoot!(cleanRoot)
  state.debugCalls = []
  state.errors = []
  state.fails = []
  process.argv = prevArgv.filter(arg => arg !== '--quiet')
  process.exitCode = undefined
  state.runMainCalls[0]!.fn()
  assert.equal(process.exitCode, undefined)
  assert.equal(state.debugCalls.length, 1)
  assert.equal(state.debugCalls[0]!.ns, 'vowen:check')

  // Quiet clean run
  state.debugCalls = []
  process.argv = [...prevArgv, '--quiet']
  main()
  assert.equal(state.debugCalls.length, 0)

  // Single violation ("entry")
  const singleFailRoot = createTempRepo(t)
  mkdirSync(path.join(singleFailRoot, 'scripts'), { recursive: true })
  writeFileSync(
    path.join(singleFailRoot, 'scripts/bad.mts'),
    "export const cfg = { preferenceOrder: ['opencode'] }\n",
  )
  state.setRepoRoot!(singleFailRoot)
  state.fails = []
  state.errors = []
  process.exitCode = undefined
  main()
  assert.equal(process.exitCode, 1)
  assert.match(state.fails[0]!, /1 illegal preference-order entry:/)
  assert.equal(state.errors.length, 1)

  // Multiple violations ("entries")
  const multiFailRoot = createTempRepo(t)
  mkdirSync(path.join(multiFailRoot, 'scripts'), { recursive: true })
  writeFileSync(
    path.join(multiFailRoot, 'scripts/bad.mts'),
    "export const cfg = { preferenceOrder: ['opencode', 'unknown'] }\n",
  )
  state.setRepoRoot!(multiFailRoot)
  state.fails = []
  state.errors = []
  process.exitCode = undefined
  main()
  assert.equal(process.exitCode, 1)
  assert.match(state.fails[0]!, /2 illegal preference-order entries:/)
  assert.equal(state.errors.length, 2)
})
