import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/sort-boolean-chains/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('sort-boolean-chains', () => {
  it('sorts 3+ identifier boolean test chains alphanumerically while skipping guards and value positions', () => {
    new RuleTester().run('sort-boolean-chains', rule, {
      valid: [
        {
          code: 'if (alpha && beta && gamma) {}\nif (zebra && alpha) {}\nexport const picked = c && a && b\nif (gamma ?? alpha ?? beta) {}\nif (gamma && obj.alpha && beta) {}\nif (beta && alpha && beta) {}\n',
        },
        {
          code: '// @lockstep-mirror packages/foo/bar.ts @ 0000000000000000000000000000000000000000\nif (gamma && alpha && beta) {}\n',
        },
      ],
      invalid: [
        {
          code: 'if (gamma && alpha && beta) {}\n',
          errors: [{ messageId: 'unsorted' }],
          output: 'if (alpha && beta && gamma) {}\n',
        },
        {
          code: 'export const ok = !(zebra || alpha || middle)\n',
          errors: [{ messageId: 'unsorted' }],
          output: 'export const ok = !(alpha || middle || zebra)\n',
        },
        {
          code: 'export const ternary = gamma && alpha && beta ? 1 : 2\n',
          errors: [{ messageId: 'unsorted' }],
          output: 'export const ternary = alpha && beta && gamma ? 1 : 2\n',
        },
        {
          code: 'while (gamma && alpha && beta) { break }\n',
          errors: [{ messageId: 'unsorted' }],
          output: 'while (alpha && beta && gamma) { break }\n',
        },
        {
          code: 'do { break } while (gamma && alpha && beta)\n',
          errors: [{ messageId: 'unsorted' }],
          output: 'do { break } while (alpha && beta && gamma)\n',
        },
        {
          code: 'for (; gamma && alpha && beta; ) { break }\n',
          errors: [{ messageId: 'unsorted' }],
          output: 'for (; alpha && beta && gamma; ) { break }\n',
        },
        {
          code: 'if (ready() && (gamma || alpha || beta)) {}\n',
          errors: [{ messageId: 'unsorted' }],
          output: 'if (ready() && (alpha || beta || gamma)) {}\n',
        },
        {
          code: 'if (gamma && /* keep attribution */ alpha && beta) {}\n',
          errors: [{ messageId: 'unsorted' }],
          output: null,
        },
      ],
    })
  })

  it('handles sourceCode without getCommentsInside and parentless nodes', () => {
    const reported: unknown[] = []
    const visitors = rule.create({
      sourceCode: { text: '' },
      report(entry: unknown) {
        reported.push(entry)
      },
    } as Parameters<typeof rule.create>[0])

    visitors.LogicalExpression({
      type: 'LogicalExpression',
      operator: '&&',
      left: { type: 'Identifier', name: 'c' },
      right: { type: 'Identifier', name: 'a' },
    } as Parameters<typeof visitors.LogicalExpression>[0])
    assert.equal(reported.length, 0)

    const ifNode: Record<string, unknown> = { type: 'IfStatement' }
    const inner = {
      type: 'LogicalExpression',
      operator: '&&',
      left: { type: 'Identifier', name: 'c' },
      right: { type: 'Identifier', name: 'a' },
    }
    const outer = {
      type: 'LogicalExpression',
      operator: '&&',
      left: inner,
      right: { type: 'Identifier', name: 'b' },
      parent: ifNode,
    }
    ifNode['test'] = outer
    visitors.LogicalExpression(
      outer as unknown as Parameters<typeof visitors.LogicalExpression>[0],
    )
    assert.equal(reported.length, 1)
  })
})
