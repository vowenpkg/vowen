import test from 'node:test'
import assert from 'node:assert/strict'
import { exactAlias } from '../plugins/exact-alias.mts'
test('exact aliases preserve unrelated package and subpath imports', () => {
  const plugin = exactAlias({ example: '/example.mjs' })
  assert.equal(plugin.resolveId('example'), '/example.mjs')
  assert.equal(plugin.resolveId('example/subpath'), null)
  assert.equal(plugin.resolveId('examples'), null)
  assert.throws(() => exactAlias({ example: 'relative.mjs' }), /absolute/)
})
