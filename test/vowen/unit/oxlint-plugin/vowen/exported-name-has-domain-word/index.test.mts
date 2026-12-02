import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/exported-name-has-domain-word/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('exported-name-has-domain-word', () => {
  it('flags bare generic exported names and allows domain-qualified or sanctioned names', () => {
    new RuleTester().run('exported-name-has-domain-word', rule, {
      valid: [
        { code: 'export function createSessionClient() { return {} }\n' },
        { code: 'export function check() { return true }\n' },
        { code: 'export function main() { return 0 }\n' },
        { code: 'const create = () => {}\nexport { create }\n' },
        {
          code: 'const bag = { create: () => 1 }\nexport const { create } = bag\n',
        },
      ],
      invalid: [
        {
          code: 'export function create() { return {} }\n',
          errors: [{ messageId: 'exportedNameHasDomainWord' }],
        },
        {
          code: 'export const parse = (s: string) => s\n',
          errors: [{ messageId: 'exportedNameHasDomainWord' }],
        },
        {
          code: 'export type Result = { ok: boolean }\n',
          errors: [{ messageId: 'exportedNameHasDomainWord' }],
        },
      ],
    })
  })
})
