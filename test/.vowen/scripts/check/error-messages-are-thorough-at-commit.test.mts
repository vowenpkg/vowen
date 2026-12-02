import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

interface MockState {
  debugCalls: Array<{ args: unknown[]; ns: string }>
  errors: string[]
  fails: string[]
  isMain: boolean
  readErrorPaths: Set<string>
  repoRoot: string
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
  statErrorPaths: Set<string>
}

const MOCK_KEY = Symbol.for('vowen.test.errorMessagesThoroughAtCommitMocks')
const TARGET_PATH = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts/check/error-messages-are-thorough-at-commit.mts',
)
const TARGET_URL = pathToFileURL(TARGET_PATH).href
const tempRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-error-messages-thorough-'),
)

const mockState: MockState = {
  debugCalls: [],
  errors: [],
  fails: [],
  isMain: true,
  readErrorPaths: new Set(),
  repoRoot: tempRoot,
  runMainCalls: [],
  statErrorPaths: new Set(),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:error-messages-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.errorMessagesThoroughAtCommitMocks')]
          export function isMainModule() { return state.isMain }
        `,
      }
    }
    if (url === 'mock:error-messages-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.errorMessagesThoroughAtCommitMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:error-messages-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.errorMessagesThoroughAtCommitMocks')]
          export function getScriptLogger() {
            return {
              info: msg => state.errors.push(msg),
              log: msg => state.errors.push(msg),
              warn: msg => state.errors.push(msg),
              error: msg => state.errors.push(msg),
              fail: msg => state.fails.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:error-messages-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.errorMessagesThoroughAtCommitMocks')]
          export let REPO_ROOT = state.repoRoot
          export function __syncRepoRoot() {
            REPO_ROOT = state.repoRoot
          }
        `,
      }
    }
    if (url === 'mock:error-messages-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.errorMessagesThoroughAtCommitMocks')]
          export function debugNs(ns, ...args) {
            state.debugCalls.push({ ns, args })
          }
        `,
      }
    }
    if (url === 'mock:error-messages-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realFs from 'node:fs'
          const state = globalThis[Symbol.for('vowen.test.errorMessagesThoroughAtCommitMocks')]
          export function readdirSync(p, ...rest) {
            return realFs.readdirSync(p, ...rest)
          }
          export function statSync(p, ...rest) {
            if (state.statErrorPaths.has(String(p))) {
              throw new Error('ENOENT: stat blocked in test')
            }
            return realFs.statSync(p, ...rest)
          }
          export function readFileSync(p, ...rest) {
            if (state.readErrorPaths.has(String(p))) {
              throw new Error('EACCES: read blocked in test')
            }
            return realFs.readFileSync(p, ...rest)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:error-messages-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:error-messages-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:error-messages-script-output' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:error-messages-paths' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:error-messages-debug' }
      }
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: 'mock:error-messages-fs' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { isExempt, main, scanFile, scanRepo } = await import(TARGET_URL)
const mockedPaths = (await import('mock:error-messages-paths')) as {
  __syncRepoRoot: () => void
}

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { force: true, recursive: true })
})

function resetMocks(repoRoot = tempRoot): void {
  mockState.debugCalls = []
  mockState.errors = []
  mockState.fails = []
  mockState.readErrorPaths.clear()
  mockState.statErrorPaths.clear()
  mockState.repoRoot = repoRoot
  mockedPaths.__syncRepoRoot()
}

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'error-messages-case-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

test('entrypoint guard registers main with SCRIPT_META and executes callback', () => {
  resetMocks()
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /vague-only error messages/)
  assert.match(entry.meta.help, /--quiet/)

  entry.fn()
  assert.equal(mockState.fails.length, 0)
})

test('isExempt identifies test files and self-exempt fragments across separators', () => {
  assert.equal(isExempt('src/foo.test.mts'), true)
  assert.equal(isExempt('src\\foo.test.ts'), true)
  assert.equal(isExempt('src/_shared/error-message-quality.mts'), true)
  assert.equal(
    isExempt('packages\\hooks\\error-messages-are-thorough-at-edit\\index.mts'),
    true,
  )
  assert.equal(
    isExempt('scripts/check/error-messages-are-thorough-at-commit.mts'),
    true,
  )
  assert.equal(isExempt('src/lib/parser.mts'), false)
})

test('scanFile reports vague static string throws and skips specific or non-literal throws', () => {
  const source = [
    'export function bad(x: unknown, msg: string) {',
    '  if (!x) throw new Error("invalid")',
    '  if (x === 1) throw new TypeError("failed")',
    '  if (x === 2) throw new Error("field: must be non-empty string")',
    '  if (x === 3) throw new Error(`expected string, got ${typeof x}`)',
    '  if (x === 4) throw new Error(msg)',
    '  throw new Error()',
    '}',
  ].join('\n')

  const hits = scanFile('src/sample.mts', source)
  assert.equal(hits.length, 2)
  assert.equal(hits[0]!.file, 'src/sample.mts')
  assert.equal(hits[0]!.line, 2)
  assert.equal(hits[0]!.errorClass, 'Error')
  assert.equal(hits[0]!.message, 'invalid')
  assert.match(hits[0]!.label, /invalid/)
  assert.ok(hits[0]!.hint.length > 0)

  assert.equal(hits[1]!.line, 3)
  assert.equal(hits[1]!.errorClass, 'TypeError')
  assert.equal(hits[1]!.message, 'failed')
})

test('scanRepo traverses src/scripts/packages, skips ignored/exempt/unreadable paths', t => {
  const root = makeTempDir(t)
  resetMocks(root)

  const srcNested = path.join(root, 'src', 'nested')
  const scriptsDir = path.join(root, 'scripts')
  const packagesDist = path.join(root, 'packages', 'pkg', 'dist')
  const srcHidden = path.join(root, 'src', '.hidden')

  mkdirSync(srcNested, { recursive: true })
  mkdirSync(scriptsDir, { recursive: true })
  mkdirSync(packagesDist, { recursive: true })
  mkdirSync(srcHidden, { recursive: true })

  writeFileSync(
    path.join(srcNested, 'bad.mts'),
    'throw new Error("not found")\n',
    'utf8',
  )
  writeFileSync(
    path.join(srcNested, 'bad.test.mts'),
    'throw new Error("invalid")\n',
    'utf8',
  )
  writeFileSync(
    path.join(srcNested, 'notes.md'),
    'throw new Error("invalid")\n',
    'utf8',
  )
  const statFailFile = path.join(srcNested, 'stat-fail.mts')
  writeFileSync(statFailFile, 'throw new Error("invalid")\n', 'utf8')
  mockState.statErrorPaths.add(statFailFile)

  const readFailFile = path.join(scriptsDir, 'read-fail.ts')
  writeFileSync(readFailFile, 'throw new Error("invalid")\n', 'utf8')
  mockState.readErrorPaths.add(readFailFile)

  writeFileSync(
    path.join(scriptsDir, 'ok.mjs'),
    'throw new Error("config: missing required key `port`")\n',
    'utf8',
  )
  writeFileSync(
    path.join(packagesDist, 'ignored.js'),
    'throw new Error("invalid")\n',
    'utf8',
  )
  writeFileSync(
    path.join(srcHidden, 'ignored.mts'),
    'throw new Error("invalid")\n',
    'utf8',
  )

  const hits = scanRepo(root)
  assert.equal(hits.length, 1)
  assert.equal(hits[0]!.file, path.join('src', 'nested', 'bad.mts'))
  assert.equal(hits[0]!.message, 'not found')
})

test('main handles clean, --quiet, and failing runs with exitCode', t => {
  const origArgv = process.argv
  const origExitCode = process.exitCode
  try {
    const cleanRoot = makeTempDir(t)
    mkdirSync(path.join(cleanRoot, 'src'), { recursive: true })
    writeFileSync(
      path.join(cleanRoot, 'src', 'clean.mts'),
      'throw new Error("port: expected 1..65535, got 0")\n',
      'utf8',
    )

    resetMocks(cleanRoot)
    process.argv = ['node', 'error-messages-are-thorough-at-commit.mts']
    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, undefined)
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]!.ns, 'vowen:check')
    assert.match(
      String(mockState.debugCalls[0]!.args[0]),
      /no vague-only error messages/,
    )

    resetMocks(cleanRoot)
    process.argv = [
      'node',
      'error-messages-are-thorough-at-commit.mts',
      '--quiet',
    ]
    main()
    assert.equal(process.exitCode, undefined)
    assert.equal(mockState.debugCalls.length, 0)

    const badRoot = makeTempDir(t)
    mkdirSync(path.join(badRoot, 'packages', 'app'), { recursive: true })
    writeFileSync(
      path.join(badRoot, 'packages', 'app', 'index.ts'),
      'throw new RangeError("something went wrong")\n',
      'utf8',
    )

    resetMocks(badRoot)
    process.argv = ['node', 'error-messages-are-thorough-at-commit.mts']
    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.debugCalls.length, 0)
    assert.equal(mockState.fails.length, 2)
    assert.match(mockState.fails[0]!, /vague-only error messages/)
    assert.match(
      mockState.fails[1]!,
      /index\.ts:1 — throw new RangeError\("something went wrong"\)/,
    )
    assert.equal(mockState.errors.length, 1)
    assert.match(mockState.errors[0]!, /something went wrong/)
  } finally {
    process.argv = origArgv
    process.exitCode = origExitCode
  }
})
