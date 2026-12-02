import assert from 'node:assert/strict'
import test from 'node:test'

import {
  INVENTORY_BOUNDS,
  inventoryOwnValue,
  OMITTED,
  REDACTED,
  redactContext,
  redactInventoryBounded,
} from '../../../../../../../.vowen/scripts/registry/npm/account/inventory/redaction.mts'

function syntheticNpmToken(): string {
  return `npm_${'q7w8e9'.repeat(6)}`
}

function syntheticGitHubToken(): string {
  return `ghp_${'1a2b3c'.repeat(6)}`
}

test('inventoryOwnValue reads own data properties safely and ignores accessors/prototypes/traps', () => {
  assert.equal(inventoryOwnValue(null, 'a'), undefined)
  assert.equal(inventoryOwnValue(undefined, 'a'), undefined)
  assert.equal(inventoryOwnValue('str', 'length'), undefined)
  assert.equal(inventoryOwnValue(42, 'toString'), undefined)

  const proto = { inherited: 'from-proto' }
  const obj = Object.create(proto) as Record<string, unknown>
  obj['own'] = 'value'
  Object.defineProperty(obj, 'getter', {
    enumerable: true,
    get() {
      throw new Error('getter must not run')
    },
  })

  assert.equal(inventoryOwnValue(obj, 'own'), 'value')
  assert.equal(inventoryOwnValue(obj, 'inherited'), undefined)
  assert.equal(inventoryOwnValue(obj, 'getter'), undefined)
  assert.equal(inventoryOwnValue(obj, 'missing'), undefined)

  const throwingProxy = new Proxy(
    {},
    {
      getOwnPropertyDescriptor() {
        throw new Error('descriptor trap')
      },
    },
  )
  assert.equal(inventoryOwnValue(throwingProxy, 'any'), undefined)
})

test('redactContext preserves safe primitives, objects, and shared non-circular refs', () => {
  const shared = { ok: true, count: 3, empty: null }
  const input = {
    name: 'alice',
    enabled: false,
    count: 7,
    nanVal: Number.NaN,
    infVal: Number.POSITIVE_INFINITY,
    undefVal: undefined,
    symVal: Symbol('s'),
    fnVal: () => 'ignored',
    nullable: null,
    list: [1, 'two', true, null],
    first: shared,
    second: shared,
  }

  const output = redactContext(input) as Record<string, unknown>
  assert.equal(Object.getPrototypeOf(output), null)
  assert.equal(output['name'], 'alice')
  assert.equal(output['enabled'], false)
  assert.equal(output['count'], 7)
  assert.equal(output['nanVal'], undefined)
  assert.equal(output['infVal'], undefined)
  assert.equal(output['undefVal'], undefined)
  assert.equal(output['symVal'], undefined)
  assert.equal(output['fnVal'], undefined)
  assert.equal(output['nullable'], null)
  assert.deepEqual(output['list'], [1, 'two', true, null])
  assert.deepEqual(output['first'], {
    __proto__: null,
    ok: true,
    count: 3,
    empty: null,
  })
  assert.deepEqual(output['second'], {
    __proto__: null,
    ok: true,
    count: 3,
    empty: null,
  })
})

test('redactInventoryBounded redacts secret keys, secret values, and omitted keys', () => {
  const token = syntheticNpmToken()
  const ghToken = syntheticGitHubToken()
  const input = {
    apiKey: 'v1',
    otp: '123456',
    password: 'pw',
    recoveryCode: 'rc1',
    recoveryCodes: ['rc2'],
    secret: 'sec',
    sessionId: 'sid',
    token: 'tok',
    authBearer: 'b',
    sessionCookie: 'c',
    csrfValue: 'x',
    linkState: 'ls',
    privateKey: 'pk',
    paymentMethod: 'pm',
    creditCard: 'cc',
    downloadUrl: 'https://example.com/dl',
    avatars: { small: 'a.png' },
    chunks: ['c1.js'],
    safeNote: `contains ${token} inside`,
    [ghToken]: 'secret-shaped-key',
    safe: 'ok',
  }

  const result = redactInventoryBounded(input)
  assert.equal(result.truncated, true)
  const record = result.value as Record<string, unknown>
  for (const key of [
    'apiKey',
    'otp',
    'password',
    'recoveryCode',
    'recoveryCodes',
    'secret',
    'sessionId',
    'token',
    'authBearer',
    'sessionCookie',
    'csrfValue',
    'linkState',
    'privateKey',
    'paymentMethod',
    'creditCard',
    'downloadUrl',
  ]) {
    assert.equal(record[key], REDACTED)
  }
  assert.equal(record['avatars'], OMITTED)
  assert.equal(record['chunks'], OMITTED)
  assert.equal(record['safeNote'], REDACTED)
  assert.equal(record[ghToken], undefined)
  assert.equal(record['safe'], 'ok')
})

