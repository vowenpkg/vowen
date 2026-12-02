import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/backtick-commands-in-comments/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('backtick-commands-in-comments', () => {
  it('flags unbackticked shell commands in comments and wraps them in backticks', () => {
    new RuleTester().run('backtick-commands-in-comments', rule, {
      valid: [
        { code: '// Run `pnpm install` before testing.\nconst x = 1\n' },
        { code: '// Walk the node in the tree and go to the next line.\n' },
        { code: '// See https://github.com/npm/cli for details.\n' },
        { code: '// Look inside node_modules/.bin/npm run helper.\n' },
        { code: '// Skip flags like -npm run or .npm run or @npm run.\n' },
        {
          code: '// Run pnpm install inside plugin internals.\n',
          filename: '.config/oxlint-plugin/vowen/example/index.mts',
        },
      ],
      invalid: [
        {
          code: '// Run pnpm install first.\nconst x = 1\n',
          errors: [{ messageId: 'unbackticked' }],
          output: '// Run `pnpm install` first.\nconst x = 1\n',
        },
        {
          code: '// Pass pnpm --filter app when filtering.\n',
          errors: [{ messageId: 'unbackticked' }],
          output: '// Pass `pnpm --filter` app when filtering.\n',
        },
        {
          code: '/* Check git status and cargo test before push. */\n',
          errors: [
            { messageId: 'unbackticked' },
            { messageId: 'unbackticked' },
          ],
          output: '/* Check `git status` and `cargo test` before push. */\n',
        },
      ],
    })
  })

  it('skips comments without a numeric range or start offset', () => {
    const reports: unknown[] = []
    const visitors = rule.create({
      filename: 'src/app.mts',
      sourceCode: {
        getAllComments: () => [
          { value: 'Run pnpm install first.' },
          { start: 0, value: 'Run npm test next.' },
        ],
      },
      report(descriptor: unknown) {
        reports.push(descriptor)
      },
    } as never)
    visitors.Program({ type: 'Program' } as never)
    assert.equal(reports.length, 1)
  })
})
