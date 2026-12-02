import assert from 'node:assert/strict'
import test from 'node:test'
import { clearRef } from '../../../../src/vowen/wizard/ui.mts'

test('cleanup clears only the node still owned by the ref', () => {
  const node = {}
  const ref = { current: node }
  clearRef(ref, node)
  assert.equal(ref.current, null)
  const replacement = {}
  ref.current = replacement
  clearRef(ref, node)
  assert.equal(ref.current, replacement)
})
