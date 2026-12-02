import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { after, describe, it } from 'node:test'

import { commentCandidateToFinding as realCommentCandidateToFinding } from '../../../../.vowen/scripts/scanning-quality/comment-findings.mts'

const MOCK_KEY = Symbol.for('vowen.test.commentReviewPolicyMocks')
const mockState = {
  candidateOverride: null as
    | ((
        candidate: Parameters<typeof realCommentCandidateToFinding>[0],
      ) => unknown)
    | null,
  errors: [] as string[],
  realCommentCandidateToFinding,
  runMainCalls: [] as Array<{
    fn: () => number
    meta: { describe: string; help: string; json: string }
  }>,
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:policy-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:policy-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.commentReviewPolicyMocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    if (url === 'mock:policy-utils') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.commentReviewPolicyMocks')]
          export function getDefaultLogger() {
            return { error: message => state.errors.push(message) }
          }
        `,
      }
    }
    if (url === 'mock:policy-comment-findings') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.commentReviewPolicyMocks')]
          export function commentCandidateToFinding(candidate) {
            if (state.candidateOverride) {
              return state.candidateOverride(candidate)
            }
            return state.realCommentCandidateToFinding(candidate)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/comment-review-policy-is-enforced.mts',
      )
    ) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:policy-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:policy-run-main' }
      }
      if (specifier === './_shared/utils.mts') {
        return { shortCircuit: true, url: 'mock:policy-utils' }
      }
      if (specifier === '../scanning-quality/comment-findings.mts') {
        return { shortCircuit: true, url: 'mock:policy-comment-findings' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { commentReviewPolicyFindings, main } =
  await import('../../../../.vowen/scripts/check/comment-review-policy-is-enforced.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
})

describe('comment-review-policy-is-enforced', () => {
  it('returns no findings and exits 0 when the real policy rejects unverified and redundant candidates', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

    assert.deepEqual(commentReviewPolicyFindings(), [])
    assert.equal(main(), 0)
    assert.equal(mockState.runMainCalls[0]!.fn(), 0)
    assert.deepEqual(mockState.errors, [])
  })

  it('reports findings via logger.error and returns 1 when policy enforcement regresses', t => {
    t.after(() => {
      mockState.candidateOverride = null
      mockState.errors.length = 0
    })

    mockState.candidateOverride = () => ({
      file: 'fixture.ts',
      issue: 'regression',
      line: 1,
      severity: 'low',
    })

    assert.deepEqual(commentReviewPolicyFindings(), [
      'unverified comment candidates can become quality findings',
      'comment redundancy can become a quality finding',
    ])
    assert.equal(main(), 1)
    assert.deepEqual(mockState.errors, [
      'unverified comment candidates can become quality findings',
      'comment redundancy can become a quality finding',
    ])
  })
})
