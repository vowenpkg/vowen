import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-static-type-import/index.mts'
import type {
  AstNode,
  RuleContext,
} from '../../../../../../.config/oxlint-plugin/lib/rule/types.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-static-type-import', () => {
  it('flags inline import(...) type expressions while allowing typeof import(...)', () => {
    new RuleTester().run('prefer-static-type-import', rule, {
      valid: [
        {
          code: "import type { Options } from './types.mts'\nexport type LocalOpts = Options\nexport type ModNs = typeof import('./types.mts')\n",
        },
      ],
      invalid: [
        {
          code: "export type Opts = import('./types.mts').Options\n",
          errors: [{ messageId: 'preferStaticTypeImport' }],
        },
        {
          code: "export type NestedOpts = import('./types.mts').Ns.Options\n",
          errors: [{ messageId: 'preferStaticTypeImport' }],
        },
        {
          code: "export type BareNs = import('./types.mts')\n",
          errors: [{ messageId: 'preferStaticTypeImportNoQualifier' }],
        },
      ],
    })
  })

  it('skips synthetic TSImportType nodes missing source value or qualifier name', () => {
    const reported: unknown[] = []
    const visitors = rule.create({
      report: (arg: unknown) => {
        reported.push(arg)
      },
    } as unknown as RuleContext)

    visitors.TSImportType({
      type: 'TSImportType',
      source: { type: 'Literal', value: undefined },
    } as unknown as AstNode<'TSImportType'>)

    visitors.TSImportType({
      type: 'TSImportType',
      source: { type: 'Literal', value: './types.mts' },
      qualifier: { type: 'Literal', value: 'bad' },
    } as unknown as AstNode<'TSImportType'>)

    assert.equal(reported.length, 0)
  })
})
