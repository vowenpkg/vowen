import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-safe-delete/index.mts'
import type {
  AstNode,
  RuleContext,
} from '../../../../../../.config/oxlint-plugin/lib/rule/types.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-safe-delete', () => {
  it('flags direct fs delete calls while allowing single-arg rmdir and local helpers', () => {
    new RuleTester().run('prefer-safe-delete', rule, {
      valid: [
        {
          code: [
            "fs.rmdir('empty-dir')",
            "fs.rmdirSync('empty-dir')",
            "fs.readFileSync('keep.txt')",
            "child.unlink('x')",
            "getFs().rmSync('x')",
            "getFn()('x')",
            'function rm(p: string) { return p }',
            "export const res = rm('x')",
          ].join('\n'),
        },
      ],
      invalid: [
        {
          code: "fs.rmSync('tmp', { recursive: true, force: true })\n",
          errors: [{ messageId: 'banned' }],
        },
        {
          code: "import { unlinkSync } from 'node:fs'\nunlinkSync('file.txt')\n",
          errors: [{ messageId: 'banned' }],
        },
        {
          code: "fs.promises.rm('dir', { recursive: true })\n",
          errors: [{ messageId: 'banned' }],
        },
      ],
    })
  })

  it('handles missing program body via sourceCode fallback', () => {
    const reported: unknown[] = []
    const visitors = rule.create({
      sourceCode: { ast: undefined },
      report: (arg: unknown) => {
        reported.push(arg)
      },
    } as unknown as RuleContext)

    visitors.CallExpression({
      type: 'CallExpression',
      callee: { type: 'Identifier', name: 'unlinkSync' },
      arguments: [],
    } as unknown as AstNode<'CallExpression'>)

    assert.equal(reported.length, 0)
  })
})
