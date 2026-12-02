import { strict as assert } from 'node:assert'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-error-message-helper/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-error-message-helper', () => {
  it('flags manual error message extraction and rewrites to errorMessage()', () => {
    new RuleTester().run('prefer-error-message-helper', rule, {
      valid: [
        {
          code: "import { errorMessage } from './errors/message.mts'\nexport const msg = errorMessage(err)\n",
        },
        {
          code: "logger.error('context', String(err))\n",
        },
        {
          code: 'export const a = getErr() instanceof Error ? err.message : String(err)\n',
        },
        {
          code: 'export const b = err instanceof TypeError ? err.message : String(err)\n',
        },
        {
          code: "export const c = err instanceof Error ? err['message'] : String(err)\n",
        },
        {
          code: 'export const d = err instanceof Error ? err.name : String(err)\n',
        },
        {
          code: 'export const e = err instanceof Error ? other.message : String(err)\n',
        },
        {
          code: "export const f = err instanceof Error ? err.message : 'fallback'\n",
        },
        {
          code: 'export const g = err instanceof Error ? err.message : String()\n',
        },
        {
          code: 'export const h = err instanceof Error ? err.message : String(other)\n',
        },
        {
          code: 'export const i = err.stack || err.message\n',
        },
        {
          code: 'export const j = getErr().stack ?? err.message\n',
        },
        {
          code: 'export const k = err.stack ?? err.stack\n',
        },
        {
          code: 'export const l = log(String(err))\n',
        },
        {
          code: "export const m = logger['error'](String(err))\n",
        },
        {
          code: 'export const n = logger.warn(String(err))\n',
        },
      ],
      invalid: [
        {
          code: "import { errorMessage } from './errors/message.mts'\nexport const msg = err instanceof Error ? err.message : String(err)\n",
          errors: [{ messageId: 'preferErrorMessageHelper' }],
          output:
            "import { errorMessage } from './errors/message.mts'\nexport const msg = errorMessage(err)\n",
        },
        {
          code: "import { errorMessage } from './errors/message.mts'\nexport const msg = err.stack ?? err.message\n",
          errors: [{ messageId: 'preferErrorMessageHelper' }],
          output:
            "import { errorMessage } from './errors/message.mts'\nexport const msg = errorMessage(err)\n",
        },
        {
          code: "import { errorMessage } from './errors/message.mts'\nexport const a = err instanceof Error ? err.stack : String(err)\nexport const b = err.message ?? err.stack\n",
          errors: [
            { messageId: 'preferErrorMessageHelper' },
            { messageId: 'preferErrorMessageHelper' },
          ],
          output:
            "import { errorMessage } from './errors/message.mts'\nexport const a = errorMessage(err)\nexport const b = errorMessage(err)\n",
        },
        {
          code: 'throw String(err)\n',
          errors: [{ messageId: 'preferErrorMessageHelper' }],
          output: null,
        },
        {
          code: 'const errorMessage = (x: unknown) => String(x)\nlogger.error(String(err))\nexport { errorMessage }\n',
          errors: [{ messageId: 'preferErrorMessageHelper' }],
          output: null,
        },
      ],
    })
  })

  it('ignores parentless String(err) CallExpression nodes', () => {
    let reported = 0
    const context = {
      sourceCode: { ast: { body: [] }, getText: () => '' },
      report: () => {
        reported += 1
      },
    }
    const listeners = rule.create(
      context as unknown as Parameters<typeof rule.create>[0],
    )
    listeners.CallExpression({
      type: 'CallExpression',
      callee: { type: 'Identifier', name: 'String' },
      arguments: [{ type: 'Identifier', name: 'err' }],
      parent: undefined,
    } as unknown as Parameters<typeof listeners.CallExpression>[0])
    assert.equal(reported, 0)
  })
})
