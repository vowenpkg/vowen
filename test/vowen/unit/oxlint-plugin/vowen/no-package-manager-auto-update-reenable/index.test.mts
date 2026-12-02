import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-package-manager-auto-update-reenable/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-package-manager-auto-update-reenable', () => {
  it('flags strings that re-enable package-manager auto-update', () => {
    new RuleTester().run('no-package-manager-auto-update-reenable', rule, {
      valid: [
        { code: "export const env = 'HOMEBREW_NO_AUTO_UPDATE=1'\n" },
        { code: "export const rc = 'update-notifier=false'\n" },
        { code: "export const cmd = 'choco feature disable -n autoUpdate'\n" },
        { code: 'export const n = 1\nexport const b = false\n' },
        {
          code: 'export const ok = `HOMEBREW_NO_AUTO_UPDATE=1 ${extra}`\n',
        },
      ],
      invalid: [
        {
          code: "export const env = 'HOMEBREW_NO_AUTO_UPDATE=0'\n",
          errors: [{ messageId: 'reenabled' }],
        },
        {
          code: "export const rc = 'update-notifier=true'\n",
          errors: [{ messageId: 'reenabled' }],
        },
        {
          code: 'export const json = \'{"update-notifier": true}\'\n',
          errors: [{ messageId: 'reenabled' }],
        },
        {
          code: 'export const cmd = `choco feature enable -n autoUpdate`\n',
          errors: [{ messageId: 'reenabled' }],
        },
        {
          code: 'export const mixed = `HOMEBREW_NO_AUTO_UPDATE=0 ${extra}`\n',
          errors: [{ messageId: 'reenabled' }],
        },
      ],
    })
  })
})
