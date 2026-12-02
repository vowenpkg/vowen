import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-lib-barrel-import/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-lib-barrel-import', () => {
  it('flags directory-level barrel imports of Vowen modules and SDK subpaths', () => {
    new RuleTester().run('no-lib-barrel-import', rule, {
      valid: [
        { code: "import { run } from './scripts/vowen/git/push.mts'\n" },
        { code: "import { Client } from '@vowen/sdk'\n" },
        { code: "import { stub } from '@vowen/sdk/testing'\n" },
        { code: "import { sub } from '@vowen/sdk/client/sub'\n" },
        { code: 'export const localValue = 1\n' },
        { code: "export { run } from './scripts/vowen/git/push.mts'\n" },
      ],
      invalid: [
        {
          code: "import { push } from './scripts/vowen/git'\n",
          errors: [{ messageId: 'barrelImport' }],
        },
        {
          code: "export * from '@vowen/sdk/client'\n",
          errors: [{ messageId: 'barrelImport' }],
        },
        {
          code: "export { push } from './scripts/vowen/git'\n",
          errors: [{ messageId: 'barrelImport' }],
        },
      ],
    })
  })
})
