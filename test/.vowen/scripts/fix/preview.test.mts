import assert from 'node:assert/strict'
import test from 'node:test'

import { findRepoFixPreviewInitializer } from '../../../../.vowen/scripts/fix/preview.mts'

test('findRepoFixPreviewInitializer returns undefined when fixPreview export is absent', () => {
  assert.equal(findRepoFixPreviewInitializer([]), undefined)
  assert.equal(
    findRepoFixPreviewInitializer([
      null,
      { type: 'VariableDeclaration', declarations: [] },
      { type: 'ExportNamedDeclaration', declaration: null },
      {
        type: 'ExportNamedDeclaration',
        declaration: {
          type: 'FunctionDeclaration',
          id: { name: 'fixPreview' },
        },
      },
      {
        type: 'ExportNamedDeclaration',
        declaration: { type: 'VariableDeclaration', declarations: null },
      },
      {
        type: 'ExportNamedDeclaration',
        declaration: {
          type: 'VariableDeclaration',
          declarations: [
            {
              id: { type: 'ObjectPattern' },
              init: { type: 'Literal', value: 1 },
            },
            {
              id: { type: 'Identifier', name: 'other' },
              init: { type: 'Literal', value: 2 },
            },
          ],
        },
      },
    ]),
    undefined,
  )
})

test('findRepoFixPreviewInitializer evaluates static literal objects and arrays', () => {
  const result = findRepoFixPreviewInitializer([
    {
      type: 'ExportNamedDeclaration',
      declaration: {
        type: 'VariableDeclaration',
        declarations: [
          {
            id: { type: 'Identifier', name: 'fixPreview' },
            init: {
              type: 'ObjectExpression',
              properties: [
                {
                  type: 'Property',
                  kind: 'init',
                  computed: false,
                  method: false,
                  shorthand: false,
                  key: { type: 'Identifier', name: 'domain' },
                  value: { type: 'Literal', value: 'fix' },
                },
                {
                  type: 'Property',
                  kind: 'init',
                  computed: false,
                  method: false,
                  shorthand: false,
                  key: { type: 'Literal', value: 'steps' },
                  value: {
                    type: 'ArrayExpression',
                    elements: [
                      { type: 'Literal', value: 'repair' },
                      { type: 'Literal', value: 2 },
                      { type: 'Literal', value: true },
                    ],
                  },
                },
              ],
            },
          },
        ],
      },
    },
  ]) as Record<string, unknown>

  assert.equal(Object.getPrototypeOf(result), null)
  assert.deepEqual({ ...result }, { domain: 'fix', steps: ['repair', 2, true] })
})

test('findRepoFixPreviewInitializer rejects non-static AST nodes and invalid properties', () => {
  const wrap = (init: unknown) => [
    {
      type: 'ExportNamedDeclaration',
      declaration: {
        type: 'VariableDeclaration',
        declarations: [
          { id: { type: 'Identifier', name: 'fixPreview' }, init },
        ],
      },
    },
  ]

  const invalidInits: unknown[] = [
    undefined,
    { type: 'CallExpression' },
    { type: 'ArrayExpression', elements: null },
    { type: 'ArrayExpression', elements: [{ type: 'Identifier', name: 'x' }] },
    { type: 'ObjectExpression', properties: null },
    { type: 'ObjectExpression', properties: [{ type: 'SpreadElement' }] },
    {
      type: 'ObjectExpression',
      properties: [
        {
          type: 'Property',
          kind: 'get',
          computed: false,
          method: false,
          shorthand: false,
          key: { type: 'Identifier', name: 'a' },
          value: { type: 'Literal', value: 'x' },
        },
      ],
    },
    {
      type: 'ObjectExpression',
      properties: [
        {
          type: 'Property',
          kind: 'init',
          computed: true,
          method: false,
          shorthand: false,
          key: { type: 'Identifier', name: 'a' },
          value: { type: 'Literal', value: 'x' },
        },
      ],
    },
    {
      type: 'ObjectExpression',
      properties: [
        {
          type: 'Property',
          kind: 'init',
          computed: false,
          method: true,
          shorthand: false,
          key: { type: 'Identifier', name: 'a' },
          value: { type: 'Literal', value: 'x' },
        },
      ],
    },
    {
      type: 'ObjectExpression',
      properties: [
        {
          type: 'Property',
          kind: 'init',
          computed: false,
          method: false,
          shorthand: true,
          key: { type: 'Identifier', name: 'a' },
          value: { type: 'Literal', value: 'x' },
        },
      ],
    },
    {
      type: 'ObjectExpression',
      properties: [
        {
          type: 'Property',
          kind: 'init',
          computed: false,
          method: false,
          shorthand: false,
          key: { type: 'Literal', value: 123 },
          value: { type: 'Literal', value: 'x' },
        },
      ],
    },
    {
      type: 'ObjectExpression',
      properties: [
        {
          type: 'Property',
          kind: 'init',
          computed: false,
          method: false,
          shorthand: false,
          key: { type: 'Identifier', name: 'dup' },
          value: { type: 'Literal', value: 'a' },
        },
        {
          type: 'Property',
          kind: 'init',
          computed: false,
          method: false,
          shorthand: false,
          key: { type: 'Literal', value: 'dup' },
          value: { type: 'Literal', value: 'b' },
        },
      ],
    },
  ]

  for (const init of invalidInits) {
    assert.throws(
      () => findRepoFixPreviewInitializer(wrap(init)),
      /Repository repair preview is invalid/,
    )
  }
})
