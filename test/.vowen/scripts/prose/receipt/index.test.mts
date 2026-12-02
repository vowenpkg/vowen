import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import * as contract from '../../../../../.vowen/scripts/prose/receipt/contract.mts'
import * as receiptIndex from '../../../../../.vowen/scripts/prose/receipt/index.mts'

describe('prose receipt index barrel', () => {
  it('re-exports the receipt contract runtime API', () => {
    assert.equal(
      receiptIndex.PROSE_RECEIPT_SCHEMA_VERSION,
      contract.PROSE_RECEIPT_SCHEMA_VERSION,
    )
    assert.equal(
      receiptIndex.PROSE_RESULT_STATUSES,
      contract.PROSE_RESULT_STATUSES,
    )
    assert.equal(receiptIndex.createProseReceipt, contract.createProseReceipt)
    assert.equal(
      receiptIndex.serializeProseReceipt,
      contract.serializeProseReceipt,
    )
    assert.equal(receiptIndex.sha256ProseDigest, contract.sha256ProseDigest)

    const digest = receiptIndex.sha256ProseDigest('hello')
    assert.match(digest, /^sha256:[0-9a-f]{64}$/)
  })
})
