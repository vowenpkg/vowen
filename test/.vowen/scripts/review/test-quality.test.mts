import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type * as TestQualityModule from '../../../../.vowen/scripts/review/test-quality.mts'

interface TestQualityMockState {
  isMainModule: boolean
  logs: string[]
  parseSyncOverride:
    | ((
        file: string,
        content: string,
      ) => {
        errors: unknown[]
        program: Record<string, unknown>
      })
    | undefined
  runMainCalls: Array<{ fn: () => void; meta: unknown }>
  scriptArgs: string[]
}

const MOCK_KEY = Symbol.for('vowen.review.testQuality.test.mocks')
const mockState: TestQualityMockState = {
  isMainModule: true,
  logs: [],
  parseSyncOverride: undefined,
  runMainCalls: [],
  scriptArgs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const resolveUrl = (rel: string) =>
  pathToFileURL(fileURLToPath(new URL(rel, import.meta.url))).href

const TEST_QUALITY_URL = resolveUrl(
  '../../../../.vowen/scripts/review/test-quality.mts',
)
const SCRIPT_OUTPUT_URL = resolveUrl(
  '../../../../.vowen/scripts/process/script-output.mts',
)
const IS_MAIN_URL = resolveUrl(
  '../../../../.vowen/scripts/process/is-main-module.mts',
)
const RUN_MAIN_URL = resolveUrl(
  '../../../../.vowen/scripts/process/main/run.mts',
)

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TEST_QUALITY_URL) {
      if (specifier === 'rolldown/utils') {
        const real = nextResolve(specifier, context)
        return {
          shortCircuit: true,
          url: `mock:test-quality-rolldown-utils?real=${encodeURIComponent(real.url)}`,
        }
      }
      const resolved = nextResolve(specifier, context)
      if (resolved.url === SCRIPT_OUTPUT_URL) {
        return { shortCircuit: true, url: 'mock:test-quality-script-output' }
      }
      if (resolved.url === IS_MAIN_URL) {
        return { shortCircuit: true, url: 'mock:test-quality-is-main' }
      }
      if (resolved.url === RUN_MAIN_URL) {
        return { shortCircuit: true, url: 'mock:test-quality-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.startsWith('mock:test-quality-rolldown-utils?real=')) {
      const realUrl = decodeURIComponent(
        url.slice('mock:test-quality-rolldown-utils?real='.length),
      )
      return {
        format: 'module',
        shortCircuit: true,
        source: `
import { parseSync as realParseSync } from ${JSON.stringify(realUrl)}
const state = globalThis[Symbol.for('vowen.review.testQuality.test.mocks')]
export function parseSync(file, content) {
  if (state.parseSyncOverride) {
    return state.parseSyncOverride(file, content)
  }
  return realParseSync(file, content)
}
`,
      }
    }
    if (url === 'mock:test-quality-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const state = globalThis[Symbol.for('vowen.review.testQuality.test.mocks')]
export function getScriptArgs() {
  return [...state.scriptArgs]
}
export function getScriptLogger() {
  return {
    info: message => state.logs.push(message),
    log: message => state.logs.push(message),
    warn: message => state.logs.push(message),
    error: message => state.logs.push(message),
    fail: message => state.logs.push(message),
  }
}
`,
      }
    }
    if (url === 'mock:test-quality-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const state = globalThis[Symbol.for('vowen.review.testQuality.test.mocks')]
export function isMainModule() {
  return state.isMainModule
}
`,
      }
    }
    if (url === 'mock:test-quality-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
const state = globalThis[Symbol.for('vowen.review.testQuality.test.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`,
      }
    }
    return nextLoad(url, context)
  },
})

const mod = (await import(TEST_QUALITY_URL)) as typeof TestQualityModule

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

test('entrypoint registers main with SCRIPT_META when isMainModule is true', () => {
  assert.equal(mockState.runMainCalls.length, 1)
  const meta = mockState.runMainCalls[0]!.meta as {
    describe: string
    help: string
    json: string
  }
  assert.match(meta.describe, /duplicate test candidates/)
  assert.match(meta.help, /Usage:/)
  assert.equal(meta.json, 'result')
})

test('asNode distinguishes plain objects from primitives, null, and arrays', () => {
  assert.deepEqual(mod.asNode({ a: 1 }), { a: 1 })
  assert.equal(mod.asNode(null), undefined)
  assert.equal(mod.asNode(undefined), undefined)
  assert.equal(mod.asNode('text'), undefined)
  assert.equal(mod.asNode(42), undefined)
  assert.equal(mod.asNode([1, 2]), undefined)
})

test('visit traverses object and array children while skipping primitives', () => {
  const visited: string[] = []
  mod.visit(
    {
      id: 'root',
      primitive: 123,
      child: { id: 'nested' },
      list: [{ id: 'item-1' }, 'skip-me', [{ id: 'deep' }]],
    },
    node => {
      if (typeof node['id'] === 'string') {
        visited.push(node['id'])
      }
    },
  )
  assert.deepEqual(visited, ['root', 'nested', 'item-1'])

  const none: unknown[] = []
  mod.visit(null, node => none.push(node))
  assert.deepEqual(none, [])
})

