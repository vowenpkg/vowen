import assert from 'node:assert/strict'
import test from 'node:test'

import {
  isPackRef,
  packTemplateSha,
} from '../../../../.vowen/scripts/pack/ref.mts'

const VALID_SHA = '0123456789abcdef0123456789abcdef01234567'

test('packTemplateSha extracts full 40-char lowercase hex sha', () => {
  assert.equal(packTemplateSha(VALID_SHA), VALID_SHA)
  assert.equal(packTemplateSha('a'.repeat(40)), 'a'.repeat(40))
})

test('packTemplateSha returns undefined for invalid refs', () => {
  assert.equal(packTemplateSha(''), undefined)
  assert.equal(packTemplateSha(VALID_SHA.slice(0, 39)), undefined)
  assert.equal(packTemplateSha(`${VALID_SHA}0`), undefined)
  assert.equal(packTemplateSha(VALID_SHA.toUpperCase()), undefined)
  assert.equal(packTemplateSha(`g${VALID_SHA.slice(1)}`), undefined)
  assert.equal(packTemplateSha(` ${VALID_SHA}`), undefined)
  assert.equal(packTemplateSha(`${VALID_SHA}\n`), undefined)
})

test('isPackRef validates full pack source shas', () => {
  assert.equal(isPackRef(VALID_SHA), true)
  assert.equal(isPackRef(''), false)
  assert.equal(isPackRef(VALID_SHA.slice(0, 7)), false)
  assert.equal(isPackRef(VALID_SHA.toUpperCase()), false)
})
