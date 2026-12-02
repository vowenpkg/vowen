import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { registerHooks } from 'node:module'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import type { EntryScript } from '../../../../.vowen/scripts/entry-scripts/discovery.mts'

const TARGET_URL = new URL(
  '../../../../.vowen/scripts/check/entry-script-contracts-are-enforced.mts',
  import.meta.url,
).href
const TARGET_PATH = fileURLToPath(TARGET_URL)

interface MockState {
  calls: Array<{ name: string; entries: readonly EntryScript[] | undefined }>
  entries: EntryScript[]
  results: {
    bornTested: number
    failSoft: number
    json: number
    selfDescribing: number
  }
  runMainCalls: Array<{
    fn: () => number
    meta: { describe: string; help: string; json: string }
  }>
}

const MOCK_KEY = Symbol.for('vowen.test.entryContractMocks')
const mockState: MockState = {
  calls: [],
  entries: [{ file: 'scripts/repo/sample.mts', parseable: true, text: '' }],
  results: {
    bornTested: 0,
    failSoft: 0,
    json: 0,
    selfDescribing: 0,
  },
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const MOCK_SPECIFIER_MAP: Record<string, string> = {
  '../entry-scripts/discovery.mts': 'mock:entry-contracts-discovery',
  '../process/is-main-module.mts': 'mock:entry-contracts-is-main',
  '../process/main/run.mts': 'mock:entry-contracts-run-main',
  './entry-scripts-are-born-tested.mts': 'mock:entry-contracts-born-tested',
  './entry-scripts-are-fail-soft.mts': 'mock:entry-contracts-fail-soft',
  './entry-scripts-are-self-describing.mts':
    'mock:entry-contracts-self-describing',
  './entry-scripts-support-json.mts': 'mock:entry-contracts-support-json',
}

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:entry-contracts-discovery') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.entryContractMocks')]
          export function discoverEntryScripts() {
            return state.entries
          }
        `,
      }
    }
    if (url === 'mock:entry-contracts-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:entry-contracts-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.entryContractMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    const checkMap: Record<string, keyof MockState['results']> = {
      'mock:entry-contracts-born-tested': 'bornTested',
      'mock:entry-contracts-fail-soft': 'failSoft',
      'mock:entry-contracts-self-describing': 'selfDescribing',
      'mock:entry-contracts-support-json': 'json',
    }
    const checkKey = checkMap[url]
    if (checkKey) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.entryContractMocks')]
          export function main(options = {}) {
            state.calls.push({ name: ${JSON.stringify(checkKey)}, entries: options.entries })
            return state.results[${JSON.stringify(checkKey)}]
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const mockUrl = MOCK_SPECIFIER_MAP[specifier]
      if (mockUrl) {
        return { shortCircuit: true, url: mockUrl }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main } =
  await import('../../../../.vowen/scripts/check/entry-script-contracts-are-enforced.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

describe('entry-script-contracts-are-enforced', () => {
  afterEach(() => {
    mockState.calls.length = 0
    mockState.results = {
      bornTested: 0,
      failSoft: 0,
      json: 0,
      selfDescribing: 0,
    }
  })

  it('passes shared discovered entries to custom checks and aggregates exit codes', () => {
    const customEntries: EntryScript[] = [
      { file: 'scripts/repo/one.mts', parseable: true, text: 'export {}' },
    ]
    const seen: Array<readonly EntryScript[] | undefined> = []

    const passCode = main({
      checks: [
        opts => {
          seen.push(opts.entries)
          return 0
        },
        opts => {
          seen.push(opts.entries)
          return 0
        },
      ],
      discover: () => customEntries,
    })
    assert.equal(passCode, 0)
    assert.deepEqual(seen, [customEntries, customEntries])

    const failCode = main({
      checks: [() => 0, () => 1],
      discover: () => customEntries,
    })
    assert.equal(failCode, 1)
  })

  it('runs default checks via entrypoint wrapper and returns 1 when any fails', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

    assert.equal(mockState.runMainCalls[0]!.fn(), 0)
    assert.deepEqual(
      mockState.calls.map(c => c.name),
      ['bornTested', 'failSoft', 'selfDescribing', 'json'],
    )
    for (const call of mockState.calls) {
      assert.equal(call.entries, mockState.entries)
    }

    mockState.calls.length = 0
    mockState.results.selfDescribing = 1
    assert.equal(main(), 1)
  })

  it('answers --help as a CLI entrypoint', () => {
    const res = spawnSync(process.execPath, [TARGET_PATH, '--help'], {
      encoding: 'utf8',
    })
    assert.equal(res.status, 0, res.stderr)
    assert.match(res.stdout, /entry-script-contracts-are-enforced\.mts/)
  })
})
