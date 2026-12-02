import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { RuleContext } from '../../../../../../.config/oxlint-plugin/lib/rule/types.mts'
import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-pure-call-form/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-pure-call-form', () => {
  it('flags detached /*@__PURE__*/ and /*@__NO_SIDE_EFFECTS__*/ magic comments', () => {
    new RuleTester().run('prefer-pure-call-form', rule, {
      valid: [
        {
          code: 'export const x = /*@__PURE__*/ buildValue()\n',
        },
        {
          code: 'export const y = /*@__NO_SIDE_EFFECTS__*/ new Helper()\n',
        },
        {
          code: 'export const z = /*@__PURE__*/ ns.make<string>()\n',
        },
        {
          code: '// @__PURE__\n/* regular comment */\n/**/\nexport const w = 1\n',
        },
      ],
      invalid: [
        {
          code: '/*@__PURE__*/ class Logger {}\nexport { Logger }\n',
          errors: [{ messageId: 'detachedPureComment' }],
        },
        {
          code: 'export const x = /*@__NO_SIDE_EFFECTS__*/ (makeThing()).bar\n',
          errors: [{ messageId: 'detachedPureComment' }],
        },
      ],
    })
  })

  it('skips synthetic comments without a valid range', () => {
    const reports: unknown[] = []
    const visitor = rule.create({
      report: info => {
        reports.push(info)
      },
      sourceCode: {
        getAllComments: () => [{ type: 'Block', value: '@__PURE__' }],
        getText: () => '/*@__PURE__*/ class Logger {}',
      },
    } as unknown as RuleContext)
    assert.ok(visitor.Program)
    visitor.Program()
    assert.equal(reports.length, 0)
  })
})
