import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/options-param-naming/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('options-param-naming', () => {
  it('flags parameters named opts outside tests and .d.ts files', () => {
    new RuleTester().run('options-param-naming', rule, {
      valid: [
        {
          code: 'export function run(options?: { dry?: boolean }) { return options }\n',
        },
        {
          code: 'export function run(opts?: { dry?: boolean }) { return opts }\n',
          filename: 'sample.test.mts',
        },
        {
          code: 'export function run(opts?: { dry?: boolean }) { return opts }\n',
          filename: 'src/test/helper.mts',
        },
        {
          code: 'export function run(opts?: object): void;\n',
          filename: 'types.d.ts',
        },
        {
          code: '// oxlint-disable-next-line vowen/options-param-naming -- intentional\nexport function bypassed(opts?: object) { return opts }\n',
        },
      ],
      invalid: [
        {
          code: 'export function run(opts?: { dry?: boolean }) { return opts?.dry }\n',
          errors: [{ messageId: 'banned' }],
          output: null,
        },
        {
          code: 'export function run(opts: Record<string, unknown>, other: { opts: number }) {\n  const prop = other.opts\n  const obj = { opts: 1 }\n  const spread = { ...opts } as typeof opts\n  const sat = opts satisfies Record<string, unknown>\n  return [prop, obj, spread, sat]\n}\n',
          errors: [{ messageId: 'banned' }],
          output: null,
        },
        {
          code: 'export function run(options: object, opts?: object) { return [options, opts] }\n',
          errors: [{ messageId: 'bannedNoFix' }],
          output: null,
        },
      ],
    })
  })

  it('handles defensive non-array params and null AST children', () => {
    const reports: unknown[] = []
    const visitor = rule.create({
      filename: 'src/app.ts',
      sourceCode: {
        getAllComments: () => [],
        visitorKeys: {
          FunctionDeclaration: ['params', 'body'],
          Identifier: [],
          TSTypeQuery: ['exprName'],
        },
      },
      report: (d: unknown) => {
        reports.push(d)
      },
    } as never)

    visitor.FunctionDeclaration({
      type: 'FunctionDeclaration',
      params: null,
    } as never)
    assert.equal(reports.length, 0)

    visitor.FunctionDeclaration({
      type: 'FunctionDeclaration',
      params: [{ type: 'Identifier', name: 'opts', range: [0, 4] }],
      body: { type: 'TSTypeQuery', exprName: undefined, range: [5, 10] },
      range: [0, 10],
    } as never)
    assert.equal(reports.length, 1)
  })
})
