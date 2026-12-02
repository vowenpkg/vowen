import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-process-chdir/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-process-chdir', () => {
  it('flags process.chdir() outside test files', () => {
    new RuleTester().run('no-process-chdir', rule, {
      valid: [
        { code: "spawn('git', ['status'], { cwd: repoDir })\n" },
        {
          code: "process.chdir('/tmp')\n",
          filename: 'sample.test.mts',
        },
        {
          code: "process.chdir('/tmp')\n",
          filename: 'test/helper.mts',
        },
      ],
      invalid: [
        {
          code: "process.chdir('/tmp')\n",
          errors: [{ messageId: 'processChdir' }],
        },
      ],
    })
  })
})
