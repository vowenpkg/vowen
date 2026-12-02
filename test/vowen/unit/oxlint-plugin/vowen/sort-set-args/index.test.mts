import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/sort-set-args/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('sort-set-args', () => {
  it('sorts Set/SafeSet array arguments alphanumerically and autofixes literal elements', () => {
    new RuleTester().run('sort-set-args', rule, {
      valid: [
        {
          code: "export const OK = new Set(['a', 'b', 'c'])\nexport const SAFE = new SafeSet([1, 2, 10])\nexport const EMPTY = new Set()\nexport const ITER = new Set(existing)\nexport const ONE = new Set(['only'])\nexport const SPREAD = new Set(['z', ...existing, 'a'])\nexport const NON_LIT_SORTED = new Set([aVal, zVal])\nexport const OTHER_CTOR = new Map([['z', 1], ['a', 2]])\n",
        },
        {
          code: "// @lockstep-mirror packages/foo/bar.ts @ 0000000000000000000000000000000000000000\nexport const UNSORTED = new Set(['z', 'a'])\n",
        },
      ],
      invalid: [
        {
          code: "export const BAD = new Set(['z', 'a', 'm'])\n",
          errors: [{ messageId: 'unsorted' }],
          output: "export const BAD = new Set(['a', 'm', 'z'])\n",
        },
        {
          code: 'export const NUMS = new SafeSet([10, 2, 1])\n',
          errors: [{ messageId: 'unsorted' }],
          output: 'export const NUMS = new SafeSet([1, 2, 10])\n',
        },
        {
          code: 'export const NON_LIT = new Set([zVal, aVal])\n',
          errors: [{ messageId: 'unsortedNoFix' }],
          output: null,
        },
      ],
    })
  })
})
