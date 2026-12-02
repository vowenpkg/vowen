import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-comment-glob-star-slash/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-comment-glob-star-slash', () => {
  it('flags star-slash globs and ZWSP workarounds in block comments and backtick-splits them', () => {
    new RuleTester().run('no-comment-glob-star-slash', rule, {
      valid: [
        { code: '// Matches **/*.yml in line comments.\nexport const x = 1\n' },
        { code: '/* Matches `**`/`*.yml` safely. */\nexport const x = 1\n' },
      ],
      invalid: [
        {
          code: '/* Matches **\\/*.yml in block comments. */\nexport const x = 1\n',
          errors: [{ messageId: 'globStarSlash' }],
          output:
            '/* Matches `**`/`*.yml` in block comments. */\nexport const x = 1\n',
        },
        {
          code: '/* Matches `*\u200B/*.yml` workaround. */\nexport const x = 1\n',
          errors: [{ messageId: 'globStarSlash' }],
          output: '/* Matches `*`/`*.yml` workaround. */\nexport const x = 1\n',
        },
      ],
    })
  })
})
