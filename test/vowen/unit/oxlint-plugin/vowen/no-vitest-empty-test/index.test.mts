import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-vitest-empty-test/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-vitest-empty-test', () => {
  it('flags vitest tests without assertions and allows node:test or tests with expect/assert', () => {
    new RuleTester().run('no-vitest-empty-test', rule, {
      valid: [
        {
          code: "import { expect, it } from 'vitest'\nit('adds', () => { expect(1 + 1).toBe(2) })\n",
          filename: 'sample.test.mts',
        },
        {
          code: "import { it } from 'vitest'\nconst expectShape = (v: unknown) => v\nit('helper', () => { expectShape(1) })\n",
          filename: 'sample.test.mts',
        },
        {
          code: "import { it } from 'vitest'\nit.todo('later', () => {})\nit.skip('skipped', () => {})\n",
          filename: 'sample.test.mts',
        },
        {
          code: "import { it } from 'vitest'\nconst runner = () => {}\nit('external callback', runner)\n",
          filename: 'sample.test.mts',
        },
        {
          code: "import { it } from 'vitest'\nit('ignored outside test files', () => {})\n",
          filename: 'sample.mts',
        },
        {
          code: "import { it } from './custom-test.mts'\nit('custom runner', () => {})\n",
          filename: 'sample.test.mts',
        },
        {
          code: "import { it } from 'node:test'\nit('throws', () => {})\n",
          filename: 'sample.test.mts',
        },
      ],
      invalid: [
        {
          code: "import { it } from 'vitest'\nit('does nothing', () => { const x = 1 + 1 })\n",
          filename: 'sample.test.mts',
          errors: [{ messageId: 'noAssertion' }],
        },
        {
          code: "import { it } from 'vitest'\nconst name = 'dyn'\nit(name, () => { (() => {})() })\n",
          filename: 'sample.test.mts',
          errors: [{ messageId: 'noAssertion' }],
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
      callee: { type: 'Identifier', name: 'it' },
      arguments: undefined,
    }
    visitors.CallExpression?.(callNode as never)
    assert.equal(reported, 0)
    visitors.Program?.({
      type: 'Program',
      body: [
        {
          type: 'ImportDeclaration',
          source: { type: 'Literal', value: 'vitest' },
          specifiers: [
            {
              type: 'ImportSpecifier',
              imported: { type: 'Identifier', name: 'it' },
              local: { type: 'Identifier', name: 'it' },
            },
          ],
        },
      ],
    } as never)
    visitors.CallExpression?.(callNode as never)
    assert.equal(reported, 0)
  })
})
