import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/require-void-run-hook/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('require-void-run-hook', () => {
  it('requires leading void on runHook(...) calls and autofixes missing void', () => {
    new RuleTester().run('require-void-run-hook', rule, {
      valid: [
        {
          code: 'void runHook(hook, import.meta.url)\n',
        },
        {
          code: 'runMain(main, import.meta.url)\n',
        },
      ],
      invalid: [
        {
          code: 'runHook(hook, import.meta.url)\n',
          errors: [{ messageId: 'missingVoid' }],
          output: 'void runHook(hook, import.meta.url)\n',
        },
      ],
    })
  })
})
