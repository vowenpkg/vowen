import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-optional-param-before-options-bag/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-optional-param-before-options-bag', () => {
  it('flags optional positional parameters placed before an options/opts bag', () => {
    new RuleTester().run('no-optional-param-before-options-bag', rule, {
      valid: [
        {
          code: 'export function empty() { return 1 }\n',
        },
        {
          code: 'export function single(options?: object) { return options }\n',
        },
        {
          code: 'export function run(target: string, options?: { dry?: boolean }) { return { target, options } }\n',
        },
        {
          code: 'export function run(target: string, limit?: number) { return { target, limit } }\n',
        },
        {
          code: 'export function variadic(limit?: number, ...options: unknown[]) { return { limit, options } }\n',
        },
        {
          code: 'export function run(target: string, limit?: number, options?: object) { return { target, limit, options } }\n',
          filename: 'sample.test.mts',
        },
        {
          code: 'export function run(target: string, limit?: number, options?: object): void\n',
          filename: 'types.d.ts',
        },
        {
          code: 'export function run(target: string, limit?: number, options?: object) { return { target, limit, options } }\n',
          filename: 'test/helper.mts',
        },
        {
          code: '// oxlint-disable-next-line vowen/no-optional-param-before-options-bag -- upstream signature\nexport function run(target: string, limit?: number, options?: object) { return { target, limit, options } }\n',
        },
      ],
      invalid: [
        {
          code: 'export function run(target: string, limit?: number, options?: object) { return { target, limit, options } }\n',
          errors: [{ messageId: 'optionalParamBeforeOptionsBag' }],
        },
        {
          code: 'export const fn = (target: string, retries = 3, opts?: object) => ({ target, retries, opts })\n',
          errors: [{ messageId: 'optionalParamBeforeOptionsBag' }],
        },
        {
          code: 'export function destructured({ a } = { a: 1 }, options?: object) { return { a, options } }\n',
          errors: [{ messageId: 'optionalParamBeforeOptionsBag' }],
        },
        {
          code: 'export interface Runner { run(target: string, limit?: number, options?: object): void }\n',
          errors: [{ messageId: 'optionalParamBeforeOptionsBag' }],
        },
      ],
    })
  })

  it('handles defensive non-object param and missing-params AST guards', () => {
    const reports: unknown[] = []
    const visitors = rule.create({
      getFilename: () => 'src/sample.mts',
      getSourceCode: () => ({ getText: () => '' }),
      report: (d: unknown) => reports.push(d),
    } as never)

    visitors.FunctionDeclaration?.({ type: 'FunctionDeclaration' } as never)
    visitors.FunctionDeclaration?.({
      type: 'FunctionDeclaration',
      params: [undefined, { type: 'Identifier', name: 'options' }],
    } as never)
    assert.equal(reports.length, 0)
  })
})
