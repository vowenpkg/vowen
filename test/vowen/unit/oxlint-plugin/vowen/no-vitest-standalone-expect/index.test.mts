import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-vitest-standalone-expect/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-vitest-standalone-expect', () => {
  it('flags expect() calls outside test or hook callbacks', () => {
    new RuleTester().run('no-vitest-standalone-expect', rule, {
      valid: [
        {
          code: "import { beforeEach, describe, expect, it } from 'vitest'\nconst helper = () => 1\nconst obj = { method: (fn: () => void) => fn() }\nconst make = () => (fn: () => void) => fn()\nobj.method(() => { helper() })\nmake()(() => { helper() })\ndescribe('suite', () => {\n  beforeEach(() => { expect(true).toBe(true) })\n  it('works', () => { expect(1).toBe(1) })\n})\n",
          filename: 'sample.test.mts',
        },
        {
          code: "import { expect } from 'vitest'\nexpect(1).toBe(1)\n",
          filename: 'sample.mts',
        },
      ],
      invalid: [
        {
          code: "import { describe, expect } from 'vitest'\ndescribe('suite', () => { expect(1).toBe(1) })\n",
          filename: 'sample.test.mts',
          errors: [{ messageId: 'standalone' }],
        },
        {
          code: "import { expect } from 'vitest'\nexpect(1).toBe(1)\n",
          filename: 'sample.test.mts',
          errors: [{ messageId: 'standalone' }],
        },
      ],
    })
  })

  it('allows expect() inside configured additionalTestBlockFunctions', () => {
    new RuleTester().run('no-vitest-standalone-expect', rule, {
      ruleOptions: { additionalTestBlockFunctions: ['cmdit'] },
      valid: [
        {
          code: "import { expect } from 'vitest'\ncmdit('runs', () => { expect(1).toBe(1) })\ncmdit.skip('skipped', () => { expect(1).toBe(1) })\n",
          filename: 'sample.test.mts',
        },
      ],
      invalid: [],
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
      callee: { type: 'Identifier', name: 'expect' },
      arguments: [],
    } as never)
    assert.equal(reported, 0)
  })
})
