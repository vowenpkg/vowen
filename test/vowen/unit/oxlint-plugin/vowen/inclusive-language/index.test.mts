import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/inclusive-language/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('inclusive-language', () => {
  it('flags legacy terminology and autofixes deterministic replacements', () => {
    new RuleTester().run('inclusive-language', rule, {
      valid: [
        {
          code: 'export const allowlist = ["a"]\nexport const denylist = ["b"]\nexport const count = 42\n',
        },
        {
          code: 'export const obj = { whitelist: true }\nconst x = obj.whitelist\nexport { x }\n',
        },
        {
          code: "export const cfg = 'whitelist' // inclusive-language: external-api\n",
        },
        {
          code: 'export const whitelist = 1 // inclusive-language: external-api\n',
        },
        {
          code: "const chain = (v: string) => ({ done: () => v })\nexport const piped = chain('whitelist').done() // inclusive-language: external-api\n",
        },
        {
          code: '// Standard comment with neutral wording.\nexport const ok = true\n',
        },
      ],
      invalid: [
        {
          code: 'export const whitelist = 1\n',
          errors: [{ messageId: 'legacy' }],
          output: 'export const allowlist = 1\n',
        },
        {
          code: 'export const WHITELIST = 1\nexport const Whitelist = 2\n',
          errors: [{ messageId: 'legacy' }, { messageId: 'legacy' }],
          output: 'export const ALLOWLIST = 1\nexport const Allowlist = 2\n',
        },
        {
          code: "export const msg = 'Check the \"blacklist\" and \\'blacklist\\''\n",
          errors: [{ messageId: 'legacy' }],
          output:
            "export const msg = 'Check the \"denylist\" and \\'denylist\\''\n",
        },
        {
          code: '// Run a sanity check\nexport const ok = true\n',
          errors: [{ messageId: 'legacy' }],
          output: '// Run a quick check\nexport const ok = true\n',
        },
        {
          code: "export const branch = 'master'\nexport const role = 'slave'\n",
          errors: [{ messageId: 'legacyMaster' }, { messageId: 'legacySlave' }],
          output: null,
        },
        {
          code: 'export const master = 1\nexport const slave = 2\nexport const evil = 3\n',
          errors: [
            { messageId: 'legacyMaster' },
            { messageId: 'legacySlave' },
            { messageId: 'legacy' },
          ],
          output: null,
        },
        {
          code: 'export const master$whitelist = 1\nexport const slave$whitelist = 2\n',
          errors: [{ messageId: 'legacyMaster' }, { messageId: 'legacySlave' }],
          output:
            'export const master$allowlist = 1\nexport const slave$allowlist = 2\n',
        },
        {
          code: 'export const a = "master whitelist"\nexport const b = "slave whitelist"\n',
          errors: [{ messageId: 'legacyMaster' }, { messageId: 'legacySlave' }],
          output:
            'export const a = "master allowlist"\nexport const b = "slave allowlist"\n',
        },
        {
          code: '// master branch\n/* slave node and evil host */\nexport const ok = true\n',
          errors: [
            { messageId: 'legacyMaster' },
            { messageId: 'legacySlave' },
            { messageId: 'legacy' },
          ],
          output: null,
        },
        {
          code: '// master whitelist\n/* slave whitelist */\nexport const ok = true\n',
          errors: [{ messageId: 'legacyMaster' }, { messageId: 'legacySlave' }],
          output:
            '// master allowlist\n/* slave allowlist */\nexport const ok = true\n',
        },
      ],
    })
  })

  it('handles defensive AST shapes and backticked literal fixes', () => {
    const reports: Array<{
      fix?:
        | ((fixer: {
            replaceText: (n: unknown, t: string) => unknown
          }) => unknown)
        | undefined
    }> = []
    const visitors = rule.create({
      sourceCode: {
        getAllComments: () => [],
        getCommentsAfter: () => [],
        getCommentsBefore: () => [],
        getText: () => '`whitelist`',
        lines: [],
      },
      report(descriptor: (typeof reports)[number]) {
        reports.push(descriptor)
      },
    } as never)

    visitors.Identifier({ type: 'Identifier', name: '' } as never)
    visitors.Identifier({ type: 'Identifier', name: 'whitelist' } as never)
    visitors.Literal({ type: 'Literal', value: 'whitelist' } as never)

    assert.equal(reports.length, 2)
    const fixed = reports[1]?.fix?.({
      replaceText: (_node: unknown, text: string) => text,
    })
    assert.equal(fixed, '`allowlist`')
  })
})
