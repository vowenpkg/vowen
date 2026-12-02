import { strict as assert } from 'node:assert'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-function-declaration/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-function-declaration', () => {
  it('rewrites module-scope function-valued consts to function declarations', () => {
    new RuleTester().run('prefer-function-declaration', rule, {
      valid: [
        {
          code: 'export function add(a: number, b: number) { return a + b }\n',
        },
        {
          code: 'export function outer() { const inner = (x: number) => x + 1; return inner }\n',
        },
        {
          code: '// @lockstep-mirror packages/core/src/lib/yoga.ts @ 0123456789abcdef0123456789abcdef01234567\nexport const fn = () => 1\n',
        },
        {
          code: 'export let mut = () => 1\n',
        },
        {
          code: 'export const a = () => 1, b = () => 2\n',
        },
        {
          code: 'export const { x } = { x: () => 1 }\n',
        },
        {
          code: 'export const val = 42\n',
        },
        {
          code: 'export declare const declOnly: () => void\n',
        },
      ],
      invalid: [
        {
          code: 'export const add = (a: number, b: number) => a + b\n',
          errors: [{ messageId: 'preferFunctionDeclaration' }],
          output:
            'export function add(a: number, b: number) {\n  return a + b\n}\n',
        },
        {
          code: 'const run = async () => {\n  return 1\n}\n',
          errors: [{ messageId: 'preferFunctionDeclaration' }],
          output: 'async function run() {\n  return 1\n}\n',
        },
        {
          code: 'const expr = function (x: number) {\n  return x\n}\n',
          errors: [{ messageId: 'preferFunctionDeclaration' }],
          output: 'function expr(x: number) {\n  return x\n}\n',
        },
        {
          code: 'const sparse = () => [, 1]\n',
          errors: [{ messageId: 'preferFunctionDeclaration' }],
          output: 'function sparse() {\n  return [, 1]\n}\n',
        },
        {
          code: 'const nestedThis = () => function () { return this }\n',
          errors: [{ messageId: 'preferFunctionDeclaration' }],
          output:
            'function nestedThis() {\n  return function () { return this }\n}\n',
        },
        {
          code: 'const usesThis = () => this\n',
          errors: [{ messageId: 'preferFunctionDeclarationNoFix' }],
          output: null,
        },
        {
          code: 'const gen = function* () { yield 1 }\n',
          errors: [{ messageId: 'preferFunctionDeclarationNoFix' }],
          output: null,
        },
        {
          code: 'const typed: () => number = () => 1\n',
          errors: [{ messageId: 'preferFunctionDeclarationNoFix' }],
          output: null,
        },
      ],
    })
  })

  it('handles synthetic missing body and cyclic AST children safely', () => {
    const reported: string[] = []
    const context = {
      sourceCode: {
        text: '',
        getText: () => 'x',
        visitorKeys: {
          BlockStatement: ['body'],
          Identifier: [],
        },
      },
      report: (info: { messageId: string }) => {
        reported.push(info.messageId)
      },
    }
    const listeners = rule.create(
      context as unknown as Parameters<typeof rule.create>[0],
    )
    const programParent = { type: 'Program' }

    listeners.VariableDeclaration({
      type: 'VariableDeclaration',
      kind: 'const',
      parent: programParent,
      declarations: [
        {
          type: 'VariableDeclarator',
          id: { type: 'Identifier', name: 'emptyBody' },
          init: {
            type: 'ArrowFunctionExpression',
            body: undefined,
            params: [],
          },
        },
      ],
    } as unknown as Parameters<typeof listeners.VariableDeclaration>[0])

    const sharedIdent = { type: 'Identifier', name: 'x', range: [0, 1] }
    const cyclicBody = {
      type: 'BlockStatement',
      range: [0, 5],
      body: [sharedIdent, sharedIdent],
    }
    listeners.VariableDeclaration({
      type: 'VariableDeclaration',
      kind: 'const',
      parent: programParent,
      declarations: [
        {
          type: 'VariableDeclarator',
          id: { type: 'Identifier', name: 'cyclic' },
          init: {
            type: 'ArrowFunctionExpression',
            body: cyclicBody,
            params: [],
          },
        },
      ],
    } as unknown as Parameters<typeof listeners.VariableDeclaration>[0])

    assert.deepEqual(reported, ['preferFunctionDeclaration'])
  })
})
