import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule, {
  isThreeWayCompare,
} from '../../../../../../.config/oxlint-plugin/vowen/prefer-vowen-lib-compare-str/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-vowen-lib-compare-str', () => {
  it('flags inline three-way comparison ternaries outside excluded directories', () => {
    new RuleTester().run('prefer-vowen-lib-compare-str', rule, {
      valid: [
        {
          filename: 'src/sort.mts',
          code: 'export const cmp = (a: string, b: string) => a.localeCompare(b)\n',
        },
        {
          filename: 'src/.claude/hooks/sort.mts',
          code: 'export const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)\n',
        },
        {
          filename: 'src/sorts/compare.mts',
          code: 'export const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)\n',
        },
        {
          filename: 'src/sort.mts',
          code: '// oxlint-disable-next-line vowen/prefer-vowen-lib-compare-str -- intentional\nexport const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)\n',
        },
        {
          filename: 'src/sort.mts',
          code: [
            'export const notLt = (a: string, b: string) => (a === b ? -1 : a > b ? 1 : 0)',
            'export const memberPair = (a: { k: string }, b: { k: string }) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0)',
            'export const nonNeg = (a: string, b: string) => (a < b ? 1 : a > b ? -1 : 0)',
            'export const nonNumNeg = (a: string, b: string, x: number) => (a < b ? -x : a > b ? 1 : 0)',
            'export const noInner = (a: string, b: string) => (a < b ? -1 : 0)',
            'export const swappedInner = (a: string, b: string) => (a < b ? -1 : b > a ? 1 : 0)',
            'export const diffVarInner = (a: string, b: string, c: string) => (a < b ? -1 : a > c ? 1 : 0)',
            'export const badInnerOp = (a: string, b: string) => (a < b ? -1 : a === b ? 1 : 0)',
            'export const nonPos = (a: string, b: string) => (a < b ? -1 : a > b ? -1 : 0)',
            'export const strPos = (a: string, b: string) => (a < b ? -1 : a > b ? "x" : 0)',
            'export const nonZeroEq = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 2)',
            '',
          ].join('\n'),
        },
      ],
      invalid: [
        {
          filename: 'src/sort.mts',
          code: 'export const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)\n',
          errors: [{ messageId: 'banned' }],
        },
        {
          filename: 'src/sort.mts',
          code: 'export const desc = (a: string, b: string) => (a < b ? -2 : a > b ? 2 : 0)\n',
          errors: [{ messageId: 'banned' }],
        },
      ],
    })
  })

  it('handles missing AST child nodes and physicalFilename fallback', () => {
    assert.equal(
      isThreeWayCompare({
        type: 'ConditionalExpression',
        test: {
          type: 'BinaryExpression',
          operator: '<',
          left: { type: 'Identifier', name: 'a' },
          right: { type: 'Identifier', name: 'b' },
        },
        consequent: undefined,
        alternate: undefined,
      } as never),
      false,
    )

    const visitor = rule.create({
      physicalFilename: '/repo/src/sorts/index.mts',
      sourceCode: { getText: () => '', text: '' },
      report() {},
    } as never)
    assert.deepEqual(visitor, {})

    const fallbackVisitor = rule.create({
      sourceCode: { getText: () => '', text: '' },
      report() {},
    } as never)
    assert.equal(typeof fallbackVisitor.ConditionalExpression, 'function')
  })
})
