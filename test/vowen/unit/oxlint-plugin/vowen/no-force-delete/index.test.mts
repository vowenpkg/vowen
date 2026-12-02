import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule, {
  calleeName,
  forceTrueProperty,
} from '../../../../../../.config/oxlint-plugin/vowen/no-force-delete/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-force-delete', () => {
  it('flags forced deletion calls and force: true options on delete helpers', () => {
    new RuleTester().run('no-force-delete', rule, {
      valid: [
        { code: "safeDelete('/tmp/scratch')\n" },
        { code: "safeDeleteSync('/tmp/scratch', { force: false })\n" },
        {
          code: "fs.rmSync('/tmp/scratch', { force: true, recursive: true })\n",
        },
        {
          code: "(() => {})()\nsafeDelete('/tmp/scratch', opts)\nsafeDelete('/tmp/scratch', { ...opts, [dyn]: true, dryRun: true })\n",
        },
      ],
      invalid: [
        {
          code: "safeDelete('/tmp/scratch', { force: true })\n",
          errors: [{ messageId: 'forced' }],
        },
        {
          code: "obj.safeDelete('/tmp/scratch', { 'force': true })\n",
          errors: [{ messageId: 'forced' }],
        },
        {
          code: "deleteAsync('/tmp/scratch', { force: true })\n",
          errors: [{ messageId: 'forced' }],
        },
        {
          code: "forceDelete('/tmp/scratch')\n",
          errors: [{ messageId: 'forcingCallee' }],
        },
        {
          code: "forceDeleteSync('/tmp/scratch')\n",
          errors: [{ messageId: 'forcingCallee' }],
        },
      ],
    })
  })

  it('handles defensive AST helper guards', () => {
    assert.equal(calleeName({ type: 'CallExpression' } as never), undefined)
    assert.equal(
      calleeName({
        type: 'CallExpression',
        callee: { type: 'FunctionExpression' },
      } as never),
      undefined,
    )
    assert.equal(forceTrueProperty(undefined), undefined)
  })
})
