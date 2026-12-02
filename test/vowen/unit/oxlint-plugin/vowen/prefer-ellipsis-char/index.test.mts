import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-ellipsis-char/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-ellipsis-char', () => {
  it('flags word-final three-dot runs in strings and rewrites them to …', () => {
    new RuleTester().run('prefer-ellipsis-char', rule, {
      valid: [
        { code: "export const msg = 'Loading…'\n" },
        {
          code: "export const glob = 'src/...'\nexport const range = 'main...HEAD'\n",
        },
        {
          code: "// oxlint-disable-next-line vowen/prefer-ellipsis-char -- literal dots\nexport const msg = 'Loading...'\n",
        },
        {
          code: "export const msg = 'Loading...'\n",
          filename: '.config/oxlint-plugin/vowen/fixture/index.mts',
        },
        {
          code: 'export const n = 123\nexport const tpl = `main...${branch}`\nexport const raw = String.raw`\\unicode`\n',
        },
      ],
      invalid: [
        {
          code: "export const msg = 'Loading...'\n",
          errors: [{ messageId: 'literalEllipsis' }],
          output: "export const msg = 'Loading…'\n",
        },
        {
          code: 'export const msg = `Working...`\n',
          errors: [{ messageId: 'literalEllipsis' }],
          output: 'export const msg = `Working…`\n',
        },
        {
          code: 'export const msg = `Working... ${rest}`\n',
          errors: [{ messageId: 'literalEllipsis' }],
          output: 'export const msg = `Working… ${rest}`\n',
        },
      ],
    })
  })
})
