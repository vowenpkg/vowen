import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-non-capturing-group/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-non-capturing-group', () => {
  it('flags bare capturing groups when no capture usage markers exist in the file', () => {
    new RuleTester().run('prefer-non-capturing-group', rule, {
      valid: [
        {
          code: 'export const RE = /^(?:md|mdx)$/\n',
        },
        {
          code: "export const m = /^(foo)$/.exec('foo')\nexport const first = m?.[1]\n",
        },
        {
          code: 'export const DUP = /(["\'])x\\1/\n',
        },
        {
          code: "export const STR = 'hello'\nexport const ESC = /^(?:[a-z]\\d)$/\nexport const MARKED = /(foo)/ // oxlint-disable-next-line vowen/prefer-non-capturing-group\n",
        },
      ],
      invalid: [
        {
          code: 'export const RE = /^(md|mdx)$/\n',
          errors: [{ messageId: 'captureGroup' }],
          output: null,
        },
        {
          code: 'export const MULTI = /^(a)(b)$/\n',
          errors: [
            { messageId: 'captureGroup' },
            { messageId: 'captureGroup' },
          ],
          output: null,
        },
      ],
    })
  })
})
