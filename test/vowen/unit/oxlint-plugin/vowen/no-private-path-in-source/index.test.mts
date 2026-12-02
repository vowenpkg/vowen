import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-private-path-in-source/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-private-path-in-source', () => {
  it('flags private local/vowen paths in comments and allows placeholder examples', () => {
    new RuleTester().run('no-private-path-in-source', rule, {
      valid: [
        {
          code: '// See /Users/me/projects/app or ../socket-foo/index.mts\nexport const x = 1\n',
        },
        { code: "export const p = '/Users/alice/work/file.txt'\n" },
        {
          code: '// oxlint-disable-next-line vowen/no-private-path-in-source -- doc\n// .claude/plans/note.md\nexport const x = 1\n',
        },
      ],
      invalid: [
        {
          code: '// Read .claude/plans/roadmap.md before editing.\nexport const x = 1\n',
          errors: [{ messageId: 'privatePath' }],
        },
        {
          code: '// Mirrors /Users/alice/projects/demo/index.ts\nexport const x = 1\n',
          errors: [{ messageId: 'privatePath' }],
        },
        {
          code: '// Copied from ../socket-cli/src/main.ts\nexport const x = 1\n',
          errors: [{ messageId: 'privatePath' }],
        },
      ],
    })
  })
})
