import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface FallowMockState {
  fallowCheckArguments: (argv: readonly string[], scope: string) => string[]
  fallowProjectScope: (root: string) => string
  getScriptArgs: () => string[]
  isMainModule: (importMetaUrl: string, entryPath?: string) => boolean
  repoCacheDir: string
  repoRoot: string
  runMainCalls: Array<{
    fn: () => unknown
    meta: {
      describe: string
      heavyJob?: string
      help: string
      json: string
    }
  }>
  spawnFallowCommand: (
    root: string,
    args: readonly string[],
    configFile: string,
  ) => { status: number | null; stderr: string; stdout: string }
  writeFallowProjectConfig: (root: string, directory: string) => string
  writeFileSyncThrow: { active: boolean; error: unknown }
}

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/analysis/fallow.mts', import.meta.url),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.fallow.mocks')

const tmpBase = mkdtempSync(path.join(os.tmpdir(), 'vowen-fallow-module-'))
const tmpCacheDir = path.join(tmpBase, 'cache')
mkdirSync(path.join(tmpCacheDir, 'fallow'), { recursive: true })

const state: FallowMockState = {
  fallowCheckArguments: (argv, scope) => [
    argv.includes('duplication') ? 'dupes' : 'dead-code',
    scope,
    '--format',
    'json',
    '--quiet',
    '--no-cache',
    '--no-type-aware',
  ],
  fallowProjectScope: () => '.',
  getScriptArgs: () => ['deadcode'],
  isMainModule: () => true,
  repoCacheDir: tmpCacheDir,
  repoRoot: tmpBase,
  runMainCalls: [],
  spawnFallowCommand: () => ({
    status: 0,
    stderr: '',
    stdout: JSON.stringify({
      kind: 'dead-code',
      summary: { total_issues: 0 },
    }),
  }),
  writeFallowProjectConfig: (_root, dir) => path.join(dir, 'config.json'),
  writeFileSyncThrow: { active: false, error: undefined },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const FS_MOCK_URL = inlineModule(`
import { writeFileSync as realWriteFileSync } from 'node:fs'
const state = globalThis[Symbol.for('vowen.test.fallow.mocks')]
export function writeFileSync(filePath, data) {
  if (state.writeFileSyncThrow.active) {
    const err = state.writeFileSyncThrow.error
    state.writeFileSyncThrow = { active: false, error: undefined }
    throw err
  }
  return realWriteFileSync(filePath, data)
}
`)

const PATHS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fallow.mocks')]
export const REPO_CACHE_DIR = state.repoCacheDir
export const REPO_ROOT = state.repoRoot
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fallow.mocks')]
export function isMainModule(importMetaUrl, entryPath) {
  return state.isMainModule(importMetaUrl, entryPath)
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fallow.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fallow.mocks')]
export function getScriptArgs() {
  return state.getScriptArgs()
}
`)

const UTIL_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.fallow.mocks')]
export function fallowCheckArguments(argv, scope) {
  return state.fallowCheckArguments(argv, scope)
}
export function fallowProjectScope(root) {
  return state.fallowProjectScope(root)
}
export function spawnFallowCommand(root, args, configFile) {
  return state.spawnFallowCommand(root, args, configFile)
}
export function writeFallowProjectConfig(root, directory) {
  return state.writeFallowProjectConfig(root, directory)
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: FS_MOCK_URL }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: PATHS_MOCK_URL }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: IS_MAIN_MOCK_URL }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: MAIN_RUN_MOCK_URL }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === './util.mts') {
        return { shortCircuit: true, url: UTIL_MOCK_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL]
  rmSync(tmpBase, { force: true, recursive: true })
})

const fallowModule =
  await import('../../../../.vowen/scripts/analysis/fallow.mts')

test('entrypoint guard registers runFallowCheck with SCRIPT_META', () => {
  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.equal(
    entry.meta.describe,
    'checks deterministic dead-code or duplication findings without modifying source',
  )
  assert.equal(entry.meta.heavyJob, 'type')
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.help, /check:deadcode/u)

  state.getScriptArgs = () => ['deadcode']
  state.spawnFallowCommand = () => ({
    status: 0,
    stderr: '',
    stdout: JSON.stringify({
      kind: 'dead-code',
      summary: { total_issues: 0 },
    }),
  })
  const result = entry.fn() as { exitCode: number }
  assert.equal(result.exitCode, 0)
})

test('parseFallowCheck validates status, JSON payload, kind, and finding counts', () => {
  assert.throws(
    () => fallowModule.parseFallowCheck('', 2, 'dead-code'),
    /Fallow check failed with exit 2\./u,
  )
  assert.throws(
    () => fallowModule.parseFallowCheck('', null, 'dead-code'),
    /Fallow check failed with exit null\./u,
  )
  assert.throws(
    () => fallowModule.parseFallowCheck('not-json', 0, 'dead-code'),
    SyntaxError,
  )
  for (const invalidPayload of [
    'null',
    '42',
    '{}',
    JSON.stringify({ kind: 'dupes' }),
  ]) {
    assert.throws(
      () => fallowModule.parseFallowCheck(invalidPayload, 0, 'dead-code'),
      /Fallow check returned an invalid report\./u,
    )
  }

  for (const badCounts of [
    { kind: 'dead-code', summary: null },
    { kind: 'dead-code', summary: { total_issues: '1' } },
    { kind: 'dead-code', summary: { total_issues: -1 } },
    { kind: 'dead-code', summary: { total_issues: 1.5 } },
    { kind: 'dupes', stats: { clone_groups: Number.MAX_SAFE_INTEGER + 1 } },
  ]) {
    assert.throws(
      () =>
        fallowModule.parseFallowCheck(
          JSON.stringify(badCounts),
          0,
          badCounts.kind,
        ),
      /Fallow finding count is invalid\./u,
    )
  }

  const cleanDeadCode = fallowModule.parseFallowCheck(
    JSON.stringify({ kind: 'dead-code', summary: { total_issues: 0 } }),
    0,
    'dead-code',
  )
  assert.equal(cleanDeadCode.exitCode, 0)
  assert.equal(Object.getPrototypeOf(cleanDeadCode), null)

  const exitOneZeroFindings = fallowModule.parseFallowCheck(
    JSON.stringify({ kind: 'dead-code', summary: { total_issues: 0 } }),
    1,
    'dead-code',
  )
  assert.equal(exitOneZeroFindings.exitCode, 1)

  const dupesFindings = fallowModule.parseFallowCheck(
    JSON.stringify({ kind: 'dupes', stats: { clone_groups: 3 } }),
    0,
    'dupes',
  )
  assert.equal(dupesFindings.exitCode, 1)
})

test('runFallowCheck writes report on success and formats errors cleanly on failure', () => {
  const expectedReport = { kind: 'dupes', stats: { clone_groups: 2 } }
  state.spawnFallowCommand = () => ({
    status: 1,
    stderr: '',
    stdout: JSON.stringify(expectedReport),
  })

  const success = fallowModule.runFallowCheck(['duplication', '--json'])
  assert.equal(success.exitCode, 1)
  assert.equal(Object.getPrototypeOf(success), null)
  assert.equal(success.data?.cleanupEligible, false)
  assert.deepEqual(success.data?.report, expectedReport)
  const expectedPath = path.join(tmpCacheDir, 'fallow', 'dupes.json')
  assert.equal(success.data?.reportPath, expectedPath)
  assert.deepEqual(
    JSON.parse(readFileSync(expectedPath, 'utf8')),
    expectedReport,
  )

  state.spawnFallowCommand = () => ({
    status: 2,
    stderr: 'cli crashed',
    stdout: '',
  })
  const cliFail = fallowModule.runFallowCheck(['deadcode'])
  assert.equal(cliFail.exitCode, 2)
  assert.equal(Object.getPrototypeOf(cliFail), null)
  assert.equal(
    cliFail.error,
    'Fallow check failed with exit 2. Repair the installed CLI before retrying. cli crashed',
  )

  const okStdout = JSON.stringify({
    kind: 'dead-code',
    summary: { total_issues: 0 },
  })
  const thrownCases: Array<{ err: unknown; expected: string }> = [
    { err: new Error(''), expected: 'Unknown error' },
    { err: null, expected: 'Unknown error' },
    { err: undefined, expected: 'Unknown error' },
    { err: '', expected: 'Unknown error' },
    { err: {}, expected: 'Unknown error' },
    { err: 'disk full', expected: 'disk full' },
  ]
  for (const { err, expected } of thrownCases) {
    state.spawnFallowCommand = () => ({
      status: 0,
      stderr: '',
      stdout: okStdout,
    })
    state.writeFileSyncThrow = { active: true, error: err }
    const failed = fallowModule.runFallowCheck(['deadcode'])
    assert.equal(failed.exitCode, 2)
    assert.equal(failed.error, expected)
  }
})

test('CLI entrypoint responds to --describe --json and --help', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-fallow-cli-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const describeRun = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const parsed = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(parsed.name, 'fallow.mts')
  assert.equal(
    parsed.description,
    'checks deterministic dead-code or duplication findings without modifying source',
  )

  const helpRun = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 15_000,
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(helpRun.stdout, /check:deadcode/u)
})
