import assert from 'node:assert/strict'
import test from 'node:test'

import { integrityValue } from '../../../../.vowen/scripts/external-tools/integrity.mts'

test('integrityValue returns bare string integrity as-is', () => {
  assert.equal(integrityValue('sha512-abc123=='), 'sha512-abc123==')
})

test('integrityValue extracts value from provenance object', () => {
  assert.equal(
    integrityValue({
      value: 'sha512-prov==',
      src: 'https://example.invalid/asset.tgz',
      date: '2026-11-29',
    }),
    'sha512-prov==',
  )
})

test('integrityValue returns undefined when integrity is absent', () => {
  assert.equal(integrityValue(undefined), undefined)
})
