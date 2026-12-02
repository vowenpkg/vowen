import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule, {
  isRedundantSpreadFallback,
} from '../../../../../../.config/oxlint-plugin/vowen/no-redundant-spread-fallback/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-redundant-spread-fallback', () => {
  it('flags ...(x ?? {}) and ...(x || {}) in object literals and autofixes to ...x', () => {
    new RuleTester().run('no-redundant-spread-fallback', rule, {
      valid: [
        { code: 'export const merged = { ...options, dry: true }\n' },
        { code: 'export const merged = { ...(options ?? { dry: false }) }\n' },
        { code: 'export const merged = { ...(options && {}) }\n' },
        { code: 'export const arr = [...(items ?? [])]\n' },
        {
          code: 'export const merged = {\n  // oxlint-disable-next-line vowen/no-redundant-spread-fallback -- intentional\n  ...(options ?? {}),\n}\n',
        },
      ],
      invalid: [
        {
          code: 'export const merged = { ...(options ?? {}), dry: true }\n',
          errors: [{ messageId: 'redundantFallback' }],
          output: 'export const merged = { ...options, dry: true }\n',
        },
        {
          code: 'export const merged = { ...(options || {}) }\n',
          errors: [{ messageId: 'redundantFallback' }],
          output: 'export const merged = { ...options }\n',
        },
      ],
    })
  })

  it('guards non-array properties and non-logical spread arguments', () => {
    assert.equal(isRedundantSpreadFallback({ type: 'Identifier' }), false)
    const reported: unknown[] = []
    const visitors = rule.create({
      sourceCode: {
        getAllComments: () => [],
        getText: () => '',
      },
      report(entry: unknown) {
        reported.push(entry)
      },
    } as Parameters<typeof rule.create>[0])
    visitors.ObjectExpression({ type: 'ObjectExpression' } as Parameters<
      typeof visitors.ObjectExpression
    >[0])
    assert.equal(reported.length, 0)
  })
})
