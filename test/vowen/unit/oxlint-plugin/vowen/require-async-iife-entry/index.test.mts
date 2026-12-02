import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule, {
  entryCall,
} from '../../../../../../.config/oxlint-plugin/vowen/require-async-iife-entry/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('require-async-iife-entry', () => {
  it('flags bare, void, or top-level awaited async main() calls inside entry guards', () => {
    new RuleTester().run('require-async-iife-entry', rule, {
      valid: [
        {
          code: "async function main() {}\nif (process.argv[1]?.endsWith('index.mts')) {\n  void (async () => {\n    await main()\n  })()\n}\n",
        },
        {
          code: "function syncMain() {}\nif (process.argv[1]?.endsWith('index.mts')) {\n  syncMain()\n}\n",
        },
        {
          code: [
            'async function main() {}',
            'if (process.argv[1]) {',
            '  main()',
            '}',
            "if (process.argv[1]?.includes('index.mts')) {",
            '  main()',
            '}',
            "if (getEntry().endsWith('index.mts')) {",
            '  main()',
            '}',
            "if (otherStr.endsWith('index.mts')) {",
            '  main()',
            '}',
            "if (process.argv[1]?.endsWith('index.mts')) {",
            '  const x = 1',
            '  main',
            '  obj.main()',
            '}',
            '',
          ].join('\n'),
        },
      ],
      invalid: [
        {
          code: "async function main() {}\nif (process.argv[1]?.endsWith('index.mts')) {\n  void main()\n}\n",
          errors: [{ messageId: 'floating' }],
        },
        {
          code: "const run = async () => {}\nif (import.meta.url.endsWith('index.mts')) {\n  run()\n}\n",
          errors: [{ messageId: 'floating' }],
        },
        {
          filename: 'entry.mts',
          code: "async function main() {}\nif (process.argv[1]?.endsWith('entry.mts')) {\n  await main()\n}\nexport {}\n",
          errors: [{ messageId: 'awaited' }],
        },
        {
          code: "const run = async function () {}\nif ((process?.argv[1]).endsWith('index.mts')) run()\n",
          errors: [{ messageId: 'floating' }],
        },
      ],
    })
  })

  it('handles missing consequent or AST fields safely', () => {
    assert.equal(entryCall(undefined as never), undefined)

    const reports: unknown[] = []
    const visitor = rule.create({
      report(arg: unknown) {
        reports.push(arg)
      },
    } as never)

    visitor.Program?.({
      body: [
        {
          type: 'FunctionDeclaration',
          async: true,
          id: { type: 'Identifier', name: 'main' },
        },
        {
          type: 'IfStatement',
          test: {
            type: 'CallExpression',
            callee: {
              type: 'MemberExpression',
              object: { type: 'Identifier', name: 'process' },
              property: { type: 'Identifier', name: 'endsWith' },
            },
          },
          consequent: undefined,
        },
      ],
    } as never)
    assert.equal(reports.length, 0)
  })
})
