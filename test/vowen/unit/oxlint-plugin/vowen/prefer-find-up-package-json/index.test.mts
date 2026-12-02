import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-find-up-package-json/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-find-up-package-json', () => {
  it('flags multi-level __dirname parent ascents in path.join/resolve', () => {
    new RuleTester().run('prefer-find-up-package-json', rule, {
      valid: [
        { code: "export const dir = path.join(__dirname, '..', 'fixtures')\n" },
        { code: 'export const pkg = findPackageJson(import.meta.url)\n' },
        { code: "export const dir = other.join(__dirname, '..', '..')\n" },
        { code: "export const dir = path.relative(__dirname, '..', '..')\n" },
        { code: "export const dir = path.join(__dirname, '..')\n" },
        { code: "export const dir = path.join(baseDir, '..', '..')\n" },
      ],
      invalid: [
        {
          code: "export const root = path.join(__dirname, '..', '..')\n",
          errors: [{ messageId: 'preferFindUpPackageJson' }],
        },
        {
          code: "export const root = path.resolve(__dirname, '..', '..', '..')\n",
          errors: [{ messageId: 'preferFindUpPackageJson' }],
        },
      ],
    })
  })
})
