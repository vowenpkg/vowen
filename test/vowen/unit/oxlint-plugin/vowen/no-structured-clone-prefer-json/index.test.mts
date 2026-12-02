import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-structured-clone-prefer-json/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-structured-clone-prefer-json', () => {
  it('flags bare structuredClone() calls and allows JSON round-trip or member calls', () => {
    new RuleTester().run('no-structured-clone-prefer-json', rule, {
      valid: [
        { code: 'export const copy = JSON.parse(JSON.stringify(value))\n' },
        { code: 'export const copy = helper.structuredClone(value)\n' },
        { code: 'export const copy = cloneValue(value)\n' },
      ],
      invalid: [
        {
          code: 'export const copy = structuredClone(value)\n',
          errors: [{ messageId: 'noStructuredClone' }],
        },
      ],
    })
  })
})
