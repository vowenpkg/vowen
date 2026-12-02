import assert from 'node:assert/strict'
import test from 'node:test'

import { Type } from '@sinclair/typebox'

import { orderSchemaValidationErrors } from '../../../../.vowen/scripts/lib/schema-error-order.mts'

import type { TSchema } from '@sinclair/typebox'

interface TestError {
  id: string
  schemaPath: string
}

test('orderSchemaValidationErrors returns empty array for empty input', () => {
  const schema = Type.Object({ a: Type.String(), b: Type.Number() })
  assert.deepEqual(orderSchemaValidationErrors(schema, []), [])
})

test('orderSchemaValidationErrors sorts known errors by schema property order and preserves ties', () => {
  const schema = Type.Object({
    first: Type.String(),
    second: Type.Object({
      alpha: Type.String(),
      beta: Type.Number({ minimum: 0 }),
    }),
    third: Type.Boolean(),
  })

  const errors: TestError[] = [
    { id: 'third', schemaPath: '#/properties/third/type' },
    { id: 'beta-1', schemaPath: '#/properties/second/properties/beta/type' },
    { id: 'second-root', schemaPath: '#/properties/second/type' },
    { id: 'beta-2', schemaPath: '#/properties/second/properties/beta/minimum' },
    {
      id: 'beta-tie',
      schemaPath: '#/properties/second/properties/beta/minimum',
    },
    { id: 'first', schemaPath: '#/properties/first/type' },
    { id: 'alpha', schemaPath: '#/properties/second/properties/alpha/type' },
    { id: 'root', schemaPath: '#' },
  ]

  const ordered = orderSchemaValidationErrors(schema, errors)
  assert.deepEqual(
    ordered.map(error => error.id),
    [
      'root',
      'first',
      'second-root',
      'alpha',
      'beta-2',
      'beta-tie',
      'beta-1',
      'third',
    ],
  )
})

test('orderSchemaValidationErrors decodes ~0 and ~1 JSON pointer escapes', () => {
  const schema = Type.Object({
    'a/b': Type.String(),
    'c~d': Type.Number(),
    '~1': Type.Boolean(),
  })

  const errors: TestError[] = [
    { id: 'tilde-one', schemaPath: '#/properties/~01/type' },
    { id: 'tilde', schemaPath: '#/properties/c~0d/type' },
    { id: 'slash', schemaPath: '#/properties/a~1b/type' },
  ]

  const ordered = orderSchemaValidationErrors(schema, errors)
  assert.deepEqual(
    ordered.map(error => error.id),
    ['slash', 'tilde', 'tilde-one'],
  )
})

test('orderSchemaValidationErrors handles tuple/array indices in schema', () => {
  const schema = Type.Tuple([Type.String(), Type.Number(), Type.Boolean()])

  const errors: TestError[] = [
    { id: 'idx-2', schemaPath: '#/items/2/type' },
    { id: 'idx-0', schemaPath: '#/items/0/type' },
    { id: 'idx-1', schemaPath: '#/items/1/type' },
  ]

  const ordered = orderSchemaValidationErrors(schema, errors)
  assert.deepEqual(
    ordered.map(error => error.id),
    ['idx-0', 'idx-1', 'idx-2'],
  )
})

test('orderSchemaValidationErrors leaves unknown schemaPaths as run boundaries', () => {
  const schema = Type.Object({
    a: Type.String(),
    b: Type.Number(),
    items: Type.Tuple([Type.String()]),
  })

  const errors: TestError[] = [
    // Leading unknown run
    { id: 'u-bad-prefix', schemaPath: '/not/hash' },
    // First known run
    { id: 'b1', schemaPath: '#/properties/b/type' },
    { id: 'a1', schemaPath: '#/properties/a/type' },
    // Boundary unknown: out-of-bounds array index
    { id: 'u-oob', schemaPath: '#/properties/items/items/5/type' },
    // Boundary unknown: leading zero array index
    { id: 'u-leading-zero', schemaPath: '#/properties/items/items/01' },
    // Boundary unknown: empty segment
    { id: 'u-empty-seg', schemaPath: '#/properties/items/items//type' },
    // Boundary unknown: non-digit segment on array
    { id: 'u-non-digit-low', schemaPath: '#/properties/items/items/-1' },
    { id: 'u-non-digit-high', schemaPath: '#/properties/items/items/foo' },
    // Boundary unknown: traversing into primitive
    { id: 'u-primitive', schemaPath: '#/properties/a/type/deeper' },
    // Boundary unknown: missing key
    { id: 'u-missing-key', schemaPath: '#/properties/nonexistent/type' },
    // Second known run
    { id: 'b2', schemaPath: '#/properties/b/type' },
    { id: 'a2', schemaPath: '#/properties/a/type' },
    // Trailing unknown
    { id: 'u-trailing', schemaPath: '' },
  ]

  const ordered = orderSchemaValidationErrors(schema as TSchema, errors)
  assert.deepEqual(
    ordered.map(error => error.id),
    [
      'u-bad-prefix',
      'a1',
      'b1',
      'u-oob',
      'u-leading-zero',
      'u-empty-seg',
      'u-non-digit-low',
      'u-non-digit-high',
      'u-primitive',
      'u-missing-key',
      'a2',
      'b2',
      'u-trailing',
    ],
  )
})
