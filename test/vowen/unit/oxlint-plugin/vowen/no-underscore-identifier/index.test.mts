import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-underscore-identifier/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-underscore-identifier', () => {
  it('flags underscore-prefixed declarations outside _internal/ and allows unused params', () => {
    new RuleTester().run('no-underscore-identifier', rule, {
      valid: [
        { code: 'export function run(_unused: string) { return 1 }\n' },
        { code: 'const __dirname = "/tmp"\nexport { __dirname }\n' },
        {
          code: 'function _helper() { return 1 }\nexport { _helper }\n',
          filename: 'src/_internal/helper.mts',
        },
      ],
      invalid: [
        {
          code: 'const _secret = 1\nexport { _secret }\n',
          errors: [{ messageId: 'noUnderscoreIdentifier' }],
        },
        {
          code: 'export function _helper() { return 1 }\n',
          errors: [{ messageId: 'noUnderscoreIdentifier' }],
        },
        {
          code: 'export class Box { _field = 1 }\n',
          errors: [{ messageId: 'noUnderscoreIdentifier' }],
        },
        {
          code: 'export interface _Config { ok: boolean }\n',
          errors: [{ messageId: 'noUnderscoreIdentifier' }],
        },
        {
          code: 'export type _Alias = string\n',
          errors: [{ messageId: 'noUnderscoreIdentifier' }],
        },
        {
          code: 'export class Box { _doWork() { return 1 } }\n',
          errors: [{ messageId: 'noUnderscoreIdentifier' }],
        },
      ],
    })
  })
})
