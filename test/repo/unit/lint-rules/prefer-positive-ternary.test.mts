import { describe, it } from 'vitest'

import rule from '../../../../.config/oxlint-plugin/vowen/prefer-positive-ternary/index.mts'
import { RuleTester } from '../../../../.config/oxlint-plugin/lib/rule/tester.mts'

describe('prefer-positive-ternary', () => {
  it('keeps positive and non-ternary conditions unchanged', () => {
    new RuleTester().run('prefer-positive-ternary', rule, {
      valid: [
        { code: 'const answer = ready ? success : retry;' },
        { code: 'const answer = !!ready ? success : retry;' },
        { code: 'if (!ready) retry();' },
      ],
      invalid: [],
    })
  })

  it('removes odd negations and swaps the result branches', () => {
    new RuleTester().run('prefer-positive-ternary', rule, {
      valid: [],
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
})
