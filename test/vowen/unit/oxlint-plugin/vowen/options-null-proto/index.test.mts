import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/options-null-proto/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('options-null-proto', () => {
  it('requires null-prototype normalization before reading options/opts params', () => {
    new RuleTester().run('options-null-proto', rule, {
      valid: [
        {
          code: 'export function run(options: { dry?: boolean }) {\n  const { dry } = { __proto__: null, ...options } as typeof options\n  return dry\n}\n',
        },
        {
          code: 'export function runFast(options: { dry?: boolean }) {\n  const { dry } = Object.setPrototypeOf({ ...options }, null) as typeof options\n  return dry\n}\n',
        },
        {
          code: 'export function forward(options: { dry?: boolean }) { return other(options) }\n',
        },
        {
          code: 'export function nonOptions(config: { dry?: boolean }) { return config.dry }\n',
        },
        {
          code: '// oxlint-disable-next-line vowen/options-null-proto -- intentional\nexport function bypassed(options: { dry?: boolean }) { return options.dry }\n',
        },
        {
          code: 'export function run(options: { dry?: boolean }) { return options.dry }\n',
          filename: 'sample.test.mts',
        },
      ],
      invalid: [
        {
          code: 'export function run(options: { dry?: boolean }) {\n  const { dry } = options\n  return dry\n}\n',
          errors: [{ messageId: 'banned' }],
          output:
            'export function run(options: { dry?: boolean }) {\n  const { dry } = { __proto__: null, ...options } as typeof options\n  return dry\n}\n',
        },
        {
          code: 'export function run(options) {\n  return options.dry\n}\n',
          filename: 'mod.mjs',
          errors: [{ messageId: 'banned' }],
          output:
            'export function run(options) {\n  const opts = { __proto__: null, ...options }\n  return opts.dry\n}\n',
        },
        {
          code: 'export function withOpts(opts: { dry?: boolean }) {\n  return opts.dry\n}\n',
          errors: [{ messageId: 'banned' }],
        },
        {
          code: 'export const exprArrow = (options: { dry?: boolean }) => options.dry\n',
          errors: [{ messageId: 'banned' }],
        },
        {
          code: 'export function reassignedDirect(options: { dry?: boolean }) {\n  options = { dry: true }\n  return options.dry\n}\n',
          errors: [{ messageId: 'banned' }],
        },
        {
          code: 'export function reassignedObjectPattern(options: any, src: any) {\n  let other = 0\n  other = 1\n  src.k = 2\n  ;({ a: other = 1, b: options = {} } = src)\n  return options.dry\n}\n',
          errors: [{ messageId: 'banned' }],
        },
        {
          code: 'export function reassignedObjectRest(options: any, src: any) {\n  ;({ ...options } = src)\n  return options.dry\n}\n',
          errors: [{ messageId: 'banned' }],
        },
        {
          code: 'export function reassignedArrayPattern(options: any, arr: any[]) {\n  let x = 0\n  ;[, x, ...options] = arr\n  return options.dry\n}\n',
          errors: [{ messageId: 'banned' }],
        },
        {
          code: 'export function reassignedUpdate(options: any) {\n  options++\n  return options.dry\n}\n',
          errors: [{ messageId: 'banned' }],
        },
        {
          code: 'export function reassignedForIn(options: any, obj: any) {\n  for (const k in obj) {}\n  for (options in obj) {}\n  return options.dry\n}\n',
          errors: [{ messageId: 'banned' }],
        },
        {
          code: 'export function reassignedInObjectFalse(options: any, obj: any) {\n  let a = 0\n  ;({ a } = obj)\n  ;([a] = [1])\n  ;(obj.prop = 1)\n  options = {}\n  return options.dry\n}\n',
          errors: [{ messageId: 'banned' }],
        },
      ],
    })
  })

  it('handles synthetic AST nodes with missing body, params, or malformed patterns', () => {
    let reported = 0
    const visitorKeys = {
      BlockStatement: ['body'],
      ExpressionStatement: ['expression'],
      AssignmentExpression: ['left'],
      ReturnStatement: ['argument'],
      MemberExpression: ['object'],
    }
    const visitors = rule.create({
      filename: 'mod.ts',
      sourceCode: {
        text: 'return options.dry',
        getText: () => 'return options.dry',
        visitorKeys,
      },
      report() {
        reported += 1
      },
    } as never)
    visitors.FunctionDeclaration?.({
      type: 'FunctionDeclaration',
      body: undefined,
      params: [],
    } as never)
    visitors.FunctionDeclaration?.({
      type: 'FunctionDeclaration',
      body: { type: 'BlockStatement', body: [] },
      params: undefined,
    } as never)
    // Non-object body passes `body == null` and hits `!n || typeof n !== 'object'` in visit.
    visitors.FunctionDeclaration?.({
      type: 'FunctionDeclaration',
      params: [{ type: 'Identifier', name: 'options' }],
      body: 'not-an-object',
    } as never)
    // Synthetic malformed patterns in fix() hit `!Array.isArray(elements/props)`.
    const reportsWithFix: Array<{ fix?: (fixer: unknown) => unknown }> = []
    const fixVisitors = rule.create({
      filename: 'mod.ts',
      sourceCode: {
        text: 'return options.dry',
        getText: () => 'return options.dry',
        visitorKeys,
      },
      report(d: { fix?: (fixer: unknown) => unknown }) {
        reportsWithFix.push(d)
      },
    } as never)
    fixVisitors.FunctionDeclaration?.({
      type: 'FunctionDeclaration',
      params: [{ type: 'Identifier', name: 'options' }],
      body: {
        type: 'BlockStatement',
        range: [0, 10],
        body: [
          {
            type: 'ExpressionStatement',
            range: [0, 2],
            expression: {
              type: 'AssignmentExpression',
              range: [0, 2],
              left: { type: 'ArrayPattern', elements: undefined },
            },
          },
          {
            type: 'ExpressionStatement',
            range: [2, 4],
            expression: {
              type: 'AssignmentExpression',
              range: [2, 4],
              left: { type: 'ObjectPattern', properties: undefined },
            },
          },
          {
            type: 'ReturnStatement',
            range: [4, 10],
            argument: {
              type: 'MemberExpression',
              range: [4, 10],
              object: { type: 'Identifier', name: 'options' },
              property: { type: 'Identifier', name: 'dry' },
            },
          },
        ],
      },
    } as never)
    assert.equal(reported, 0)
    assert.equal(reportsWithFix.length, 1)
    const fixer = {
      insertTextBefore: () => null,
      replaceText: () => null,
    }
    const fixed = reportsWithFix[0]?.fix?.(fixer)
    assert.ok(Array.isArray(fixed))
  })
})
