import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  FLAGGED_KINDS,
  classifyInit,
  classifyTypeAnnotation,
  createKindResolver,
  resolveKind,
} from '../../../../../.config/oxlint-plugin/lib/iterable-kind.mts'

import type { AstNode } from '../../../../../.config/oxlint-plugin/lib/rule/types.mts'

function id(name: string, typeName?: string, qualified = false): AstNode {
  return {
    name,
    type: 'Identifier',
    ...(typeName
      ? {
          typeAnnotation: {
            type: 'TSTypeAnnotation',
            typeAnnotation:
              typeName === '[]'
                ? { type: 'TSArrayType' }
                : {
                    type: 'TSTypeReference',
                    typeName: qualified
                      ? { type: 'TSQualifiedName' }
                      : { name: typeName, type: 'Identifier' },
                  },
          },
        }
      : {}),
  }
}

describe('iterable-kind', () => {
  it('classifies TypeScript type annotations', () => {
    assert.equal(classifyTypeAnnotation(undefined), 'unknown')
    assert.equal(
      classifyTypeAnnotation({ type: 'TSTypeAnnotation' }),
      'unknown',
    )
    assert.equal(
      classifyTypeAnnotation({
        type: 'TSTypeAnnotation',
        typeAnnotation: { type: 'TSArrayType' },
      }),
      'array',
    )
    assert.equal(
      classifyTypeAnnotation({
        type: 'TSTypeAnnotation',
        typeAnnotation: {
          type: 'TSTypeReference',
          typeName: { type: 'TSQualifiedName' },
        },
      }),
      'unknown',
    )
    assert.equal(
      classifyTypeAnnotation({
        type: 'TSTypeAnnotation',
        typeAnnotation: { type: 'TSStringKeyword' },
      }),
      'unknown',
    )
    for (const name of ['Set', 'ReadonlySet', 'WeakSet']) {
      assert.equal(classifyTypeAnnotation(id('x', name).typeAnnotation), 'set')
    }
    for (const name of ['Map', 'ReadonlyMap', 'WeakMap']) {
      assert.equal(classifyTypeAnnotation(id('x', name).typeAnnotation), 'map')
    }
    for (const name of ['Iterable', 'AsyncIterable', 'IterableIterator']) {
      assert.equal(
        classifyTypeAnnotation(id('x', name).typeAnnotation),
        'iterable',
      )
    }
    for (const name of ['Array', 'ReadonlyArray']) {
      assert.equal(
        classifyTypeAnnotation(id('x', name).typeAnnotation),
        'array',
      )
    }
    assert.equal(
      classifyTypeAnnotation(id('x', 'Promise').typeAnnotation),
      'unknown',
    )
    assert.equal(FLAGGED_KINDS.has('set'), true)
    assert.equal(FLAGGED_KINDS.has('array'), false)
  })

  it('classifies initializers for arrays, constructors, and calls', () => {
    assert.equal(classifyInit(undefined), 'unknown')
    assert.equal(classifyInit({ type: 'ArrayExpression' }), 'array')
    assert.equal(
      classifyInit({
        callee: { name: 'Set', type: 'Identifier' },
        type: 'NewExpression',
      }),
      'set',
    )
    assert.equal(
      classifyInit({
        callee: { name: 'Map', type: 'Identifier' },
        type: 'NewExpression',
      }),
      'map',
    )
    assert.equal(
      classifyInit({
        callee: { name: 'Array', type: 'Identifier' },
        type: 'NewExpression',
      }),
      'array',
    )
    assert.equal(
      classifyInit({
        callee: { name: 'CustomClass', type: 'Identifier' },
        type: 'NewExpression',
      }),
      'unknown',
    )
    assert.equal(
      classifyInit({
        callee: { type: 'MemberExpression' },
        type: 'NewExpression',
      }),
      'unknown',
    )

    assert.equal(
      classifyInit({
        callee: { name: 'fn', type: 'Identifier' },
        type: 'CallExpression',
      }),
      'unknown',
    )
    assert.equal(
      classifyInit({
        callee: {
          computed: true,
          object: { name: 'x', type: 'Identifier' },
          property: { name: 'map', type: 'Identifier' },
          type: 'MemberExpression',
        },
        type: 'CallExpression',
      }),
      'unknown',
    )
    assert.equal(
      classifyInit({
        callee: {
          computed: false,
          object: { name: 'items', type: 'Identifier' },
          property: { name: 'toSorted', type: 'Identifier' },
          type: 'MemberExpression',
        },
        type: 'CallExpression',
      }),
      'array',
    )
    assert.equal(
      classifyInit({
        callee: {
          computed: false,
          object: { type: 'MemberExpression' },
          property: { name: 'custom', type: 'Identifier' },
          type: 'MemberExpression',
        },
        type: 'CallExpression',
      }),
      'unknown',
    )
    assert.equal(
      classifyInit({
        callee: {
          computed: false,
          object: { name: 'Array', type: 'Identifier' },
          property: { name: 'from', type: 'Identifier' },
          type: 'MemberExpression',
        },
        type: 'CallExpression',
      }),
      'array',
    )
    assert.equal(
      classifyInit({
        callee: {
          computed: false,
          object: { name: 'Array', type: 'Identifier' },
          property: { name: 'isArray', type: 'Identifier' },
          type: 'MemberExpression',
        },
        type: 'CallExpression',
      }),
      'unknown',
    )
    assert.equal(
      classifyInit({
        callee: {
          computed: false,
          object: { name: 'Object', type: 'Identifier' },
          property: { name: 'keys', type: 'Identifier' },
          type: 'MemberExpression',
        },
        type: 'CallExpression',
      }),
      'array',
    )
    assert.equal(
      classifyInit({
        callee: {
          computed: false,
          object: { name: 'Object', type: 'Identifier' },
          property: { name: 'assign', type: 'Identifier' },
          type: 'MemberExpression',
        },
        type: 'CallExpression',
      }),
      'unknown',
    )
  })

  it('resolves bindings across program, block, class, loop, catch, and function scopes', () => {
    const resolver = createKindResolver()

    const program: AstNode = {
      body: [
        undefined as unknown as AstNode,
        { type: 'ExpressionStatement' },
        {
          declarations: undefined,
          type: 'VariableDeclaration',
        },
        {
          declarations: [
            { id: { type: 'ObjectPattern' }, type: 'VariableDeclarator' },
          ],
          type: 'VariableDeclaration',
        },
        {
          declaration: {
            declarations: [
              {
                id: id('exportedSet', 'Set'),
                init: { type: 'Identifier' },
                type: 'VariableDeclarator',
              },
            ],
            type: 'VariableDeclaration',
          },
          type: 'ExportNamedDeclaration',
        },
      ],
      type: 'Program',
    }

    const fnNode: AstNode = {
      params: [id('other'), id('paramIterable', 'Iterable')],
      parent: program,
      type: 'FunctionDeclaration',
    }
    const classNode: AstNode = { parent: fnNode, type: 'ClassDeclaration' }
    const emptyBlock: AstNode = { parent: classNode, type: 'BlockStatement' }
    const catchWithParam: AstNode = {
      param: id('err', 'Map'),
      parent: emptyBlock,
      type: 'CatchClause',
    }
    const catchWithoutParam: AstNode = {
      param: null,
      parent: catchWithParam,
      type: 'CatchClause',
    }
    const forAssign: AstNode = {
      init: { type: 'AssignmentExpression' },
      parent: catchWithoutParam,
      type: 'ForStatement',
    }
    const forDecl: AstNode = {
      init: {
        declarations: [
          {
            id: id('loopSet'),
            init: {
              callee: { name: 'Set', type: 'Identifier' },
              type: 'NewExpression',
            },
            type: 'VariableDeclarator',
          },
        ],
        type: 'VariableDeclaration',
      },
      parent: forAssign,
      type: 'ForStatement',
    }
    const forOfLoop: AstNode = {
      left: {
        declarations: [
          {
            id: id('ofArr', '[]'),
            init: null,
            type: 'VariableDeclarator',
          },
        ],
        type: 'VariableDeclaration',
      },
      parent: forDecl,
      type: 'ForOfStatement',
    }
    const useSite: AstNode = { parent: forOfLoop, type: 'Identifier' }

    assert.equal(resolver(useSite, 'ofArr'), 'array')
    assert.equal(resolver(useSite, 'loopSet'), 'set')
    assert.equal(resolver(useSite, 'err'), 'map')
    assert.equal(resolver(useSite, 'paramIterable'), 'iterable')
    assert.equal(resolver(useSite, 'exportedSet'), 'set')
    assert.equal(resolveKind(useSite, 'missingName'), 'unknown')
  })
})