test('normalizeSyntax handles bigints, arrays, primitives, and strips location keys', () => {
  const normalized = mod.normalizeSyntax({
    type: 'Literal',
    value: 99n,
    start: 0,
    end: 3,
    loc: { line: 1 },
    range: [0, 3],
    raw: '99n',
    comments: ['ignored'],
    nested: [{ start: 5, kind: 'ok' }, 'str'],
  })
  assert.deepEqual(normalized, {
    type: 'Literal',
    value: { bigint: '99' },
    nested: [{ kind: 'ok' }, 'str'],
  })
})

test('calleeRoot resolves Identifier, MemberExpression, CallExpression, and unknown nodes', () => {
  assert.equal(mod.calleeRoot(null), undefined)
  assert.equal(mod.calleeRoot({ type: 'Identifier', name: 'test' }), 'test')
  assert.equal(
    mod.calleeRoot({
      type: 'MemberExpression',
      object: { type: 'Identifier', name: 'it' },
    }),
    'it',
  )
  assert.equal(
    mod.calleeRoot({
      type: 'CallExpression',
      callee: {
        type: 'MemberExpression',
        object: { type: 'Identifier', name: 'test' },
      },
    }),
    'test',
  )
  assert.equal(mod.calleeRoot({ type: 'ThisExpression' }), undefined)
})

test('reviewTestSources detects vitest aliases, duplicates, non-matching calls, and parse errors', () => {
  const report = mod.reviewTestSources([
    {
      file: 'a.test.mts',
      content: `
import { describe, it as spec, test as check } from 'vitest'
import vitestDefault from 'vitest'
import { something } from 'node:test'

describe('suite', () => {})
const sharedFn = () => {}
test(123, () => {})
test('no callback')
test('ref callback', sharedFn)

spec('first', () => {
  const val = 10n
  expect(val).toBe(10n)
})

check.skip('second', function () {
  return 1 + 2
})
`,
    },
    {
      file: 'b.test.mts',
      content: `
test('duplicate of first', () => {
  const val = 10n; // comment and spacing differ
  expect(val).toBe(10n)
})

it('unique', () => {
  expect(true).toBe(true)
})
`,
    },
    {
      file: 'broken.test.mts',
      content: 'const = ;',
    },
  ])

  assert.equal(report.errors.length, 1)
  assert.equal(report.errors[0]!.file, 'broken.test.mts')
  assert.equal(report.tests.length, 4)
  assert.equal(report.duplicateCandidates.length, 1)
  assert.deepEqual(
    report.duplicateCandidates[0]!.map(candidate => candidate.title),
    ['first', 'duplicate of first'],
  )
})

test('main validates args, reads files, logs JSON report, and sets exitCode on parse errors', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-test-quality-'))
  const originalExitCode = process.exitCode
  t.after(() => {
    process.exitCode = originalExitCode
    rmSync(dir, { recursive: true, force: true })
  })

  mockState.logs = []
  mockState.scriptArgs = []
  assert.throws(() => mod.main(), /No valid test files selected/)

  mockState.scriptArgs = ['--unknown-flag']
  assert.throws(() => mod.main(), /No valid test files selected/)

  const cleanFile = path.join(dir, 'clean.test.mts')
  writeFileSync(cleanFile, "test('ok', () => { return 1 })\n")
  mockState.logs = []
  mockState.scriptArgs = [cleanFile, cleanFile]
  process.exitCode = undefined
  mockState.runMainCalls[0]!.fn()
  assert.equal(process.exitCode, undefined)
  assert.equal(mockState.logs.length, 1)
  const cleanReport = JSON.parse(
    mockState.logs[0]!,
  ) as TestQualityModule.QualityReport
  assert.equal(cleanReport.tests.length, 1)
  assert.equal(cleanReport.errors.length, 0)

  const badFile = path.join(dir, 'bad.test.mts')
  writeFileSync(badFile, 'function ( {}')
  mockState.logs = []
  mockState.scriptArgs = [badFile]
  process.exitCode = undefined
  mod.main()
  assert.equal(process.exitCode, 1)
  const badReport = JSON.parse(
    mockState.logs[0]!,
  ) as TestQualityModule.QualityReport
  assert.equal(badReport.errors.length, 1)
})

test('reviewTestSources ignores malformed AST nodes with non-string import source or non-array call arguments', t => {
  t.after(() => {
    mockState.parseSyncOverride = undefined
  })
  mockState.parseSyncOverride = () => ({
    errors: [],
    program: {
      type: 'Program',
      body: [
        {
          type: 'ImportDeclaration',
          source: { type: 'Literal', value: 123 },
          specifiers: [],
        },
        {
          type: 'CallExpression',
          callee: { type: 'Identifier', name: 'test' },
          arguments: null,
        },
      ],
    },
  })

  const report = mod.reviewTestSources([
    { file: 'synthetic.test.mts', content: '' },
  ])
  assert.deepEqual(report, {
    tests: [],
    duplicateCandidates: [],
    errors: [],
  })
})
