import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/sort-array-literals/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('sort-array-literals', () => {
  it('sorts /* sort */-marked literal arrays and leaves unmarked arrays untouched', () => {
    new RuleTester().run('sort-array-literals', rule, {
      valid: [
        {
          code: "export const ORDERED = ['z', 'a']\n/* sort */\nexport const SORTED = ['a', 'b', 'c']\nexport const AFTER = ['z', 'a']\n/* sort */\nexport const SINGLE = ['a']\n/* sort */\nexport const SPREAD = ['z', ...ORDERED, 'a']\n",
        },
        {
          code: "// @lockstep-mirror packages/foo/bar.ts @ 0000000000000000000000000000000000000000\n/* sort */\nexport const UNSORTED_MIRROR = ['z', 'a']\n",
        },
      ],
      invalid: [
        {
          code: "/* sort */\nexport const TAGS = ['z', 'a', 'm']\n",
          errors: [{ messageId: 'unsorted' }],
          output: "/* sort */\nexport const TAGS = ['a', 'm', 'z']\n",
        },
        {
          code: '/* sort */\nexport const NUMS = [10, 2, 1]\n',
          errors: [{ messageId: 'unsorted' }],
          output: '/* sort */\nexport const NUMS = [1, 2, 10]\n',
        },
        {
          code: '/* sort */\nexport const MIXED = [zVar, aVar]\n',
          errors: [{ messageId: 'unsortedNoFix' }],
          output: null,
        },
      ],
    })
  })
})
