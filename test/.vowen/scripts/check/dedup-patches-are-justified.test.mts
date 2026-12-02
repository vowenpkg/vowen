import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after, afterEach } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface DedupMockState {
  forceAbsentWorkspace: boolean
  isMainModule: (importMetaUrl: string) => boolean
  loggerCalls: Array<{ level: string; message: string }>
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
}

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/dedup-patches-are-justified.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.dedupPatchesAreJustified.mocks')

const state: DedupMockState = {
  forceAbsentWorkspace: false,
  isMainModule: () => true,
  loggerCalls: [],
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const FS_MOCK_URL = inlineModule(`
import * as realFs from 'node:fs'
const state = globalThis[Symbol.for('vowen.test.dedupPatchesAreJustified.mocks')]
export function existsSync(filePath) {
  if (state.forceAbsentWorkspace) {
    return false
  }
  return realFs.existsSync(filePath)
}
export function readFileSync(filePath, encoding) {
  return realFs.readFileSync(filePath, encoding)
}
`)

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.dedupPatchesAreJustified.mocks')]
export function getScriptLogger() {
  return {
    info(message) { state.loggerCalls.push({ level: 'info', message }) },
    log(message) { state.loggerCalls.push({ level: 'log', message }) },
    warn(message) { state.loggerCalls.push({ level: 'warn', message }) },
    error(message) { state.loggerCalls.push({ level: 'error', message }) },
    fail(message) { state.loggerCalls.push({ level: 'fail', message }) },
  }
}
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.dedupPatchesAreJustified.mocks')]
export function isMainModule(importMetaUrl) {
  return state.isMainModule(importMetaUrl)
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.dedupPatchesAreJustified.mocks')]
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
})

const mod =
  await import('../../../../.vowen/scripts/check/dedup-patches-are-justified.mts')

const originalExitCode = process.exitCode

afterEach(() => {
  state.forceAbsentWorkspace = false
  state.loggerCalls = []
  process.exitCode = originalExitCode
})

function createTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-dedup-patches-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

test('escapeRegExp escapes regex metacharacters', () => {
  assert.equal(
    mod.escapeRegExp('@scope/pkg+1.0.0(peer)[1]{2}?*^$|\\'),
    '@scope/pkg\\+1\\.0\\.0\\(peer\\)\\[1\\]\\{2\\}\\?\\*\\^\\$\\|\\\\',
  )
  assert.equal(mod.escapeRegExp('isexe@4.0.0'), 'isexe@4\\.0\\.0')
})

test('resolvedInLockfile returns true when lockfile is absent and checks package keys when present', t => {
  const dir = createTempDir(t)
  assert.equal(mod.resolvedInLockfile('isexe@4.0.0', { cwd: dir }), true)

  const lockPath = path.join(dir, 'pnpm-lock.yaml')
  writeFileSync(
    lockPath,
    [
      'lockfileVersion: "9.0"',
      '',
      'packages:',
      "  'isexe@4.0.0':",
      '    resolution: {integrity: sha512-abc}',
      "  'vitest@5.0.0(vite@6.0.0)':",
      '    resolution: {integrity: sha512-def}',
      '  brace-expansion@5.0.12:',
      '    resolution: {integrity: sha512-ghi}',
      "  '@polka/url@1.0.0-next.29@extra':",
      '    resolution: {integrity: sha512-jkl}',
    ].join('\n'),
  )

  assert.equal(mod.resolvedInLockfile('isexe@4.0.0', { cwd: dir }), true)
  assert.equal(mod.resolvedInLockfile('vitest@5.0.0', { cwd: dir }), true)
  assert.equal(
    mod.resolvedInLockfile('brace-expansion@5.0.12', { cwd: dir }),
    true,
  )
  assert.equal(
    mod.resolvedInLockfile('@polka/url@1.0.0-next.29', { cwd: dir }),
    true,
  )
  assert.equal(mod.resolvedInLockfile('isexe@4.0.1', { cwd: dir }), false)
  assert.equal(mod.resolvedInLockfile('missing@1.0.0', { cwd: dir }), false)
})

test('main returns silently when pnpm-workspace.yaml is absent', t => {
  const dir = createTempDir(t)
  mod.main({ cwd: dir })
  assert.deepEqual(state.loggerCalls, [])
  assert.equal(process.exitCode, originalExitCode)
})

