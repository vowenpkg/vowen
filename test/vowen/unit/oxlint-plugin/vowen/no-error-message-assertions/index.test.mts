import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule, {
  assertMethodName,
  comparedText,
  expectMatcher,
  isErrorReceiver,
  isMessageSubject,
} from '../../../../../../.config/oxlint-plugin/vowen/no-error-message-assertions/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-error-message-assertions', () => {
  it('flags assertions matching error or guard message prose in test files', () => {
    new RuleTester().run('no-error-message-assertions', rule, {
      valid: [
        {
          code: "assert.equal(err.code, 'ERR_INVALID_ARG')\nassert.match(msg, /^Fix:/)\n",
          filename: 'sample.test.mts',
        },
        {
          code: "assert.equal(err.message, 'Something went wrong in the runner')\n",
          filename: 'sample.mts',
        },
        {
          code: [
            "assert.equal(data.message, 'Something went wrong')",
            "assert.equal(getErr().message, 'Something went wrong')",
            "assert.equal(1 + 2, 'Something went wrong')",
            'assert.equal(msg)',
            'assert.ok(true)',
            'expect(err.message).toBeDefined()',
            "expect(err.code).toBe('ERR_BAD')",
          ].join('\n'),
          filename: 'sample.test.mts',
        },
      ],
      invalid: [
        {
          code: "assert.equal(err.message, 'Something went wrong')\n",
          filename: 'sample.test.mts',
          errors: [{ messageId: 'messageProse' }],
        },
        {
          code: 'expect(result.message).toMatch(/the plugin failed to load the target file/)\n',
          filename: 'sample.test.mts',
          errors: [{ messageId: 'messageProse' }],
        },
        {
          code: "assert.ok(msg.includes('could not find the requested binary anywhere'))\n",
          filename: 'sample.test.mts',
          errors: [{ messageId: 'messageProse' }],
        },
        {
          code: "assert.equal(ctx.err.message, 'Something went wrong')\n",
          filename: 'sample.test.mts',
          errors: [{ messageId: 'messageProse' }],
        },
        {
          code: "assert.equal(err!.message, 'Something went wrong')\n",
          filename: 'sample.test.mts',
          errors: [{ messageId: 'messageProse' }],
        },
        {
          code: "assert.equal((ctx?.err).message, 'Something went wrong')\n",
          filename: 'sample.test.mts',
          errors: [{ messageId: 'messageProse' }],
        },
        {
          code: "assert.equal(r?.message ?? '', 'Something went wrong')\n",
          filename: 'sample.test.mts',
          errors: [{ messageId: 'messageProse' }],
        },
        {
          code: "assert.equal(msg!, 'Something went wrong')\n",
          filename: 'sample.test.mts',
          errors: [{ messageId: 'messageProse' }],
        },
        {
          code: "assert.equal(foo.block, 'Something went wrong')\n",
          filename: 'sample.test.mts',
          errors: [{ messageId: 'messageProse' }],
        },
        {
          code: "assert.equal(nudgeMessage(), 'Something went wrong')\n",
          filename: 'sample.test.mts',
          errors: [{ messageId: 'messageProse' }],
        },
        {
          code: 'assert.equal(err.message, `Something went wrong`)\n',
          filename: 'sample.test.mts',
          errors: [{ messageId: 'messageProse' }],
        },
        {
          code: "expect(err.message).not.toBe('Something went wrong')\n",
          filename: 'sample.test.mts',
          errors: [{ messageId: 'messageProse' }],
        },
      ],
    })
  })

  it('handles defensive AST helper guards', () => {
    assert.equal(isErrorReceiver(undefined), false)
    assert.equal(
      isErrorReceiver({
        type: 'ChainExpression',
        expression: { type: 'Identifier', name: 'err' },
      } as never),
      true,
    )
    assert.equal(
      isErrorReceiver({
        type: 'MemberExpression',
        computed: false,
        object: { type: 'Identifier', name: 'ctx' },
        property: { type: 'Identifier', name: 'err' },
      } as never),
      true,
    )
    assert.equal(isMessageSubject(undefined), false)
    assert.equal(
      isMessageSubject({
        type: 'ChainExpression',
        expression: { type: 'Identifier', name: 'msg' },
      } as never),
      true,
    )
    assert.equal(comparedText(undefined), undefined)
    assert.equal(
      assertMethodName({ type: 'Identifier', name: 'x' } as never),
      undefined,
    )
    assert.equal(
      expectMatcher({ type: 'Identifier', name: 'x' } as never),
      undefined,
    )
  })
})
