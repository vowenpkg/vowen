import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/max-comment-block-lines/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

const HEADER_PAD = `${Array.from({ length: 22 }, (_, i) => `export const pad${i} = ${i}`).join('\n')}\n`

describe('max-comment-block-lines', () => {
  it('flags inline and doc comment blocks exceeding line limits after the file header', () => {
    const shortBlock = Array.from({ length: 5 }, (_, i) => `// line ${i}`).join(
      '\n',
    )
    const longInline = Array.from(
      { length: 21 },
      (_, i) => `// line ${i}`,
    ).join('\n')
    const longDoc = [
      '/**',
      ...Array.from({ length: 41 }, (_, i) => ` * doc ${i}`),
      ' */',
    ].join('\n')
    const docWithExample = [
      '/**',
      ' * Short summary.',
      ' * @example',
      ...Array.from({ length: 45 }, (_, i) => ` * const ex${i} = ${i}`),
      ' */',
    ].join('\n')

    new RuleTester().run('max-comment-block-lines', rule, {
      valid: [
        { code: `${HEADER_PAD}${shortBlock}\nexport const ok = 1\n` },
        { code: `${longInline}\nexport const headerAllowed = 1\n` },
        { code: `${HEADER_PAD}${docWithExample}\nexport const ok2 = 2\n` },
        {
          code: `${HEADER_PAD}// oxlint-disable-next-line vowen/max-comment-block-lines -- needed\n${longInline}\nexport const ok3 = 3\n`,
        },
        {
          code: `${HEADER_PAD}// first short block\nexport const mid = 1\n// second short block\nexport const ok4 = 4\n`,
        },
        {
          code: `// @lockstep-mirror packages/core/src/lib/yoga.ts @ 0c8c4f7cff2927e3df63a9757a45eff9a343611c\n${HEADER_PAD}${longInline}\nexport const mirrored = 1\n`,
        },
      ],
      invalid: [
        {
          code: `${HEADER_PAD}${longInline}\nexport const bad1 = 1\n`,
          errors: [{ messageId: 'tooLong' }],
        },
        {
          code: `${HEADER_PAD}${longDoc}\nexport const bad2 = 2\n`,
          errors: [{ messageId: 'docTooLong' }],
        },
      ],
    })
  })

  it('respects a custom limit option', () => {
    const sixLines = Array.from({ length: 6 }, (_, i) => `// line ${i}`).join(
      '\n',
    )
    new RuleTester().run('max-comment-block-lines', rule, {
      ruleOptions: { limit: 5 },
      valid: [
        {
          code: `${HEADER_PAD}// 1\n// 2\n// 3\n// 4\n// 5\nexport const ok = 1\n`,
        },
      ],
      invalid: [
        {
          code: `${HEADER_PAD}${sixLines}\nexport const bad = 1\n`,
          errors: [{ messageId: 'tooLong' }],
        },
      ],
    })
  })
})
