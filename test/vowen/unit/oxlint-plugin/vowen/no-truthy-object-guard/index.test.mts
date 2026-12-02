import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-truthy-object-guard/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-truthy-object-guard', () => {
  it('flags truthy && typeof x === object guards and autofixes to x !== null', () => {
    new RuleTester().run('no-truthy-object-guard', rule, {
      valid: [
        {
          code: "export function isObj(x: unknown) { return typeof x === 'object' && x !== null }\n",
        },
        {
          code: "export const ok = (x: unknown) => x || typeof x === 'object'\n",
        },
        {
          code: "export const ok = (x: unknown) => x && typeof x !== 'object'\n",
        },
        {
          code: "export const ok = (x: unknown) => x && typeof x === 'string'\n",
        },
        {
          code: "// oxlint-disable-next-line vowen/no-truthy-object-guard -- legacy\nexport const ok = (x: unknown) => x && typeof x === 'object'\n",
        },
        {
          code: "// oxlint-disable-next-line vowen/no-truthy-object-guard -- legacy\nexport const ok = (x: unknown) => typeof x === 'object' && x\n",
        },
      ],
      invalid: [
        {
          code: "export const ok = (x: unknown) => x && typeof x === 'object'\n",
          errors: [{ messageId: 'truthyGuard' }],
          output:
            "export const ok = (x: unknown) => x !== null && typeof x === 'object'\n",
        },
        {
          code: "export const ok = (x: unknown) => typeof x === 'object' && x\n",
          errors: [{ messageId: 'truthyGuard' }],
          output:
            "export const ok = (x: unknown) => typeof x === 'object' && x !== null\n",
        },
        {
          code: "export const ok = (x: unknown) => x && 'object' === typeof x\n",
          errors: [{ messageId: 'truthyGuard' }],
          output:
            "export const ok = (x: unknown) => x !== null && 'object' === typeof x\n",
        },
      ],
    })
  })
})
