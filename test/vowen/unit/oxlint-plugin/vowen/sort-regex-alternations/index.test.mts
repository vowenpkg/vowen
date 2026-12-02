import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/sort-regex-alternations/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('sort-regex-alternations', () => {
  it('sorts simple regex alternations while respecting prefix-overlap and anchor guards', () => {
    new RuleTester().run('sort-regex-alternations', rule, {
      valid: [
        {
          code: "export const STR = 'not a regex'\nexport const SORTED = /(?:alpha|beta)/\nexport const SINGLE = /(only)/\nexport const PREFIX = /(jsx|js)/\nexport const ANCHOR = /(^|\\/)/\nexport const END_ANCHOR = /(foo|$)/\nexport const COMPLEX_SORTED = /([0-9]|alpha)/\n// oxlint-disable-next-line vowen/sort-regex-alternations\nexport const MARKER_ABOVE = /(z|a)/\nexport const MARKER_INLINE = /(z|a)/ // oxlint-disable-line vowen/sort-regex-alternations\n",
        },
        {
          code: '// @lockstep-mirror packages/foo/bar.ts @ 0000000000000000000000000000000000000000\nexport const UNSORTED = /(z|a)/\n',
        },
      ],
      invalid: [
        {
          code: 'export const SIMPLE = /^(?:zeta|alpha|beta)$/i\n',
          errors: [{ messageId: 'unsorted' }],
          output: 'export const SIMPLE = /^(?:alpha|beta|zeta)$/i\n',
        },
        {
          code: 'export const NAMED = /(?<kind>zeta|alpha)/\n',
          errors: [{ messageId: 'unsorted' }],
          output: 'export const NAMED = /(?<kind>alpha|zeta)/\n',
        },
        {
          code: 'export const LOOKBEHIND_POS = /(?<=zeta|alpha)x/\n',
          errors: [{ messageId: 'unsorted' }],
          output: 'export const LOOKBEHIND_POS = /(?<=alpha|zeta)x/\n',
        },
        {
          code: 'export const LOOKBEHIND_NEG = /(?<!beta|apple)x/\n',
          errors: [{ messageId: 'unsorted' }],
          output: 'export const LOOKBEHIND_NEG = /(?<!apple|beta)x/\n',
        },
        {
          code: 'export const ESCAPED_DOLLAR = /(zeta|\\$x|alpha)/\n',
          errors: [{ messageId: 'unsortedNoFix' }],
          output: null,
        },
        {
          code: 'export const CHAR_CLASS = /(z|[a|b]|m)/\n',
          errors: [{ messageId: 'unsortedNoFix' }],
          output: null,
        },
        {
          code: 'export const COMPLEX = /(alpha|[0-9])/\n',
          errors: [{ messageId: 'unsortedNoFix' }],
          output: null,
        },
      ],
    })
  })
})
