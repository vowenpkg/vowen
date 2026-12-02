import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface GoldenMockState {
  debugCalls: Array<{ args: unknown[]; ns: string }>
  fails: string[]
  gitSyncCalls: Array<{ args: readonly string[]; options: unknown }>
  gitSyncResult: { status: number | null; stdout?: string | undefined }
  isMain: boolean
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{ fn: () => void; meta: ScriptMeta }>
}

const MOCK_KEY = Symbol.for('vowen.test.goldenFixturesAreNamedGoldenAtCommit')
const mockState: GoldenMockState = {
  debugCalls: [],
  fails: [],
  gitSyncCalls: [],
  gitSyncResult: { status: 0, stdout: '' },
  isMain: true,
  logs: [],
  repoRoot: '/tmp/mock-golden-repo',
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../.vowen/scripts/check/golden-fixtures-are-named-golden-at-commit.mts',
  ),
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:golden-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:golden-debug' }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:golden-git-exec' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:golden-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:golden-run-main' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:golden-paths' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:golden-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.goldenFixturesAreNamedGoldenAtCommit')]
          export function getScriptLogger() {
            return {
              error: msg => s.fails.push(String(msg)),
              fail: msg => s.fails.push(String(msg)),
              info: msg => s.logs.push(String(msg)),
              log: msg => s.logs.push(String(msg)),
              warn: msg => s.fails.push(String(msg)),
            }
          }
        `,
      }
    }
    if (url === 'mock:golden-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.goldenFixturesAreNamedGoldenAtCommit')]
          export function debugNs(ns, ...args) {
            s.debugCalls.push({ ns, args })
          }
        `,
      }
    }
    if (url === 'mock:golden-git-exec') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.goldenFixturesAreNamedGoldenAtCommit')]
          export function gitSync(args, options) {
            s.gitSyncCalls.push({ args, options })
            return s.gitSyncResult
          }
        `,
      }
    }
    if (url === 'mock:golden-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.goldenFixturesAreNamedGoldenAtCommit')].isMain
          }
        `,
      }
    }
    if (url === 'mock:golden-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.goldenFixturesAreNamedGoldenAtCommit')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:golden-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export const REPO_ROOT = globalThis[Symbol.for('vowen.test.goldenFixturesAreNamedGoldenAtCommit')].repoRoot
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { findViolations, main, trackedExpectedJsonFiles } =
  await import('../../../../.vowen/scripts/check/golden-fixtures-are-named-golden-at-commit.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

beforeEach(() => {
  mockState.debugCalls.length = 0
  mockState.fails.length = 0
  mockState.gitSyncCalls.length = 0
  mockState.logs.length = 0
  mockState.gitSyncResult = { status: 0, stdout: '' }
})

describe('golden-fixtures-are-named-golden-at-commit', () => {
  it('registers SCRIPT_META with runMain when imported as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
    assert.match(mockState.runMainCalls[0]?.meta.describe ?? '', /golden/i)
  })

  it('findViolations returns targets for *.expected.json and ignores *.golden.json', () => {
    assert.deepEqual(findViolations([]), [])
    assert.deepEqual(
      findViolations([
        'test/fixtures/ok.golden.json',
        'test/fixtures/notes.txt',
        'test/fixtures/case.expected.json',
        'test\\fixtures\\win.EXPECTED.JSON',
      ]),
      [
        {
          file: 'test/fixtures/case.expected.json',
          target: 'test/fixtures/case.golden.json',
        },
        {
          file: 'test\\fixtures\\win.EXPECTED.JSON',
          target: 'test/fixtures/win.golden.json',
        },
      ],
    )
  })

  it('trackedExpectedJsonFiles parses git ls-files output and handles errors or empty stdout', () => {
    mockState.gitSyncResult = {
      status: 0,
      stdout: '  test/a.expected.json \r\n\n  test/b.expected.json\n',
    }
    assert.deepEqual(trackedExpectedJsonFiles('/tmp/some-repo'), [
      'test/a.expected.json',
      'test/b.expected.json',
    ])
    assert.deepEqual(mockState.gitSyncCalls[0], {
      args: ['ls-files', '*.expected.json'],
      options: { cwd: '/tmp/some-repo' },
    })

    mockState.gitSyncResult = { status: 0, stdout: undefined }
    assert.deepEqual(trackedExpectedJsonFiles('/tmp/some-repo'), [])

    mockState.gitSyncResult = { status: 128, stdout: 'test/a.expected.json\n' }
    assert.deepEqual(trackedExpectedJsonFiles('/tmp/some-repo'), [])
  })

  it('main logs debug message and leaves exitCode untouched when no violations exist', t => {
    const prevExitCode = process.exitCode
    t.after(() => {
      process.exitCode = prevExitCode
    })

    mockState.gitSyncResult = { status: 0, stdout: 'test/ok.golden.json\n' }
    process.exitCode = undefined

    mockState.runMainCalls[0]!.fn()

    assert.equal(process.exitCode, undefined)
    assert.deepEqual(mockState.fails, [])
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]?.ns, 'vowen:check')
  })

  it('main fails and sets exitCode = 1 when *.expected.json files are tracked', t => {
    const prevExitCode = process.exitCode
    t.after(() => {
      process.exitCode = prevExitCode
    })

    mockState.gitSyncResult = {
      status: 0,
      stdout: 'test/one.expected.json\ntest/two.expected.json\n',
    }
    process.exitCode = undefined

    main()

    assert.equal(process.exitCode, 1)
    assert.equal(mockState.fails.length, 1)
    assert.match(mockState.fails[0]!, /\*\.expected\.json/)
    assert.ok(mockState.logs.includes('  test/one.expected.json'))
    assert.ok(mockState.logs.includes('    → test/one.golden.json'))
    assert.ok(mockState.logs.includes('  test/two.expected.json'))
    assert.ok(mockState.logs.includes('    → test/two.golden.json'))
    assert.ok(mockState.logs.some(line => line.includes('golden-fixtures.md')))
  })
})
