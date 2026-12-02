import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule, {
  enclosingLifecycleHook,
} from '../../../../../../.config/oxlint-plugin/vowen/no-sync-rm-in-test-lifecycle/index.mts'
import type {
  AstNode,
  RuleContext,
} from '../../../../../../.config/oxlint-plugin/lib/rule/types.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-sync-rm-in-test-lifecycle', () => {
  it('flags sync deletion calls inside vitest/node lifecycle hooks', () => {
    new RuleTester().run('no-sync-rm-in-test-lifecycle', rule, {
      valid: [
        {
          code: 'afterEach(async () => { await safeDelete(tmpDir) })\n',
        },
        {
          code: 'it("cleans", () => { safeDeleteSync(tmpDir) })\n',
        },
        {
          code: 'safeDeleteSync(tmpDir)\n',
        },
        {
          code: "afterEach(() => { fs['rmSync'](tmpDir) })\n",
        },
        {
          code: 'afterEach(() => { fs.existsSync(tmpDir) })\n',
        },
        {
          code: 'afterEach(() => { customObj.rmSync(tmpDir) })\n',
        },
        {
          code: 'afterEach(() => { getFs().rmSync(tmpDir) })\n',
        },
      ],
      invalid: [
        {
          code: 'afterEach(() => { safeDeleteSync(tmpDir) })\n',
          errors: [{ messageId: 'syncDelete' }],
        },
        {
          code: 'beforeAll(() => { fs.rmSync(tmpDir, { recursive: true }) })\n',
          errors: [{ messageId: 'syncDelete' }],
        },
        {
          code: 'afterAll(() => { node.fs.rmSync(tmpDir, { recursive: true }) })\n',
          errors: [{ messageId: 'syncDelete' }],
        },
      ],
    })
  })

  it('handles defensive falsy nodes in enclosingLifecycleHook and CallExpression', () => {
    assert.equal(
      enclosingLifecycleHook(undefined as unknown as AstNode),
      undefined,
    )
    const visitors = rule.create({} as unknown as RuleContext)
    assert.doesNotThrow(() => {
      visitors.CallExpression({} as unknown as AstNode<'CallExpression'>)
    })
  })
})
