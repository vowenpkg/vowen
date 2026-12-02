import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-file-scope-oxlint-disable/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-file-scope-oxlint-disable', () => {
  it('flags file-scope oxlint-disable comments and allows per-line disables', () => {
    new RuleTester().run('no-file-scope-oxlint-disable', rule, {
      valid: [
        {
          code: '// oxlint-disable-next-line eslint/no-console -- debug\nconsole.log(1)\n',
        },
        {
          code: '/* oxlint-disable eslint/no-console */\nconsole.log(1)\n',
          filename: '.vowen/scripts/paths.mts',
        },
        {
          code: '/**\n * oxlint-disable eslint/no-console\n */\nexport const x = 1\n',
        },
        {
          code: '// @lockstep-mirror packages/core/src/lib/yoga.ts @ 0c8c4f7cff2927e3df63a9757a45eff9a343611c\n/* oxlint-disable curly */\nexport const x = 1\n',
        },
      ],
      invalid: [
        {
          code: '/* oxlint-disable eslint/no-console */\nconsole.log(1)\n',
          errors: [{ messageId: 'fileScopeDisable' }],
        },
        {
          code: '// oxlint-disable vowen/no-default-export\nexport default 1\n',
          errors: [{ messageId: 'fileScopeDisable' }],
        },
        {
          code: '// @lockstep-mirror packages/core/src/lib/yoga.ts @ 0c8c4f7cff2927e3df63a9757a45eff9a343611c\n/* oxlint-disable eslint/no-console */\nexport const x = 1\n',
          errors: [{ messageId: 'fileScopeDisable' }],
        },
      ],
    })
  })
})
