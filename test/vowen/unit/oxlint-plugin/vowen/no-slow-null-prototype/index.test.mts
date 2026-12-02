import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-slow-null-prototype/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-slow-null-prototype', () => {
  it('flags Object.create(null) and bare { __proto__: null } while allowing populated literals in default mode', () => {
    new RuleTester().run('no-slow-null-prototype', rule, {
      valid: [
        {
          code: 'export const bag = Object.setPrototypeOf({}, null)\n',
        },
        {
          code: 'export const opts = Object.setPrototypeOf({ a: 1 }, null)\n',
        },
        {
          code: 'export class FastBag {}\nObject.setPrototypeOf(FastBag.prototype, null)\n',
        },
        {
          code: 'export const plain = {}\nexport const filled = { a: 1, b: 2 }\n',
        },
        {
          code: 'export const protoSpread = { __proto__: null, ...options }\n',
        },
        {
          code: 'export const returned = { __proto__: null, a: 1 }\n',
        },
        {
          code: 'export const computed = { ["__proto__"]: null }\n',
        },
        {
          code: 'export const inherited = Object.create(Object.prototype)\n',
        },
        {
          code: 'export const otherCreate = custom.create(null)\n',
        },
        {
          code: 'export const regexVal = { __proto__: /null/ }\n',
        },
        {
          code: '// oxlint-disable-next-line vowen/no-slow-null-prototype -- intentional\nexport const bypassedObj = { __proto__: null }\n',
        },
        {
          code: '// oxlint-disable-next-line vowen/no-slow-null-prototype -- intentional\nexport const bypassedCreate = Object.create(null)\n',
        },
      ],
      invalid: [
        {
          code: 'export const bare = { __proto__: null }\n',
          errors: [{ messageId: 'slowNullPrototype' }],
        },
        {
          code: "export const quoted = { '__proto__': null }\n",
          errors: [{ messageId: 'slowNullPrototype' }],
        },
        {
          code: 'export const created = Object.create(null)\n',
          errors: [{ messageId: 'slowNullPrototype' }],
        },
        {
          code: 'export const createdWithProps = Object.create(null, { a: { value: 1 } })\n',
          errors: [{ messageId: 'slowNullPrototype' }],
        },
      ],
    })
  })

  it('also flags populated { __proto__: null, ... } literals when strict is enabled', () => {
    new RuleTester().run('no-slow-null-prototype', rule, {
      ruleOptions: { strict: true },
      valid: [
        {
          code: 'export const opts = Object.setPrototypeOf({ ...options }, null)\n',
        },
        {
          code: 'export const plain = { a: 1, b: 2 }\n',
        },
      ],
      invalid: [
        {
          code: 'export const opts = { __proto__: null, ...options }\n',
          errors: [{ messageId: 'slowNullPrototype' }],
        },
        {
          code: 'export const returned = { __proto__: null, a: 1 }\n',
          errors: [{ messageId: 'slowNullPrototype' }],
        },
      ],
    })
  })

  it('handles synthetic AST nodes cleanly', () => {
    const reported: unknown[] = []
    const visitors = rule.create({
      filename: 'src/sample.mts',
      sourceCode: { text: '' },
      report(entry: unknown) {
        reported.push(entry)
      },
    } as Parameters<typeof rule.create>[0])

    visitors.ObjectExpression!({
      type: 'ObjectExpression',
      properties: [],
    } as Parameters<NonNullable<typeof visitors.ObjectExpression>>[0])
    visitors.CallExpression!({
      type: 'CallExpression',
      callee: {
        type: 'MemberExpression',
        computed: false,
        object: { type: 'Identifier', name: 'Object' },
        property: { type: 'Identifier', name: 'create' },
      },
      arguments: [],
    } as Parameters<NonNullable<typeof visitors.CallExpression>>[0])
    assert.equal(reported.length, 0)
  })
})
