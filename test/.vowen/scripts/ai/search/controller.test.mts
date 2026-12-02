import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it, after } from 'node:test'
import { pathToFileURL } from 'node:url'

import { JudgmentError } from '../../../../../.vowen/scripts/ai/typed-judgment/errors.mts'
import type { EvaluateJudgment } from '../../../../../.vowen/scripts/ai/typed-judgment/service.mts'
import type {
  SearchAction,
  SearchBackend,
  SearchEvidence,
} from '../../../../../.vowen/scripts/ai/search/types.mts'

interface ControllerMockState {
  evaluate?: EvaluateJudgment | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.searchControllerMocks')
const mockState: ControllerMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const CONTROLLER_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/search/controller.mts'),
).href

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === CONTROLLER_URL &&
      specifier === '../typed-judgment/client.mts'
    ) {
      return { shortCircuit: true, url: 'mock:search-controller-judgment' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:search-controller-judgment') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.searchControllerMocks')]
          export async function evaluateJudgment(request, options) {
            if (state.evaluate) {
              return state.evaluate(request, options)
            }
            return { ok: false, code: 'unconfigured', status: 'unconfigured' }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { runCodeSearch } =
  await import('../../../../../.vowen/scripts/ai/search/controller.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function createRepo(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-search-ctrl-'))
  t.after(() => {
    mockState.evaluate = undefined
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function makeBackend(
  impl: (
    action: SearchAction,
    options: { signal: AbortSignal },
  ) => Promise<readonly SearchEvidence[]>,
): SearchBackend {
  return {
    search: impl,
    async close() {},
  }
}

describe('runCodeSearch', () => {
  it('returns invalid-query error when no candidate actions are generated', async t => {
    const root = createRepo(t)
    let searched = false
    const result = await runCodeSearch(
      { query: '   ', root, allowSend: false },
      {
        backend: makeBackend(async () => {
          searched = true
          return []
        }),
      },
    )
    assert.equal(searched, false)
    assert.equal(result.status, 'error')
    assert.equal(result.strategy, 'fallback')
    assert.equal(result.fallbackReason, 'invalid-query')
    assert.deepEqual(result.errors, ['invalid-query'])
    assert.equal(result.rounds, 0)
  })

  it('uses deterministic fallback when allowSend is false and ranks validated evidence', async t => {
    const root = createRepo(t)
    writeFileSync(path.join(root, 'a.ts'), 'alpha line1\nalpha line2\n', 'utf8')
    writeFileSync(path.join(root, 'b.ts'), 'alpha beta match\nother\n', 'utf8')

    const seenActions: SearchAction[] = []
    const result = await runCodeSearch(
      { query: 'alpha beta gamma delta', root, allowSend: false },
      {
        backend: makeBackend(async action => {
          seenActions.push(action)
          if (action.id === 'grep_1') {
            return [
              { path: 'a.ts', line: 2, text: 'alpha line2' },
              { path: 'a.ts', text: 'alpha line1' },
              { path: 'b.ts', line: 1, text: 'alpha beta match' },
            ]
          }
          return []
        }),
      },
    )

    assert.equal(result.status, 'ok')
    assert.equal(result.strategy, 'fallback')
    assert.equal(result.fallbackReason, 'send-disabled')
    assert.equal(result.rounds, 2)
    assert.equal(seenActions.length, 4)
    assert.deepEqual(
      result.evidence.map(e => `${e.path}:${e.line ?? 0}`),
      ['b.ts:1', 'a.ts:0', 'a.ts:2'],
    )
  })

  it('stops early when all candidate actions are exhausted in round 1', async t => {
    const root = createRepo(t)
    writeFileSync(path.join(root, 'x.y'), 'content\n', 'utf8')

    const result = await runCodeSearch(
      { query: 'x.y', root, allowSend: false },
      {
        backend: makeBackend(async () => [
          { path: 'x.y', line: 1, text: 'content' },
        ]),
      },
    )

    assert.equal(result.status, 'ok')
    assert.equal(result.rounds, 1)
    assert.equal(result.actions.length, 1)
  })

  it('selects top actions via JEV evaluation and handles tie-breaking and patterns', async t => {
    const root = createRepo(t)
    writeFileSync(path.join(root, 'mod.ts'), 'alpha beta\n', 'utf8')

    const requests: unknown[] = []
    const evaluate: EvaluateJudgment = async request => {
      requests.push(request)
      const keys = Object.keys(request.questions)
      const answers = Object.fromEntries(
        keys.map((key, idx) => [
          key,
          {
            type: 'noul' as const,
            probability: idx === 0 || idx === 1 ? 0.85 : 0.2,
          },
        ]),
      )
      return {
        ok: true,
        status: 'ok',
        answers,
      } as unknown as Awaited<ReturnType<EvaluateJudgment>>
    }

    const result = await runCodeSearch(
      { query: 'alpha beta', root, allowSend: true },
      {
        evaluate,
        backend: makeBackend(async () => [
          { path: 'mod.ts', line: 1, text: 'alpha beta' },
        ]),
      },
    )

    assert.equal(result.status, 'ok')
    assert.equal(result.strategy, 'jev')
    assert.equal(result.fallbackReason, undefined)
    assert.equal(requests.length, 2)
    assert.equal(result.actions.length, 3)
  })

  it('falls back cleanly for JEV failure codes, invalid responses, uncertain scores, egress blocks, and thrown errors', async t => {
    const root = createRepo(t)
    writeFileSync(path.join(root, 'item.ts'), 'hello\n', 'utf8')
    const backend = makeBackend(async () => [
      { path: 'item.ts', line: 1, text: 'hello' },
    ])

    // 1. Default evaluateJudgment (via mockState) returning ok: false
    const unconfigured = await runCodeSearch(
      { query: 'alpha', root, allowSend: true },
      { backend },
    )
    assert.equal(unconfigured.strategy, 'fallback')
    assert.equal(unconfigured.fallbackReason, 'unconfigured')

    // 2. Invalid answer probabilities (non-noul / NaN / out-of-range)
    const invalidResp = await runCodeSearch(
      { query: 'alpha', root, allowSend: true },
      {
        backend,
        evaluate: async () =>
          ({
            ok: true,
            status: 'ok',
            answers: {
              action_1: {
                type: 'choice',
                choice: 'yes',
                confidence: 1,
                probabilities: { yes: 1 },
              },
            },
          }) as unknown as Awaited<ReturnType<EvaluateJudgment>>,
      },
    )
    assert.equal(invalidResp.fallbackReason, 'invalid-response')

    const outOfRangeResp = await runCodeSearch(
      { query: 'alpha', root, allowSend: true },
      {
        backend,
        evaluate: async () =>
          ({
            ok: true,
            status: 'ok',
            answers: { action_1: { type: 'noul', probability: 1.5 } },
          }) as unknown as Awaited<ReturnType<EvaluateJudgment>>,
      },
    )
    assert.equal(outOfRangeResp.fallbackReason, 'invalid-response')

    // 3. Uncertain (all probabilities below threshold 0.7)
    const uncertain = await runCodeSearch(
      { query: 'alpha', root, allowSend: true },
      {
        backend,
        evaluate: async () =>
          ({
            ok: true,
            status: 'ok',
            answers: { action_1: { type: 'noul', probability: 0.4 } },
          }) as unknown as Awaited<ReturnType<EvaluateJudgment>>,
      },
    )
    assert.equal(uncertain.fallbackReason, 'uncertain')

    // 4. Egress rejection due to secret-like token constructed dynamically
    const syntheticToken = ['sktsec', 'm9p2q7r4x8z1k3v6w5n0y2b7'].join('_')
    const egressBlocked = await runCodeSearch(
      { query: `alpha ${syntheticToken}`, root, allowSend: true },
      { backend },
    )
    assert.equal(egressBlocked.fallbackReason, 'privacy-rejected')

    // 5. JudgmentError('invalid_request') thrown by evaluate
    const invalidReq = await runCodeSearch(
      { query: 'alpha', root, allowSend: true },
      {
        backend,
        evaluate: async () => {
          throw new JudgmentError('invalid_request')
        },
      },
    )
    assert.equal(invalidReq.fallbackReason, 'privacy-rejected')

    // 6. Generic error thrown by evaluate
    const unavailable = await runCodeSearch(
      { query: 'alpha', root, allowSend: true },
      {
        backend,
        evaluate: async () => {
          throw new Error('network down')
        },
      },
    )
    assert.equal(unavailable.fallbackReason, 'provider-unavailable')
  })

  it('reports partial, error, and evidence-validation-failed outcomes', async t => {
    const root = createRepo(t)
    writeFileSync(path.join(root, 'good.ts'), 'alpha match\n', 'utf8')

    // Partial: one search succeeds, another throws
    const partial = await runCodeSearch(
      { query: 'alpha beta', root, allowSend: false },
      {
        backend: makeBackend(async action => {
          if (action.id === 'grep_1') {
            return [{ path: 'good.ts', line: 1, text: 'alpha match' }]
          }
          throw new Error('grep failed')
        }),
      },
    )
    assert.equal(partial.status, 'partial')
    assert.ok(partial.errors.some(err => err.startsWith('search-failed:')))
    assert.equal(partial.evidence.length, 1)

    // Error: all searches fail
    const allFailed = await runCodeSearch(
      { query: 'alpha', root, allowSend: false },
      {
        backend: makeBackend(async () => {
          throw new Error('boom')
        }),
      },
    )
    assert.equal(allFailed.status, 'error')
    assert.deepEqual(allFailed.errors, ['search-failed:grep_1'])

    // Evidence validation failed (nonexistent root causes realpath to reject)
    const missingRoot = path.join(root, 'does-not-exist')
    const validationFailed = await runCodeSearch(
      { query: 'alpha', root: missingRoot, allowSend: false },
      {
        backend: makeBackend(async () => [
          { path: 'good.ts', line: 1, text: 'alpha match' },
        ]),
      },
    )
    assert.equal(validationFailed.status, 'error')
    assert.deepEqual(validationFailed.errors, ['evidence-validation-failed'])
  })

  it('handles pre-aborted signals, mid-evaluate aborts, mid-search aborts, and deadline timeouts', async t => {
    const root = createRepo(t)

    // 1. Pre-aborted signal
    const preAborted = new AbortController()
    preAborted.abort('cancelled-early')
    const preResult = await runCodeSearch(
      { query: 'alpha', root, allowSend: false, signal: preAborted.signal },
      { backend: makeBackend(async () => []) },
    )
    assert.equal(preResult.status, 'aborted')
    assert.equal(preResult.rounds, 0)

    // 1b. Signal aborts synchronously inside evaluate() before withSignal attaches listener
    const syncAbort = new AbortController()
    const syncAbortResult = await runCodeSearch(
      { query: 'alpha', root, allowSend: true, signal: syncAbort.signal },
      {
        backend: makeBackend(async () => []),
        evaluate: () => {
          syncAbort.abort('sync-eval-abort')
          return new Promise(() => {})
        },
      },
    )
    assert.equal(syncAbortResult.status, 'aborted')
    assert.equal(syncAbortResult.fallbackReason, 'aborted')

    // 2. Abort while evaluate is pending (and backend checks signal)
    const evalAbort = new AbortController()
    const evalResult = await runCodeSearch(
      { query: 'alpha', root, allowSend: true, signal: evalAbort.signal },
      {
        backend: makeBackend(async () => []),
        evaluate: () =>
          new Promise(() => {
            setImmediate(() => evalAbort.abort('eval-abort'))
          }),
      },
    )
    assert.equal(evalResult.status, 'aborted')
    assert.equal(evalResult.fallbackReason, 'aborted')

    // 3. Abort while backend.search is pending
    const searchAbort = new AbortController()
    const searchResult = await runCodeSearch(
      {
        query: 'alpha beta',
        root,
        allowSend: false,
        signal: searchAbort.signal,
      },
      {
        backend: makeBackend(
          () =>
            new Promise(() => {
              setImmediate(() => searchAbort.abort('search-abort'))
            }),
        ),
      },
    )
    assert.equal(searchResult.status, 'aborted')
    assert.deepEqual(searchResult.errors, ['search-aborted'])

    // 4. Deadline timeout using mock timers
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const searchPromise = runCodeSearch(
      { query: 'alpha', root, allowSend: false },
      {
        backend: makeBackend(
          () =>
            new Promise(() => {
              // Never settles until deadline aborts
            }),
        ),
      },
    )
    // Allow microtasks up to backend.search call, then advance past 30_000ms deadline
    await Promise.resolve()
    t.mock.timers.tick(30_000)
    const timedOutResult = await searchPromise
    assert.equal(timedOutResult.status, 'timed_out')
    assert.deepEqual(timedOutResult.errors, ['search-aborted'])
  })
})
