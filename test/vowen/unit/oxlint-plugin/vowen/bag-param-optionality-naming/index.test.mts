import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/bag-param-optionality-naming/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('bag-param-optionality-naming', () => {
  it('flags options/config parameters whose name disagrees with optionality', () => {
    new RuleTester().run('bag-param-optionality-naming', rule, {
      valid: [
        {
          code: 'export function run(config: { dry: boolean }) { return config }',
        },
        {
          code: 'export const fn = function (config: { dry: boolean }) { return config }',
        },
        {
          code: 'export function run(options?: { dry?: boolean }) { return options }',
        },
        {
          code: 'export function run(options: { dry?: boolean } = {}) { return options }',
        },
        {
          code: 'export function run({ dry }: { dry?: boolean } = {}, ...rest: string[]) { return [dry, rest] }',
        },
        {
          code: 'export function run(options: { dry: boolean }) { return options }',
          filename: 'foo.test.mts',
        },
        {
          code: 'export function run(options: { dry: boolean }) { return options }',
          filename: 'src/test/helper.mts',
        },
        {
          code: 'export function run(options: { dry: boolean }) { return options }',
          filename: 'test/helper.mts',
        },
        {
          code: 'export function run(options: { dry: boolean }): void;',
          filename: 'types.d.ts',
        },
        {
          code: '// oxlint-disable-next-line vowen/bag-param-optionality-naming -- external contract\nexport function run(options: { dry: boolean }) { return options }',
        },
        {
          code: '// oxlint-disable-next-line vowen/bag-param-optionality-naming -- external contract\nexport function run(config?: { dry?: boolean }) { return config }',
        },
      ],
      invalid: [
        {
          code: 'export function run(options: { dry: boolean }) { return options }',
          errors: [{ messageId: 'requiredShouldBeConfig' }],
        },
        {
          code: 'export const fn = function (options: { dry: boolean }) { return options }',
          errors: [{ messageId: 'requiredShouldBeConfig' }],
        },
        {
          code: 'export function run(config?: { dry?: boolean }) { return config }',
          errors: [{ messageId: 'optionalShouldBeOptions' }],
        },
        {
          code: 'export const run = (config: { dry?: boolean } = {}) => config',
          errors: [{ messageId: 'optionalShouldBeOptions' }],
        },
      ],
    })
  })

  it('ignores malformed function nodes and non-object params defensively', () => {
    const reports: unknown[] = []
    const visitors = rule.create({
      getFilename: () => 'src/mod.mts',
      sourceCode: { text: '' },
      report(descriptor: unknown) {
        reports.push(descriptor)
      },
    } as never)
    visitors.FunctionDeclaration?.({ type: 'Program' } as never)
    visitors.FunctionDeclaration?.({
      type: 'FunctionDeclaration',
      params: undefined,
    } as never)
    visitors.FunctionDeclaration?.({
      type: 'FunctionDeclaration',
      params: [undefined],
    } as never)
    assert.equal(reports.length, 0)
  })
})
