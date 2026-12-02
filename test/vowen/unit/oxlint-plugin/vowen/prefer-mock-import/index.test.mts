import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-mock-import/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-mock-import', () => {
  it('requires import(...) inside vi/vitest mock calls and autofixes raw strings', () => {
    new RuleTester().run('prefer-mock-import', rule, {
      valid: [
        {
          code: "vi.mock(import('./mod.mjs'))\n",
        },
        {
          code: "vitest.doMock(import('./mod.mjs'), () => ({ x: 1 }))\n",
        },
        {
          code: "const target = './mod.mjs'\nvi.unmock(target)\n",
        },
        {
          code: "mock('./mod.mjs')\njest.mock('./mod.mjs')\ngetVi().mock('./mod.mjs')\nvi.fn('./mod.mjs')\nvi['mock']('./mod.mjs')\nvi.mock(`./mod.mjs`)\nvi.mock()\n",
        },
      ],
      invalid: [
        {
          code: "vi.mock('./mod.mjs')\n",
          errors: [{ messageId: 'preferImport' }],
          output: "vi.mock(import('./mod.mjs'))\n",
        },
        {
          code: "vitest.doUnmock('./other.mts')\n",
          errors: [{ messageId: 'preferImport' }],
          output: "vitest.doUnmock(import('./other.mts'))\n",
        },
        {
          code: "vi.doMock('./a.mts')\nvi.unmock('./b.mts')\n",
          errors: [
            { messageId: 'preferImport' },
            { messageId: 'preferImport' },
          ],
          output:
            "vi.doMock(import('./a.mts'))\nvi.unmock(import('./b.mts'))\n",
        },
      ],
    })
  })
})
