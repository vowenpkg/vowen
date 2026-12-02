import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/git-directories-are-hierarchical/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('git-directories-are-hierarchical', () => {
  it('flags hyphenated git module directories and git/admin paths', () => {
    new RuleTester().run('git-directories-are-hierarchical', rule, {
      valid: [
        {
          code: 'export const ok = true\n',
          filename: 'scripts/vowen/git/branch/list.mts',
        },
        {
          code: 'export const ok = true\n',
          filename: 'scripts/vowen/github/admin/push.mts',
        },
        {
          code: 'export const ok = true\n',
          filename: 'scripts/vowen/other-dir/file.mts',
        },
        {
          code: 'export const ok = true\n',
          filename:
            '.config/oxlint-plugin/vowen/scripts/vowen/git/branch-list/index.mts',
        },
      ],
      invalid: [
        {
          code: 'export const bad = true\n',
          filename: 'scripts/vowen/git/branch-list/index.mts',
          errors: [{ messageId: 'gitDirectoryIsHyphenated' }],
        },
        {
          code: 'export const bad = true\n',
          filename: 'scripts/vowen/git/admin/push.mts',
          errors: [{ messageId: 'gitAdminIsGitHubOwned' }],
        },
      ],
    })
  })
})
