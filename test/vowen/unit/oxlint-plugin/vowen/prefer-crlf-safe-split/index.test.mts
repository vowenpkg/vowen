import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-crlf-safe-split/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-crlf-safe-split', () => {
  it("flags .split('\\n') and .split('\\r\\n') and rewrites to /\\r?\\n/", () => {
    new RuleTester().run('prefer-crlf-safe-split', rule, {
      valid: [
        { code: 'export const lines = text.split(/\\r?\\n/)\n' },
        { code: "export const parts = text.split(',')\n" },
        {
          code: "// oxlint-disable-next-line vowen/prefer-crlf-safe-split -- byte-exact\nexport const lines = text.split('\\n')\n",
        },
        { code: "export const direct = split('\\n')\n" },
        { code: "export const comp = text['split']('\\n')\n" },
        { code: 'export const dynamic = text.split(sep)\n' },
        {
          code: "export const self = text.split('\\n')\n",
          filename:
            '.config/oxlint-plugin/vowen/prefer-crlf-safe-split/index.mts',
        },
      ],
      invalid: [
        {
          code: "export const lines = text.split('\\n')\n",
          errors: [{ messageId: 'lfOnlySplit' }],
          output: 'export const lines = text.split(/\\r?\\n/)\n',
        },
        {
          code: "export const lines = text.split('\\r\\n')\n",
          errors: [{ messageId: 'lfOnlySplit' }],
          output: 'export const lines = text.split(/\\r?\\n/)\n',
        },
      ],
    })
  })
})
