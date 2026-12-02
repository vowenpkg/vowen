import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-spawnsync-code-property/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-spawnsync-code-property', () => {
  it('flags .code property access on spawnSync results', () => {
    new RuleTester().run('no-spawnsync-code-property', rule, {
      valid: [
        {
          code: "const r = spawnSync('git', ['status'])\nexport const ok = r.status === 0\n",
        },
        {
          code: "const r = await spawn('git', ['status'])\nexport const ok = r.code === 0\n",
        },
        {
          code: "const r = cp.execSync('git status')\nexport const ok = r.code === 0\n",
        },
        {
          code: 'export const ok = globalResult.code === 0\n',
        },
        {
          code: "let r = spawnSync('git', ['status'])\nr = other()\nexport const ok = r.code\n",
        },
        {
          code: "const r = spawnSync('git', ['status'])\nexport const ok = r[prop]\n",
        },
      ],
      invalid: [
        {
          code: "const r = spawnSync('git', ['status'])\nexport const bad = r.code\n",
          errors: [{ messageId: 'spawnsyncCodeField' }],
        },
        {
          code: "export const bad = spawnSync('git', ['status'])['code']\n",
          errors: [{ messageId: 'spawnsyncCodeField' }],
        },
        {
          code: "const r = cp.spawnSync('git', ['status'])\nexport const bad = r.code\n",
          errors: [{ messageId: 'spawnsyncCodeField' }],
        },
        {
          code: "const r = spawnSync('git', ['status'])\nexport function check() { return r.code }\n",
          errors: [{ messageId: 'spawnsyncCodeField' }],
        },
      ],
    })
  })
})
