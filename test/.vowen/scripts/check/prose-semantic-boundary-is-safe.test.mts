import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import { evaluateTone as realEvaluateTone } from '../../../../.vowen/scripts/prose/tone/evaluate.mts'

interface SemanticBoundaryMockState {
  evaluateToneOverride: typeof realEvaluateTone | null
  realEvaluateTone: typeof realEvaluateTone
  runMainCalls: Array<{
    fn: () => Promise<number>
    meta: { describe: string; help: string; json: string }
  }>
}

const MOCK_KEY = Symbol.for('vowen.test.proseSemanticBoundaryIsSafeMocks')
const mockState: SemanticBoundaryMockState = {
  evaluateToneOverride: null,
  realEvaluateTone,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/prose-semantic-boundary-is-safe.mts'),
).href
const EVALUATE_TONE_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'prose/tone/evaluate.mts'),
).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href
const MOCK_QUERY = '?prose-semantic-boundary-is-safe-mock=1'

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (
        resolved.url === EVALUATE_TONE_URL ||
        resolved.url === IS_MAIN_URL ||
        resolved.url === RUN_MAIN_URL
      ) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${EVALUATE_TONE_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.proseSemanticBoundaryIsSafeMocks')]
          export async function evaluateTone(source, surface, config, options) {
            if (state.evaluateToneOverride !== null) {
              return await state.evaluateToneOverride(source, surface, config, options)
            }
            return await state.realEvaluateTone(source, surface, config, options)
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
          const state = globalThis[Symbol.for('vowen.test.proseSemanticBoundaryIsSafeMocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { main, proseSemanticBoundaryFindings } =
  await import('../../../../.vowen/scripts/check/prose-semantic-boundary-is-safe.mts')

describe('prose-semantic-boundary-is-safe', () => {
  after(() => {
    hooks.deregister()
    delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  })

  afterEach(() => {
    mockState.evaluateToneOverride = null
  })

  it('passes against real evaluateTone when off skips and manual does not remind', async () => {
    const findings = await proseSemanticBoundaryFindings()
    assert.deepEqual(findings, [])
  })

  it('reports when off mode calls evaluateJudgment or returns non-skipped status', async () => {
    mockState.evaluateToneOverride = async (
      _source,
      _surface,
      config,
      options,
    ) => {
      if (!config.externalTransmissionAccepted) {
        await options?.evaluateJudgment?.({} as never, {})
        return {
          receipt: {
            cacheOutcome: 'miss',
            catalogVersion: '1',
            digest: 'abc',
            labels: {},
            requestCount: 1,
            settingsVersion: '1',
            status: 'skipped',
            surface: 'agent-reply',
          },
        }
      }
      return {
        receipt: {
          cacheOutcome: 'miss',
          catalogVersion: '1',
          digest: 'abc',
          labels: {},
          requestCount: 1,
          settingsVersion: '1',
          status: 'advisory',
          surface: 'agent-reply',
        },
      }
    }

    assert.deepEqual(await proseSemanticBoundaryFindings(), [
      'off mode can send a semantic request',
    ])

    mockState.evaluateToneOverride = async (_source, _surface, config) => {
      if (!config.externalTransmissionAccepted) {
        return {
          receipt: {
            cacheOutcome: 'miss',
            catalogVersion: '1',
            digest: 'abc',
            labels: {},
            requestCount: 0,
            settingsVersion: '1',
            status: 'advisory',
            surface: 'agent-reply',
          },
        }
      }
      return {
        receipt: {
          cacheOutcome: 'miss',
          catalogVersion: '1',
          digest: 'abc',
          labels: {},
          requestCount: 1,
          settingsVersion: '1',
          status: 'advisory',
          surface: 'agent-reply',
        },
        reminder: 'unexpected reminder',
      }
    }

    assert.deepEqual(await proseSemanticBoundaryFindings(), [
      'off mode can send a semantic request',
      'manual mode can emit an automatic reminder',
    ])
  })

  it('wires main() success/failure paths and isMainModule entrypoint guard', async t => {
    const stderrChunks: string[] = []
    const stderrMock = t.mock.method(
      process.stderr,
      'write',
      (chunk: string | Uint8Array) => {
        stderrChunks.push(String(chunk))
        return true
      },
    )

    try {
      assert.equal(mockState.runMainCalls.length, 1)
      assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')
      assert.match(
        mockState.runMainCalls[0]?.meta.help ?? '',
        /prose-semantic-boundary-is-safe/,
      )

      assert.equal(await mockState.runMainCalls[0]!.fn(), 0)
      assert.equal(stderrChunks.join(''), '')

      mockState.evaluateToneOverride = async (_source, _surface, config) => {
        if (!config.externalTransmissionAccepted) {
          return {
            receipt: {
              cacheOutcome: 'miss',
              catalogVersion: '1',
              digest: 'abc',
              labels: {},
              requestCount: 0,
              settingsVersion: '1',
              status: 'skipped',
              surface: 'agent-reply',
            },
          }
        }
        return {
          receipt: {
            cacheOutcome: 'miss',
            catalogVersion: '1',
            digest: 'abc',
            labels: {},
            requestCount: 1,
            settingsVersion: '1',
            status: 'advisory',
            surface: 'agent-reply',
          },
          reminder: 'automatic reminder leaked',
        }
      }

      assert.equal(await main(), 1)
      assert.match(
        stderrChunks.join(''),
        /manual mode can emit an automatic reminder/,
      )
    } finally {
      stderrMock.mock.restore()
    }
  })
})
