import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-npx-dlx/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-npx-dlx', () => {
  it('flags npx/dlx command invocations in string literals and rewrites to node_modules/.bin/', () => {
    new RuleTester().run('no-npx-dlx', rule, {
      valid: [
        { code: "export const cmd = 'node_modules/.bin/oxlint --fix'\n" },
        { code: "export const other = 'pnxx foo'\n" },
        { code: "export const embedded = 'foopnx bar'\n" },
        { code: 'export const count = 42\nexport const re = /npx /\n' },
        { code: 'export const ok = `echo ${tool}`\n' },
        {
          code: "export const bypassed = /* oxlint-disable-next-line vowen/no-npx-dlx */ 'npx oxlint'\n",
        },
      ],
      invalid: [
        {
          code: "export const cmd = 'npx oxlint --version'\n",
          errors: [{ messageId: 'banned' }],
          output: "export const cmd = 'node_modules/.bin/oxlint --version'\n",
        },
        {
          code: 'export const cmd = `pnpm dlx tsx script.mts`\n',
          errors: [{ messageId: 'banned' }],
          output: 'export const cmd = `node_modules/.bin/tsx script.mts`\n',
        },
        {
          code: "export const multi = 'npx foo && yarn dlx bar && bun x baz && bunx qux && pnx quux'\n",
          errors: [{ messageId: 'banned' }],
          output:
            "export const multi = 'node_modules/.bin/foo && node_modules/.bin/bar && node_modules/.bin/baz && node_modules/.bin/qux && node_modules/.bin/quux'\n",
        },
        {
          code: "export const mixedBoundary = 'foopnx pnx bar'\n",
          errors: [{ messageId: 'banned' }],
          output:
            "export const mixedBoundary = 'foopnx node_modules/.bin/bar'\n",
        },
        {
          code: 'export const escaped = "npx foo \\"bar\\\\baz\\""\n',
          errors: [{ messageId: 'banned' }],
          output:
            'export const escaped = "node_modules/.bin/foo \\"bar\\\\baz\\""\n',
        },
        {
          code: 'export const interpolated = `npx ${tool}`\n',
          errors: [{ messageId: 'banned' }],
        },
        {
          code: "export const withRegularComment = /* note */ 'npx oxlint'\n",
          errors: [{ messageId: 'banned' }],
          output:
            "export const withRegularComment = /* note */ 'node_modules/.bin/oxlint'\n",
        },
      ],
    })
  })

  it('respects bypass comments via getCommentsBefore/After and getSourceCode fallback', () => {
    const reports: unknown[] = []
    const literalBypassed = {
      type: 'Literal',
      value: 'npx oxlint',
      loc: { start: { line: 1, column: 0 } },
    }
    const literalNormal = {
      type: 'Literal',
      value: 'npx oxlint',
      loc: { start: { line: 2, column: 0 } },
    }
    const visitors = rule.create({
      sourceCode: {
        getCommentsBefore: (node: unknown) =>
          node === literalBypassed
            ? [{ value: ' oxlint-disable-next-line vowen/no-npx-dlx ' }]
            : [{ value: ' unrelated comment ' }],
        getCommentsAfter: () => [],
        getText: () => "'npx oxlint'",
      },
      report: (d: unknown) => reports.push(d),
    } as never)

    visitors.Literal(literalBypassed as never)
    assert.equal(reports.length, 0)
    visitors.Literal(literalNormal as never)
    assert.equal(reports.length, 1)
  })
})
