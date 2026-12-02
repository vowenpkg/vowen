import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-bare-spawn-childproc-access/index.mts'
import type {
  AstNode,
  RuleContext,
} from '../../../../../../.config/oxlint-plugin/lib/rule/types.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-bare-spawn-childproc-access', () => {
  it('flags ChildProcess member access on a bare spawn() binding', () => {
    new RuleTester().run('no-bare-spawn-childproc-access', rule, {
      valid: [
        {
          code: "const { process: child } = spawn('git', ['status'])\nchild.stderr.on('data', () => {})\n",
        },
        {
          code: "const c = spawn('git', ['status'])\nc.process.stderr.on('data', () => {})\n",
        },
        {
          code: "const c = spawn('git', ['status'])\n// oxlint-disable-next-line vowen/no-bare-spawn-childproc-access -- intentional\nc.kill()\n",
        },
        {
          code: "const a = value\nconst b = helper.run()\nconst c = (() => ({}))()\nconst d = spawn('git', ['status'])\nexport const computed = d['stderr']\n",
        },
      ],
      invalid: [
        {
          code: "const c = spawn('git', ['status'])\nc.stderr.on('data', () => {})\n",
          errors: [{ messageId: 'bareSpawnAccess' }],
        },
        {
          code: "const child = helper.spawn('node', ['-v'])\nchild.kill()\n",
          errors: [{ messageId: 'bareSpawnAccess' }],
        },
      ],
    })
  })

  it('ignores malformed CallExpression without callee', () => {
    let reported = 0
    const listeners = rule.create({
      sourceCode: { text: '' },
      report() {
        reported += 1
      },
    } as unknown as RuleContext)
    listeners.VariableDeclarator?.({
      type: 'VariableDeclarator',
      id: { type: 'Identifier', name: 'c' },
      init: { type: 'CallExpression', callee: undefined },
    } as unknown as AstNode<'VariableDeclarator'>)
    assert.equal(reported, 0)
  })
})
