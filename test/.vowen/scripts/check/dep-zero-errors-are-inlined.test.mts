import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after, afterEach } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface DepZeroMockState {
  debugCalls: Array<{ args: unknown[]; namespaces: string }>
  isMainModule: (importMetaUrl: string) => boolean
  loggerCalls: Array<{ level: string; message?: string }>
  repoRoot: string
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
  throwReadPaths: Set<string>
  throwStatPaths: Set<string>
}

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/dep-zero-errors-are-inlined.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const REAL_REPO_ROOT = path.resolve(import.meta.dirname, '../../../../')
const MOCK_SYMBOL = Symbol.for('vowen.test.depZeroErrorsAreInlined.mocks')

const initialTmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-dep-zero-'))

const state: DepZeroMockState = {
  debugCalls: [],
  isMainModule: () => true,
  loggerCalls: [],
  repoRoot: initialTmpRoot,
  runMainCalls: [],
  throwReadPaths: new Set(),
  throwStatPaths: new Set(),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const FS_MOCK_URL = inlineModule(`
import * as realFs from 'node:fs'
import path from 'node:path'
const state = globalThis[Symbol.for('vowen.test.depZeroErrorsAreInlined.mocks')]
const realRoot = ${JSON.stringify(REAL_REPO_ROOT)}
function remap(targetPath) {
  const abs = path.resolve(String(targetPath))
  if (abs === realRoot || abs.startsWith(realRoot + path.sep)) {
    const rel = abs.slice(realRoot.length).replace(/^[/\\\\]/, '')
    return path.join(state.repoRoot, rel)
  }
  return abs
}
export function readdirSync(targetPath) {
  return realFs.readdirSync(remap(targetPath))
}
export function statSync(targetPath) {
  const mapped = remap(targetPath)
  if (state.throwStatPaths.has(mapped)) {
    throw new Error('EACCES: stat blocked')
  }
  return realFs.statSync(mapped)
}
export function readFileSync(targetPath, encoding) {
  const mapped = remap(targetPath)
  if (state.throwReadPaths.has(mapped)) {
    throw new Error('EACCES: read blocked')
  }
  return realFs.readFileSync(mapped, encoding)
}
`)

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.depZeroErrorsAreInlined.mocks')]
export function getScriptLogger() {
  return {
    info(message) { state.loggerCalls.push({ level: 'info', message }) },
    log(message) { state.loggerCalls.push({ level: 'log', message }) },
    warn(message) { state.loggerCalls.push({ level: 'warn', message }) },
    error(message) { state.loggerCalls.push({ level: 'error', message }) },
    fail(message) { state.loggerCalls.push({ level: 'fail', message }) },
    group() { state.loggerCalls.push({ level: 'group' }) },
    groupEnd() { state.loggerCalls.push({ level: 'groupEnd' }) },
  }
}
`)

const DEBUG_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.depZeroErrorsAreInlined.mocks')]
export function debugNs(namespaces, ...args) {
  state.debugCalls.push({ namespaces, args })
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.depZeroErrorsAreInlined.mocks')]
export function isMainModule(importMetaUrl) {
  return state.isMainModule(importMetaUrl)
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.depZeroErrorsAreInlined.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: FS_MOCK_URL }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: DEBUG_MOCK_URL }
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
  rmSync(initialTmpRoot, { force: true, recursive: true })
})

const mod =
  await import('../../../../.vowen/scripts/check/dep-zero-errors-are-inlined.mts')

const originalArgv = [...process.argv]
const originalExitCode = process.exitCode

afterEach(() => {
  state.debugCalls = []
  state.loggerCalls = []
  state.throwReadPaths.clear()
  state.throwStatPaths.clear()
  state.repoRoot = initialTmpRoot
  process.argv = [...originalArgv]
  process.exitCode = originalExitCode
})

function createTempRepo(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-dep-zero-repo-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

test('disablesGuardedRule matches oxlint-disable directives naming the guarded rule', () => {
  assert.equal(mod.disablesGuardedRule('const x = 1'), false)
  assert.equal(
    mod.disablesGuardedRule('// oxlint-disable-next-line no-console'),
    false,
  )
  assert.equal(
    mod.disablesGuardedRule(`// oxlint-disable-next-line ${mod.GUARDED_RULE}`),
    true,
  )
  assert.equal(
    mod.disablesGuardedRule(
      `/* oxlint-disable no-console, ${mod.GUARDED_RULE} */`,
    ),
    true,
  )
})