test('main logs when patchedDependencies section is missing', t => {
  const dir = createTempDir(t)
  writeFileSync(path.join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - .\n')

  mod.main({ cwd: dir })
  assert.deepEqual(state.loggerCalls, [
    { level: 'log', message: 'No patchedDependencies — nothing to justify.' },
  ])
  assert.equal(process.exitCode, originalExitCode)
})

test('main passes when all patch entries have rationale comments, valid owners, files, and lockfile resolution', t => {
  const dir = createTempDir(t)
  mkdirSync(path.join(dir, 'patches', 'vowen'), { recursive: true })
  mkdirSync(path.join(dir, 'patches', 'repo'), { recursive: true })
  writeFileSync(
    path.join(dir, 'patches', 'vowen', 'brace-expansion@5.0.12.patch'),
    'diff',
  )
  writeFileSync(
    path.join(dir, 'patches', 'repo', 'custom-pkg@1.2.3.patch'),
    'diff',
  )
  writeFileSync(
    path.join(dir, 'pnpm-lock.yaml'),
    ['packages:', "  'brace-expansion@5.0.12':", "  'custom-pkg@1.2.3':"].join(
      '\n',
    ),
  )
  writeFileSync(
    path.join(dir, 'pnpm-workspace.yaml'),
    [
      'packages:',
      '  - .',
      'patchedDependencies:',
      '',
      '  # Restores legacy API contract for minimatch.',
      "  'brace-expansion@5.0.12': 'patches/vowen/brace-expansion@5.0.12.patch'",
      '  - ignored-non-map-line',
      '  # Repo-specific contract patch.',
      '  custom-pkg@1.2.3: patches/repo/custom-pkg@1.2.3.patch',
      'overrides:',
      '  foo: 1.0.0',
    ].join('\n'),
  )

  mod.main({ cwd: dir })
  assert.deepEqual(state.loggerCalls, [
    { level: 'log', message: 'All pnpm patch entries are justified.' },
  ])
  assert.equal(process.exitCode, originalExitCode)
})

test('main reports singular and plural findings for ownership, missing comment, missing file, and unresolved version', t => {
  const dir = createTempDir(t)
  writeFileSync(
    path.join(dir, 'pnpm-lock.yaml'),
    ['packages:', "  'brace-expansion@5.0.12':"].join('\n'),
  )

  // Single finding -> singular summary
  mkdirSync(path.join(dir, 'patches', 'vowen'), { recursive: true })
  writeFileSync(
    path.join(dir, 'patches', 'vowen', 'brace-expansion@5.0.12.patch'),
    'diff',
  )
  writeFileSync(
    path.join(dir, 'pnpm-workspace.yaml'),
    [
      'patchedDependencies:',
      "  'brace-expansion@5.0.12': 'patches/vowen/brace-expansion@5.0.12.patch'",
    ].join('\n'),
  )

  process.exitCode = 0
  mod.main({ cwd: dir })
  assert.equal(process.exitCode, 1)
  assert.equal(
    state.loggerCalls.filter(call => call.level === 'fail').length,
    1,
  )
  assert.match(
    state.loggerCalls.find(call => call.level === 'fail')!.message,
    /has no rationale comment/,
  )
  assert.deepEqual(
    state.loggerCalls.filter(call => call.level === 'error'),
    [
      { level: 'error', message: '' },
      { level: 'error', message: '1 unjustified pnpm patch entry.' },
    ],
  )

  // Multiple findings -> plural summary (ownership, missing comment, missing file, unresolved version)
  state.loggerCalls = []
  writeFileSync(
    path.join(dir, 'pnpm-workspace.yaml'),
    [
      'patchedDependencies:',
      "  'brace-expansion@5.0.12': 'patches/repo/brace-expansion@5.0.12.patch'",
      "  'unresolved-pkg@9.9.9': 'patches/custom/unresolved-pkg@9.9.9.patch'",
    ].join('\n'),
  )

  process.exitCode = 0
  mod.main({ cwd: dir })
  assert.equal(process.exitCode, 1)
  const fails = state.loggerCalls
    .filter(call => call.level === 'fail')
    .map(call => call.message)
  assert.equal(fails.length, 7)
  assert.ok(fails.some(msg => msg.includes('Patch ownership is invalid')))
  assert.ok(fails.some(msg => msg.includes('has no rationale comment')))
  assert.ok(fails.some(msg => msg.includes('references a missing patch file')))
  assert.ok(
    fails.some(msg => msg.includes('patches a version not resolved in')),
  )
  assert.deepEqual(
    state.loggerCalls.filter(call => call.level === 'error'),
    [
      { level: 'error', message: '' },
      { level: 'error', message: '7 unjustified pnpm patch entries.' },
    ],
  )
})

test('entrypoint registers runMain and executes main via child CLI', () => {
  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.equal(
    entry.meta.describe,
    'checks every pnpm patch entry is justified and resolves in the lockfile',
  )
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.help, /dedup-patches-are-justified\.mts/)

  // Invoke the captured arrow function from runMain(() => main(), SCRIPT_META)
  // with workspace mocked absent to cover default options (`cwd = '.'`) without
  // touching the real repository.
  state.forceAbsentWorkspace = true
  process.exitCode = 0
  entry.fn()
  assert.equal(process.exitCode, 0)

  const cliResult = spawnSync(process.execPath, [SCRIPT_PATH, '--describe'], {
    encoding: 'utf8',
  })
  assert.equal(cliResult.status, 0, cliResult.stderr)
  assert.match(cliResult.stdout, /checks every pnpm patch entry is justified/)
})
