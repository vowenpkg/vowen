import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-timeless-doc-drift/index.mts'
import { RuleTester } from '../../shared/rule-tester.mts'

describe('no-timeless-doc-drift', () => {
  it('flags dated/stage/shipped comments and allows clean comments or timeless-docs: allow', () => {
    new RuleTester().run('no-timeless-doc-drift', rule, {
      valid: [
        {
          code: '// Parse tokens in a single pass.\nexport const x = 1\n',
        },
        {
          code: '// Legacy note (2026-08-02) timeless-docs: allow\nexport const x = 1\n',
        },
        {
          code: '// Protocol revision 2026-07-28 is stateless.\nexport const x = 1\n',
        },
        {
          code: '// Phase 1 shipped on 2026-08-02.\nexport const x = 1\n',
          filename:
            '.config/oxlint-plugin/vowen/no-timeless-doc-drift/index.mts',
        },
      ],
      invalid: [
        {
          code: '// Added in Phase 2 on 2026-08-02.\nexport const x = 1\n',
          errors: [
            { message: 'dated-doc-entry' },
            { message: 'stage-phase-label' },
          ],
        },
        {
          code: '/* Completed in Wave 4 and shipped with v2 rewrite. */\nexport const x = 1\n',
          errors: [
            { message: 'stage-wave-label' },
            { message: 'rollout-version-label' },
            { message: 'shipped-label' },
          ],
        },
      ],
    })
  })
})
