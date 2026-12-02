import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  JudgmentError,
  sanitizeJudgmentRequestId,
} from '../../../../../.vowen/scripts/ai/typed-judgment/errors.mts'

describe('typed-judgment errors', () => {
  it('constructs JudgmentError with defaults and optional metadata', () => {
    const basic = new JudgmentError('invalid_request')
    assert.ok(basic instanceof Error)
    assert.equal(basic.name, 'JudgmentError')
    assert.equal(basic.code, 'invalid_request')
    assert.equal(basic.message, 'invalid_request')
    assert.equal(basic.dispatchStarted, undefined)
    assert.equal(basic.requestId, undefined)
    assert.equal(basic.retryAfterMs, undefined)

    const detailed = new JudgmentError('provider_unavailable', {
      dispatchStarted: false,
      requestId: 'req_123',
      retryAfterMs: 5000,
    })
    assert.equal(detailed.code, 'provider_unavailable')
    assert.equal(detailed.dispatchStarted, false)
    assert.equal(detailed.requestId, 'req_123')
    assert.equal(detailed.retryAfterMs, 5000)
  })

  it('sanitizes request IDs within bounds and allowed character set', () => {
    assert.equal(sanitizeJudgmentRequestId(null), undefined)
    assert.equal(sanitizeJudgmentRequestId(undefined), undefined)
    assert.equal(sanitizeJudgmentRequestId(''), undefined)
    assert.equal(sanitizeJudgmentRequestId('req with spaces'), undefined)
    assert.equal(sanitizeJudgmentRequestId('req/slash'), undefined)
    assert.equal(sanitizeJudgmentRequestId('req_1.a:b-C'), 'req_1.a:b-C')

    const exact = 'a'.repeat(128)
    assert.equal(sanitizeJudgmentRequestId(exact), exact)
    assert.equal(sanitizeJudgmentRequestId(`${exact}!extra`), exact)
  })
})
