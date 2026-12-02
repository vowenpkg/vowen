import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-separate-type-import/index.mts'
import type {
  AstNode,
  RuleContext,
  RuleFixer,
} from '../../../../../../.config/oxlint-plugin/lib/rule/types.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-separate-type-import', () => {
  it('moves inline type specifiers into a separate import type declaration', () => {
    new RuleTester().run('prefer-separate-type-import', rule, {
      valid: [
        {
          code: "import './side-effect.mts'\nimport * as Ns from './ns.mts'\nimport DefaultExport, { run } from './mod.mts'\nimport type { Config } from './mod.mts'\nexport { DefaultExport, Ns, run }\nexport type { Config }\n",
        },
      ],
      invalid: [
        {
          code: "import { type Config, run } from './mod.mts'\nexport { run }\nexport type { Config }\n",
          errors: [{ messageId: 'preferSeparateTypeImport' }],
          output:
            "import { run } from './mod.mts'\nimport type { Config } from './mod.mts'\nexport { run }\nexport type { Config }\n",
        },
        {
          code: "import DefaultExport, { type Config } from './mod.mts'\nexport { DefaultExport }\nexport type { Config }\n",
          errors: [{ messageId: 'preferSeparateTypeImport' }],
          output:
            "import DefaultExport from './mod.mts'\nimport type { Config } from './mod.mts'\nexport { DefaultExport }\nexport type { Config }\n",
        },
        {
          code: "import { type Foo } from './mod.mts'\nexport type { Foo }\n",
          errors: [{ messageId: 'preferSeparateTypeImport' }],
          output: "import type { Foo } from './mod.mts'\nexport type { Foo }\n",
        },
      ],
    })
  })

  it('supports namespace specifiers alongside inline type specifiers in synthetic ASTs', () => {
    const code = "import * as Ns, { type Foo } from './mod.mts'"
    const reports: Array<{ fix?: (fixer: RuleFixer) => unknown }> = []
    const visitors = rule.create({
      sourceCode: {
        text: code,
        getText: (n: AstNode) => code.slice(n.range[0], n.range[1]),
      },
      report: (arg: { fix?: (fixer: RuleFixer) => unknown }) => {
        reports.push(arg)
      },
    } as unknown as RuleContext)

    visitors.ImportDeclaration({
      type: 'ImportDeclaration',
      importKind: 'value',
      range: [0, code.length],
      source: { type: 'Literal', value: './mod.mts', range: [34, 45] },
      specifiers: [
        {
          type: 'ImportNamespaceSpecifier',
          local: { type: 'Identifier', name: 'Ns' },
          range: [7, 14],
        },
        {
          type: 'ImportSpecifier',
          importKind: 'type',
          imported: { type: 'Identifier', name: 'Foo' },
          local: { type: 'Identifier', name: 'Foo' },
          range: [18, 26],
        },
      ],
    } as unknown as AstNode<'ImportDeclaration'>)

    assert.equal(reports.length, 1)
    let replaced = ''
    reports[0]!.fix!({
      replaceText: (_node: unknown, text: string) => {
        replaced = text
        return text
      },
    } as unknown as RuleFixer)
    assert.equal(
      replaced,
      "import * as Ns from './mod.mts'\nimport type { Foo } from './mod.mts'",
    )
  })
})
