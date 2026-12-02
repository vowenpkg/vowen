import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-prose-jargon/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-prose-jargon', () => {
  it('flags unquoted shop-metaphor jargon in comments', () => {
    new RuleTester().run('no-prose-jargon', rule, {
      valid: [
        { code: '// Add an injection point for tests.\nexport const x = 1\n' },
        {
          code: '// Mentioning `seam` or "wedged" as data is allowed.\nexport const x = 1\n',
        },
        {
          code: "// Mentioning 'seam' or 'paper over' in single quotes is allowed.\nexport const x = 1\n",
        },
        {
          code: '// This seam is documented. shop-metaphor: allow\nexport const x = 1\n',
        },
      ],
      invalid: [
        {
          code: '// Add a testing seam here.\nexport const x = 1\n',
          errors: [{ messageId: 'shopMetaphor' }],
        },
        {
          code: '/* Do not paper over errors when the child is wedged. */\nexport const x = 1\n',
          errors: [
            { messageId: 'shopMetaphor' },
            { messageId: 'shopMetaphor' },
          ],
        },
      ],
    })
  })
})
