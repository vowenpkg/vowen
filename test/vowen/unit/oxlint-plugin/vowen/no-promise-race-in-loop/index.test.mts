import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-promise-race-in-loop/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-promise-race-in-loop', () => {
  it('flags Promise.race() and Promise.any() inside loop bodies', () => {
    new RuleTester().run('no-promise-race-in-loop', rule, {
      valid: [
        {
          code: 'export const top = Promise.race([])\n',
        },
        {
          code: 'export async function once(ps: Promise<unknown>[]) { return Promise.race(ps) }\n',
        },
        {
          code: 'for (let i = 0; i < 3; i += 1) { const fn = () => Promise.race([]); fn() }\n',
        },
        {
          code: "for (const x of xs) { helper(x); pool.race(x); Promise['race'](x); Promise.all(x) }\n",
        },
      ],
      invalid: [
        {
          code: 'for (const item of items) { await Promise.race([item, timeout]) }\n',
          errors: [{ messageId: 'banned' }],
        },
        {
          code: 'while (pending) { await Promise.any(pool) }\n',
          errors: [{ messageId: 'banned' }],
        },
      ],
    })
  })
})
