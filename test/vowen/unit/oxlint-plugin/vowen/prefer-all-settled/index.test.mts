import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-all-settled/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-all-settled', () => {
  it('flags awaited result-discarded Promise.all fan-outs and allows consumed results', () => {
    new RuleTester().run('prefer-all-settled', rule, {
      valid: [
        {
          code: 'const results = await Promise.all(items.map(run))\nexport { results }\n',
        },
        { code: 'await Promise.allSettled(items.map(run))\n' },
        { code: 'await Promise.all(pool)\n' },
        { code: 'await Promise.all()\n' },
      ],
      invalid: [
        {
          code: 'await Promise.all(items.map(run))\n',
          errors: [{ messageId: 'preferAllSettled' }],
        },
        {
          code: 'await Promise.all([taskA(), taskB()])\n',
          errors: [{ messageId: 'preferAllSettled' }],
        },
      ],
    })
  })
})
