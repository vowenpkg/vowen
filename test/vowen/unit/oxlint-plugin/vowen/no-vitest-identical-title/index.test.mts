import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-vitest-identical-title/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-vitest-identical-title', () => {
  it('flags duplicate test or describe titles within the same scope', () => {
    new RuleTester().run('no-vitest-identical-title', rule, {
      valid: [
        {
          code: "import { describe, expect, it } from 'vitest'\nconst dyn = 'x'\ndescribe('a', () => {\n  it('works', () => { expect(1).toBe(1) })\n  it(dyn, () => {})\n  it(`tpl ${dyn}`, () => {})\n  it()\n})\ndescribe('b', () => {\n  it('works', () => {})\n  it.each([1, 2])('case', () => {})\n  it.each([1, 2])('case', () => {})\n  it.for([1, 2])('caseFor', () => {})\n  it.for([1, 2])('caseFor', () => {})\n})\n",
          filename: 'sample.test.mts',
        },
        {
          code: "import { it } from 'vitest'\nit('dup', () => {})\nit('dup', () => {})\n",
          filename: 'sample.mts',
        },
      ],
      invalid: [
        {
          code: "import { it } from 'vitest'\nit('works', () => {})\nit('works', () => {})\n",
          filename: 'sample.test.mts',
          errors: [{ messageId: 'duplicate' }],
        },
        {
          code: "import { describe } from 'vitest'\ndescribe('group', () => {})\ndescribe(`group`, () => {})\n",
          filename: 'sample.test.mts',
          errors: [{ messageId: 'duplicate' }],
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
      callee: { type: 'Identifier', name: 'it' },
      arguments: [],
    } as never)
    assert.equal(reported, 0)
  })
})
