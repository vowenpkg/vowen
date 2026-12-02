import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type {
  NativeTypeCoverageGap,
  NativeTypeCoverageOptions,
  NativeTypeCoverageResult,
} from '../../../../../.vowen/scripts/cover/types/analysis.mts'

interface RunMockState {
  repoRoot: string
  tsconfigCheckPath: string
  scriptArgs: string[]
  typeThreshold: unknown
  measureCalls: Array<{
    projectFile: string
    options: NativeTypeCoverageOptions | undefined
  }>
  measureHandler: (
    projectFile: string,
    options?: NativeTypeCoverageOptions,
  ) => NativeTypeCoverageResult
  logMessages: string[]
  warnMessages: string[]
  runMainCalls: Array<{
    fn: () => unknown
    meta: { describe: string; help: string; json: string }
  }>
}

const suiteRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-type-run-root-'),
)
const MOCK_KEY = Symbol.for('vowen.test.coverTypesRunMocks')
const mockState: RunMockState = {
  repoRoot: suiteRepoRoot,
  tsconfigCheckPath: 'tsconfig.check.json',
  scriptArgs: [],
  typeThreshold: undefined,
  measureCalls: [],
  measureHandler: () => ({
    covered: 10,
    total: 10,
    pct: 100,
    files: 1,
    strict: false,
    engine: 'typescript-7-native',
  }),
  logMessages: [],
  warnMessages: [],
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:run-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverTypesRunMocks')]
          export function getScriptArgs() {
            return state.scriptArgs
          }
          export function getScriptLogger() {
            return {
              log(message) { state.logMessages.push(message) },
              warn(message) { state.warnMessages.push(message) },
              error(message) { state.warnMessages.push(message) },
            }
          }
        `,
      }
    }
    if (url === 'mock:run-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverTypesRunMocks')]
          export const REPO_ROOT = state.repoRoot
          export const TSCONFIG_CHECK_PATH = state.tsconfigCheckPath
        `,
      }
    }
    if (url === 'mock:run-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverTypesRunMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:run-discovery') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverTypesRunMocks')]
          export function readCoverConfig() {
            return { typeThreshold: state.typeThreshold }
          }
        `,
      }
    }
    if (url === 'mock:run-analysis') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.coverTypesRunMocks')]
          export function measureNativeTypeCoverage(projectFile, options) {
            state.measureCalls.push({ projectFile, options })
            return state.measureHandler(projectFile, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/cover/types/run.mts')) {
      const map: Record<string, string> = {
        '../../process/script-output.mts': 'mock:run-script-output',
        '../../paths.mts': 'mock:run-paths',
        '../../process/is-main-module.mts': 'mock:run-is-main',
        '../../process/main/run.mts': 'mock:run-main',
        '../discovery.mts': 'mock:run-discovery',
        './analysis.mts': 'mock:run-analysis',
      }
      const mapped = map[specifier]
      if (mapped) {
        return { shortCircuit: true, url: mapped }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main, parseNativeTypeCoverageOptions } =
  await import('../../../../../.vowen/scripts/cover/types/run.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(suiteRepoRoot, { recursive: true, force: true })
})

function resetMocks(t: test.TestContext): { root: string; dir: string } {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-type-run-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  mockState.scriptArgs = []
  mockState.typeThreshold = undefined
  mockState.measureCalls.length = 0
  mockState.logMessages.length = 0
  mockState.warnMessages.length = 0
  mockState.measureHandler = () => ({
    covered: 10,
    total: 10,
    pct: 100,
    files: 1,
    strict: false,
    engine: 'typescript-7-native',
  })
  return { root: suiteRepoRoot, dir }
}

test('module entrypoint registers main with SCRIPT_META when isMainModule is true', t => {
  const { root } = resetMocks(t)
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /TypeScript 7 native compiler/)

  entry.fn()
  assert.equal(mockState.measureCalls.length, 1)
  assert.equal(
    mockState.measureCalls[0]!.projectFile,
    path.resolve(root, 'tsconfig.check.json'),
  )
})

test('parseNativeTypeCoverageOptions resolves defaults, flags, and thresholds', t => {
  const { root } = resetMocks(t)

  const defaults = parseNativeTypeCoverageOptions([])
  assert.equal(defaults.project, path.resolve(root, 'tsconfig.check.json'))
  assert.equal(defaults.atLeast, undefined)
  assert.equal(defaults.details, undefined)

  const withFlags = parseNativeTypeCoverageOptions(
    [
      '-p',
      'custom/tsconfig.json',
      '--at-least',
      '92.5',
      '--details',
      'out/d.json',
    ],
    { minimum: 95 },
  )
  assert.equal(withFlags.project, path.resolve(root, 'custom/tsconfig.json'))
  assert.equal(withFlags.atLeast, 95)
  assert.equal(withFlags.details, path.resolve(root, 'out/d.json'))

  const higherRequested = parseNativeTypeCoverageOptions(['--at-least', '98'], {
    minimum: 90,
  })
  assert.equal(higherRequested.atLeast, 98)

  const minimumOnly = parseNativeTypeCoverageOptions([], { minimum: 85 })
  assert.equal(minimumOnly.atLeast, 85)
})

test('parseNativeTypeCoverageOptions rejects invalid thresholds', () => {
  for (const args of [
    ['--at-least', 'not-a-number'],
    ['--at-least=-1'],
    ['--at-least', '100.1'],
  ]) {
    assert.throws(
      () => parseNativeTypeCoverageOptions(args),
      /Invalid type coverage threshold/,
    )
  }

  for (const minimum of ['90', Number.NaN, -0.1, 101]) {
    assert.throws(
      () => parseNativeTypeCoverageOptions([], { minimum }),
      /Invalid type coverage threshold/,
    )
  }
})

test('main writes details JSON, records uncovered gaps, and warns when below threshold', t => {
  const { dir } = resetMocks(t)
  mockState.typeThreshold = 95
  const detailsPath = path.join(dir, 'nested/details.json')
  const projectPath = path.join(dir, 'tsconfig.json')
  const gap: NativeTypeCoverageGap = {
    file: path.join(dir, 'src/a.ts'),
    line: 4,
    column: 7,
    identifier: 'x',
    syntax: 'VariableDeclaration',
    reason: 'any',
  }
  mockState.measureHandler = (_projectFile, options) => {
    options?.onUncovered?.(gap)
    return {
      covered: 90,
      total: 100,
      pct: 90,
      files: 2,
      strict: false,
      engine: 'typescript-7-native',
    }
  }

  main({
    args: ['--project', projectPath, '--details', detailsPath],
  })

  assert.equal(mockState.measureCalls.length, 1)
  assert.equal(mockState.measureCalls[0]!.projectFile, projectPath)
  assert.equal(
    typeof mockState.measureCalls[0]!.options?.onUncovered,
    'function',
  )

  const written = JSON.parse(readFileSync(detailsPath, 'utf8')) as Record<
    string,
    unknown
  >
  assert.deepEqual(written, {
    covered: 90,
    total: 100,
    pct: 90,
    files: 2,
    strict: false,
    engine: 'typescript-7-native',
    gaps: [gap],
  })

  assert.deepEqual(mockState.logMessages, ['(90 / 100) 90.00%'])
  assert.equal(mockState.warnMessages.length, 1)
  assert.match(
    mockState.warnMessages[0]!,
    /Type coverage below threshold.*Saw: 90\.00%; wanted: 95%/,
  )
})

test('main skips details file and warning when coverage meets threshold', t => {
  resetMocks(t)
  mockState.scriptArgs = ['--at-least', '90']
  mockState.measureHandler = () => ({
    covered: 95,
    total: 100,
    pct: 95,
    files: 1,
    strict: false,
    engine: 'typescript-7-native',
  })

  main()

  assert.equal(mockState.measureCalls[0]!.options, undefined)
  assert.deepEqual(mockState.logMessages, ['(95 / 100) 95.00%'])
  assert.deepEqual(mockState.warnMessages, [])
})
