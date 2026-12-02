import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-cached-for-on-iterable/index.mts'
import type {
  AstNode,
  RuleContext,
} from '../../../../../../.config/oxlint-plugin/lib/rule/types.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-cached-for-on-iterable', () => {
  it('flags cached-for loops, .length, and indexed access on Set/Map/Iterable bindings', () => {
    new RuleTester().run('no-cached-for-on-iterable', rule, {
      valid: [
        {
          code: 'const items = [1, 2, 3]\nfor (let i = 0, { length } = items; i < length; i += 1) { console.log(items[i]) }\n',
        },
        {
          code: 'const seen = new Set<string>()\nfor (const item of seen) { console.log(item) }\nexport const count = seen.size\nexport const first = getItems().length\n',
        },
        {
          code: 'let k = 0\nfor (k = 0; k < 2; k += 1) {}\nfor (let i = 0; i < 2; i += 1) {}\nfor (let i = 0, j = 1; i < 2; i += 1) {}\n',
        },
      ],
      invalid: [
        {
          code: 'const seen = new Set<string>()\nfor (let i = 0, { length } = seen; i < length; i += 1) { console.log(seen[i]) }\n',
          errors: [{ messageId: 'noCachedForOnIterable' }],
        },
        {
          code: 'const entries = new Map<string, number>()\nexport const n = entries.length\n',
          errors: [{ messageId: 'lengthOnIterable' }],
        },
        {
          code: 'export function first(items: Iterable<string>) { return items[0] }\n',
          errors: [{ messageId: 'indexedAccessOnIterable' }],
        },
        {
          code: 'const seen = new Set<string>()\nconst idx = 0\nexport const picked = seen[idx]\n',
          errors: [{ messageId: 'indexedAccessOnIterable' }],
        },
      ],
    })
  })

  it('skips AssignmentPattern destructure targets on .length', () => {
    let reported = 0
    const listeners = rule.create({
      report() {
        reported += 1
      },
    } as unknown as RuleContext)
    const prog = {
      type: 'Program',
      body: [
        {
          type: 'VariableDeclaration',
          declarations: [
            {
              type: 'VariableDeclarator',
              id: { type: 'Identifier', name: 'seen' },
              init: {
                type: 'NewExpression',
                callee: { type: 'Identifier', name: 'Set' },
                arguments: [],
              },
            },
          ],
        },
      ],
    }
    const assign = { type: 'AssignmentPattern', parent: prog } as Record<
      string,
      unknown
    >
    const member = {
      type: 'MemberExpression',
      computed: false,
      object: { type: 'Identifier', name: 'seen' },
      property: { type: 'Identifier', name: 'length' },
      parent: assign,
    }
    assign['left'] = member
    listeners.MemberExpression?.(
      member as unknown as AstNode<'MemberExpression'>,
    )
    assert.equal(reported, 0)
  })
})
