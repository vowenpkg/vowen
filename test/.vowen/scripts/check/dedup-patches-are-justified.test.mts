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

test('main supports pnpm v12.30+ object patchedDependencies (flat and unused+rules, fixes) and top-level include', t => {
  const dir = createTempDir(t)
  mkdirSync(path.join(dir, 'patches', 'repo'), { recursive: true })
  writeFileSync(
    path.join(dir, 'patches', 'repo', 'opt-pkg@1.0.0.patch'),
    'diff',
  )
  writeFileSync(
    path.join(dir, 'patches', 'repo', 'warn-pkg@2.0.0.patch'),
    'diff',
  )
  writeFileSync(
    path.join(dir, 'pnpm-lock.yaml'),
    ['packages:', "  'other@1.0.0':"].join('\n'),
  )
  writeFileSync(
    path.join(dir, 'pnpm-workspace.yaml'),
    [
      'configDependencies:',
      "  '@pnpm/security-patches': 1.0.0+sha512-abcdef==",
      'include:',
      "  '@pnpm/security-patches': [patchedDependencies, allowUnusedPatches]",
      'patchedDependencies:',
      '  # security: optional transitive fix for GHSA-abcd-efgh-ijkl',
      "  'opt-pkg@1.0.0':",
      '    path: patches/repo/opt-pkg@1.0.0.patch',
      '    unused: ignore',
      '    fixes: [GHSA-abcd-efgh-ijkl]',
      '  # security: rollout patch for GHSA-1234-5678-90ab',
      "  'warn-pkg@2.0.0':",
      '    path: patches/repo/warn-pkg@2.0.0.patch',
      '    unused: warn',
      '    fixes:',
      '      - GHSA-1234-5678-90ab',
    ].join('\n'),
  )

  process.exitCode = 0
  mod.main({ cwd: dir })
  assert.equal(process.exitCode, 0)
  assert.ok(
    state.loggerCalls.some(
      call =>
        call.level === 'warn' &&
        call.message.includes("patchedDependencies['warn-pkg@2.0.0']"),
    ),
  )
  assert.ok(
    state.loggerCalls.some(
      call =>
        call.level === 'log' &&
        call.message === 'All pnpm patch entries are justified.',
    ),
  )

  // Config-dep-only static security patches pass when integrity-pinned (even when include appears before configDependencies)
  state.loggerCalls = []
  writeFileSync(
    path.join(dir, 'pnpm-workspace.yaml'),
    [
      'include:',
      '  pnpm/security-patches:',
      '    - patchedDependencies',
      'configDependencies:',
      '  pnpm/security-patches: 1.0.0+sha512-abcdef==',
    ].join('\n'),
  )
  process.exitCode = 0
  mod.main({ cwd: dir })
  assert.equal(process.exitCode, 0)
  assert.deepEqual(state.loggerCalls, [
    { level: 'log', message: 'All pnpm patch entries are justified.' },
  ])

  // Invalid configDependencies integrity, unused without rules, invalid unused, missing path, and invalid fixes fail
  state.loggerCalls = []
  writeFileSync(
    path.join(dir, 'pnpm-workspace.yaml'),
    [
      'configDependencies:',
      "  '@pnpm/security-patches': 1.0.0",
      'include:',
      "  '@pnpm/security-patches': [patchedDependencies]",
      'patchedDependencies:',
      '  unused: invalid-default',
      '  # security: broken metadata',
      "  'bad-pkg@1.0.0':",
      '    unused: bogus',
      '    fixes: [CVE-2026-9999]',
    ].join('\n'),
  )
  process.exitCode = 0
  mod.main({ cwd: dir })
  assert.equal(process.exitCode, 1)
  const fails = state.loggerCalls
    .filter(call => call.level === 'fail')
    .map(call => call.message)
  assert.ok(fails.some(msg => msg.includes('without a pinned integrity hash')))
  assert.ok(
    fails.some(msg =>
      msg.includes('patchedDependencies.unused requires patchedDependencies.rules'),
    ),
  )
  assert.ok(
    fails.some(msg =>
      msg.includes("patchedDependencies.unused 'invalid-default'"),
    ),
  )
  assert.ok(fails.some(msg => msg.includes("unused 'bogus' is invalid")))
  assert.ok(fails.some(msg => msg.includes('not a valid GHSA advisory ID')))
  assert.ok(fails.some(msg => msg.includes("missing a 'path' field")))
})

