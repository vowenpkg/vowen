import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-fileoverview-prefer-file/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-fileoverview-prefer-file', () => {
  it('rewrites @fileoverview in the leading JSDoc block to @file', () => {
    new RuleTester().run('no-fileoverview-prefer-file', rule, {
      valid: [
        { code: '/**\n * @file Description.\n */\nexport const x = 1\n' },
        {
          code: 'export const x = 1\n/**\n * @fileoverview Not leading.\n */\nexport const y = 2\n',
        },
        { code: '/* plain block comment */\nexport const x = 1\n' },
        { code: '// line comment only\nexport const x = 1\n' },
      ],
      invalid: [
        {
          code: '/**\n * @fileoverview Description.\n */\nexport const x = 1\n',
          errors: [{ messageId: 'preferFile' }],
          output: '/**\n * @file Description.\n */\nexport const x = 1\n',
        },
        {
          code: '// leading line comment\n/**\n * @fileoverview Description.\n */\nexport const x = 1\n',
          errors: [{ messageId: 'preferFile' }],
          output:
            '// leading line comment\n/**\n * @file Description.\n */\nexport const x = 1\n',
        },
      ],
    })
  })
})
