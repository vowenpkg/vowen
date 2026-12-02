import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/require-vitest-globals-import/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('require-vitest-globals-import', () => {
  it('flags unimported vitest globals in vitest test files while ignoring node:test files', () => {
    new RuleTester().run('require-vitest-globals-import', rule, {
      valid: [
        {
          filename: 'suite.test.mts',
          code: "import { describe, expect, it } from 'vitest'\ndescribe('a', () => {\n  it('b', () => {\n    expect(1).toBe(1)\n  })\n})\n",
        },
        {
          filename: 'node-suite.test.mts',
          code: "import { describe, it } from 'node:test'\ndescribe('a', () => {\n  it('b', () => {})\n})\n",
        },
        {
          filename: 'helper.mts',
          code: "describe('not a test file', () => {})\n",
        },
        {
          filename: 'custom-wrapper.test.mts',
          code: "import { describe, it } from 'vitest'\nimport { describeNetworkOnly } from './skip-helpers.mts'\nfunction localHelper(x: number) {\n  return x + 1\n}\ndescribe('suite', () => {\n  describeNetworkOnly('net', () => {\n    it('works', () => {\n      localHelper(1)\n    })\n  })\n})\n",
        },
      ],
      invalid: [
        {
          filename: 'broken.test.mts',
          code: "function helper(x: number) {\n  return x\n}\ndescribe('a', () => {\n  it('b', () => {\n    expect(helper(1)).toBe(1)\n  })\n})\ndescribe('a2', () => {\n  it('b2', () => {})\n})\n",
          errors: [
            { messageId: 'missingImport' },
            { messageId: 'missingImport' },
            { messageId: 'missingImport' },
          ],
        },
      ],
    })
  })
})
