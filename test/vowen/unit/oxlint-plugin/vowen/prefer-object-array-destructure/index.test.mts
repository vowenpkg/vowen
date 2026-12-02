import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-object-array-destructure/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-object-array-destructure', () => {
  it('rewrites positional array destructuring into index-keyed object destructuring', () => {
    new RuleTester().run('prefer-object-array-destructure', rule, {
      valid: [
        {
          code: 'const { 0: a, 1: b } = arr\nexport { a, b }\n',
        },
        {
          code: 'const [first, ...rest] = arr\nconst [, second] = arr\nexport { first, rest, second }\n',
        },
        {
          code: 'const [k, v] = map.entries()\nfor (const [x, y] of pairs) {\n  void x\n  void y\n}\nexport { k, v }\n',
        },
        {
          code: 'const [s] = new Set([1])\nconst [m] = new Map()\nconst [wm] = new WeakMap()\nconst [ws] = new WeakSet()\nconst [] = arr\nexport { m, s, wm, ws }\n',
        },
      ],
      invalid: [
        {
          code: 'const [a, b] = arr\nexport { a, b }\n',
          errors: [{ messageId: 'preferObjectForm' }],
          output: 'const { 0: a, 1: b } = arr\nexport { a, b }\n',
        },
        {
          code: 'const [first = 1] = items\nexport { first }\n',
          errors: [{ messageId: 'preferObjectForm' }],
          output: 'const { 0: first = 1 } = items\nexport { first }\n',
        },
        {
          code: 'const [c] = new CustomList()\nconst [d] = new (getCtor())()\nexport { c, d }\n',
          errors: [
            { messageId: 'preferObjectForm' },
            { messageId: 'preferObjectForm' },
          ],
          output:
            'const { 0: c } = new CustomList()\nconst { 0: d } = new (getCtor())()\nexport { c, d }\n',
        },
      ],
    })
  })
})
