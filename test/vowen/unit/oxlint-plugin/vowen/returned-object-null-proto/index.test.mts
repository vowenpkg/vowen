import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule, {
  hasDeclaredReturnType,
} from '../../../../../../.config/oxlint-plugin/vowen/returned-object-null-proto/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('returned-object-null-proto', () => {
  it('flags returned object literals without __proto__: null outside tests and closed return types', () => {
    new RuleTester().run('returned-object-null-proto', rule, {
      valid: [
        {
          filename: 'src/factory.mts',
          code: "export function make(a: string) {\n  return { __proto__: null, a }\n}\nexport function makeLiteralProto(a: string) {\n  return { ['__proto__']: null, a }\n}\nexport function makeQuotedProto(a: string) {\n  return { '__proto__': null, a }\n}\nexport function typed(): { a: number } {\n  return { a: 1 }\n}\nexport const typedArrow = (): { a: number } => ({ a: 1 })\nexport const typedExpr = function (): { a: number } {\n  return { a: 1 }\n}\nexport function empty() {\n  return {}\n}\nexport function spreadOnly(base: Record<string, unknown>) {\n  return { ...base }\n}\nexport function spreadWithProto(base: Record<string, unknown>) {\n  return { ...base, __proto__: null }\n}\nexport function methodTable() {\n  return {\n    onAlpha: () => 1,\n    onBeta() {\n      return 2\n    },\n  }\n}\nexport function earlyReturn(flag: boolean) {\n  if (flag) {\n    return\n  }\n  return 42\n}\nexport const bypassed = (a: string) => {\n  // oxlint-disable-next-line vowen/returned-object-null-proto\n  return { a }\n}\nexport const arrowNonObj = (a: number) => a + 1\n",
        },
        {
          filename: 'src/factory.test.mts',
          code: 'export const make = () => ({ a: 1 })\n',
        },
        {
          filename: 'packages/foo/test/helpers.mts',
          code: 'export const make = () => ({ a: 1 })\n',
        },
      ],
      invalid: [
        {
          filename: 'src/factory.mts',
          code: 'export function make(a: string) {\n  return { a }\n}\n',
          errors: [{ messageId: 'banned' }],
        },
        {
          filename: 'src/factory.mts',
          code: 'export const make = (a: string) => ({ a })\n',
          errors: [{ messageId: 'banned' }],
        },
        {
          filename: 'src/factory.mts',
          code: 'export function mixedSpread(base: Record<string, unknown>, a: number) {\n  return { ...base, a }\n}\n',
          errors: [{ messageId: 'banned' }],
        },
        {
          filename: 'src/factory.mts',
          code: 'export function mixedMethods(a: number) {\n  return { fn: () => a, val: a }\n}\n',
          errors: [{ messageId: 'banned' }],
        },
      ],
    })
  })

  it('handles synthetic non-array properties and top-level returns', () => {
    assert.equal(hasDeclaredReturnType(undefined), false)
    const reported: unknown[] = []
    const visitors = rule.create({
      filename: 'src/factory.mts',
      sourceCode: { text: '' },
      report(entry: unknown) {
        reported.push(entry)
      },
    } as Parameters<typeof rule.create>[0])

    const fakeObj = {
      type: 'ObjectExpression',
      properties: { length: 1 },
    }
    visitors.ReturnStatement!({
      type: 'ReturnStatement',
      argument: fakeObj,
    } as Parameters<NonNullable<typeof visitors.ReturnStatement>>[0])
    assert.equal(reported.length, 1)
  })
})
