import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-find-repo-root/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-find-repo-root', () => {
  it('flags multi-level __dirname parent ascents in path.join/resolve', () => {
    new RuleTester().run('prefer-find-repo-root', rule, {
      valid: [
        { code: "export const dir = path.join(__dirname, '..', 'fixtures')\n" },
        { code: "export const dir = path.join(REPO_ROOT, 'scripts')\n" },
        { code: "export const dir = other.join(__dirname, '..', '..')\n" },
        { code: 'export const dir = path.dirname(__dirname)\n' },
        { code: "export const dir = path.relative(__dirname, '..', '..')\n" },
        { code: "export const dir = path.join(baseDir, '..', '..')\n" },
      ],
      invalid: [
        {
          code: "export const root = path.join(__dirname, '..', '..')\n",
          errors: [{ messageId: 'preferFindRepoRoot' }],
        },
        {
          code: "export const cfg = path.resolve(__dirname, '..', '..', 'package.json')\n",
          errors: [{ messageId: 'preferFindRepoRoot' }],
        },
      ],
    })
  })
})
