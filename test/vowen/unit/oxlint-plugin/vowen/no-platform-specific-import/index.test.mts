import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-platform-specific-import/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-platform-specific-import', () => {
  it('flags direct imports of /node or /browser entrypoints and autofixes to the barrel', () => {
    new RuleTester().run('no-platform-specific-import', rule, {
      valid: [
        { code: "import { httpJson } from '../http-request'\n" },
        {
          code: "import { helper } from './node.mts'\n",
          filename: 'src/http-request/index.mts',
        },
        {
          code: "// no-platform-http-import: intentional\nimport { httpJson } from '../http-request/node.mts'\n",
        },
      ],
      invalid: [
        {
          code: "import { httpJson } from '../http-request/node.mts'\n",
          errors: [{ messageId: 'platformImport' }],
          output: "import { httpJson } from '../http-request'\n",
        },
        {
          code: "import { logger } from '../logger/browser'\n",
          errors: [{ messageId: 'platformImport' }],
          output: "import { logger } from '../logger'\n",
        },
      ],
    })
  })
})
