import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-vitest-skipped-tests/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-vitest-skipped-tests', () => {
  it('flags unconditional .skip and x* aliases while allowing conditional skips', () => {
    new RuleTester().run('no-vitest-skipped-tests', rule, {
      valid: [
        {
          code: "import { describe, expect, it } from 'vitest'\nit.skipIf(process.platform === 'win32')('posix only', () => {})\nit.runIf(true)('conditional', () => {})\ndescribe('group', { skip: false }, () => {\n  it('with options', { timeout: 100, ['skip']: false }, () => { expect(1).toBe(1) })\n})\n",
          filename: 'sample.test.mts',
        },
        {
          code: "import { it } from 'vitest'\nit.skip('ignored outside tests', () => {})\n",
          filename: 'sample.mts',
        },
      ],
      invalid: [
        {
          code: "import { it } from 'vitest'\nit.skip('disabled', () => {})\n",
          filename: 'sample.test.mts',
          errors: [{ messageId: 'skipped' }],
        },
        {
          code: "import { xit } from 'vitest'\nxit('disabled alias', () => {})\n",
          filename: 'sample.test.mts',
          errors: [{ messageId: 'skipped' }],
        },
      ],
    })
  })

  it('handles CallExpression before Program and missing arguments array safely', () => {
    let reported = 0
    const visitors = rule.create({
      filename: 'sample.test.mts',
      report() {
        reported += 1
      },
    } as never)
    const callNode = {
      type: 'CallExpression',
      callee: {
        type: 'MemberExpression',
        computed: false,
        object: { type: 'Identifier', name: 'it' },
        property: { type: 'Identifier', name: 'skip' },
      },
      arguments: undefined,
    }
    visitors.CallExpression?.(callNode as never)
    assert.equal(reported, 0)
    visitors.Program?.({ type: 'Program', body: [] } as never)
    visitors.CallExpression?.(callNode as never)
    assert.equal(reported, 1)
  })
})
