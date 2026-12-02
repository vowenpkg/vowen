import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/personal-path-placeholders/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('personal-path-placeholders', () => {
  it('flags non-canonical personal path placeholders and real usernames', () => {
    new RuleTester().run('personal-path-placeholders', rule, {
      valid: [
        { code: "export const p = '/Users/<user>/repo'\n" },
        { code: "export const l = '/home/<user>/repo'\n" },
        { code: "export const w = 'C:\\\\Users\\\\<USERNAME>\\\\repo'\n" },
        { code: "export const s = '/Users/Shared/tool'\n" },
        { code: "export const canonicalUser = '/Users/user/repo'\n" },
        { code: "export const envVar = '/Users/<$USER>/repo'\n" },
        { code: "export const winEnv = 'C:\\\\Users\\\\%USERNAME%\\\\repo'\n" },
        {
          code: 'export function dynamic(sub: string) { return `/Users/<user>/${sub}` }\n',
        },
        { code: 'export const num = 42\n' },
      ],
      invalid: [
        {
          code: "export const p = '/Users/<name>/repo'\n",
          errors: [{ messageId: 'drift' }],
          output: "export const p = '/Users/<user>/repo'\n",
        },
        {
          code: 'export const t = `/Users/<name>/repo`\n',
          errors: [{ messageId: 'drift' }],
          output: 'export const t = `/Users/<user>/repo`\n',
        },
        {
          code: '// Linux path /home/<me>/repo\nexport const x = 1\n',
          errors: [{ messageId: 'drift' }],
          output: '// Linux path /home/<user>/repo\nexport const x = 1\n',
        },
        {
          code: '/* Windows C:\\Users\\<me>\\repo */\nexport const y = 1\n',
          errors: [{ messageId: 'drift' }],
          output:
            '/* Windows C:\\Users\\<USERNAME>\\repo */\nexport const y = 1\n',
        },
        {
          code: "export const real = '/Users/alice/repo'\n",
          errors: [{ messageId: 'realUsername' }],
          output: null,
        },
        {
          code: 'export function realDyn(sub: string) { return `/home/bob/${sub}` }\n',
          errors: [{ messageId: 'realUsername' }],
          output: null,
        },
      ],
    })
  })
})
