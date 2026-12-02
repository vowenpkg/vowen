import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-required-in-options-bag/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-required-in-options-bag', () => {
  it('flags required members inside *Options types and options/opts bags', () => {
    new RuleTester().run('no-required-in-options-bag', rule, {
      valid: [
        {
          code: 'export interface RunOptions { dry?: boolean; retries?: number; [k: string]: unknown }\n',
        },
        { code: 'export type Config = { url: string; dry?: boolean }\n' },
        {
          code: 'export function run(options: { dry?: boolean } = {}) { return options }\n',
        },
        {
          code: 'export function run(options: Record<string, unknown>) { return options }\n',
        },
        {
          code: 'export function run(config: { target: string }) { return config }\n',
        },
        {
          code: "export function run({ target }: { target: string } = { target: 'a' }) { return target }\n",
        },
        {
          code: 'export interface RunOptions { target: string }\n',
          filename: 'sample.test.mts',
        },
        {
          code: 'export interface RunOptions { target: string }\n',
          filename: 'types.d.ts',
        },
        {
          code: 'export interface RunOptions { target: string }\n',
          filename: 'test/helper.mts',
        },
        {
          code: '// oxlint-disable-next-line vowen/no-required-in-options-bag -- external type\nexport interface RunOptions { target: string }\n',
        },
      ],
      invalid: [
        {
          code: 'export interface RunOptions { target: string; dry?: boolean }\n',
          errors: [{ messageId: 'requiredInOptionsBag' }],
        },
        {
          code: 'export interface RunOptions { getTarget(): string }\n',
          errors: [{ messageId: 'requiredInOptionsBag' }],
        },
        {
          code: 'export type FetchOptions = { url: string }\n',
          errors: [{ messageId: 'requiredInOptionsBag' }],
        },
        {
          code: "export function run(opts: { target: string; dry?: boolean } = { target: 'a' }) { return opts }\n",
          errors: [{ messageId: 'requiredInOptionsBag' }],
        },
      ],
    })
  })

  it('guards malformed function nodes and parameters', () => {
    const reported: unknown[] = []
    const visitors = rule.create({
      filename: 'src/index.mts',
      sourceCode: { getAllComments: () => [] },
      report(entry: unknown) {
        reported.push(entry)
      },
    } as Parameters<typeof rule.create>[0])
    const checkFn = visitors.FunctionDeclaration
    assert.ok(checkFn)
    checkFn({ type: 'FunctionDeclaration' } as never)
    checkFn({ type: 'FunctionDeclaration', params: 'not-array' } as never)
    checkFn({ type: 'FunctionDeclaration', params: [undefined] } as never)
    assert.equal(reported.length, 0)
  })
})
