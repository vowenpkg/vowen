import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-vitest-focused-tests/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-vitest-focused-tests', () => {
  it('flags .only and fit/fdescribe focused vitest calls', () => {
    new RuleTester().run('no-vitest-focused-tests', rule, {
      valid: [
        {
          code: "import { describe, expect, it } from 'vitest'\ndescribe('suite', () => { it('ok', () => { expect(1).toBe(1) }) })\n",
          filename: 'sample.test.mts',
        },
        {
          code: "import { it } from 'vitest'\nit.only('ignored outside tests', () => {})\n",
          filename: 'sample.mts',
        },
      ],
      invalid: [
        {
          code: "import { it } from 'vitest'\nit.only('focused', () => {})\n",
          filename: 'sample.test.mts',
          errors: [{ messageId: 'focused' }],
        },
        {
          code: "import { describe } from 'vitest'\ndescribe.only('focused suite', () => {})\n",
          filename: 'sample.test.mts',
          errors: [{ messageId: 'focused' }],
        },
        {
          code: "import { fit } from 'vitest'\nfit('focused alias', () => {})\n",
          filename: 'sample.test.mts',
          errors: [{ messageId: 'focused' }],
        },
      ],
    })
  })

  it('ignores CallExpression before Program runs', () => {
    let reported = 0
    const visitors = rule.create({
      filename: 'sample.test.mts',
      report() {
        reported += 1
      },
    } as never)
    visitors.CallExpression?.({
      type: 'CallExpression',
      callee: { type: 'Identifier', name: 'fit' },
      arguments: [],
    } as never)
    assert.equal(reported, 0)
  })
})
