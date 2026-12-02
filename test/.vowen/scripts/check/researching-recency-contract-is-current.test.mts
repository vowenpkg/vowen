import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import { CONTRACT_MARKERS } from '../../../../.vowen/scripts/researching-recency/lib/markers.mts'

interface RecencyMockState {
  debugCalls: Array<{ namespace: string; args: unknown[] }>
  errorMessages: string[]
  logMessages: string[]
  repoRoot: string
  runMainCalls: Array<{
    fn: () => void
    meta: { describe: string; help: string; json: string }
  }>
}

const MOCK_KEY = Symbol.for(
  'vowen.researching-recency-contract-is-current.test.mocks',
)
const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/researching-recency-contract-is-current.mts'),
).href

const tmpRepo = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-recency-contract-suite-'),
)
const skillPath = path.join(
  tmpRepo,
  '.claude',
  'skills',
  'vowen',
  'researching-recency',
  'SKILL.md',
)
const originalArgv = [...process.argv]
const originalExitCode = process.exitCode

const mockState: RecencyMockState = {
  debugCalls: [],
  errorMessages: [],
  logMessages: [],
  repoRoot: tmpRepo,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:recency-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.researching-recency-contract-is-current.test.mocks')]
          export const REPO_ROOT = state.repoRoot
        `,
      }
    }
    if (url === 'mock:recency-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.researching-recency-contract-is-current.test.mocks')]
          export function debugNs(namespace, ...args) {
            state.debugCalls.push({ namespace, args })
          }
        `,
      }
    }
    if (url === 'mock:recency-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.researching-recency-contract-is-current.test.mocks')]
          export function getScriptLogger() {
            return {
              error: msg => state.errorMessages.push(msg),
              fail: msg => state.errorMessages.push(msg),
              info: msg => state.logMessages.push(msg),
              log: msg => state.logMessages.push(msg),
              warn: msg => state.errorMessages.push(msg),
            }
          }
        `,
      }
    }
    if (url === 'mock:recency-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:recency-run') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.researching-recency-contract-is-current.test.mocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:recency-paths' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:recency-debug' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:recency-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:recency-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:recency-run' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { checkContract, main } =
  await import('../../../../.vowen/scripts/check/researching-recency-contract-is-current.mts')

function writeSkill(content: string): void {
  mkdirSync(path.dirname(skillPath), { recursive: true })
  writeFileSync(skillPath, content, 'utf8')
}

afterEach(() => {
  mockState.debugCalls.length = 0
  mockState.errorMessages.length = 0
  mockState.logMessages.length = 0
  rmSync(path.join(tmpRepo, '.claude'), { recursive: true, force: true })
  process.argv = [...originalArgv]
  process.exitCode = originalExitCode
})

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRepo, { recursive: true, force: true })
})

describe('researching-recency-contract-is-current', () => {
  it('registers the entrypoint with SCRIPT_META', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
  })

  it('checks contract markers against SKILL.md prose', () => {
    assert.deepEqual(checkContract(undefined), {
      missing: [],
      skillFound: false,
    })

    assert.deepEqual(checkContract(CONTRACT_MARKERS.join('\n')), {
      missing: [],
      skillFound: true,
    })

    const partial = CONTRACT_MARKERS.slice(1).join('\n')
    assert.deepEqual(checkContract(partial), {
      missing: [CONTRACT_MARKERS[0]!],
      skillFound: true,
    })
  })

  it('skips cleanly when SKILL.md is absent, respecting --quiet', () => {
    process.argv = ['node', 'script.mts']
    mockState.runMainCalls[0]!.fn()
    assert.deepEqual(mockState.logMessages, [
      'researching-recency SKILL.md absent — contract check skipped.',
    ])
    assert.deepEqual(mockState.errorMessages, [])

    mockState.logMessages.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    main()
    assert.deepEqual(mockState.logMessages, [])
  })

  it('logs missing markers and sets exitCode 1 when SKILL.md drifts', () => {
    writeSkill(CONTRACT_MARKERS.slice(2).join('\n'))
    process.argv = ['node', 'script.mts']

    main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.errorMessages.length, 4)
    assert.match(mockState.errorMessages[0]!, /missing 2 engine output marker/)
    assert.match(mockState.errorMessages[1]!, new RegExp(CONTRACT_MARKERS[0]!))
    assert.match(mockState.errorMessages[3]!, /OUTPUT CONTRACT section/)
  })

  it('logs debug output when all markers match unless --quiet is set', () => {
    writeSkill(CONTRACT_MARKERS.join('\n'))

    process.argv = ['node', 'script.mts']
    main()
    assert.equal(mockState.errorMessages.length, 0)
    assert.equal(mockState.debugCalls.length, 1)
    assert.equal(mockState.debugCalls[0]?.namespace, 'vowen:check')
    assert.match(
      String(mockState.debugCalls[0]?.args[0]),
      new RegExp(`quotes all ${CONTRACT_MARKERS.length} engine output markers`),
    )

    mockState.debugCalls.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    main()
    assert.equal(mockState.debugCalls.length, 0)
  })
})
