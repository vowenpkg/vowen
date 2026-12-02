import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const packages = new URL('../../../packages/pasta/packages/', import.meta.url)
const packageFile = (name: string, file = 'index.js') =>
  fileURLToPath(new URL(`${name}/${file}`, packages))
const load = (name: string) => require(packageFile(name))

test('abab replacement preserves the supported Base64 surface', () => {
  const { atob, btoa } = load('abab')
  assert.equal(atob('aGVsbG8='), 'hello')
  assert.equal(btoa('hello'), 'aGVsbG8=')
  assert.equal(atob('!'), undefined)
  assert.equal(btoa('✓'), undefined)
})

test('DataView accessors read internal slots and reject other receivers', () => {
  const view = new DataView(new ArrayBuffer(8), 2, 3)
  assert.equal(load('data-view-buffer')(view).byteLength, 8)
  assert.equal(load('data-view-byte-length')(view), 3)
  assert.equal(load('data-view-byte-offset')(view), 2)
  for (const name of [
    'data-view-buffer',
    'data-view-byte-length',
    'data-view-byte-offset',
  ]) {
    assert.throws(() => load(name)({}), TypeError)
  }
})

test('es-to-primitive replacement honors hints and Symbol.toPrimitive', () => {
  const toPrimitive = load('es-to-primitive')
  const value = {
    valueOf: () => 7,
    toString: () => 'seven',
  }
  assert.equal(toPrimitive(value, Number), 7)
  assert.equal(toPrimitive(value, String), 'seven')
  assert.equal(
    toPrimitive({ [Symbol.toPrimitive]: hint => hint }, String),
    'string',
  )
  assert.throws(
    () => toPrimitive({ [Symbol.toPrimitive]: () => ({}) }),
    TypeError,
  )
})

test('es6-object-assign replacement copies enumerable own properties', () => {
  const { assign, polyfill } = load('es6-object-assign')
  const target = { kept: true }
  const source = Object.defineProperty({ copied: 1 }, 'hidden', {
    enumerable: false,
    value: 2,
  })
  assert.equal(assign(target, source), target)
  assert.deepEqual(target, { kept: true, copied: 1 })
  assert.equal(polyfill(), undefined)
})

test('is-async-function distinguishes async callables from ordinary values', () => {
  const isAsyncFunction = load('is-async-function')
  assert.equal(
    isAsyncFunction(async () => {}),
    true,
  )
  assert.equal(
    isAsyncFunction(async function named() {}),
    true,
  )
  assert.equal(
    isAsyncFunction(() => {}),
    false,
  )
  assert.equal(isAsyncFunction(null), false)
})

test('is-data-view checks the DataView internal slot', () => {
  const isDataView = load('is-data-view')
  assert.equal(isDataView(new DataView(new ArrayBuffer(1))), true)
  assert.equal(isDataView(new Uint8Array(1)), false)
  assert.equal(isDataView({}), false)
})

test('own-keys replacement includes symbols and non-enumerable keys', () => {
  const ownKeys = load('own-keys')
  const symbol = Symbol('key')
  const value = Object.defineProperty({ visible: true }, 'hidden', {
    enumerable: false,
    value: true,
  })
  value[symbol] = true
  assert.deepEqual(ownKeys(value), ['visible', 'hidden', symbol])
})

test('stop-iteration-iterator reports runtimes without StopIteration', () => {
  const getIterator = load('stop-iteration-iterator')
  if (typeof globalThis.StopIteration === 'object') {
    return
  }
  assert.throws(() => getIterator({ next() {} }), SyntaxError)
})

test('@hyrious/bun.lockb replacement rejects malformed lockfile bytes', () => {
  const { parse } = require(packageFile('@hyrious/bun.lockb', 'index.cjs')) as {
    parse: (input: Uint8Array) => string
  }
  assert.throws(() => parse(Buffer.alloc(64)), /invalid lockfile/)
})
