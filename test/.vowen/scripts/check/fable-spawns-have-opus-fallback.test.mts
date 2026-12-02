import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'

interface MockState {
  debugCalls: Array<{ args: unknown[]; ns: string }>
  errorMessages: string[]
  runMainCalls: Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>
  setRepoRoot: (dir: string) => void
}

const MOCK_KEY = Symbol.for('vowen.test.fableSpawnsHaveOpusFallbackMocks')
const mockState: MockState = {
  debugCalls: [],
  errorMessages: [],
  runMainCalls: [],
  setRepoRoot: () => {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:fable-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:fable-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.fableSpawnsHaveOpusFallbackMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:fable-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.fableSpawnsHaveOpusFallbackMocks')]
          export function getScriptLogger() {
            return {
              error: msg => state.errorMessages.push(msg),
              fail: msg => state.errorMessages.push(msg),
              info: () => {},
              log: () => {},
              warn: msg => state.errorMessages.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:fable-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.fableSpawnsHaveOpusFallbackMocks')]
          export function debugNs(ns, ...args) {
            state.debugCalls.push({ args, ns })
          }
        `,
      }
    }
    if (url === 'mock:fable-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.fableSpawnsHaveOpusFallbackMocks')]
          export let REPO_ROOT = ''
          state.setRepoRoot = dir => {
            REPO_ROOT = dir
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/fable-spawns-have-opus-fallback.mts',
      )
    ) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:fable-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:fable-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:fable-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:fable-debug' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:fable-paths' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  enclosingFnBody,
  hasBudgetKnob,
  hasFallbackCheck,
  isFableModel,
  main,
  scanFile,
  scanHandrolledArgv,
  scanRepo,
  scanSpawnCalls,
  scanTierCalls,
} =
  await import('../../../../.vowen/scripts/check/fable-spawns-have-opus-fallback.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

describe('fable-spawns-have-opus-fallback', () => {
  afterEach(() => {
    mockState.debugCalls = []
    mockState.errorMessages = []
    process.exitCode = undefined
  })

  it('registers entrypoint via runMain when main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]!.meta.json, 'result')
    assert.match(mockState.runMainCalls[0]!.meta.describe, /claude-fable-5/)
  })

  it('identifies fable and mythos model strings', () => {
    assert.equal(isFableModel('claude-fable-5'), true)
    assert.equal(isFableModel('CLAUDE-MYTHOS-5'), true)
    assert.equal(isFableModel('fable'), true)
    assert.equal(isFableModel('mythos'), true)
    assert.equal(isFableModel('claude-fable5'), true)
    assert.equal(isFableModel('claude-mythos5'), true)
    assert.equal(isFableModel('claude-opus-4-8'), false)
    assert.equal(isFableModel('unfabled'), false)
    assert.equal(isFableModel('mythosic'), false)
  })

  it('extracts enclosingFnBody across top-level, balanced, and unclosed scopes', () => {
    const topLevel = 'spawnAiAgent({ model: "claude-fable-5" })'
    assert.equal(enclosingFnBody(topLevel, 0), topLevel)

    const balanced =
      'function outer() { const pre = { p: 1 }; if (pre) { spawnAiAgent({ model: "claude-fable-5" }); const nested = { x: 1 }; return nested.refused } } const tail = 1'
    const callIdx = balanced.indexOf('spawnAiAgent')
    assert.equal(
      enclosingFnBody(balanced, callIdx),
      '{ spawnAiAgent({ model: "claude-fable-5" }); const nested = { x: 1 }; return nested.refused }',
    )

    const unclosed =
      'function broken() { spawnAiAgent({ model: "claude-fable-5" })'
    assert.equal(
      enclosingFnBody(unclosed, unclosed.indexOf('spawnAiAgent')),
      '{ spawnAiAgent({ model: "claude-fable-5" })',
    )
  })

  it('detects fallback checks and budget/thinking knobs', () => {
    assert.equal(hasFallbackCheck('if (res.refused) {}'), true)
    assert.equal(hasFallbackCheck('if (res.servedByFallback) {}'), true)
    assert.equal(hasFallbackCheck('const { refused } = res'), true)
    assert.equal(hasFallbackCheck('const { servedByFallback } = res'), true)
    assert.equal(hasFallbackCheck('return res.exitCode'), false)

    assert.equal(hasBudgetKnob('--budget-tokens'), true)
    assert.equal(hasBudgetKnob('budget_tokens: 100'), true)
    assert.equal(hasBudgetKnob('--thinking-budget'), true)
    assert.equal(hasBudgetKnob('thinking: true'), true)
    assert.equal(hasBudgetKnob('--effort high'), false)
  })

  it('scans spawnAiAgent and workflow agent calls for Rule 1 and Rule 2', () => {
    const src = `
      function malformed() {
        spawnAiAgent({ model: 'claude-fable-5'
      }
      function indirectModel(opts) {
        return spawnAiAgent({ model: opts.model })
      }
      function nonFable() {
        return spawnAiAgent({ model: 'claude-opus-4-8', effort: 'high' })
      }
      function okChecked() {
        const res = spawnAiAgent({ model: 'claude-fable-5', extraArgs: ['--flag'] })
        return res.refused || res.servedByFallback
      }
      function okDestructured() {
        const { refused } = agent({ model: 'claude-mythos-5' })
        return refused
      }
      function missingFallbackOnly() {
        const res = spawnAiAgent({ model: 'claude-fable-5' })
        return res.exitCode
      }
      function effortAndBudgetKnob() {
        const res = agent({
          model: 'claude-fable-5',
          effort: 'high',
          extraArgs: ['--budget-tokens', '1024'],
        })
        return res.refused
      }
      function budgetKnobAndNoFallback() {
        return spawnAiAgent({
          model: 'claude-mythos-5',
          extraArgs: ['--thinking-budget', '512'],
        })
      }
    `
    const hits = scanSpawnCalls(src)
    assert.equal(hits.length, 4)
    assert.deepEqual(
      hits.map(h => h.rule),
      [1, 2, 2, 1],
    )
    assert.match(
      hits[0]!.detail,
      /not checked for `refused`\/`servedByFallback`/,
    )
    assert.match(hits[1]!.detail, /adaptive-only/)
    assert.match(hits[2]!.detail, /adaptive-only/)
    assert.match(
      hits[3]!.detail,
      /not checked for `refused`\/`servedByFallback`/,
    )

    const unclosed = "spawnAiAgent({ model: 'claude-fable-5'"
    assert.deepEqual(scanSpawnCalls(unclosed), [])
  })

  it('scans spawnTierWithFallback calls for Rule 2 budget knobs', () => {
    const src = `
      spawnTierWithFallback('fable', 'plain-string')
      spawnTierWithFallback('fable', { prompt: 'clean' })
      spawnTierWithFallback('opus', { thinking: true })
      spawnTierWithFallback('fable', { extraArgs: ['--budget-tokens', '200'] })
      spawnTierWithFallback('fable', { thinking: true
    `
    const hits = scanTierCalls(src)
    assert.equal(hits.length, 1)
    assert.equal(hits[0]!.rule, 2)
    assert.match(hits[0]!.detail, /spawnTierWithFallback\('fable',…\)/)

    assert.deepEqual(
      scanTierCalls("spawnTierWithFallback('fable', 'no-braces')"),
      [],
    )
  })

  it('scans hand-rolled --model argv for Rule 3', () => {
    const pad = ' '.repeat(310)
    const src = `
      spawn('claude', ['--model', 'claude-opus-4-8'])
      ${pad}
      spawn('claude', ['--model', 'unfabled'])
      ${pad}
      spawnAiAgent({ extraArgs: ['--model', 'claude-fable-5'] })
      ${pad}
      spawnTierWithFallback('fable', { extraArgs: ['--model', 'claude-fable-5'] })
      ${pad}
      buildArgs(['--model', 'claude-mythos-5'])
      ${pad}
      spawn('claude', ['--model', 'claude-fable-5'])
      ${pad}
      execFile('node', ['cli.js', "--model", "claude-mythos-5"])
    `
    const hits = scanHandrolledArgv(src)
    assert.equal(hits.length, 2)
    assert.equal(hits[0]!.rule, 3)
    assert.match(hits[0]!.detail, /claude-fable-5/)
    assert.equal(hits[1]!.rule, 3)
    assert.match(hits[1]!.detail, /claude-mythos-5/)
  })

  it('scans files, repos, and runs main for clean and violating repos', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-fable-repo-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    assert.deepEqual(scanFile(dir, 'scripts/missing.mts'), [])

    const cleanRel = path.join('scripts', 'clean.mts')
    const cleanAbs = path.join(dir, cleanRel)
    mkdirSync(path.dirname(cleanAbs), { recursive: true })
    writeFileSync(
      cleanAbs,
      [
        'export function run() {',
        "  const res = spawnAiAgent({ model: 'claude-fable-5' })",
        '  return res.servedByFallback',
        '}',
      ].join('\n'),
      'utf8',
    )

    // Ignored files under test/ should not be scanned.
    const ignoredAbs = path.join(dir, 'scripts', 'test', 'ignored.mts')
    mkdirSync(path.dirname(ignoredAbs), { recursive: true })
    writeFileSync(
      ignoredAbs,
      "spawn('claude', ['--model', 'claude-fable-5'])",
      'utf8',
    )

    assert.deepEqual(scanRepo(dir), [])

    mockState.setRepoRoot(dir)
    await mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, undefined)
    assert.equal(mockState.errorMessages.length, 0)
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]!.ns, 'vowen:check')

    const badRel = path.join('.claude', 'hooks', 'bad.mts')
    const badAbs = path.join(dir, badRel)
    mkdirSync(path.dirname(badAbs), { recursive: true })
    writeFileSync(
      badAbs,
      [
        'export function bad() {',
        '  const x = 1',
        "  return spawnAiAgent({ model: 'claude-fable-5' })",
        '}',
      ].join('\n'),
      'utf8',
    )

    const violations = scanRepo(dir)
    assert.equal(violations.length, 1)
    assert.equal(violations[0]!.file, badRel)
    assert.equal(violations[0]!.line, 3)
    assert.equal(violations[0]!.rule, 1)

    await main()
    assert.equal(process.exitCode, 1)
    assert.ok(
      mockState.errorMessages.some(msg => msg.includes(`${badRel}:3 [rule 1]`)),
    )
    assert.ok(
      mockState.errorMessages.some(msg =>
        msg.includes('Fable spawns missing refusal-fallback wiring (1):'),
      ),
    )
  })
})
