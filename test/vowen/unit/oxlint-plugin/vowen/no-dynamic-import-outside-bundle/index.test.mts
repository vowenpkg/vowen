import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-dynamic-import-outside-bundle/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-dynamic-import-outside-bundle', () => {
  it('flags dynamic import() outside configured bundledRoots', () => {
    new RuleTester().run('no-dynamic-import-outside-bundle', rule, {
      valid: [{ code: "import fs from 'node:fs'\nexport { fs }\n" }],
      invalid: [
        {
          code: "export async function load() { return import('node:fs') }\n",
          errors: [{ messageId: 'dynamic' }],
        },
      ],
    })
  })

  it('allows dynamic import() when bundledRoots matches the relative file prefix', () => {
    new RuleTester().run('no-dynamic-import-outside-bundle', rule, {
      ruleOptions: { bundledRoots: ['..'] },
      valid: [
        { code: "export async function load() { return import('node:fs') }\n" },
      ],
      invalid: [],
    })
  })
})
