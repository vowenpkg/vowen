import assert from 'node:assert/strict'
import test from 'node:test'

import { parseRemoteJson } from '../../../../../../.vowen/scripts/ci/remote/variables/parse-json.mts'

const MAX_JSON_BYTES = 10 * 1024 * 1024

test('parseRemoteJson parses valid JSON values within size limit', () => {
  assert.deepEqual(parseRemoteJson('{"name":"APPLE_ID","value":"abc"}'), {
    name: 'APPLE_ID',
    value: 'abc',
  })
  assert.deepEqual(parseRemoteJson('[{"name":"A"},{"name":"B"}]'), [
    { name: 'A' },
    { name: 'B' },
  ])
  assert.equal(parseRemoteJson('null'), null)
  assert.equal(parseRemoteJson('42'), 42)
})

test('parseRemoteJson accepts exact 10 MiB payload and rejects larger payloads', () => {
  const exactPayload = `"${'a'.repeat(MAX_JSON_BYTES - 2)}"`
  assert.equal(
    (parseRemoteJson(exactPayload) as string).length,
    MAX_JSON_BYTES - 2,
  )

  const oversizedAscii = `"${'a'.repeat(MAX_JSON_BYTES - 1)}"`
  assert.throws(
    () => parseRemoteJson(oversizedAscii),
    /JSON string exceeds maximum size limit/,
  )

  // Multi-byte UTF-8 string whose character count is below 10M but byteLength exceeds 10 MiB.
  const multiByte = 'é'.repeat(MAX_JSON_BYTES / 2 + 1)
  assert.throws(
    () => parseRemoteJson(multiByte),
    /JSON string exceeds maximum size limit/,
  )
})

test('parseRemoteJson rejects prototype pollution keys', () => {
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    assert.throws(
      () => parseRemoteJson(`{"${key}":{"polluted":true}}`),
      /Failed to parse JSON: .*potentially malicious prototype pollution keys/,
    )
  }

  // Nested dangerous key inside an array is also caught.
  assert.throws(
    () => parseRemoteJson('[{"nested":{"constructor":"x"}}]'),
    /Failed to parse JSON: .*potentially malicious prototype pollution keys/,
  )
})

test('parseRemoteJson wraps syntax errors from JSON.parse', () => {
  assert.throws(
    () => parseRemoteJson('{not-valid-json'),
    /Failed to parse JSON:/,
  )
  assert.throws(() => parseRemoteJson(''), /Failed to parse JSON:/)
})
