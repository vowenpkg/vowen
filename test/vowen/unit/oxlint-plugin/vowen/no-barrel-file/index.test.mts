import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-barrel-file/index.mts'
import { RuleTester } from '../../shared/rule-tester.mts'

describe('no-barrel-file', () => {
  it('flags pure re-export barrels and allows real modules and package entrypoints', () => {
    new RuleTester().run('no-barrel-file', rule, {
      valid: [
        { code: 'export const value = 1\n' },
        { code: 'export function run(): number { return 1 }\n' },
        {
          code: "export { helper } from './helper.mts'\nexport const own = true\n",
        },
        {
          code: "import { helper } from './helper.mts'\nexport const run = helper\n",
        },
        { code: '// comment-only file\n' },
        {
          code: "export { foo } from './foo.mts'\n",
          filename: 'packages/demo/index.mts',
        },
        {
          code: "export * from './core.mts'\n",
          filename: 'packages/demo/src/index.mts',
        },
        {
          code: "export type { Foo } from './foo.mts'\n",
          filename: 'src/types/shim.d.mts',
        },
      ],
      invalid: [
        {
          code: "export * from './leaf.mts'\n",
          filename: 'scripts/quality/image/optim/index.mts',
          errors: [{ messageId: 'barrelFile' }],
        },
        {
          code: "export * as ns from './leaf.mts'\n",
          filename: 'src/internal/helpers.mts',
          errors: [{ messageId: 'barrelFile' }],
        },
        {
          code: "export { alpha, beta } from './leaf.mts'\n",
          filename: 'scripts/quality/image/optim/shared.mts',
          errors: [{ messageId: 'barrelFile' }],
        },
        {
          code: "export type { Foo } from './types.mts'\nexport { bar } from './bar.mts'\n",
          filename: 'src/internal/index.mts',
          errors: [{ messageId: 'barrelFile' }],
        },
      ],
    })
  })
})
