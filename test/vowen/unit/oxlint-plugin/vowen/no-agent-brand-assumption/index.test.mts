import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-agent-brand-assumption/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-agent-brand-assumption', () => {
  it('flags generic agent instructions that assume Claude and allows real integrations', () => {
    new RuleTester().run('no-agent-brand-assumption', rule, {
      valid: [
        { code: "export const msg = 'The agent reads the config.'\n" },
        {
          code: "export const doc = 'Claude Code reads CLAUDE.md on startup.'\n",
        },
        {
          code: '// Check CLAUDE_PROJECT_DIR before invoking claude -p.\nexport const x = 1\n',
        },
      ],
      invalid: [
        {
          code: "export const msg = 'Claude reads the config before running.'\n",
          errors: [{ messageId: 'brandAssumption' }],
        },
        {
          code: "export const msg = `Inspect Claude's output carefully.`\n",
          errors: [{ messageId: 'brandAssumption' }],
        },
        {
          code: '// When the Claude agent runs, check exit status.\nexport const x = 1\n',
          errors: [{ messageId: 'brandAssumption' }],
        },
      ],
    })
  })
})
