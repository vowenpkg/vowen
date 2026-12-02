import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-shell-win32/index.mts'
import type {
  AstNode,
  RuleContext,
} from '../../../../../../.config/oxlint-plugin/lib/rule/types.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-shell-win32', () => {
  it('flags shell: true unless bypassed with an intentional comment', () => {
    new RuleTester().run('prefer-shell-win32', rule, {
      valid: [
        {
          code: "spawn('npm', ['test'], { shell: isWin32, cwd: '/tmp', [k]: true })\n",
        },
        {
          code: "// prefer-shell-win32: intentional\nspawn('sh', ['-c', cmd], { shell: true })\n",
        },
        {
          code: "spawn('sh', ['-c', cmd], { /* prefer-shell-win32: intentional */ shell: true })\n",
        },
        {
          code: "spawn('sh', ['-c', cmd], { shell: /* prefer-shell-win32: intentional */ true })\n",
        },
      ],
      invalid: [
        {
          code: "spawn('npm', ['test'], { shell: true })\n",
          errors: [{ messageId: 'shellTrue' }],
        },
        {
          code: "exec('echo ok', { 'shell': true })\n",
          errors: [{ messageId: 'shellTrue' }],
        },
        {
          code: 'export default { shell: true }\n',
          errors: [{ messageId: 'shellTrue' }],
        },
      ],
    })
  })

  it('ignores malformed Property nodes missing key or value', () => {
    const reported: unknown[] = []
    const visitors = rule.create({
      sourceCode: {
        getCommentsBefore: () => [],
        getCommentsAfter: () => [],
      },
      report: (arg: unknown) => {
        reported.push(arg)
      },
    } as unknown as RuleContext)

    visitors.Property({
      type: 'Property',
      key: undefined,
      value: undefined,
    } as unknown as AstNode<'Property'>)

    assert.equal(reported.length, 0)
  })
})
