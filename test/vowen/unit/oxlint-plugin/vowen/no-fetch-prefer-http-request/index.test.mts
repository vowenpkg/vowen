import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-fetch-prefer-http-request/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-fetch-prefer-http-request', () => {
  it('flags global fetch() calls and allows shadowed or member fetch calls', () => {
    new RuleTester().run('no-fetch-prefer-http-request', rule, {
      valid: [
        { code: "export const r = globalThis.fetch('https://example.com')\n" },
        {
          code: "export function run(fetch: (u: string) => void) { fetch('https://example.com') }\n",
        },
        {
          code: "// oxlint-disable-next-line vowen/no-fetch-prefer-http-request -- intentional\nexport const r = fetch('https://example.com')\n",
        },
      ],
      invalid: [
        {
          code: "export const r = fetch('https://example.com')\n",
          errors: [{ messageId: 'banned' }],
        },
      ],
    })
  })
})
