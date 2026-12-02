import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule, {
  isBuiltinLoaderCall,
} from '../../../../../../.config/oxlint-plugin/vowen/no-snapshot-hostile-builtin/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-snapshot-hostile-builtin', () => {
  it('flags module-scope loads of snapshot-hostile builtins in snapshot-bundled files', () => {
    new RuleTester().run('no-snapshot-hostile-builtin', rule, {
      valid: [
        {
          code: "import type { DatabaseSync } from 'node:sqlite'\nexport function openDb() { return process.getBuiltinModule('node:sqlite') }\n",
          filename: '.claude/hooks/vowen/state/index.mts',
        },
        {
          code: "import { DatabaseSync } from 'node:sqlite'\nexport { DatabaseSync }\n",
          filename: 'src/cli/db.mts',
        },
        {
          code: "const ok = loadModule('node:sqlite')\nconst fsMod = require('node:fs')\nconst dyn = require(specifier)\nexport { dyn, fsMod, ok }\n",
          filename: '.claude/hooks/vowen/state/index.mts',
        },
      ],
      invalid: [
        {
          code: "import { DatabaseSync } from 'node:sqlite'\nexport { DatabaseSync }\n",
          filename: '.claude/hooks/vowen/state/index.mts',
          errors: [{ messageId: 'moduleScopeLoad' }],
        },
        {
          code: "const sqlite = process.getBuiltinModule('node:sqlite')\nexport { sqlite }\n",
          filename: 'scripts/vowen/_shared/db.mts',
          errors: [{ messageId: 'moduleScopeLoad' }],
        },
      ],
    })
  })

  it('honors extraScopes option', () => {
    new RuleTester().run('no-snapshot-hostile-builtin', rule, {
      ruleOptions: { extraScopes: ['src/'] },
      valid: [
        {
          code: "export function open() { return require('node:sqlite') }\n",
          filename: 'src/db.mts',
        },
      ],
      invalid: [
        {
          code: "import { DatabaseSync } from 'node:sqlite'\nexport { DatabaseSync }\n",
          filename: 'src/db.mts',
          errors: [{ messageId: 'moduleScopeLoad' }],
        },
      ],
    })
  })

  it('returns false when CallExpression has no callee', () => {
    assert.equal(isBuiltinLoaderCall({ type: 'CallExpression' }), false)
  })
})
