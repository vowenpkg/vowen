import assert from 'node:assert/strict'
import test from 'node:test'

import { serializeProseJson } from '../../../../../.vowen/scripts/prose/engine/json.mts'

test('serializeProseJson sorts object keys recursively, omits undefined fields, and handles arrays/primitives', () => {
  assert.equal(serializeProseJson(null), 'null')
  assert.equal(serializeProseJson(42), '42')
  assert.equal(serializeProseJson('hello'), '"hello"')
  assert.equal(serializeProseJson(true), 'true')
  assert.equal(
    serializeProseJson([
      { z: 1, a: 2, omit: undefined },
      { b: { d: 4, c: 3 } },
    ]),
    '[{"a":2,"z":1},{"b":{"c":3,"d":4}}]',
  )
})

test('serializeProseJson throws TypeError for unsupported root values', () => {
  assert.throws(() => serializeProseJson(undefined), {
    message: /Invalid prose JSON/,
    name: 'TypeError',
  })
  assert.throws(() => serializeProseJson(() => {}), TypeError)
  assert.throws(() => serializeProseJson(Symbol('x')), TypeError)
})
