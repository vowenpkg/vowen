import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { parseJsonStrict } from '../../../../.vowen/scripts/json/parse.mts'

describe('json/parse', () => {
  it('parses valid JSON values', () => {
    assert.deepEqual(
      parseJsonStrict<{ a: number; b: string[] }>('{"a":1,"b":["x"]}'),
      {
        a: 1,
        b: ['x'],
      },
    )
    assert.equal(parseJsonStrict<number>('42'), 42)
    assert.equal(parseJsonStrict<null>('null'), null)
  })

  it('rejects JSON exceeding maxSize in UTF-8 bytes', () => {
    assert.throws(
      () => parseJsonStrict('"é"', { maxSize: 3 }),
      /JSON string exceeds maximum size limit/,
    )
    assert.equal(parseJsonStrict('"é"', { maxSize: 4 }), 'é')
  })

  it('rejects prototype pollution keys by default', () => {
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      assert.throws(
        () => parseJsonStrict(`{"${key}":{"polluted":true}}`),
        /Failed to parse JSON: .*JSON contains potentially malicious prototype pollution keys/,
      )
      assert.throws(
        () => parseJsonStrict(`{"nested":{"${key}":1}}`),
        /Failed to parse JSON: .*JSON contains potentially malicious prototype pollution keys/,
      )
    }
  })

  it('allows prototype keys when allowPrototype is true', () => {
    const parsed = parseJsonStrict<Record<string, unknown>>(
      '{"constructor":{"ok":true},"prototype":{"ok":true}}',
      { allowPrototype: true },
    )
    assert.deepEqual(parsed.constructor, { ok: true })
    assert.deepEqual(parsed.prototype, { ok: true })
  })

  it('wraps JSON syntax errors', () => {
    assert.throws(() => parseJsonStrict('{invalid'), /Failed to parse JSON:/)
  })
})
