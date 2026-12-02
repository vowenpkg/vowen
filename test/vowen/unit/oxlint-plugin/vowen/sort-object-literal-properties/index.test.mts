import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/sort-object-literal-properties/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('sort-object-literal-properties', () => {
  it('sorts module-scope object literal properties and enforces meta-first rule shape', () => {
    new RuleTester().run('sort-object-literal-properties', rule, {
      valid: [
        {
          code: 'export const MAP = { __proto__: null, a: 1, b: 2 }\nexport const RULE = { meta: {}, extra: 1, create() { return {} } }\nexport const SINGLE = { a: 1 }\nexport const SPREAD = { ...MAP, b: 2, a: 1 }\nexport const COMPUTED = { [keyName]: 1, a: 2 }\n// oxlint-disable-next-line vowen/sort-object-literal-properties\nexport const BYPASSED = { b: 2, a: 1 }\nexport function local() {\n  return { b: 2, a: 1 }\n}\n',
        },
        {
          code: '// @lockstep-mirror packages/foo/bar.ts @ 0000000000000000000000000000000000000000\nexport const UNSORTED = { b: 2, a: 1 }\n',
        },
      ],
      invalid: [
        {
          code: 'export const CFG = { b: 2, a: 1, __proto__: null }\n',
          errors: [{ messageId: 'unsorted' }],
          output: 'export const CFG = { __proto__: null, a: 1, b: 2 }\n',
        },
        {
          code: "export const LIT = { 'b': 2, 'a': 1 } as const\n",
          errors: [{ messageId: 'unsorted' }],
          output: "export const LIT = { 'a': 1, 'b': 2 } as const\n",
        },
        {
          code: 'export const SAT = { b: 2, a: 1 } satisfies Record<string, number>\n',
          errors: [{ messageId: 'unsorted' }],
          output:
            'export const SAT = { a: 1, b: 2 } satisfies Record<string, number>\n',
        },
        {
          code: 'export default { b: 2, a: 1 }\n',
          errors: [{ messageId: 'unsorted' }],
          output: 'export default { a: 1, b: 2 }\n',
        },
        {
          code: 'export const MULTI = {\n  b: 2,\n  a: 1,\n}\n',
          errors: [{ messageId: 'unsorted' }],
          output: 'export const MULTI = {\n  a: 1,\n  b: 2,\n}\n',
        },
        {
          code: 'export const MULTI_NO_COMMA = {\n  b: 2,\n  a: 1\n}\n',
          errors: [{ messageId: 'unsorted' }],
          output: 'export const MULTI_NO_COMMA = {\n  a: 1,\n  b: 2\n}\n',
        },
        {
          code: 'const rule = { create() { return {} }, extra: 1, meta: {} }\nexport default rule\n',
          errors: [{ messageId: 'ruleShape' }],
          output:
            'const rule = { meta: {}, extra: 1, create() { return {} } }\nexport default rule\n',
        },
        {
          code: 'export const RULE_ONCE = { createOnce() { return {} }, meta: {} }\n',
          errors: [{ messageId: 'ruleShape' }],
          output:
            'export const RULE_ONCE = { meta: {}, createOnce() { return {} } }\n',
        },
        {
          code: 'export const IMPURE = { b: makeB(), a: makeA() }\n',
          errors: [{ messageId: 'unsorted' }],
          output: null,
        },
        {
          code: 'export const COMMENTED = { b: 2, /* keep */ a: 1 }\n',
          errors: [{ messageId: 'unsorted' }],
          output: null,
        },
      ],
    })
  })

  it('guards synthetic edge cases for missing parent, keys, values, and braces', () => {
    const reports: Array<{ fix?: (fixer: unknown) => unknown }> = []
    const visitors = rule.create({
      sourceCode: {
        text: '',
        getTokenBefore: () => undefined,
        getTokenAfter: () => undefined,
      },
      report(entry: { fix?: (fixer: unknown) => unknown }) {
        reports.push(entry)
      },
    } as unknown as Parameters<typeof rule.create>[0])

    const makeDecl = (obj: Record<string, unknown>) => {
      const program = { type: 'Program' }
      const decl = { type: 'VariableDeclaration', parent: program }
      const declarator = { type: 'VariableDeclarator', init: obj, parent: decl }
      obj['parent'] = declarator
      return obj as Parameters<typeof visitors.ObjectExpression>[0]
    }

    // Parentless object expression -> out of scope.
    visitors.ObjectExpression({
      type: 'ObjectExpression',
      properties: [],
    } as Parameters<typeof visitors.ObjectExpression>[0])

    // Property with missing key.
    visitors.ObjectExpression(
      makeDecl({
        type: 'ObjectExpression',
        properties: [
          { type: 'Property', computed: false, key: undefined },
          {
            type: 'Property',
            computed: false,
            key: { type: 'Identifier', name: 'a' },
          },
        ],
      }),
    )

    // Property with non-Identifier/non-Literal key.
    visitors.ObjectExpression(
      makeDecl({
        type: 'ObjectExpression',
        properties: [
          {
            type: 'Property',
            computed: false,
            key: { type: 'TemplateLiteral' },
          },
          {
            type: 'Property',
            computed: false,
            key: { type: 'Identifier', name: 'a' },
          },
        ],
      }),
    )

    // Unsorted properties with missing value and missing braces in fix().
    visitors.ObjectExpression(
      makeDecl({
        type: 'ObjectExpression',
        properties: [
          {
            type: 'Property',
            computed: false,
            key: { type: 'Identifier', name: 'b' },
            value: undefined,
          },
          {
            type: 'Property',
            computed: false,
            key: { type: 'Identifier', name: 'a' },
            value: { type: 'Literal', value: 1 },
          },
        ],
      }),
    )

    assert.equal(reports.length, 1)
    assert.equal(reports[0]!.fix?.({}), undefined)
  })
})
