import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type {
  AstNode,
  RuleContext,
} from '../../../../../../.config/oxlint-plugin/lib/rule/types.mts'
import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-positive-ternary/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-positive-ternary', () => {
  it('flags negated ternary conditions and leaves positive or double-negated ones clean', () => {
    new RuleTester().run('prefer-positive-ternary', rule, {
      valid: [
        { code: 'const answer = ready ? success : retry;' },
        { code: 'const answer = !!ready ? success : retry;' },
        { code: 'if (!ready) retry();' },
        { code: 'const answer = !ready && other ? success : retry;' },
      ],
      invalid: [
        {
          code: 'const answer = !ready ? retry : success;',
          errors: [{ messageId: 'preferPositive' }],
          output: 'const answer = ready ? success : retry;',
        },
        {
          code: 'const answer = !!!ready ? retry : success;',
          errors: [{ messageId: 'preferPositive' }],
          output: 'const answer = ready ? success : retry;',
        },
      ],
    })
  })

  it('bails when the first token of a negated test is missing or not "!"', () => {
    const reports: unknown[] = []
    const visitor = rule.create({
      report: info => {
        reports.push(info)
      },
      sourceCode: { getFirstToken: () => undefined },
    } as unknown as RuleContext)
    assert.ok(visitor.ConditionalExpression)
    visitor.ConditionalExpression({
      type: 'ConditionalExpression',
      test: {
        type: 'UnaryExpression',
        operator: '!',
        argument: { type: 'Identifier', name: 'ready' },
      },
    } as unknown as AstNode<'ConditionalExpression'>)
    assert.equal(reports.length, 0)
  })
})
