import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

interface BrowserJevMockState {
  errors: string[]
  runMainCalls: Array<{
    fn: () => Promise<unknown> | unknown
    meta: { describe: string; help: string; json: string }
  }>
  setSourceDir: (value: string) => void
}

const MOCK_KEY = Symbol.for('vowen.test.browserJevMocks')
const mockState: BrowserJevMockState = {
  errors: [],
  runMainCalls: [],
  setSourceDir: () => {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:browser-jev-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:browser-jev-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.browserJevMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:browser-jev-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.browserJevMocks')]
          const logger = {
            error(message) { state.errors.push(message) },
          }
          export function getScriptLogger() {
            return logger
          }
        `,
      }
    }
    if (url === 'mock:browser-jev-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.browserJevMocks')]
          export let BROWSER_JEV_SOURCE_DIR = ''
          state.setSourceDir = value => {
            BROWSER_JEV_SOURCE_DIR = value
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/browser-jev-actions-are-bounded.mts',
      )
    ) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:browser-jev-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:browser-jev-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:browser-jev-logger' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:browser-jev-paths' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { browserJevBoundaryErrors, main } =
  await import('../../../../.vowen/scripts/check/browser-jev-actions-are-bounded.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('entrypoint guard registers main with SCRIPT_META and executes callback', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'browser-jev-entry-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(
    path.join(dir, 'decision.mts'),
    'export const mode = "advisory"\n',
  )

  mockState.errors = []
  mockState.setSourceDir(dir)

  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /browser JEV routing/)
  assert.match(entry.meta.help, /browser-jev-actions-are-bounded/)
  assert.equal(await entry.fn(), 0)
})

test('browserJevBoundaryErrors validates operation catalog and forbidden source patterns', () => {
  assert.deepEqual(
    browserJevBoundaryErrors({
      'policy.mts': 'export const label = "CLICK"\n',
    }),
    [],
  )

  assert.deepEqual(
    browserJevBoundaryErrors({}, { operations: ['CLICK', 'WAIT'] }),
    ['operation catalog must contain nine unique uppercase labels'],
  )

  assert.deepEqual(
    browserJevBoundaryErrors(
      {},
      {
        operations: [
          'CLICK',
          'CLICK',
          'SELECT',
          'CHECK',
          'UNCHECK',
          'SCROLL',
          'WAIT',
          'DONE',
          'BLOCKED',
        ],
      },
    ),
    ['operation catalog must contain nine unique uppercase labels'],
  )

  assert.deepEqual(
    browserJevBoundaryErrors(
      {},
      {
        operations: [
          'click',
          'TYPE_TEXT',
          'SELECT',
          'CHECK',
          'UNCHECK',
          'SCROLL',
          'WAIT',
          'DONE',
          'BLOCKED',
        ],
      },
    ),
    ['operation catalog must contain nine unique uppercase labels'],
  )

  const forbiddenSamples = [
    'page.click("#btn")',
    'el.dispatchEvent(ev)',
    'page.evaluate(() => 1)',
    'page.goto("https://example.com")',
    'input.type("hi")',
    'import "../browser/open-url.mts"',
    'import "../bridge/runtime.mts"',
    'import "../bridge/transport.mts"',
    'const flag = "--remote-debug"',
    'session.start()',
  ]
  for (const snippet of forbiddenSamples) {
    const errors = browserJevBoundaryErrors({ 'bad.mts': snippet })
    assert.equal(errors.length, 1, snippet)
    assert.match(errors[0]!, /^bad\.mts contains executable browser control /)
  }
})

test('main scans .mts files in BROWSER_JEV_SOURCE_DIR and returns 0 or 1', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'browser-jev-main-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  writeFileSync(path.join(dir, 'types.mts'), 'export const OK = true\n')
  writeFileSync(path.join(dir, 'notes.txt'), 'page.click("#ignored")\n')

  mockState.setSourceDir(dir)
  mockState.errors = []
  assert.equal(await main(), 0)
  assert.deepEqual(mockState.errors, [])

  writeFileSync(
    path.join(dir, 'executor.mts'),
    'await page.goto("https://example.com")\n',
  )
  mockState.errors = []
  assert.equal(await main(), 1)
  assert.equal(mockState.errors.length, 1)
  assert.match(mockState.errors[0]!, /Browser JEV action boundary failed/)
  assert.match(
    mockState.errors[0]!,
    /executor\.mts contains executable browser control/,
  )
})
