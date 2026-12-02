import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule, {
  isConfigEntrypoint,
} from '../../../../../../.config/oxlint-plugin/vowen/no-default-export/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('no-default-export', () => {
  it('flags default exports except tooling config entrypoints', () => {
    new RuleTester().run('no-default-export', rule, {
      valid: [
        {
          code: 'export const foo = 1\nexport function bar() { return foo }\n',
        },
        {
          code: 'export default { test: true }\n',
          filename: 'vitest.config.mts',
        },
        {
          code: '// @lockstep-mirror packages/core/src/lib/yoga.ts @ 0c8c4f7cff2927e3df63a9757a45eff9a343611c\nexport default { ok: true }\n',
        },
      ],
      invalid: [
        {
          code: 'export default function foo() { return 1 }\n',
          errors: [{ messageId: 'noDefaultExport' }],
          output: null,
        },
        {
          code: 'export default class Foo {}\n',
          errors: [{ messageId: 'noDefaultExport' }],
          output: null,
        },
        {
          code: 'const foo = 1\nexport default foo\n',
          errors: [{ messageId: 'noDefaultExport' }],
          output: null,
        },
        {
          code: 'export default function () { return 1 }\n',
          errors: [{ messageId: 'noDefaultExportNoFix' }],
          output: null,
        },
        {
          code: 'export default { foo: 1 }\n',
          errors: [{ messageId: 'noDefaultExportNoFix' }],
          output: null,
        },
      ],
    })
  })

  it('handles suggestions and missing declaration guards', () => {
    assert.equal(isConfigEntrypoint('dir\\vite.config.ts'), true)
    assert.equal(isConfigEntrypoint('src/index.mts'), false)

    const reports: Array<{
      messageId?: string | undefined
      suggest?: Array<{ fix: (fixer: unknown) => unknown }> | undefined
    }> = []
    const visitors = rule.create({
      filename: 'src/mod.mts',
      report(arg: {
        messageId?: string | undefined
        suggest?: Array<{ fix: (fixer: unknown) => unknown }> | undefined
      }) {
        reports.push(arg)
      },
      sourceCode: {
        getText: (node?: { name?: string | undefined }) =>
          node?.name ? `function ${node.name}() {}` : '',
      },
    } as never) as {
      ExportDefaultDeclaration?: ((node: unknown) => void) | undefined
    }

    visitors.ExportDefaultDeclaration?.({
      type: 'ExportDefaultDeclaration',
      declaration: null,
    })
    assert.equal(reports.length, 0)

    const idNode = {
      type: 'ExportDefaultDeclaration',
      declaration: { type: 'Identifier', name: 'myVal' },
    }
    visitors.ExportDefaultDeclaration?.(idNode)
    assert.equal(reports.length, 1)
    assert.equal(reports[0]?.messageId, 'noDefaultExport')
    const fixRes = reports[0]?.suggest?.[0]?.fix({
      replaceText: (n: unknown, text: string) => ({ n, text }),
    })
    assert.deepEqual(fixRes, { n: idNode, text: 'export { myVal }' })
  })
})
