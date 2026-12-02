import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-promise-race/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-promise-race', () => {
  it('flags Promise.race() and allows Promise.allSettled() or AbortSignal.any()', () => {
    new RuleTester().run('no-promise-race', rule, {
      valid: [
        { code: 'await Promise.allSettled([p1, p2])\n' },
        {
          code: 'const sig = AbortSignal.any([AbortSignal.timeout(1000)])\nexport { sig }\n',
        },
        { code: 'const res = race([p1, p2])\nexport { res }\n' },
        { code: 'const res = other.race([p1, p2])\nexport { res }\n' },
        { code: "const res = Promise['race']([p1, p2])\nexport { res }\n" },
      ],
      invalid: [
        {
          code: 'await Promise.race([p1, p2])\n',
          errors: [{ messageId: 'noPromiseRace' }],
        },
      ],
    })
  })
})
