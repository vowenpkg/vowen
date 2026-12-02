import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-vowen-lib-predicates/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-vowen-lib-predicates', () => {
  it('flags hand-rolled isRecord / isRecordValue / isObjectRecord functions', () => {
    new RuleTester().run('prefer-vowen-lib-predicates', rule, {
      valid: [
        {
          code: "import { isPlainObject } from './plain-object.mts'\nexport function check(x: unknown) { return isPlainObject(x) }\n",
        },
        {
          code: "// oxlint-disable-next-line vowen/prefer-vowen-lib-predicates -- custom semantics\nexport function isRecord(x: unknown) { return typeof x === 'object' && x !== null }\n",
        },
      ],
      invalid: [
        {
          code: "export function isRecord(x: unknown) {\n  return typeof x === 'object' && x !== null && !Array.isArray(x)\n}\n",
          errors: [{ messageId: 'banned' }],
        },
        {
          code: "function isRecordValue(x: unknown) {\n  return typeof x === 'object' && x !== null\n}\nexport { isRecordValue }\n",
          errors: [{ messageId: 'banned' }],
        },
      ],
    })
  })
})
