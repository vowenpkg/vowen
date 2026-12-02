import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/guard-contract/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('guard-contract', () => {
  it('flags process.exit and process.argv[1] inside guard-contract hooks', () => {
    new RuleTester().run('guard-contract', rule, {
      valid: [
        {
          code: "import { block } from '../_shared/guard.mts'\nexport function check() { return block('no') }\n",
          filename: '.claude/hooks/vowen/my-guard/index.mts',
        },
        {
          code: 'process.exit(1)\n',
          filename: '.claude/hooks/vowen/plain-hook/index.mts',
        },
        {
          code: "import { block } from '../_shared/guard.mts'\nprocess.exit(1)\n",
          filename: 'scripts/other.mts',
        },
      ],
      invalid: [
        {
          code: "import { block } from '../_shared/guard.mts'\nexport function check() { process.exit(2) }\n",
          filename: '.claude/hooks/vowen/my-guard/index.mts',
          errors: [{ messageId: 'processExit' }],
        },
        {
          code: "import { block } from '../_shared/guard.mts'\nif (process.argv[1]) { block('x') }\n",
          filename: '.claude/hooks/vowen/my-guard/index.mts',
          errors: [{ messageId: 'argvGate' }],
        },
      ],
    })
  })
})
