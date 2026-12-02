import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-deprecation/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-deprecation', () => {
  it('flags @deprecated and @obsolete comment annotations outside test files', () => {
    const depTag = '@deprecated'
    const obsTag = '@obsolete'
    new RuleTester().run('no-deprecation', rule, {
      valid: [
        {
          code: `// Inline prose mentioning ${depTag} is fine.\nexport const x = 1\n`,
        },
        {
          code: `// ${depTag}\nexport const x = 1\n`,
          filename: 'sample.test.ts',
        },
        {
          code: `// ${depTag} -- oxlint-disable-next-line vowen/no-deprecation\nexport const x = 1\n`,
        },
      ],
      invalid: [
        {
          code: `// ${depTag} use newFn\nexport const oldFn = 1\n`,
          errors: [{ messageId: 'banned' }],
        },
        {
          code: `/**\n * ${obsTag} remove\n */\nexport const oldFn = 1\n`,
          errors: [{ messageId: 'banned' }],
        },
      ],
    })
  })
})
