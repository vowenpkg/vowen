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
  groupDepth: number
  isMain: boolean
  readErrorPaths: Set<string>
  realRepoRoot: string
  repoRoot: string
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
  statErrorPaths: Set<string>
}

const MOCK_KEY = Symbol.for('vowen.test.errorPatternsCodeKeyedMocks')
const TARGET_PATH = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts/check/error-patterns-are-code-keyed.mts',
)
const TARGET_URL = pathToFileURL(TARGET_PATH).href
const REAL_REPO_ROOT = path.resolve(path.dirname(TARGET_PATH), '..', '..', '..')
const tempRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-error-patterns-code-keyed-'),
)

const mockState: MockState = {
  debugCalls: [],
  errors: [],
  fails: [],
  groupDepth: 0,
  isMain: true,
  readErrorPaths: new Set(),
  realRepoRoot: REAL_REPO_ROOT,
  repoRoot: tempRoot,
  runMainCalls: [],
  statErrorPaths: new Set(),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:error-patterns-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.errorPatternsCodeKeyedMocks')]
          export function isMainModule() { return state.isMain }
        `,
      }
    }
    if (url === 'mock:error-patterns-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.errorPatternsCodeKeyedMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:error-patterns-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.errorPatternsCodeKeyedMocks')]
          export function getScriptLogger() {
            return {
              info: msg => state.errors.push(msg),
              log: msg => state.errors.push(msg),
              warn: msg => state.errors.push(msg),
              error: msg => state.errors.push(msg),
              fail: msg => state.fails.push(msg),
              group: () => { state.groupDepth += 1 },
              groupEnd: () => { state.groupDepth -= 1 },
            }
          }
        `,
      }
    }
    if (url === 'mock:error-patterns-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.errorPatternsCodeKeyedMocks')]
          export function debugNs(ns, ...args) {
            state.debugCalls.push({ ns, args })
          }
        `,
      }
    }
    if (url === 'mock:error-patterns-fs') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realFs from 'node:fs'
          import path from 'node:path'
          const state = globalThis[Symbol.for('vowen.test.errorPatternsCodeKeyedMocks')]
          function mapRepoPath(p) {
            const s = String(p)
            if (
              s === state.realRepoRoot ||
              s.startsWith(state.realRepoRoot + path.sep)
            ) {
              return state.repoRoot + s.slice(state.realRepoRoot.length)
            }
            return s
          }
          export function readdirSync(p, ...rest) {
            return realFs.readdirSync(mapRepoPath(p), ...rest)
          }
          export function statSync(p, ...rest) {
            const mapped = mapRepoPath(p)
            if (state.statErrorPaths.has(mapped)) {
              throw new Error('ENOENT: stat blocked in test')
            }
            return realFs.statSync(mapped, ...rest)
          }
          export function readFileSync(p, ...rest) {
            const mapped = mapRepoPath(p)
            if (state.readErrorPaths.has(mapped)) {
              throw new Error('EACCES: read blocked in test')
            }
            return realFs.readFileSync(mapped, ...rest)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:error-patterns-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:error-patterns-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:error-patterns-script-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:error-patterns-debug' }
      }
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: 'mock:error-patterns-fs' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  ERROR_CODE_RE,
  PROSE_RE,
  findRegexLiterals,
  main,
  mixesCodeAndProse,
  scanText,
} = await import(TARGET_URL)

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { force: true, recursive: true })
})

function resetMocks(repoRoot = tempRoot): void {
  mockState.debugCalls = []
  mockState.errors = []
  mockState.fails = []
  mockState.groupDepth = 0
  mockState.readErrorPaths.clear()
  mockState.statErrorPaths.clear()
  mockState.repoRoot = repoRoot
}

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'error-patterns-case-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

test('entrypoint guard registers main with SCRIPT_META and executes callback', () => {
  resetMocks()
  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /key on codes/)
  assert.match(entry.meta.help, /--quiet/)

  entry.fn()
  assert.equal(mockState.fails.length, 0)
})

test('ERROR_CODE_RE and PROSE_RE match expected error tokens and wording', () => {
  assert.equal(ERROR_CODE_RE.test('ERR_PNPM_FAILED_TO_PUBLISH'), true)
  assert.equal(ERROR_CODE_RE.test('ENOENT'), true)
  assert.equal(ERROR_CODE_RE.test('E401'), true)
  assert.equal(ERROR_CODE_RE.test('EX'), false)
  assert.equal(ERROR_CODE_RE.test('E12'), false)
  assert.equal(ERROR_CODE_RE.test('err_foo'), false)

  assert.equal(PROSE_RE.test('unable to authenticate'), true)
  assert.equal(PROSE_RE.test('no such file'), true)
  assert.equal(PROSE_RE.test('two words'), false)
  assert.equal(PROSE_RE.test('ENOENT'), false)
})

test('findRegexLiterals extracts regex bodies and skips division operators', () => {
  const line =
    'const x = a / b / c; const r1 = /foo[a/b]\\/bar/gi; const r2 = /ENOENT/u;'
  assert.deepEqual(findRegexLiterals(line), ['foo[a/b]\\/bar', 'ENOENT'])
  assert.deepEqual(findRegexLiterals('const ratio = total / count / 2'), [])
})

test('mixesCodeAndProse flags only patterns mixing a code alternate with a prose alternate', () => {
  assert.equal(mixesCodeAndProse('ENOENT'), false)
  assert.equal(mixesCodeAndProse('ENOENT|EACCES'), false)
  assert.equal(
    mixesCodeAndProse('file not found|permission denied here'),
    false,
  )
  assert.equal(mixesCodeAndProse('ERR_FOO failed to run|EACCES'), false)
  assert.equal(mixesCodeAndProse('ENOENT|failed'), false)
  assert.equal(
    mixesCodeAndProse('ERR_PNPM_FAILED_TO_PUBLISH|unable to authenticate'),
    true,
  )
  assert.equal(mixesCodeAndProse('ENOENT|no such file'), true)
  assert.equal(mixesCodeAndProse('E401|bad token here'), true)
})

test('scanText reports mixed code-and-prose regexes with 1-based line numbers', () => {
  const text = [
    'const codeOnly = /ENOENT|EACCES/',
    'const proseOnly = /no such file|permission denied here/',
    'const mixed = /ENOENT|no such file/i',
  ].join('\r\n')

  const hits = scanText(text, 'src/net/client.mts')
  assert.deepEqual(hits, [
    {
      file: 'src/net/client.mts',
      line: 3,
      pattern: 'ENOENT|no such file',
    },
  ])
})

test('main walks repo trees, skips non-source/test/ignored/error paths, and reports hits', t => {
  const origArgv = process.argv
  const origExitCode = process.exitCode
  try {
    const cleanRoot = makeTempDir(t)
    const srcNested = path.join(cleanRoot, 'src', 'nested')
    const distDir = path.join(cleanRoot, 'src', 'dist')
    const hooksDir = path.join(cleanRoot, '.claude', 'hooks', 'demo')
    mkdirSync(srcNested, { recursive: true })
    mkdirSync(distDir, { recursive: true })
    mkdirSync(hooksDir, { recursive: true })

    writeFileSync(
      path.join(srcNested, 'clean.mts'),
      'const re = /ENOENT|EACCES/\n',
      'utf8',
    )
    writeFileSync(
      path.join(srcNested, 'sample.test.mts'),
      'const re = /ENOENT|no such file/\n',
      'utf8',
    )
    writeFileSync(
      path.join(srcNested, 'README.md'),
      'const re = /ENOENT|no such file/\n',
      'utf8',
    )
    writeFileSync(
      path.join(distDir, 'bundle.js'),
      'const re = /ENOENT|no such file/\n',
      'utf8',
    )
    const statFailFile = path.join(srcNested, 'stat-fail.ts')
    writeFileSync(statFailFile, 'const re = /ENOENT|no such file/\n', 'utf8')
    const readFailFile = path.join(hooksDir, 'unreadable.mts')
    writeFileSync(readFailFile, 'const re = /ENOENT|no such file/\n', 'utf8')

    resetMocks(cleanRoot)
    mockState.statErrorPaths.add(statFailFile)
    mockState.readErrorPaths.add(readFailFile)
    process.argv = ['node', 'error-patterns-are-code-keyed.mts']
    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, undefined)
    assert.equal(mockState.fails.length, 0)
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]!.ns, 'vowen:check')
    assert.match(
      String(mockState.debugCalls[0]!.args[0]),
      /no pattern mixes a code with prose/,
    )

    resetMocks(cleanRoot)
    mockState.statErrorPaths.add(statFailFile)
    mockState.readErrorPaths.add(readFailFile)
    process.argv = ['node', 'error-patterns-are-code-keyed.mts', '--quiet']
    main()
    assert.equal(process.exitCode, undefined)
    assert.equal(mockState.debugCalls.length, 0)

    const badRoot = makeTempDir(t)
    mkdirSync(path.join(badRoot, 'scripts'), { recursive: true })
    writeFileSync(
      path.join(badRoot, 'scripts', 'publish.mts'),
      'const err = /ERR_PNPM_FAILED_TO_PUBLISH|unable to authenticate/\n',
      'utf8',
    )

    resetMocks(badRoot)
    process.argv = ['node', 'error-patterns-are-code-keyed.mts']
    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.groupDepth, 0)
    assert.equal(mockState.debugCalls.length, 0)
    assert.equal(mockState.fails.length, 2)
    assert.match(mockState.fails[0]!, /mixes an error code with prose/)
    assert.equal(
      mockState.fails[1],
      'scripts/publish.mts:1 — /ERR_PNPM_FAILED_TO_PUBLISH|unable to authenticate/',
    )
    assert.equal(mockState.errors.length, 3)
    assert.match(mockState.errors[0]!, /^What:/)
    assert.match(mockState.errors[1]!, /^Saw:/)
    assert.match(mockState.errors[2]!, /^Fix:/)
  } finally {
    process.argv = origArgv
    process.exitCode = origExitCode
  }
})
