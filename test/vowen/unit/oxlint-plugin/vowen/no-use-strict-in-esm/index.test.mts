import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-use-strict-in-esm/index.mts'
import type { RuleContext } from '../../../../../../.config/oxlint-plugin/lib/rule/types.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-use-strict-in-esm', () => {
  it('flags and removes use strict directives in .mjs and .mts files', () => {
    new RuleTester().run('no-use-strict-in-esm', rule, {
      valid: [
        {
          code: 'export const x = 1\n',
          filename: 'mod.mts',
        },
        {
          code: "'hello'\nexport const x = 1\n",
          filename: 'mod.mts',
        },
        {
          code: "'use strict'\nmodule.exports = 1\n",
          filename: 'mod.cjs',
        },
      ],
      invalid: [
        {
          code: "'use strict'\nexport const x = 1\n",
          filename: 'mod.mts',
          errors: [{ messageId: 'useStrictInEsm' }],
          output: '\nexport const x = 1\n',
        },
        {
          code: "'use strict';\nexport const y = 2\n",
          filename: 'mod.mjs',
          errors: [{ messageId: 'useStrictInEsm' }],
          output: '\nexport const y = 2\n',
        },
      ],
    })
  })

  it('supports legacy getFilename fallback and missing filename', () => {
    const withGetFilename = rule.create({
      getFilename: () => 'mod.mts',
    } as unknown as RuleContext)
    assert.equal(typeof withGetFilename.ExpressionStatement, 'function')

    const withoutFilename = rule.create({} as unknown as RuleContext)
    assert.deepEqual(withoutFilename, {})
  })
})
