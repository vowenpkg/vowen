import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { decideReview as realDecideReview } from '../../../../.vowen/scripts/ai/review/jev/policy.mts'
import type { ReviewDecision } from '../../../../.vowen/scripts/ai/review/jev/policy.mts'

const REPO_ROOT_DEFAULT = fileURLToPath(new URL('../../../..', import.meta.url))
const TARGET_PATH = path.join(
  REPO_ROOT_DEFAULT,
  '.vowen/scripts/check/jev-review-policy-is-enforced.mts',
)
const TARGET_URL = pathToFileURL(TARGET_PATH).href
const POLICY_URL = pathToFileURL(
  path.join(REPO_ROOT_DEFAULT, '.vowen/scripts/ai/review/jev/policy.mts'),
).href

type DecideReviewFn = typeof realDecideReview

const MOCK_KEY = Symbol.for('vowen.test.jevReviewPolicyMocks')
const mockState = {
  decideReview: realDecideReview as DecideReviewFn,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:jev-policy') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export * from ${JSON.stringify(POLICY_URL)}
          const key = Symbol.for('vowen.test.jevReviewPolicyMocks')
          export function decideReview(answers, corroboration) {
            return globalThis[key].decideReview(answers, corroboration)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === TARGET_URL &&
      specifier === '../ai/review/jev/policy.mts'
    ) {
      return { shortCircuit: true, url: 'mock:jev-policy' }
    }
    return nextResolve(specifier, context)
  },
})

const { jevReviewPolicyFindings, main } =
  await import('../../../../.vowen/scripts/check/jev-review-policy-is-enforced.mts')

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

describe('jev-review-policy-is-enforced', () => {
  it('passes against the real decideReview policy and returns 0 from main()', t => {
    const stderrChunks: string[] = []
    t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
      stderrChunks.push(String(chunk))
      return true
    })

    mockState.decideReview = realDecideReview
    assert.deepEqual(jevReviewPolicyFindings(), [])
    assert.equal(main(), 0)
    assert.equal(stderrChunks.length, 0)
  })

  it('reports uncorroborated block and missing corroborated block findings and returns 1', t => {
    const stderrChunks: string[] = []
    t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
      stderrChunks.push(String(chunk))
      return true
    })
    t.after(() => {
      mockState.decideReview = realDecideReview
    })

    mockState.decideReview = (_answers, corroboration): ReviewDecision => ({
      notes: [],
      verdict: Object.keys(corroboration).length === 0 ? 'block' : 'merge',
    })

    assert.deepEqual(jevReviewPolicyFindings(), [
      'an uncorroborated critical result can block',
      'a corroborated critical result does not block',
    ])
    assert.equal(main(), 1)
    const stderr = stderrChunks.join('')
    assert.match(stderr, /an uncorroborated critical result can block/)
    assert.match(stderr, /a corroborated critical result does not block/)
  })

  it('executes the CLI entrypoint via isMainModule', () => {
    const res = spawnSync(process.execPath, [TARGET_PATH], {
      encoding: 'utf8',
    })
    assert.equal(res.status, 0, res.stderr)
  })
})
