import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/max-file-lines/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('max-file-lines', () => {
  it('flags files exceeding 1000 lines unless a valid header bypass is present', () => {
    const overLimit = Array.from(
      { length: 1005 },
      (_, i) => `export const v${i} = ${i}`,
    ).join('\n')

    new RuleTester().run('max-file-lines', rule, {
      valid: [
        { code: 'export const small = 1\n' },
        {
          code: `// max-file-lines: table — exhaustive lookup entries\n${overLimit}\n`,
        },
        {
          code: `// @lockstep-mirror packages/core/src/lib/yoga.ts @ 0c8c4f7cff2927e3df63a9757a45eff9a343611c\n${overLimit}\n`,
        },
      ],
      invalid: [
        {
          code: `${overLimit}\n`,
          errors: [{ messageId: 'hard' }],
        },
        {
          code: `// max-file-lines: legitimate — filler word rejected\n${overLimit}\n`,
          errors: [{ messageId: 'hard' }],
        },
      ],
    })
  })
})