test('redactInventoryBounded skips accessors, toJSON, invalid keys, inherited keys, and non-index array keys', () => {
  const proto = { inheritedProp: 'skip-me' }
  const obj = Object.create(proto) as Record<string, unknown>
  obj['validKey'] = 'ok'
  obj['toJSON'] = () => ({ leak: true })
  obj['x'.repeat(129)] = 'too-long-key'
  obj['bad$key'] = 'bad-chars'
  Object.defineProperty(obj, 'accessorProp', {
    enumerable: true,
    get() {
      throw new Error('must not invoke getter')
    },
  })

  const arr: unknown[] & { extra?: string } = ['a', 'b']
  arr.extra = 'non-index'
  obj['arr'] = arr

  const result = redactInventoryBounded(obj)
  assert.equal(result.truncated, true)
  const record = result.value as Record<string, unknown>
  assert.equal(record['validKey'], 'ok')
  assert.equal('toJSON' in record, false)
  assert.equal('inheritedProp' in record, false)
  assert.equal('accessorProp' in record, false)
  assert.equal('bad$key' in record, false)
  assert.deepEqual(record['arr'], ['a', 'b'])
})

test('redactInventoryBounded enforces string, key, array, depth, circular, and proxy-error bounds', () => {
  const longString = redactInventoryBounded({
    text: 'a'.repeat(INVENTORY_BOUNDS.string + 1),
  })
  assert.equal(longString.truncated, true)
  assert.equal((longString.value as Record<string, unknown>)['text'], OMITTED)

  const manyKeys: Record<string, number> = {}
  for (let i = 0; i <= INVENTORY_BOUNDS.keys; i += 1) {
    manyKeys[`k${i}`] = i
  }
  const keysResult = redactInventoryBounded(manyKeys)
  assert.equal(keysResult.truncated, true)
  assert.equal(
    Object.keys(keysResult.value as Record<string, unknown>).length,
    INVENTORY_BOUNDS.keys,
  )

  const longArray = Array.from(
    { length: INVENTORY_BOUNDS.array + 5 },
    (_, i) => i,
  )
  const arrayResult = redactInventoryBounded(longArray)
  assert.equal(arrayResult.truncated, true)
  assert.equal((arrayResult.value as unknown[]).length, INVENTORY_BOUNDS.array)

  let deep: Record<string, unknown> = { leaf: 'v' }
  for (let i = 0; i < INVENTORY_BOUNDS.depth + 2; i += 1) {
    deep = { child: deep }
  }
  const deepResult = redactInventoryBounded(deep)
  assert.equal(deepResult.truncated, true)

  const circular: Record<string, unknown> = { ok: 1 }
  circular['self'] = circular
  const circularResult = redactInventoryBounded(circular)
  assert.equal(circularResult.truncated, true)
  assert.equal(
    (circularResult.value as Record<string, unknown>)['self'],
    OMITTED,
  )

  const throwingObj = new Proxy(
    {},
    {
      ownKeys() {
        throw new Error('ownKeys failed')
      },
    },
  )
  const proxyResult = redactInventoryBounded({ bad: throwingObj })
  assert.equal(proxyResult.truncated, true)
  assert.equal((proxyResult.value as Record<string, unknown>)['bad'], OMITTED)
})

test('redactInventoryBounded enforces node and byte-budget bounds', () => {
  // Exceed node limit (4096) via 20 arrays of 250 booleans = 5021 nodes.
  const manyNodes = Array.from({ length: 20 }, () =>
    Array.from({ length: 250 }, () => true),
  )
  const nodeResult = redactInventoryBounded(manyNodes)
  assert.equal(nodeResult.truncated, true)

  // Exceed byte budget inside redactInventoryString & redactInventoryValue.
  const manyStrings = Array.from({ length: 30 }, () => 'z'.repeat(1000))
  const stringBytesResult = redactInventoryBounded(manyStrings)
  assert.equal(stringBytesResult.truncated, true)
  assert.ok((stringBytesResult.value as unknown[]).includes(OMITTED))

  // Trigger byte budget exhaustion right on entry to redactInventoryValue via long property key:
  // 16 + 21 * (22 + 16 + 1028*6) = 130,342 <= 130,944, then 110-char key adds 664 -> 131,006 > 130,944.
  const keyBudgetTrigger: Record<string, unknown> = {}
  for (let i = 0; i < 21; i += 1) {
    keyBudgetTrigger[`k${String(i).padStart(2, '0')}`] = 'x'.repeat(1028)
  }
  const triggerKey = 'z'.repeat(110)
  keyBudgetTrigger[triggerKey] = 'ok'
  const entryLimitResult = redactInventoryBounded(keyBudgetTrigger)
  assert.equal(entryLimitResult.truncated, true)
  assert.equal(
    (entryLimitResult.value as Record<string, unknown>)[triggerKey],
    OMITTED,
  )
})