test('scanText returns 1-based line hits across LF and CRLF inputs', () => {
  const text = [
    'const ok = 1',
    `// oxlint-disable-next-line ${mod.GUARDED_RULE}`,
    'function f() {}',
    `// oxlint-disable-line ${mod.GUARDED_RULE}`,
  ].join('\r\n')
  assert.deepEqual(mod.scanText(text, 'scripts/a.mjs'), [
    { file: 'scripts/a.mjs', line: 2 },
    { file: 'scripts/a.mjs', line: 4 },
  ])
  assert.deepEqual(mod.scanText('export const clean = true\n', 'clean.mjs'), [])
})

test('main skips missing roots, excluded dirs, non-mjs files, stat/read errors, and logs debug when clean', t => {
  const repo = createTempRepo(t)
  state.repoRoot = repo

  const scriptsDir = path.join(repo, 'scripts', 'nested')
  mkdirSync(scriptsDir, { recursive: true })
  mkdirSync(path.join(repo, 'scripts', 'node_modules'), { recursive: true })
  writeFileSync(
    path.join(repo, 'scripts', 'node_modules', 'ignored.mjs'),
    `// oxlint-disable-next-line ${mod.GUARDED_RULE}\n`,
  )
  writeFileSync(
    path.join(scriptsDir, 'ignored.mts'),
    `// oxlint-disable-next-line ${mod.GUARDED_RULE}\n`,
  )
  writeFileSync(path.join(scriptsDir, 'clean.mjs'), 'export const x = 1\n')

  const statFailFile = path.join(scriptsDir, 'stat-fail.mjs')
  writeFileSync(statFailFile, '// broken')
  state.throwStatPaths.add(statFailFile)

  const readFailFile = path.join(scriptsDir, 'read-fail.mjs')
  writeFileSync(readFailFile, '// unreadable')
  state.throwReadPaths.add(readFailFile)

  // Non-quiet pass emits debugNs
  process.argv = ['node', 'dep-zero-errors-are-inlined.mts']
  process.exitCode = 0
  mod.main()
  assert.equal(process.exitCode, 0)
  assert.equal(state.loggerCalls.length, 0)
  assert.deepEqual(state.debugCalls, [
    {
      namespaces: 'vowen:check',
      args: [
        '[check-dep-zero-errors-are-inlined] no dep-0 file disables the rule.',
      ],
    },
  ])

  // --quiet suppresses debugNs
  state.debugCalls = []
  process.argv = ['node', 'dep-zero-errors-are-inlined.mts', '--quiet']
  mod.main()
  assert.equal(state.debugCalls.length, 0)
})

test('main fails with diagnostics when a dep-0 .mjs disables the guarded rule', t => {
  const repo = createTempRepo(t)
  state.repoRoot = repo

  const actionDir = path.join(repo, '.github', 'actions', 'sample')
  mkdirSync(actionDir, { recursive: true })
  writeFileSync(
    path.join(actionDir, 'index.mjs'),
    [
      'export function run() {',
      `  // oxlint-disable-next-line ${mod.GUARDED_RULE}`,
      '  return "err"',
      '}',
    ].join('\n'),
  )

  process.argv = ['node', 'dep-zero-errors-are-inlined.mts']
  process.exitCode = 0
  mod.main()
  assert.equal(process.exitCode, 1)
  assert.deepEqual(
    state.loggerCalls.filter(call => call.level === 'fail'),
    [
      {
        level: 'fail',
        message:
          '[check-dep-zero-errors-are-inlined] a dep-0 file disables the rule instead of inlining:',
      },
      {
        level: 'fail',
        message: '.github/actions/sample/index.mjs:2',
      },
    ],
  )
  assert.equal(
    state.loggerCalls.filter(call => call.level === 'error').length,
    3,
  )
  assert.equal(
    state.loggerCalls.filter(call => call.level === 'group').length,
    1,
  )
  assert.equal(
    state.loggerCalls.filter(call => call.level === 'groupEnd').length,
    1,
  )
})

test('entrypoint registers runMain and CLI responds to --describe', () => {
  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.equal(
    entry.meta.describe,
    'checks that a dep-0 .mjs inlines errorMessage rather than disabling the rule',
  )
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.help, /dep-zero-errors-are-inlined\.mts/)

  process.argv = ['node', 'dep-zero-errors-are-inlined.mts', '--quiet']
  process.exitCode = 0
  entry.fn()
  assert.equal(process.exitCode, 0)

  const cliResult = spawnSync(process.execPath, [SCRIPT_PATH, '--describe'], {
    encoding: 'utf8',
  })
  assert.equal(cliResult.status, 0, cliResult.stderr)
  assert.match(cliResult.stdout, /dep-0 \.mjs inlines errorMessage/)
})
