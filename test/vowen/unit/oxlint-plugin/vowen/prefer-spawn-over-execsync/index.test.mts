import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-spawn-over-execsync/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-spawn-over-execsync', () => {
  it('flags execSync/execFileSync imports and calls unless marked required', () => {
    new RuleTester().run('prefer-spawn-over-execsync', rule, {
      valid: [
        {
          code: [
            "import { spawnSync } from 'node:child_process'",
            "import { readFileSync } from 'node:fs'",
            "export const res = spawnSync('git', ['status'])",
            "export const data = readFileSync('a', 'utf8')",
            "export const bracket = cp['execSync']('echo ok')",
            "export const otherCall = cp.spawnSync('git', ['status'])",
            "export const dyn = getCp().execSync('echo ok')",
            "export const custom = runner.execSync('echo ok')",
          ].join('\n'),
        },
        {
          code: "// prefer-spawn-over-execsync: required\nimport { execSync } from 'node:child_process'\n// prefer-spawn-over-execsync: required\nexport const out = childProcess.execSync('echo ok')\n",
        },
      ],
      invalid: [
        {
          code: "import { execSync, execFileSync } from 'node:child_process'\nexport { execSync, execFileSync }\n",
          errors: [
            { messageId: 'importBanned' },
            { messageId: 'importBanned' },
          ],
        },
        {
          code: "export const out = cp.execFileSync('git', ['status'])\n",
          errors: [{ messageId: 'callBanned' }],
        },
        {
          code: "export const out = mod.cp.execSync('echo ok')\n",
          errors: [{ messageId: 'callBanned' }],
        },
      ],
    })
  })
})
