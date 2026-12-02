import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-delete-deopt/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-delete-deopt', () => {
  it('flags delete on member expressions while allowing process.env and bypasses', () => {
    new RuleTester().run('no-delete-deopt', rule, {
      valid: [
        {
          code: 'export const ok = new Map(); ok.delete("a")\n',
        },
        {
          code: 'export const obj = { a: 1 }; obj.a = undefined\n',
        },
        {
          code: 'delete process.env.FOO\n',
        },
        {
          code: "delete process.env['BAR']\n",
        },
        {
          code: '// oxlint-disable-next-line vowen/no-delete-deopt -- intentional\ndelete obj.a\n',
        },
        {
          code: 'export const v = void obj.a; export const t = typeof obj.a\n',
        },
      ],
      invalid: [
        {
          code: 'delete obj.prop\n',
          errors: [{ messageId: 'deleteDeopt' }],
        },
        {
          code: "delete obj['key']\n",
          errors: [{ messageId: 'deleteDeopt' }],
        },
        {
          code: 'delete obj[key]\n',
          errors: [{ messageId: 'deleteDeopt' }],
        },
        {
          code: 'delete obj?.prop\n',
          errors: [{ messageId: 'deleteDeopt' }],
        },
      ],
    })
  })

  it('flags delete process.env when allowProcessEnv is false', () => {
    new RuleTester().run('no-delete-deopt', rule, {
      ruleOptions: { allowProcessEnv: false },
      valid: [
        {
          code: 'obj.a = undefined\n',
        },
      ],
      invalid: [
        {
          code: 'delete process.env.FOO\n',
          errors: [{ messageId: 'deleteDeopt' }],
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

    visitors.UnaryExpression!({
      type: 'UnaryExpression',
      operator: 'delete',
      argument: { type: 'Identifier', name: 'x' },
    } as Parameters<NonNullable<typeof visitors.UnaryExpression>>[0])
    assert.equal(reported.length, 0)
  })
})
