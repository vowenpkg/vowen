import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-namespace-import/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-namespace-import', () => {
  it('flags namespace imports for non-builtin modules outside tests', () => {
    new RuleTester().run('no-namespace-import', rule, {
      valid: [
        { code: "import { readFile } from 'node:fs/promises'\n" },
        { code: "import * as path from 'node:path'\n" },
        {
          code: "import * as mod from './mod.mts'\n",
          filename: 'mod.test.mts',
        },
      ],
      invalid: [
        {
          code: "import * as mod from './mod.mts'\n",
          errors: [{ messageId: 'noNamespaceImport' }],
        },
        {
          code: "import * as sdk from '@vowen/sdk/client'\n",
          errors: [{ messageId: 'noNamespaceImport' }],
        },
      ],
    })
  })
})