test('main handles section/header comments, multi-line flow arrays, zero-indented bullets, nested comments, rules, and unused overrides', t => {
  const dir = createTempDir(t)
  mkdirSync(path.join(dir, 'patches', 'repo'), { recursive: true })
  for (const name of [
    'opt@1.0.0.patch',
    'strict@1.0.0.patch',
    'undoc@2.0.0.patch',
  ]) {
    writeFileSync(path.join(dir, 'patches', 'repo', name), 'diff')
  }
  writeFileSync(
    path.join(dir, 'pnpm-lock.yaml'),
    ['packages:', "  'other@1.0.0':"].join('\n'),
  )

  // 1. Inline comments, top-level multi-line flow include, zero-indented bullets, unused + rules
  writeFileSync(
    path.join(dir, 'pnpm-workspace.yaml'),
    [
      'configDependencies: # static security patches',
      "  '@pnpm/security-patches': 1.0.0+sha512-abcdef== # pinned pack",
      'include: # static include keys',
      "  '@pnpm/security-patches': [",
      '    patchedDependencies,',
      '  ]',
      'patchedDependencies: # local security patches',
      '  unused: ignore',
      '  rules:',
      '    # security: optional patch with inline comment on header',
      "    'opt@1.0.0': # optional entry",
      '      path: patches/repo/opt@1.0.0.patch',
      '      fixes: [GHSA-abcd-efgh-ijkl] # tracks [CVE-2026-0001]',
      '    # security: zero-indented fixes list',
      "    'strict@1.0.0':",
      '      path: patches/repo/strict@1.0.0.patch',
      '      fixes:',
      '      - GHSA-1234-5678-90ab',
    ].join('\n'),
  )
  state.loggerCalls = []
  process.exitCode = 0
  mod.main({ cwd: dir })
  assert.equal(process.exitCode, 0)
  assert.deepEqual(state.loggerCalls, [
    { level: 'log', message: 'All pnpm patch entries are justified.' },
  ])

  // 2. Workspace default unused: ignore overridden by per-entry unused: error must FAIL on unresolved lockfile spec
  writeFileSync(
    path.join(dir, 'pnpm-workspace.yaml'),
    [
      'patchedDependencies:',
      '  unused: ignore',
      '  rules:',
      '    # security: must stay resolved in lockfile',
      "    'strict@1.0.0':",
      '      path: patches/repo/strict@1.0.0.patch',
      '      unused: error',
    ].join('\n'),
  )
  state.loggerCalls = []
  process.exitCode = 0
  mod.main({ cwd: dir })
  assert.equal(process.exitCode, 1)
  assert.ok(
    state.loggerCalls.some(
      call =>
        call.level === 'fail' &&
        call.message.includes('patches a version not resolved in'),
    ),
  )

  // 3. Workspace default unused: error overridden by per-entry unused: ignore must PASS on unresolved lockfile spec
  writeFileSync(
    path.join(dir, 'pnpm-workspace.yaml'),
    [
      'patchedDependencies:',
      '  unused: error',
      '  rules:',
      '    # security: optional transitive path',
      "    'opt@1.0.0':",
      '      path: patches/repo/opt@1.0.0.patch',
      '      unused: ignore',
    ].join('\n'),
  )
  state.loggerCalls = []
  process.exitCode = 0
  mod.main({ cwd: dir })
  assert.equal(process.exitCode, 0)

  // 4. Valid unused: ignore WITHOUT rules must FAIL (matches pnpm@12.30.1)
  writeFileSync(
    path.join(dir, 'pnpm-workspace.yaml'),
    [
      'patchedDependencies:',
      '  unused: ignore',
      '  # security: flat entry cannot pair with top-level unused',
      "  'opt@1.0.0':",
      '    path: patches/repo/opt@1.0.0.patch',
    ].join('\n'),
  )
  state.loggerCalls = []
  process.exitCode = 0
  mod.main({ cwd: dir })
  assert.equal(process.exitCode, 1)
  assert.ok(
    state.loggerCalls.some(
      call =>
        call.level === 'fail' &&
        call.message.includes(
          'patchedDependencies.unused requires patchedDependencies.rules',
        ),
    ),
  )

  // 5. Nested comment inside object entry must NOT leak rationale comment to following undocumented patch,
  //    and unverified configDependencies with top-level multi-line flow / zero-indented include / missing dep must FAIL
  writeFileSync(
    path.join(dir, 'pnpm-workspace.yaml'),
    [
      'configDependencies: # commented section header',
      "  '@pnpm/security-patches': 1.0.0",
      'include:',
      "  '@pnpm/security-patches': [",
      '    patchedDependencies,',
      '  ]',
      '  pnpm/security-patches:',
      '  - patchedDependencies',
      'patchedDependencies: # commented section header',
      '  rules:',
      '    # justified first patch',
      "    'opt@1.0.0':",
      '      path: patches/repo/opt@1.0.0.patch',
      '      # internal note inside opt should not justify undoc',
      '      unused: ignore',
      "    'undoc@2.0.0': patches/repo/undoc@2.0.0.patch",
    ].join('\n'),
  )
  state.loggerCalls = []
  process.exitCode = 0
  mod.main({ cwd: dir })
  assert.equal(process.exitCode, 1)
  const fails = state.loggerCalls
    .filter(call => call.level === 'fail')
    .map(call => call.message)
  assert.equal(
    fails.filter(msg => msg.includes('without a pinned integrity hash')).length,
    2,
  )
  assert.ok(
    fails.some(
      msg =>
        msg.includes("patchedDependencies['undoc@2.0.0']") &&
        msg.includes('has no rationale comment'),
    ),
  )

  // 6. Flow-style configDependencies/include/patch entries, local relative include, space-before-colon header, and non-map rules
  writeFileSync(
    path.join(dir, 'pnpm-workspace.yaml'),
    [
      "configDependencies: { '@pnpm/security-patches': 1.0.0 }",
      "include: { '@pnpm/security-patches': [patchedDependencies], './patches/local.yaml': [patchedDependencies] }",
      'patchedDependencies :',
      '  unused: ignore',
      '  rules: bogus',
    ].join('\n'),
  )
  state.loggerCalls = []
  process.exitCode = 0
  mod.main({ cwd: dir })
  assert.equal(process.exitCode, 1)
  const flowFails = state.loggerCalls
    .filter(call => call.level === 'fail')
    .map(call => call.message)
  assert.equal(
    flowFails.filter(msg => msg.includes('without a pinned integrity hash'))
      .length,
    1,
  )
  assert.ok(
    flowFails.some(msg =>
      msg.includes('patchedDependencies.rules must be a mapping'),
    ),
  )

  writeFileSync(
    path.join(dir, 'pnpm-workspace.yaml'),
    [
      'patchedDependencies:',
      '  unused: ignore',
      '  rules:',
      '    # security: flow entry with bad metadata must still be checked',
      "    'opt@1.0.0': { path: patches/repo/opt@1.0.0.patch, unused: bogus, fixes: [BAD] }",
    ].join('\n'),
  )
  state.loggerCalls = []
  process.exitCode = 0
  mod.main({ cwd: dir })
  assert.equal(process.exitCode, 1)
  const flowPatchFails = state.loggerCalls
    .filter(call => call.level === 'fail')
    .map(call => call.message)
  assert.ok(flowPatchFails.some(msg => msg.includes("unused 'bogus' is invalid")))
  assert.ok(flowPatchFails.some(msg => msg.includes('not a valid GHSA advisory ID')))
})
