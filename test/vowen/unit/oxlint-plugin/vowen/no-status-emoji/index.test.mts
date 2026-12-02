import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-status-emoji/index.mts'
import type {
  AstNode,
  RuleContext,
} from '../../../../../../.config/oxlint-plugin/lib/rule/types.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-status-emoji', () => {
  it('flags status and decorative emojis in string literals and autofixes leading status emojis', () => {
    new RuleTester().run('no-status-emoji', rule, {
      valid: [
        { code: "logger.success('Done')\n" },
        { code: "export const gate = '🖐 HUMAN GATE'\n" },
        { code: "export const empty = ''\n" },
        { code: 'export const count = 1\n' },
        { code: 'export const tmpl = `plain ${1}`\n' },
      ],
      invalid: [
        {
          code: "console.log('✓ Done')\n",
          errors: [{ messageId: 'banned' }],
          output: "logger.success('Done')\n",
        },
        {
          code: "logger.info('⚠ Careful')\n",
          errors: [{ messageId: 'banned' }],
          output: "logger.warn('Careful')\n",
        },
        {
          code: "logger.log('✗ Failed')\n",
          errors: [{ messageId: 'banned' }],
          output: "logger.fail('Failed')\n",
        },
        {
          code: "export const msg = '✓ Done'\n",
          errors: [{ messageId: 'banned' }],
          output: null,
        },
        {
          code: "console.log('prefix', '✓ Done')\n",
          errors: [{ messageId: 'banned' }],
          output: null,
        },
        {
          code: "log('✓ Done')\n",
          errors: [{ messageId: 'banned' }],
          output: null,
        },
        {
          code: "getLogger().log('✓ Done')\n",
          errors: [{ messageId: 'banned' }],
          output: null,
        },
        {
          code: "myObj.send('✓ Done')\n",
          errors: [{ messageId: 'banned' }],
          output: null,
        },
        {
          code: 'export const tmpl = `✓ Done ${1}`\n',
          errors: [{ messageId: 'banned' }],
          output: null,
        },
        {
          code: "export const msg = 'step ✓'\n",
          errors: [{ messageId: 'bannedAmbiguous' }],
          output: null,
        },
        {
          code: "export const msg = '🚀 Launch'\n",
          errors: [{ messageId: 'bannedDecorative' }],
          output: null,
        },
      ],
    })
  })

  it('skips autofix when literal node has no raw source text', () => {
    const reported: unknown[] = []
    const visitors = rule.create({
      report(arg: unknown) {
        reported.push(arg)
      },
    } as unknown as RuleContext)

    const literalNode: Record<string, unknown> = {
      type: 'Literal',
      value: '✓ Done',
    }
    const callNode = {
      type: 'CallExpression',
      callee: {
        type: 'MemberExpression',
        object: { type: 'Identifier', name: 'console' },
        property: { type: 'Identifier', name: 'log' },
      },
      arguments: [literalNode],
    }
    literalNode.parent = callNode

    visitors.Literal(literalNode as unknown as AstNode<'Literal'>)
    assert.equal(reported.length, 1)
    assert.equal((reported[0] as { fix?: unknown }).fix, undefined)
  })
})
