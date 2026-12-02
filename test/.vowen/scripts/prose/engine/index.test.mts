import assert from 'node:assert/strict'
import test from 'node:test'

import {
  PROSE_CHECKER_VERSION,
  createProsePolicyReport,
  evaluateProseReply,
  parseProseReplyEnvelope,
  serializeProseJson,
  serializeProsePolicyReport,
} from '../../../../../.vowen/scripts/prose/engine/index.mts'

test('prose engine index re-exports all engine helpers and constants', () => {
  assert.equal(typeof PROSE_CHECKER_VERSION, 'string')
  assert.equal(typeof evaluateProseReply, 'function')
  assert.equal(typeof createProsePolicyReport, 'function')
  assert.equal(typeof serializeProsePolicyReport, 'function')
  assert.equal(typeof serializeProseJson, 'function')
  assert.equal(typeof parseProseReplyEnvelope, 'function')

  const input = parseProseReplyEnvelope(
    JSON.stringify({ content: 'Done.', profile: 'final' }),
  )
  const res = evaluateProseReply(input)
  assert.equal(res.exitCode, 0)
  assert.equal(serializeProseJson({ b: 2, a: 1 }), '{"a":1,"b":2}')
  const report = createProsePolicyReport()
  assert.equal(serializeProsePolicyReport(report).endsWith('\n'), true)
})
