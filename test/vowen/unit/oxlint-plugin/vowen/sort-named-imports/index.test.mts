import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/sort-named-imports/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('sort-named-imports', () => {
  it('sorts named import specifiers alphabetically while preserving interior-commented lines unfixed', () => {
    new RuleTester().run('sort-named-imports', rule, {
      valid: [
        {
          code: "import def, { alpha, beta as z, gamma } from './mod.mts'\nimport { single } from './single.mts'\nimport onlyDef from './def.mts'\nexport { def, alpha, z, gamma, single, onlyDef }\n",
        },
        {
          code: "// @lockstep-mirror packages/foo/bar.ts @ 0000000000000000000000000000000000000000\nimport { zeta, alpha } from './mod.mts'\nexport { zeta, alpha }\n",
        },
      ],
      invalid: [
        {
          code: "import { gamma, alpha, beta } from './mod.mts'\nexport { alpha, beta, gamma }\n",
          errors: [{ messageId: 'unsorted' }],
          output:
            "import { alpha, beta, gamma } from './mod.mts'\nexport { alpha, beta, gamma }\n",
        },
        {
          code: "import { 'zeta' as a, 'alpha' as z } from './mod.mts'\nexport { a, z }\n",
          errors: [{ messageId: 'unsorted' }],
          output:
            "import { 'alpha' as z, 'zeta' as a } from './mod.mts'\nexport { a, z }\n",
        },
        {
          code: "import {\n  gamma,\n  alpha,\n  beta,\n} from './mod.mts'\nexport { alpha, beta, gamma }\n",
          errors: [{ messageId: 'unsorted' }],
          output:
            "import {\n  alpha,\n  beta,\n  gamma,\n} from './mod.mts'\nexport { alpha, beta, gamma }\n",
        },
        {
          code: "import {\n  gamma,\n  alpha,\n  beta\n} from './mod.mts'\nexport { alpha, beta, gamma }\n",
          errors: [{ messageId: 'unsorted' }],
          output:
            "import {\n  alpha,\n  beta,\n  gamma\n} from './mod.mts'\nexport { alpha, beta, gamma }\n",
        },
        {
          code: "import { z, /* keep attribution */ a } from './mod.mts'\nexport { a, z }\n",
          errors: [{ messageId: 'unsorted' }],
          output: null,
        },
      ],
    })
  })

  it('skips fix when brace tokens are missing', () => {
    const reports: Array<{ fix?: (fixer: unknown) => unknown }> = []
    const visitors = rule.create({
      sourceCode: {
        text: '',
        getTokenBefore: () => undefined,
        getTokenAfter: () => undefined,
      },
      report(entry: { fix?: (fixer: unknown) => unknown }) {
        reports.push(entry)
      },
    } as unknown as Parameters<typeof rule.create>[0])

    visitors.ImportDeclaration({
      type: 'ImportDeclaration',
      specifiers: [
        {
          type: 'ImportSpecifier',
          imported: { type: 'Identifier', name: 'z' },
          local: { type: 'Identifier', name: 'z' },
        },
        {
          type: 'ImportSpecifier',
          imported: { type: 'Identifier', name: 'a' },
          local: { type: 'Identifier', name: 'a' },
        },
      ],
    } as Parameters<typeof visitors.ImportDeclaration>[0])

    assert.equal(reports.length, 1)
    assert.equal(reports[0]!.fix?.({}), undefined)
  })
})
