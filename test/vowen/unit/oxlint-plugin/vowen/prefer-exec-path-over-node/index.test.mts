import { strict as assert } from 'node:assert'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-exec-path-over-node/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-exec-path-over-node', () => {
  it("flags bare 'node' in spawn/exec calls and rewrites to process.execPath", () => {
    new RuleTester().run('prefer-exec-path-over-node', rule, {
      valid: [
        { code: "spawn(process.execPath, ['-v'])\n" },
        { code: "spawn('git', ['status'])\n" },
        {
          code: "// prefer-exec-path: sea\nspawn('node', ['-v'])\n",
        },
        {
          code: "// prefer-exec-path: intentional\nconst r = spawn('node', ['-v'])\nexport { r }\n",
        },
        {
          code: "export const a = foo('node')\nexport const b = getFn()('node')\nexport const c = obj['spawn']('node')\n",
        },
      ],
      invalid: [
        {
          code: "spawn('node', ['-v'])\n",
          errors: [{ messageId: 'bareNode' }],
          output: "spawn(process.execPath, ['-v'])\n",
        },
        {
          code: "cp.spawnSync('node', ['--version'])\n",
          errors: [{ messageId: 'bareNode' }],
          output: "cp.spawnSync(process.execPath, ['--version'])\n",
        },
        {
          code: "if (spawn('node', ['-v'])) {}\n",
          errors: [{ messageId: 'bareNode' }],
          output: "if (spawn(process.execPath, ['-v'])) {}\n",
        },
      ],
    })
  })

  it('ignores CallExpression nodes missing a callee', () => {
    let reported = 0
    const context = {
      sourceCode: { getCommentsBefore: () => [], getCommentsAfter: () => [] },
      report: () => {
        reported += 1
      },
    }
    const listeners = rule.create(
      context as unknown as Parameters<typeof rule.create>[0],
    )
    listeners.CallExpression({
      type: 'CallExpression',
      callee: undefined,
      arguments: [],
    } as unknown as Parameters<typeof listeners.CallExpression>[0])
    assert.equal(reported, 0)
  })
})
