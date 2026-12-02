import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { ALLOWLIST_REL } from '../../../../packages/ai/catalog/hooks/vowen/_shared/fetch-allowlist.mts'

interface AllowlistMockState {
  debugCalls: Array<{ args: unknown[]; namespaces: string }>
  isMainModule: (importMetaUrl: string) => boolean
  loggerCalls: Array<{ level: string; message?: string }>
  repoRoot: string
  runMainCalls: Array<{
    fn: () => number
    meta: { describe: string; help: string; json: string }
  }>
}

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/check/allowlist-entries-are-justified.mts',
    import.meta.url,
  ),
)
const SCRIPT_URL = pathToFileURL(SCRIPT_PATH).href
const MOCK_SYMBOL = Symbol.for('vowen.test.allowlistEntriesAreJustified.mocks')

const tmpBase = mkdtempSync(path.join(os.tmpdir(), 'vowen-allowlist-entries-'))

const state: AllowlistMockState = {
  debugCalls: [],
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
const state = globalThis[Symbol.for('vowen.test.allowlistEntriesAreJustified.mocks')]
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
const state = globalThis[Symbol.for('vowen.test.allowlistEntriesAreJustified.mocks')]
export function debugNs(namespaces, ...args) {
  state.debugCalls.push({ namespaces, args })
}
`)

const PATHS_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.allowlistEntriesAreJustified.mocks')]
export const REPO_ROOT = state.repoRoot
`)

