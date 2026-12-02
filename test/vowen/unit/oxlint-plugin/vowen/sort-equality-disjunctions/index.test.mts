import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/sort-equality-disjunctions/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('sort-equality-disjunctions', () => {
  it('sorts homogeneous string equality/inequality chains alphanumerically', () => {
    new RuleTester().run('sort-equality-disjunctions', rule, {
      valid: [
        {
          code: "export const ok = kind === 'alpha' || kind === 'beta'\nexport const notOk = kind !== 'a' && kind !== 'b'\nexport const mixed = a === 'b' || b === 'a'\nexport const nonBinary = kind || kind === 'a'\nexport const looseEq = kind == 'b' || kind == 'a'\nexport const numLit = kind === 2 || kind === 1\nexport const callLeft = getKind() === 'b' || getKind() === 'a'\nexport const mixedOps = kind === 'b' || kind !== 'a'\nexport const wrongOrOp = kind !== 'b' || kind !== 'a'\nexport const wrongAndOp = kind === 'b' && kind === 'a'\nexport const nullish = kind ?? fallback\n",
        },
        {
          code: "// @lockstep-mirror packages/foo/bar.ts @ 0000000000000000000000000000000000000000\nexport const ok = kind === 'zeta' || kind === 'alpha'\n",
        },
      ],
      invalid: [
        {
          code: "export const ok = kind === 'zeta' || kind === 'alpha' || kind === 'beta'\n",
          errors: [{ messageId: 'unsorted' }],
          output:
            "export const ok = kind === 'alpha' || kind === 'beta' || kind === 'zeta'\n",
        },
        {
          code: "export const no = item.type !== 'z' && item.type !== 'a'\n",
          errors: [{ messageId: 'unsorted' }],
          output: "export const no = item.type !== 'a' && item.type !== 'z'\n",
        },
        {
          code: "export const commented = kind === 'z' || /* keep */ kind === 'a'\n",
          errors: [{ messageId: 'unsorted' }],
          output: null,
        },
      ],
    })
  })

  it('handles sourceCode without getCommentsInside', () => {
    const reported: unknown[] = []
    const visitors = rule.create({
      sourceCode: {
        text: '',
        getText: (n?: { name?: string; raw?: string }) =>
          n?.name ?? n?.raw ?? '',
      },
      report(entry: unknown) {
        reported.push(entry)
      },
    } as Parameters<typeof rule.create>[0])

    visitors.LogicalExpression({
      type: 'LogicalExpression',
      operator: '||',
      left: {
        type: 'BinaryExpression',
        operator: '===',
        left: { type: 'Identifier', name: 'k' },
        right: { type: 'Literal', value: 'z', raw: "'z'" },
      },
      right: {
        type: 'BinaryExpression',
        operator: '===',
        left: { type: 'Identifier', name: 'k' },
        right: { type: 'Literal', value: 'a', raw: "'a'" },
      },
    } as Parameters<typeof visitors.LogicalExpression>[0])
    assert.equal(reported.length, 1)
  })
})
