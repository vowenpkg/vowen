import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule, {
  constEnumMembersOf,
} from '../../../../../../.config/oxlint-plugin/vowen/const-enum-shape/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('const-enum-shape', () => {
  it('enforces SCREAMING_SNAKE_CASE bindings and sorted camelCase members on const enums', () => {
    new RuleTester().run('const-enum-shape', rule, {
      valid: [
        {
          code: "export const STATUS_CODE = {\n  notFound: 'not_found',\n  ok: 'ok',\n} as const\n",
        },
        {
          code: "const targets = { 'linux-x64': 'bin/linux', 'darwin-arm64': 'bin/mac' } as const\n",
        },
        {
          code: "const notAnEnum = { BadOrder: 'b', Another: 'a' }\n",
        },
        {
          code: "export function fn() { const local = { b: '1', a: '2' } as const; return local }\n",
        },
        {
          code: 'export const EMPTY = {} as const\n',
        },
        {
          code: "const other = { b: '2' }\nexport const WITH_SPREAD = { ...other, a: '1' } as const\n",
        },
        {
          code: "const k = 'b'\nexport const WITH_COMPUTED = { [k]: '1' } as const\n",
        },
        {
          code: "export const WITH_GETTER = { get a() { return '1' } } as const\n",
        },
        {
          code: 'const fn = () => 1\nexport const WITH_CALL = { a: fn() } as const\n',
        },
        {
          code: 'export const WITH_BOOL = { a: true } as const\n',
        },
        {
          code: "export const A = { a: '1' } as const,\n  B = { b: '2' } as const\n",
        },
        {
          code: "export const { a } = { a: '1' } as const\n",
        },
        {
          code: "export const TYPED = { a: '1' } as Record<string, string>\n",
        },
        {
          code: "export const NUMERIC_KEYS = { 1: 'one' } as const\n",
        },
        {
          code: "// oxlint-disable-next-line vowen/const-enum-shape -- intentional\nexport const statusCode = { ok: 'ok' } as const\n",
        },
      ],
      invalid: [
        {
          code: "export const statusCode = { ok: 'ok' } as const\n",
          errors: [{ messageId: 'bindingCase' }],
        },
        {
          code: "export const STATUS_CODE = { OK_VALUE: 'ok' } as const\n",
          errors: [{ messageId: 'memberCase' }],
        },
        {
          code: "export const STATUS_CODE = { ok: 'ok', alpha: 'alpha' } as const\n",
          errors: [{ messageId: 'memberOrder' }],
        },
      ],
    })
  })

  it('handles non-object nodes and programs without a body array', () => {
    assert.equal(constEnumMembersOf({ type: 'Identifier' } as never), undefined)
    const reports: unknown[] = []
    const visitors = rule.create({
      sourceCode: { text: '' },
      report(descriptor: unknown) {
        reports.push(descriptor)
      },
    } as never)
    visitors.Program({ type: 'Program' } as never)
    assert.equal(reports.length, 0)
  })
})
