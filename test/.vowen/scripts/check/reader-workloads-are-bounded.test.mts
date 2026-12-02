import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import { after, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import {
  readerWorkerBody as realReaderWorkerBody,
  type ReaderWorkerInput,
} from '../../../../.vowen/scripts/ai/bounded-reader/worker.mts'
import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockState {
  isMain: boolean
  overrideWorkerBody: ((input: ReaderWorkerInput) => string) | null
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  stderr: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.readerWorkloadsAreBounded')
const REAL_WORKER_KEY = Symbol.for(
  'vowen.test.readerWorkloadsAreBounded.realWorker',
)

const state: MockState = {
  isMain: true,
  overrideWorkerBody: null,
  runMainCalls: [],
  stderr: [],
}

const globals = globalThis as Record<PropertyKey, unknown>
globals[MOCK_KEY] = state
globals[REAL_WORKER_KEY] = realReaderWorkerBody

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/reader-workloads-are-bounded.mts'),
).href
const WORKER_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/bounded-reader/worker.mts'),
).href
const SCRIPT_OUTPUT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href

const MOCK_QUERY = '?reader-workloads-mock=1'
const MOCKED_URLS = new Set([
  WORKER_URL,
  SCRIPT_OUTPUT_URL,
  IS_MAIN_URL,
  RUN_MAIN_URL,
])

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (MOCKED_URLS.has(resolved.url)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${WORKER_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.readerWorkloadsAreBounded')]
          const realWorker = globalThis[Symbol.for('vowen.test.readerWorkloadsAreBounded.realWorker')]
          export function readerWorkerBody(input) {
            return s.overrideWorkerBody ? s.overrideWorkerBody(input) : realWorker(input)
          }
        `,
      }
    }
    if (url === `${SCRIPT_OUTPUT_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.readerWorkloadsAreBounded')]
          export function writeScriptStderr(chunk) {
            s.stderr.push(String(chunk))
            return true
          }
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.readerWorkloadsAreBounded')]
          export function isMainModule() { return s.isMain }
        `,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.readerWorkloadsAreBounded')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const mod =
  await import('../../../../.vowen/scripts/check/reader-workloads-are-bounded.mts')

after(() => {
  hooks.deregister()
  delete globals[MOCK_KEY]
  delete globals[REAL_WORKER_KEY]
})

describe('reader-workloads-are-bounded', () => {
  beforeEach(() => {
    state.overrideWorkerBody = null
    state.stderr.length = 0
  })

  it('registers entrypoint via runMain when imported as main module', () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta, mod.SCRIPT_META)
    assert.equal(state.runMainCalls[0]!.fn(), 0)
  })

  it('passes real bounded reader workload and web policy contracts', () => {
    assert.equal(mod.readerWebPoliciesAreBounded(), true)
    assert.equal(mod.readerWorkloadsAreBounded(), true)
    assert.equal(mod.main(), 0)
    assert.equal(state.stderr.length, 0)
  })

  it('returns false when worker body shape or bounds check fails', () => {
    state.overrideWorkerBody = () =>
      JSON.stringify({
        max_tokens: 8192,
        messages: [],
        model: 'x',
        stream: true,
      })
    assert.equal(mod.readerWorkloadsAreBounded(), false)

    state.overrideWorkerBody = () =>
      JSON.stringify({
        max_tokens: 4096,
        messages: [{ role: 'user', content: 'only one' }],
        model: 'x',
        stream: false,
      })
    assert.equal(mod.readerWorkloadsAreBounded(), false)
    assert.equal(mod.main(), 1)
    assert.equal(state.stderr.length, 1)
    assert.match(state.stderr[0]!, /Reader workload contract failed/)
  })
})
