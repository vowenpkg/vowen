import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-optional-positional-trap/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-optional-positional-trap', () => {
  it('flags trailing piles of optional positional parameters', () => {
    new RuleTester().run('no-optional-positional-trap', rule, {
      valid: [
        {
          code: 'export function empty() { return 1 }\n',
        },
        {
          code: 'export function run(a: string, b?: number, c?: string) { return { a, b, c } }\n',
        },
        {
          code: 'export function run(a: string, b?: number, { c }: { c?: string } = {}) { return { a, b, c } }\n',
        },
        {
          code: 'export function run(a: string, b?: number, opts?: { c?: string }) { return { a, b, opts } }\n',
        },
        {
          code: 'export function run(a: string, b?: number, opts?: { c?: string } | undefined) { return { a, b, opts } }\n',
        },
        {
          code: 'export function run(a: string, b?: number, c?: string, ...rest: unknown[]) { return { a, b, c, rest } }\n',
        },
        {
          code: 'export function overload(a: string, b?: number, c?: string, d?: boolean): void\nexport function overload(a: string) { return a }\n',
        },
        {
          code: '// oxlint-disable-next-line vowen/no-optional-positional-trap -- legacy\nexport function run(a: string, b?: number, c?: string, d?: boolean) { return { a, b, c, d } }\n',
        },
      ],
      invalid: [
        {
          code: 'export function run(a: string, b?: number, c?: string, d?: boolean) { return { a, b, c, d } }\n',
          errors: [{ messageId: 'banned' }],
        },
        {
          code: 'export const fn = (a = 1, b: number | undefined, c?: string) => ({ a, b, c })\n',
          errors: [{ messageId: 'banned' }],
        },
        {
          code: 'export const fnExpr = function(a = 1, [b] = [2], c?: string) { return { a, b, c } }\n',
          errors: [{ messageId: 'banned' }],
        },
      ],
    })
  })

  it('respects a configured threshold option', () => {
    new RuleTester().run('no-optional-positional-trap', rule, {
      ruleOptions: { threshold: 2 },
      valid: [
        {
          code: 'export function run(a: string, b?: number) { return { a, b } }\n',
        },
      ],
      invalid: [
        {
          code: 'export function run(a: string, b?: number, c?: string) { return { a, b, c } }\n',
          errors: [{ messageId: 'banned' }],
        },
      ],
    })
  })

  it('skips bodyless function nodes cleanly', () => {
    const reports: unknown[] = []
    const visitors = rule.create({
      sourceCode: { getText: () => '' },
      report: (d: unknown) => reports.push(d),
    } as never)
    visitors.FunctionDeclaration?.({
      type: 'FunctionDeclaration',
      params: [],
      body: null,
    } as never)
    assert.equal(reports.length, 0)
  })
})