const IS_MAIN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.allowlistEntriesAreJustified.mocks')]
export function isMainModule(importMetaUrl) {
  return state.isMainModule(importMetaUrl)
}
`)

const MAIN_RUN_MOCK_URL = inlineModule(`
const state = globalThis[Symbol.for('vowen.test.allowlistEntriesAreJustified.mocks')]
export function runMain(fn, meta) {
  state.runMainCalls.push({ fn, meta })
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
  await import('../../../../.vowen/scripts/check/allowlist-entries-are-justified.mts')

test('scanEntryScopes validates missing, empty, non-string, unknown, and valid scopes', () => {
  assert.deepEqual(mod.scanEntryScopes('registry.npmjs.org', undefined), [
    {
      host: 'registry.npmjs.org',
      reason: 'scopes is missing or empty - one or more of fetch, runtime',
    },
  ])
  assert.deepEqual(mod.scanEntryScopes('registry.npmjs.org', []), [
    {
      host: 'registry.npmjs.org',
      reason: 'scopes is missing or empty - one or more of fetch, runtime',
    },
  ])
  assert.deepEqual(
    mod.scanEntryScopes('registry.npmjs.org', ['fetch', 42, 'egress']),
    [
      {
        host: 'registry.npmjs.org',
        reason: 'unknown scope 42 - expected one of fetch, runtime',
      },
      {
        host: 'registry.npmjs.org',
        reason: 'unknown scope "egress" - expected one of fetch, runtime',
      },
    ],
  )
  assert.deepEqual(
    mod.scanEntryScopes('registry.npmjs.org', ['fetch', 'runtime']),
    [],
  )
})

test('scanHostEntry checks object shape, host, reason, and scopes', () => {
  assert.deepEqual(mod.scanHostEntry(null, 0), [
    { host: 'hosts[0]', reason: 'entry is not an object' },
  ])
  assert.deepEqual(mod.scanHostEntry('not-an-object', 2), [
    { host: 'hosts[2]', reason: 'entry is not an object' },
  ])
  assert.deepEqual(
    mod.scanHostEntry({ host: '  ', reason: '', scopes: [] }, 1),
    [
      { host: 'hosts[1]', reason: 'host is missing or empty' },
      {
        host: 'hosts[1]',
        reason: 'reason is missing or empty - name why the host is granted',
      },
      {
        host: 'hosts[1]',
        reason: 'scopes is missing or empty - one or more of fetch, runtime',
      },
    ],
  )
  assert.deepEqual(
    mod.scanHostEntry(
      {
        host: 'pypi.org',
        reason: 'Python package downloads',
        scopes: ['fetch'],
      },
      0,
    ),
    [],
  )
})

test('scanAllowlistEntries validates document shape and hosts array', () => {
  assert.deepEqual(mod.scanAllowlistEntries(null), [
    { host: '<document>', reason: 'not a JSON object' },
  ])
  assert.deepEqual(mod.scanAllowlistEntries('invalid'), [
    { host: '<document>', reason: 'not a JSON object' },
  ])
  assert.deepEqual(mod.scanAllowlistEntries({}), [])
  assert.deepEqual(mod.scanAllowlistEntries({ hosts: 'nope' }), [
    { host: '<hosts>', reason: 'hosts is not an array' },
  ])
  assert.deepEqual(
    mod.scanAllowlistEntries({
      hosts: [
        { host: 'crates.io', reason: 'Rust crates', scopes: ['fetch'] },
        { host: 'nodejs.org', reason: '   ', scopes: ['runtime'] },
      ],
    }),
    [
      {
        host: 'nodejs.org',
        reason: 'reason is missing or empty - name why the host is granted',
      },
    ],
  )
})

test('main handles absent, invalid JSON, valid, and unjustified allowlist files', () => {
  assert.equal(state.runMainCalls.length, 1)
  const entry = state.runMainCalls[0]!
  assert.equal(
    entry.meta.describe,
    'check that every fetch-allowlist host carries a reason and valid scopes',
  )
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.help, /allowlist-entries-are-justified\.mts/u)

  const allowlistPath = path.join(tmpBase, ALLOWLIST_REL)

  // Absent file returns 0 with log message.
  state.debugCalls = []
  state.loggerCalls = []
  assert.equal(entry.fn(), 0)
  assert.deepEqual(state.loggerCalls, [
    {
      level: 'log',
      message: `allowlist-entries-are-justified: ${ALLOWLIST_REL} absent or unreadable, nothing to check.`,
    },
  ])

  // Invalid JSON also returns 0 cleanly.
  mkdirSync(path.dirname(allowlistPath), { recursive: true })
  writeFileSync(allowlistPath, '{not-json')
  state.loggerCalls = []
  assert.equal(entry.fn(), 0)
  assert.equal(state.loggerCalls.length, 1)

  // Valid allowlist logs debugNs and returns 0.
  writeFileSync(
    allowlistPath,
    JSON.stringify({
      hosts: [
        {
          host: 'registry.npmjs.org',
          reason: 'npm registry downloads',
          scopes: ['fetch', 'runtime'],
        },
      ],
    }),
  )
  state.debugCalls = []
  state.loggerCalls = []
  assert.equal(entry.fn(), 0)
  assert.equal(state.loggerCalls.length, 0)
  assert.deepEqual(state.debugCalls, [
    {
      args: [
        'allowlist-entries-are-justified: every host carries a reason and valid scopes.',
      ],
      namespaces: 'vowen:check',
    },
  ])

  // Malformed entries log failure details and return 1.
  writeFileSync(
    allowlistPath,
    JSON.stringify({
      hosts: [{ host: 'pypi.org', scopes: ['unknown'] }],
    }),
  )
  state.debugCalls = []
  state.loggerCalls = []
  assert.equal(entry.fn(), 1)
  assert.deepEqual(
    state.loggerCalls.filter(call => call.level === 'fail'),
    [
      {
        level: 'fail',
        message: '2 allowlist entr(ies) are unjustified or malformed:',
      },
    ],
  )
  assert.deepEqual(
    state.loggerCalls.filter(call => call.level === 'error'),
    [
      {
        level: 'error',
        message:
          'pypi.org — reason is missing or empty - name why the host is granted',
      },
      {
        level: 'error',
        message:
          'pypi.org — unknown scope "unknown" - expected one of fetch, runtime',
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

test('CLI responds to --describe', () => {
  const result = spawnSync(process.execPath, [SCRIPT_PATH, '--describe'], {
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /fetch-allowlist host/u)
})
