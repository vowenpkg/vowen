import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-process-cwd-in-scripts-hooks/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-process-cwd-in-scripts-hooks', () => {
  it('flags process.cwd() in scripts/ and .claude/hooks/ outside tests', () => {
    new RuleTester().run('no-process-cwd-in-scripts-hooks', rule, {
      valid: [
        {
          code: 'export const root = process.cwd()\n',
          filename: 'src/index.mts',
        },
        {
          code: 'export const root = process.cwd()\n',
          filename: 'scripts/sample.test.mts',
        },
        {
          code: "export const out = console.log('ok')\nexport const indirect = process['cwd']()\n",
          filename: 'scripts/build.mts',
        },
      ],
      invalid: [
        {
          code: 'export const root = process.cwd()\n',
          filename: 'scripts/build.mts',
          errors: [{ messageId: 'processCwd' }],
        },
        {
          code: 'export const root = process.cwd()\n',
          filename: '.claude/hooks/vowen/guard/index.mts',
          errors: [{ messageId: 'processCwd' }],
        },
      ],
    })
  })
})
