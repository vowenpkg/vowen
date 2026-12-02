import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-boolean-trap-param/index.mts'
import type {
  AstNode,
  RuleContext,
} from '../../../../../../.config/oxlint-plugin/lib/rule/types.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-boolean-trap-param', () => {
  it('flags boolean parameters in multi-parameter functions', () => {
    new RuleTester().run('no-boolean-trap-param', rule, {
      valid: [
        { code: 'export function isValid(flag: boolean) { return flag }\n' },
        {
          code: 'export function run(name: string, options?: { dry?: boolean }) { return { name, options } }\n',
        },
        {
          code: 'export function untyped(a, b) { return [a, b] }\n',
        },
        {
          code: 'export function run(a: string, b: boolean): void\n// oxlint-disable-next-line vowen/no-boolean-trap-param -- impl\nexport function run(a: string, b: boolean) { return b ? a : "" }\n',
        },
        {
          code: '// oxlint-disable-next-line vowen/no-boolean-trap-param -- external signature\nexport function run(name: string, dry: boolean) { return dry ? name : "" }\n',
        },
      ],
      invalid: [
        {
          code: 'export function run(name: string, dry: boolean) { return dry ? name : "" }\n',
          errors: [{ messageId: 'banned' }],
        },
        {
          code: 'export const fn = (a: number, quiet?: boolean | undefined) => (quiet ? 0 : a)\n',
          errors: [{ messageId: 'banned' }],
        },
      ],
    })
  })

  it('skips bodyless function AST nodes', () => {
    let reported = 0
    const listeners = rule.create({
      sourceCode: { text: '' },
      report() {
        reported += 1
      },
    } as unknown as RuleContext)
    listeners.FunctionDeclaration?.({
      type: 'FunctionDeclaration',
      params: [{ type: 'Identifier', name: 'a' }],
      body: null,
    } as unknown as AstNode<'FunctionDeclaration'>)
    assert.equal(reported, 0)
  })
})
