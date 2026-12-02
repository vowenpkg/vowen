import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-eslint-biome-config-ref/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-eslint-biome-config-ref', () => {
  it('flags stale ESLint and Biome config or package references in literals', () => {
    new RuleTester().run('no-eslint-biome-config-ref', rule, {
      valid: [
        { code: "export const cfg = '.oxlintrc.json'\n" },
        { code: "export const pkg = 'acme-plugin-react'\n" },
        { code: 'export const count = 42\nexport const ok = `oxlint`\n' },
        { code: 'export const raw = tag`\\unicode`\n' },
        {
          code: "export const legacy = '.eslintrc.json'\n",
          filename: '.config/oxlint-plugin/vowen/sample/index.mts',
        },
        {
          code: "// oxlint-disable-next-line vowen/no-eslint-biome-config-ref -- migration note\nexport const legacy = '.eslintrc.json'\n",
        },
        {
          code: '// oxlint-disable-next-line vowen/no-eslint-biome-config-ref -- migration note\nexport const legacy = `eslint-config-prettier`\n',
        },
      ],
      invalid: [
        {
          code: "export const legacy = '.eslintrc.json'\n",
          errors: [{ messageId: 'staleConfig' }],
        },
        {
          code: 'export const pkg = `eslint-config-prettier`\n',
          errors: [{ messageId: 'staleConfig' }],
        },
        {
          code: "export const cfg = 'biome.json'\n",
          errors: [{ messageId: 'staleConfig' }],
        },
      ],
    })
  })
})
