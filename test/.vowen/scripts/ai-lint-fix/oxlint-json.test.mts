import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface OxlintJsonMockState {
  configPath: string
  errorLogs: string[]
  ignoreArgs: string[]
  mirrorArgs: string[]
  spawnCalls: Array<{
    args: readonly string[]
    command: string
    options: unknown
  }>
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: unknown,
  ) => Promise<{ code: number | null; stderr?: string; stdout?: unknown }>
}

const MOCK_KEY = Symbol.for('vowen.test.aiLintFix.oxlintJsonMocks')
const mockState: OxlintJsonMockState = {
  configPath: '.config/oxlintrc.json',
  errorLogs: [],
  ignoreArgs: ['--ignore-pattern', 'dist/**'],
  mirrorArgs: ['--ignore-pattern', '.vowen/scripts/**'],
  spawnCalls: [],
  spawnHandler: async () => ({ code: 0, stderr: '', stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const RUNTIME_URL = new URL(
  '../../../../.vowen/scripts/ai-lint-fix/runtime.mts',
  import.meta.url,
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:oxlint-json-sync-mirror') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.aiLintFix.oxlintJsonMocks')]
          export function syncMirrorOxlintIgnoreArgs() {
            return state.mirrorArgs
          }
        `,
      }
    }
    if (url === 'mock:oxlint-json-lint-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.aiLintFix.oxlintJsonMocks')]
          export function pickOxlintConfig() {
            return state.configPath
          }
          export function oxlintIgnoreArgs() {
            return state.ignoreArgs
          }
        `,
      }
    }
    if (url === 'mock:oxlint-json-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.aiLintFix.oxlintJsonMocks')]
          export function getScriptLogger() {
            return {
              error(msg) {
                state.errorLogs.push(msg)
              },
            }
          }
        `,
      }
    }
    if (url === 'mock:oxlint-json-runtime') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realRuntime from ${JSON.stringify(RUNTIME_URL)}
          const state = globalThis[Symbol.for('vowen.test.aiLintFix.oxlintJsonMocks')]
          export const isSpawnError = realRuntime.isSpawnError
          export function spawn(command, args, options) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/ai-lint-fix/oxlint-json.mts')
    ) {
      if (specifier === '../fs/sync-mirror-scope.mts') {
        return { shortCircuit: true, url: 'mock:oxlint-json-sync-mirror' }
      }
      if (specifier === '../lint/run.mts') {
        return { shortCircuit: true, url: 'mock:oxlint-json-lint-run' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:oxlint-json-script-output' }
      }
      if (specifier === './runtime.mts') {
        return { shortCircuit: true, url: 'mock:oxlint-json-runtime' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  buildLintJsonArgs,
  normalizeOxlintJson,
  runLintJson,
  shouldScanWholeTree,
} = await import('../../../../.vowen/scripts/ai-lint-fix/oxlint-json.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.configPath = '.config/oxlintrc.json'
  mockState.errorLogs = []
  mockState.ignoreArgs = ['--ignore-pattern', 'dist/**']
  mockState.mirrorArgs = ['--ignore-pattern', '.vowen/scripts/**']
  mockState.spawnCalls = []
  mockState.spawnHandler = async () => ({ code: 0, stderr: '', stdout: '' })
}

test('normalizeOxlintJson groups diagnostics by file, normalizes codes and severities, and skips labelless entries', () => {
  const result = normalizeOxlintJson({
    diagnostics: [
      {
        code: 'vowen(prefer-async-spawn)',
        filename: 'src/a.ts',
        labels: [],
        message: 'missing label',
        severity: 'error',
      },
      {
        code: 'vowen(prefer-async-spawn)',
        filename: 'src/a.ts',
        labels: [{ span: { column: 3, length: 5, line: 10, offset: 40 } }],
        message: 'use async spawn',
        severity: 'error',
      },
      {
        code: 'raw-rule-code',
        filename: 'src/a.ts',
        labels: [{ span: { column: 1, length: 4, line: 20, offset: 80 } }],
        message: 'warning msg',
        severity: 'warning',
      },
      {
        code: 'eslint(no-unused-vars)',
        filename: 'src/b.ts',
        labels: [{ span: { column: 7, length: 3, line: 2, offset: 12 } }],
        message: 'unused var',
        severity: 'warning',
      },
    ],
  })

  assert.equal(result.length, 2)
  assert.equal(Object.getPrototypeOf(result[0]), null)
  assert.equal(result[0]?.filePath, 'src/a.ts')
  assert.deepEqual(result[0]?.messages, [
    {
      column: 3,
      line: 10,
      message: 'use async spawn',
      ruleId: 'vowen/prefer-async-spawn',
      severity: 2,
    },
    {
      column: 1,
      line: 20,
      message: 'warning msg',
      ruleId: 'raw-rule-code',
      severity: 1,
    },
  ])
  assert.equal(result[1]?.filePath, 'src/b.ts')
  assert.deepEqual(result[1]?.messages, [
    {
      column: 7,
      line: 2,
      message: 'unused var',
      ruleId: 'eslint/no-unused-vars',
      severity: 1,
    },
  ])
})

test('shouldScanWholeTree detects when no explicit target or scope flag is provided', () => {
  assert.equal(shouldScanWholeTree([]), true)
  assert.equal(shouldScanWholeTree(['--quiet']), true)
  assert.equal(shouldScanWholeTree(['src/file.ts']), false)
  assert.equal(shouldScanWholeTree(['--all']), false)
  assert.equal(shouldScanWholeTree(['--staged']), false)
  assert.equal(shouldScanWholeTree(['--quiet', '--all']), false)
})

test('buildLintJsonArgs matches lint scope, strips --all, and appends dot only for whole-tree scans', () => {
  resetMocks()
  assert.deepEqual(buildLintJsonArgs([]), [
    'exec',
    'oxlint',
    '--format=json',
    '-c',
    '.config/oxlintrc.json',
    '--ignore-pattern',
    'dist/**',
    '--ignore-pattern',
    '.vowen/scripts/**',
    '--no-error-on-unmatched-pattern',
    '.',
  ])

  assert.deepEqual(buildLintJsonArgs(['--all', '--quiet']), [
    'exec',
    'oxlint',
    '--format=json',
    '-c',
    '.config/oxlintrc.json',
    '--ignore-pattern',
    'dist/**',
    '--ignore-pattern',
    '.vowen/scripts/**',
    '--no-error-on-unmatched-pattern',
    '--quiet',
  ])

  assert.deepEqual(buildLintJsonArgs(['src/index.ts']), [
    'exec',
    'oxlint',
    '--format=json',
    '-c',
    '.config/oxlintrc.json',
    '--ignore-pattern',
    'dist/**',
    '--ignore-pattern',
    '.vowen/scripts/**',
    '--no-error-on-unmatched-pattern',
    'src/index.ts',
  ])
})

test('runLintJson handles clean runs, non-zero spawn errors with findings, banner wrapping, and malformed payloads', async () => {
  resetMocks()
  mockState.spawnHandler = async () => ({
    code: 0,
    stdout:
      'Protected by Vowen Firewall\n' +
      JSON.stringify({
        diagnostics: [
          {
            code: 'vowen(no-placeholders)',
            filename: 'src/a.ts',
            labels: [{ span: { column: 1, length: 2, line: 1, offset: 0 } }],
            message: 'placeholder',
            severity: 'error',
          },
        ],
      }) +
      '\ntrailer',
  })
  const clean = await runLintJson(['src/a.ts'])
  assert.equal(clean.length, 1)
  assert.equal(clean[0]?.filePath, 'src/a.ts')
  assert.equal(mockState.spawnCalls[0]?.command, 'pnpm')

  resetMocks()
  mockState.spawnHandler = async () => {
    throw Object.assign(new Error('lint violations'), {
      code: 1,
      stdout: JSON.stringify({
        diagnostics: [
          {
            code: 'vowen(no-placeholders)',
            filename: 'src/b.ts',
            labels: [{ span: { column: 2, length: 3, line: 4, offset: 5 } }],
            message: 'found violation',
            severity: 'warning',
          },
        ],
      }),
    })
  }
  const withViolations = await runLintJson([])
  assert.equal(withViolations.length, 1)
  assert.equal(withViolations[0]?.filePath, 'src/b.ts')

  resetMocks()
  mockState.spawnHandler = async () => {
    throw Object.assign(new Error('no stdout'), { code: 1 })
  }
  assert.deepEqual(await runLintJson([]), [])

  resetMocks()
  mockState.spawnHandler = async () => ({ code: 0, stdout: undefined })
  assert.deepEqual(await runLintJson([]), [])

  resetMocks()
  mockState.spawnHandler = async () => ({ code: 0, stdout: 'no braces here' })
  assert.deepEqual(await runLintJson([]), [])

  resetMocks()
  mockState.spawnHandler = async () => ({ code: 0, stdout: '} backwards {' })
  assert.deepEqual(await runLintJson([]), [])

  resetMocks()
  mockState.spawnHandler = async () => ({
    code: 0,
    stdout: JSON.stringify({ notDiagnostics: true }),
  })
  assert.deepEqual(await runLintJson([]), [])

  resetMocks()
  mockState.spawnHandler = async () => ({
    code: 0,
    stdout: 'banner {not valid json} trailer',
  })
  assert.deepEqual(await runLintJson([]), [])
  assert.deepEqual(mockState.errorLogs, [
    'oxlint JSON parse failed; skipping AI-fix',
  ])

  resetMocks()
  mockState.spawnHandler = async () => {
    throw new Error('unexpected non-spawn failure')
  }
  await assert.rejects(() => runLintJson([]), {
    message: 'unexpected non-spawn failure',
  })
})
