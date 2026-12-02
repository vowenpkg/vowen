import { strict as assert } from 'node:assert'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-env-as-boolean/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-env-as-boolean', () => {
  it('flags truthy coercion of getVowen* env getters and rewrites to envAsBoolean()', () => {
    new RuleTester().run('prefer-env-as-boolean', rule, {
      valid: [
        {
          code: "import { envAsBoolean } from './paths/runtime.mts'\nexport const debug = envAsBoolean(getVowenDebug())\n",
        },
        { code: 'export const debug = Boolean(getDebug())\n' },
        { code: 'export const a = !!obj.getVowenDebug()\n' },
        { code: 'export const b = getVowenDebug() === flag\n' },
        { code: 'export const c = typeof getVowenDebug()\n' },
        { code: 'export const d = !getVowenDebug()\n' },
        { code: 'export const e = !!flag\n' },
        { code: 'export const f = Boolean()\n' },
        { code: "export const g = getVowenDebug() !== 'true'\n" },
        { code: "export const h = getVowenDebug() === 'false'\n" },
      ],
      invalid: [
        {
          code: 'export const debug = !!getVowenDebug()\n',
          errors: [{ messageId: 'coerce' }],
          output: null,
        },
        {
          code: "export const ci = getVowenCi() === 'true'\n",
          errors: [{ messageId: 'coerce' }],
          output: null,
        },
        {
          code: "export const ci = 'true' === getVowenCi()\n",
          errors: [{ messageId: 'coerce' }],
          output: null,
        },
        {
          code: 'const envAsBoolean = (v?: string) => v === "1"\nexport const d = Boolean(getVowenDebug())\n',
          errors: [{ messageId: 'coerce' }],
          output: null,
        },
      ],
    })
  })

  it('ignores malformed AST nodes missing identifier names or binary operands', () => {
    let reported = 0
    const context = {
      sourceCode: { ast: { body: [] }, getText: () => '' },
      report: () => {
        reported += 1
      },
    }
    const listeners = rule.create(
      context as unknown as Parameters<typeof rule.create>[0],
    )
    listeners.UnaryExpression({
      type: 'UnaryExpression',
      operator: '!',
      argument: {
        type: 'UnaryExpression',
        operator: '!',
        argument: {
          type: 'CallExpression',
          callee: { type: 'Identifier', name: '' },
          arguments: [],
        },
      },
    } as unknown as Parameters<typeof listeners.UnaryExpression>[0])
    listeners.BinaryExpression({
      type: 'BinaryExpression',
      operator: '===',
      left: undefined,
      right: undefined,
    } as unknown as Parameters<typeof listeners.BinaryExpression>[0])
    assert.equal(reported, 0)
  })
})
