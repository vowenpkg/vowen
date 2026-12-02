import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-which-for-local-bin/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-which-for-local-bin', () => {
  it('flags shell PATH-lookup strings like which/command -v/where', () => {
    new RuleTester().run('no-which-for-local-bin', rule, {
      valid: [
        { code: "export const bin = 'node_modules/.bin/oxlint'\n" },
        { code: "export const q = 'which file do you want?'\n" },
        {
          code: "// oxlint-disable-next-line vowen/no-which-for-local-bin -- system git\nexport const cmd = 'which git'\n",
        },
        {
          code: "export const cmd = 'which oxlint'\n",
          filename:
            '.config/oxlint-plugin/vowen/no-which-for-local-bin/index.mts',
        },
      ],
      invalid: [
        {
          code: "export const cmd = 'which oxlint'\n",
          errors: [{ messageId: 'whichLookup' }],
        },
        {
          code: 'export const cmd = `command -v pnpm`\n',
          errors: [{ messageId: 'whichLookup' }],
        },
      ],
    })
  })
})
