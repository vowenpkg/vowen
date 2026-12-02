import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule, {
  disabledRuleNames,
  disableReason,
  mergeDisableDirectives,
} from '../../../../../../.config/oxlint-plugin/vowen/lint-disable-precedes-code/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('lint-disable-precedes-code', () => {
  it('flags stacked disable directives and directives placed above comments', () => {
    new RuleTester().run('lint-disable-precedes-code', rule, {
      valid: [
        {
          code: '',
        },
        {
          code: '// Explanation above.\n// oxlint-disable-next-line eslint/no-console -- intentional\nconsole.log(1)\n',
        },
        {
          code: '// oxlint-disable-next-line vowen/a, vowen/b -- combined\nexport const x = 1\n',
        },
      ],
      invalid: [
        {
          code: '// oxlint-disable-next-line vowen/a -- first\n// oxlint-disable-next-line vowen/b -- second\nexport const x = 1\n',
          errors: [{ messageId: 'stackedDisables' }],
        },
        {
          code: '// oxlint-disable-next-line vowen/a\n// eslint-disable-next-line no-console',
          errors: [{ messageId: 'stackedDisables' }],
        },
        {
          code: '// oxlint-disable-next-line eslint/no-console -- reason\n// continued prose\nconsole.log(1)\n',
          errors: [{ messageId: 'disableAboveComment' }],
        },
      ],
    })
  })

  it('handles non-directive lines and edge inputs in helper functions', () => {
    assert.deepEqual(disabledRuleNames('const x = 1'), [])
    assert.equal(disableReason('const x = 1'), undefined)
    assert.equal(
      disableReason('// oxlint-disable-next-line vowen/a'),
      undefined,
    )
    assert.equal(
      mergeDisableDirectives(['// oxlint-disable-next-line vowen/a']),
      undefined,
    )
    assert.equal(
      mergeDisableDirectives([
        '// oxlint-disable-next-line , -- a',
        '// oxlint-disable-next-line , -- b',
      ]),
      undefined,
    )
  })
})
