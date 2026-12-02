import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

interface AliasMirrorMockState {
  debugCalls: Array<{ args: unknown[]; namespaces: string }>
  getScriptArgs: () => string[]
  globEntries: Map<string, string[]>
  isMainModule: (importMetaUrl: string) => boolean
  loggerCalls: Array<{ level: string; message?: string }>
  repoRoot: string
  runMainCalls: Array<{
    fn: () => Promise<number>
    meta: { describe: string; help: string; json: string }
  }>
}

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/alias-mirrors-are-ungated.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.aliasMirrorsAreUngated.mocks')

const tmpBase = mkdtempSync(path.join(os.tmpdir(), 'vowen-alias-mirrors-'))

const state: AliasMirrorMockState = {
  debugCalls: [],
  getScriptArgs: () => [],
  globEntries: new Map(),
  isMainModule: () => true,
  loggerCalls: [],
  repoRoot: tmpBase,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_SYMBOL] = state

function inlineModule(source: string): string {
  return `data:text/javascript,${encodeURIComponent(source)}`
}

const SCRIPT_OUTPUT_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.aliasMirrorsAreUngated.mocks')]
export function getScriptArgs() {
  return state.getScriptArgs()
}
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
const state = globalThis[Symbol.for('vowen.test.aliasMirrorsAreUngated.mocks')]
export function debugNs(namespaces, ...args) {
  state.debugCalls.push({ namespaces, args })
}
`)

const PATHS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.aliasMirrorsAreUngated.mocks')]
export const REPO_ROOT = state.repoRoot
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.aliasMirrorsAreUngated.mocks')]
export function isMainModule(importMetaUrl) {
  return state.isMainModule(importMetaUrl)
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.aliasMirrorsAreUngated.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
}
`)

const FS_PROMISES_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.aliasMirrorsAreUngated.mocks')]
export async function* glob(pattern) {
  const entries = state.globEntries.get(pattern) ?? []
  for (const entry of entries) {
    yield entry
  }
}
`)

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCRIPT_URL) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: SCRIPT_OUTPUT_MOCK_URL }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: DEBUG_MOCK_URL }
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
      if (specifier === 'node:fs/promises') {
        return { shortCircuit: true, url: FS_PROMISES_MOCK_URL }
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

const mod =
  await import('../../../../.vowen/scripts/check/alias-mirrors-are-ungated.mts')

test('exports alias mirror dirs and finds gating verbs next to mirrored subtrees', () => {
  assert.deepEqual(mod.ALIAS_MIRROR_DIRS, ['.agents', '.codex', '.cursor'])

  const gates = mod.findAliasMirrorGates([
    [
      'scripts\\check\\sample.mts',
      [
        '// sync .agents/skills in a comment is ignored',
        '  * stale .codex/prompts in block comment is ignored',
        '# regen .cursor/rules in hash comment is ignored',
        'const ignoreOnly = ".agents/skills"',
        'const configSync = sync(".codex/config.toml")',
        'const claudeSync = sync(".claude/skills")',
        '  checkDrift(".agents/skills")  ',
        'const multi = regen(".codex/agents", ".cursor/commands")\r',
        'const staleRules = checkStale(".cursor/rules")',
      ].join('\n'),
    ],
    ['scripts/clean.mts', 'export const ok = true\n'],
  ])

  assert.deepEqual(gates, [
    {
      dir: '.agents',
      file: 'scripts/check/sample.mts',
      line: 7,
      text: 'checkDrift(".agents/skills")',
    },
    {
      dir: '.codex',
      file: 'scripts/check/sample.mts',
      line: 8,
      text: 'const multi = regen(".codex/agents", ".cursor/commands")',
    },
    {
      dir: '.cursor',
      file: 'scripts/check/sample.mts',
      line: 9,
      text: 'const staleRules = checkStale(".cursor/rules")',
    },
  ])
})

test('main scans explicit paths, ignores unreadable files, and returns 0 when clean', async () => {
  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.equal(
    entry.meta.describe,
    'check that no script gates or regenerates a cross-tool alias mirror',
  )
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.help, /alias-mirrors-are-ungated\.mts/u)

  mkdirSync(path.join(tmpBase, 'scripts'), { recursive: true })
  writeFileSync(
    path.join(tmpBase, 'scripts', 'clean.mts'),
    'export const value = ".agents/skills"\n',
  )

  state.debugCalls = []
  state.loggerCalls = []
  state.getScriptArgs = () => [
    '--verbose',
    'scripts/clean.mts',
    'scripts/missing.mts',
  ]

  const code = await entry.fn()
  assert.equal(code, 0)
  assert.equal(state.loggerCalls.length, 0)
  assert.deepEqual(state.debugCalls, [
    {
      args: [
        'alias-mirrors-are-ungated: no script decides whether an alias mirror is current.',
      ],
      namespaces: 'vowen:check',
    },
  ])
})

test('main globs default trees when no paths given and logs findings on failure', async () => {
  const relBad = 'scripts/gated.mts'
  const relTemplate = 'template/base/universal/scripts/clean.mts'
  mkdirSync(path.dirname(path.join(tmpBase, relBad)), { recursive: true })
  mkdirSync(path.dirname(path.join(tmpBase, relTemplate)), { recursive: true })
  writeFileSync(
    path.join(tmpBase, relBad),
    'sync(".agents/commands")\ncheckStale(".cursor/prompts")\n',
  )
  writeFileSync(path.join(tmpBase, relTemplate), '// clean\n')

  state.debugCalls = []
  state.loggerCalls = []
  state.getScriptArgs = () => ['--all']
  state.globEntries = new Map([
    ['scripts/**/*.mts', [relBad]],
    ['template/base/universal/scripts/**/*.mts', [relTemplate]],
  ])

  const code = await state.runMainCalls[0]!.fn()
  assert.equal(code, 1)
  assert.equal(state.debugCalls.length, 0)
  assert.deepEqual(
    state.loggerCalls.filter(call => call.level === 'fail'),
    [{ level: 'fail', message: '2 alias-mirror gate(s) found:' }],
  )
  assert.deepEqual(
    state.loggerCalls.filter(call => call.level === 'error'),
    [
      {
        level: 'error',
        message: 'scripts/gated.mts:1 — sync(".agents/commands")',
      },
      {
        level: 'error',
        message: 'scripts/gated.mts:2 — checkStale(".cursor/prompts")',
      },
    ],
  )
  assert.equal(
    state.loggerCalls.filter(call => call.level === 'group').length,
    2,
  )
  assert.equal(
    state.loggerCalls.filter(call => call.level === 'groupEnd').length,
    2,
  )
  assert.equal(
    state.loggerCalls.filter(call => call.level === 'info').length,
    4,
  )
})

test('CLI supports --describe and exits 0 for an absent explicit path', () => {
  const describeResult = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0, describeResult.stderr)
  assert.match(describeResult.stdout, /cross-tool alias mirror/u)

  const missingResult = spawnSync(
    process.execPath,
    [SCRIPT_PATH, 'nonexistent-check-path.mts'],
    { encoding: 'utf8' },
  )
  assert.equal(missingResult.status, 0, missingResult.stderr)
})
