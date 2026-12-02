import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockState {
  args: string[]
  debugCalls: Array<{ args: unknown[]; namespace: string }>
  errorMessages: string[]
  failMessages: string[]
  groupCalls: number
  groupEndCalls: number
  repoRoot: string
  runMainCalls: Array<{ fn: () => void; meta: ScriptMeta }>
}

const MOCK_KEY = Symbol.for('vowen.test.vowenConfigMatchesSchema')
const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-config-schema-'))

const state: MockState = {
  args: [],
  debugCalls: [],
  errorMessages: [],
  failMessages: [],
  groupCalls: 0,
  groupEndCalls: 0,
  repoRoot: tempRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/vowen-config-matches-schema.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const VOWEN_SCHEMA_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'vowen/schema.mts'),
).href
const TYPEBOX_VALUE_URL = import.meta.resolve('@sinclair/typebox/value')
const SCRIPT_OUTPUT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const DEBUG_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'check/debug.mts')).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href

const MOCK_QUERY = '?vowen-config-schema-mock=1'
const MOCKED_URLS = new Set([
  PATHS_URL,
  SCRIPT_OUTPUT_URL,
  DEBUG_URL,
  IS_MAIN_URL,
  RUN_MAIN_URL,
])

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === 'typebox/value') {
        return { shortCircuit: true, url: 'mock:vowen-config-typebox-value' }
      }
      if (specifier === '../vowen-schema.mts') {
        return { shortCircuit: true, url: VOWEN_SCHEMA_URL }
      }
      const resolved = nextResolve(specifier, context)
      if (MOCKED_URLS.has(resolved.url)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:vowen-config-typebox-value') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { Value as RealValue } from ${JSON.stringify(TYPEBOX_VALUE_URL)}
          export const Value = {
            ...RealValue,
            *Errors(schema, value) {
              for (const err of RealValue.Errors(schema, value)) {
                yield { ...err, instancePath: err.path }
              }
            },
          }
        `,
      }
    }
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realPaths from ${JSON.stringify(PATHS_URL)}
          export * from ${JSON.stringify(PATHS_URL)}
          const s = globalThis[Symbol.for('vowen.test.vowenConfigMatchesSchema')]
          export const REPO_ROOT = s.repoRoot
          export function loadVowenConfig(rootDir = s.repoRoot) {
            return realPaths.loadVowenConfig(rootDir)
          }
        `,
      }
    }
    if (url === `${SCRIPT_OUTPUT_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.vowenConfigMatchesSchema')]
          const logger = {
            error: msg => s.errorMessages.push(String(msg)),
            fail: msg => s.failMessages.push(String(msg)),
            group: () => { s.groupCalls += 1 },
            groupEnd: () => { s.groupEndCalls += 1 },
          }
          export function getScriptArgs() {
            return s.args
          }
          export function getScriptLogger() {
            return logger
          }
        `,
      }
    }
    if (url === `${DEBUG_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.vowenConfigMatchesSchema')]
          export function debugNs(namespace, ...args) {
            s.debugCalls.push({ namespace, args })
          }
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.vowenConfigMatchesSchema')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { collectSchemaErrors, main, runCheck } =
  await import('../../../../.vowen/scripts/check/vowen-config-matches-schema.mts')

const originalExitCode = process.exitCode

const VALID_CONFIG = {
  schemaVersion: 1,
  repoName: 'example-repo',
  repo: { type: 'solo' },
  build: { from: 'npm-registry', type: 'js' },
}

function writeVowenConfig(repoRoot: string, content: unknown): string {
  const configPath = path.join(repoRoot, '.config', 'repo', 'vowen.json')
  mkdirSync(path.dirname(configPath), { recursive: true })
  writeFileSync(
    configPath,
    typeof content === 'string' ? content : JSON.stringify(content, null, 2),
    'utf8',
  )
  return configPath
}

function resetState(): void {
  rmSync(path.join(tempRoot, '.config'), { recursive: true, force: true })
  state.args = []
  state.debugCalls.length = 0
  state.errorMessages.length = 0
  state.failMessages.length = 0
  state.groupCalls = 0
  state.groupEndCalls = 0
  process.exitCode = originalExitCode
}

afterEach(() => {
  resetState()
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
})

describe('vowen-config-matches-schema', () => {
  it('collectSchemaErrors returns empty for valid config and formats root and nested errors', () => {
    assert.deepEqual(collectSchemaErrors(VALID_CONFIG), [])

    const rootErrors = collectSchemaErrors('not-an-object')
    assert.deepEqual(rootErrors, ['/: Expected object'])

    const nestedErrors = collectSchemaErrors({
      schemaVersion: 2,
      repoName: 'Invalid_Name',
      repo: { type: 'solo' },
      build: { from: 'npm-registry', type: 'js' },
    })
    assert.ok(nestedErrors.some(err => err.startsWith('/schemaVersion:')))
    assert.ok(nestedErrors.some(err => err.startsWith('/repoName:')))
  })

  it('runCheck handles absent, valid, and invalid configs', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-schema-runcheck-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    assert.deepEqual(runCheck(dir), { errors: [], location: undefined })

    const configPath = writeVowenConfig(dir, VALID_CONFIG)
    assert.deepEqual(runCheck(dir), { errors: [], location: configPath })

    writeVowenConfig(dir, { schemaVersion: 1, repoName: 'BAD' })
    const invalid = runCheck(dir)
    assert.equal(invalid.location, configPath)
    assert.ok(invalid.errors.length > 0)
  })

  it('registers SCRIPT_META with runMain on main module entry', () => {
    assert.equal(state.runMainCalls.length, 1)
    const call = state.runMainCalls[0]!
    assert.equal(call.meta.json, 'result')
    assert.match(call.meta.describe, /per-repo vowen config/)
    assert.match(call.meta.help, /--root <dir>/)
  })

  it('main debugs and passes when no vowen config is present under REPO_ROOT', () => {
    main()

    assert.equal(process.exitCode, originalExitCode)
    assert.equal(state.failMessages.length, 0)
    assert.deepEqual(state.debugCalls, [
      {
        namespace: 'vowen:check',
        args: ['no vowen config present; nothing to validate'],
      },
    ])
  })

  it('main validates a --root override directory when config is valid', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-schema-root-ok-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const configPath = writeVowenConfig(dir, VALID_CONFIG)
    state.args = ['--root', dir]

    state.runMainCalls[0]!.fn()

    assert.equal(process.exitCode, originalExitCode)
    assert.equal(state.failMessages.length, 0)
    assert.deepEqual(state.debugCalls, [
      {
        namespace: 'vowen:check',
        args: [`vowen config matches the schema (${configPath})`],
      },
    ])
  })

  it('main reports grouped violations and sets exitCode 1 when config drifts from schema', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-schema-root-bad-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const configPath = writeVowenConfig(dir, {
      schemaVersion: 99,
      repoName: 'bad_name',
    })
    state.args = ['--root', dir]

    main()

    assert.equal(process.exitCode, 1)
    assert.equal(state.debugCalls.length, 0)
    assert.equal(state.groupCalls, 1)
    assert.equal(state.groupEndCalls, 1)
    assert.deepEqual(state.failMessages, [
      'vowen config drifts from the vowen schema.',
    ])
    assert.equal(state.errorMessages[0], `Where: ${configPath}`)
    assert.match(state.errorMessages[1]!, /^Saw \d+ violation\(s\);/)
    assert.ok(state.errorMessages.some(msg => msg.startsWith('  /')))
    assert.match(
      state.errorMessages.at(-1)!,
      /^Fix: correct the flagged fields/,
    )
  })
})
