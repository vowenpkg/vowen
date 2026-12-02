import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-truncated-lint-disable-reason/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-truncated-lint-disable-reason', () => {
  it('flags disable directive reasons ending on a dangling function word', () => {
    new RuleTester().run('no-truncated-lint-disable-reason', rule, {
      valid: [
        {
          code: '// oxlint-disable-next-line vowen/prefer-async-spawn -- hooks+runner\nexecSync("a")\n',
        },
        {
          code: '/**\n * Example: // oxlint-disable-next-line vowen/x -- cut at a\n */\nexport const x = 1\n',
        },
      ],
      invalid: [
        {
          code: '// oxlint-disable-next-line vowen/prefer-async-spawn -- sequential by design: a\nexecSync("a")\n',
          errors: [{ messageId: 'truncatedReason' }],
        },
        {
          code: '// eslint-disable-next-line no-console -- hook + runner need\nconsole.log(1)\n',
          errors: [{ messageId: 'truncatedReason' }],
        },
      ],
    })
  })
})
