import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type {
  AstNode,
  RuleContext,
} from '../../../../../../.config/oxlint-plugin/lib/rule/types.mts'
import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-mirror-lock-write/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-mirror-lock-write', () => {
  it('flags bare fs write/copy calls except inside fs/mirror-lock.mts', () => {
    new RuleTester().run('prefer-mirror-lock-write', rule, {
      valid: [
        { code: 'writeThroughMirrorLock(dest, text)\n' },
        {
          code: 'writeFileSync(dest, text)\n',
          filename: '.vowen/scripts/fs/mirror-lock.mts',
        },
        {
          code: "fs['writeFileSync'](dest, text)\ngetWriter()()\n",
        },
      ],
      invalid: [
        {
          code: 'writeFileSync(dest, text)\n',
          errors: [{ messageId: 'bareMirrorWrite' }],
        },
        {
          code: 'fs.copyFileSync(src, dest)\n',
          errors: [{ messageId: 'bareMirrorWrite' }],
        },
        {
          code: 'fs.promises.writeFile(dest, text)\ncpSync(src, dest)\nfs.cp(src, dest, cb)\n',
          errors: [
            { messageId: 'bareMirrorWrite' },
            { messageId: 'bareMirrorWrite' },
            { messageId: 'bareMirrorWrite' },
          ],
        },
      ],
    })
  })

  it('ignores synthetic CallExpression nodes missing a callee', () => {
    const reports: unknown[] = []
    const visitor = rule.create({
      filename: 'src/other.mts',
      report: info => {
        reports.push(info)
      },
    } as unknown as RuleContext)
    assert.ok(visitor.CallExpression)
    visitor.CallExpression({
      type: 'CallExpression',
    } as unknown as AstNode<'CallExpression'>)
    assert.equal(reports.length, 0)
  })
})
