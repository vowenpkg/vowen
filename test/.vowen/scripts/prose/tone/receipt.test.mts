import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { toneReceiptContainsDraft } from '../../../../../.vowen/scripts/prose/tone/receipt.mts'

describe('prose tone receipt', () => {
  it('checks whether serialized receipt contains a non-empty draft string', () => {
    const receipt = {
      digest: 'abc123',
      nested: { note: 'secret draft text' },
      status: 'advisory',
    }

    assert.equal(toneReceiptContainsDraft(receipt, ''), false)
    assert.equal(toneReceiptContainsDraft(receipt, 'secret draft text'), true)
    assert.equal(toneReceiptContainsDraft(receipt, 'not present'), false)
  })
})
