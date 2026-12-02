import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type {
  AstNode,
  RuleContext,
} from '../../../../../../.config/oxlint-plugin/lib/rule/types.mts'
import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-optional-chain/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-optional-chain', () => {
  it('rewrites guard-then-access && expressions to optional chaining', () => {
    new RuleTester().run('prefer-optional-chain', rule, {
      valid: [
        {
          code: 'export const name = obj?.user?.name\n',
        },
        {
          code: 'export const mixed = a.b && a.c.b\nexport const orExpr = a || a.b\n',
        },
        {
          code: 'export const plain = a && b\nexport const call = a && fn(a)\nexport const alreadyOpt = a && a?.b\n',
        },
      ],
      invalid: [
        {
          code: 'export const x = obj && obj.name\n',
          errors: [{ messageId: 'preferOptionalChain' }],
          output: 'export const x = obj?.name\n',
        },
        {
          code: "export const ok = process.argv[1] && process.argv[1].endsWith('index.mts')\n",
          errors: [{ messageId: 'preferOptionalChain' }],
          output: "export const ok = process.argv[1]?.endsWith('index.mts')\n",
        },
        {
          code: 'export const item = arr && arr[idx]\n',
          errors: [{ messageId: 'preferOptionalChain' }],
          output: 'export const item = arr?.[idx]\n',
        },
      ],
    })
  })

  it('ignores synthetic LogicalExpression nodes with missing right operand or optional member', () => {
    const reports: unknown[] = []
    const visitor = rule.create({
      report: info => {
        reports.push(info)
      },
      sourceCode: { getText: () => '' },
    } as unknown as RuleContext)
    assert.ok(visitor.LogicalExpression)
    visitor.LogicalExpression({
      type: 'LogicalExpression',
      operator: '&&',
      left: { type: 'Identifier', name: 'a' },
      right: undefined,
    } as unknown as AstNode<'LogicalExpression'>)
    visitor.LogicalExpression({
      type: 'LogicalExpression',
      operator: '&&',
      left: { type: 'Identifier', name: 'a' },
      right: {
        type: 'MemberExpression',
        optional: true,
        object: { type: 'Identifier', name: 'a' },
      },
    } as unknown as AstNode<'LogicalExpression'>)
    assert.equal(reports.length, 0)
  })
})
