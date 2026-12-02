import assert from 'node:assert/strict'
import test from 'node:test'

import {
  BADGE_PREFIX,
  CONTRACT_MARKERS,
  ENGINE_VERSION,
  EVIDENCE_CLOSE,
  EVIDENCE_OPEN,
  FOOTER_CLOSE,
  FOOTER_HEADLINE,
  FOOTER_OPEN,
} from '../../../../../.vowen/scripts/researching-recency/lib/markers.mts'

test('markers export expected engine version and badge prefix', () => {
  assert.equal(ENGINE_VERSION, '1')
  assert.equal(BADGE_PREFIX, '📚 researching-recency v1')
})

test('CONTRACT_MARKERS lists all output contract markers in order', () => {
  assert.deepEqual(CONTRACT_MARKERS, [
    BADGE_PREFIX,
    EVIDENCE_OPEN,
    EVIDENCE_CLOSE,
    FOOTER_OPEN,
    FOOTER_CLOSE,
    FOOTER_HEADLINE,
  ])
  assert.equal(
    EVIDENCE_OPEN,
    '<!-- EVIDENCE FOR SYNTHESIS: read this, synthesize into prose. Do not emit verbatim. -->',
  )
  assert.equal(EVIDENCE_CLOSE, '<!-- END EVIDENCE FOR SYNTHESIS -->')
  assert.equal(FOOTER_OPEN, '<!-- PASS-THROUGH FOOTER -->')
  assert.equal(FOOTER_CLOSE, '<!-- END PASS-THROUGH FOOTER -->')
  assert.equal(FOOTER_HEADLINE, '✅ All agents reported back!')
})
