import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/export-top-level-functions/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('export-top-level-functions', () => {
  it('requires top-level declarations to be exported inline and autofixes unexported ones', () => {
    new RuleTester().run('export-top-level-functions', rule, {
      valid: [
        { code: 'export function helper() { return 1 }\n' },
        { code: 'export interface Item { id: string }\n' },
        { code: 'export type Id = string\n' },
        { code: 'export class Box {}\n' },
        { code: 'function main() { return 0 }\n' },
        {
          code: 'function helper() { return 1 }\nmodule.exports = { helper }\n',
          filename: 'mod.cjs',
        },
        {
          code: '// @lockstep-mirror packages/core/src/lib/yoga.ts @ 0c8c4f7cff2927e3df63a9757a45eff9a343611c\nfunction helper() { return 1 }\n',
        },
      ],
      invalid: [
        {
          code: 'function helper() { return 1 }\n',
          errors: [{ messageId: 'missing' }],
          output: 'export function helper() { return 1 }\n',
        },
        {
          code: 'interface Item { id: string }\ntype Id = string\nclass Box {}\n',
          errors: [
            { messageId: 'missing' },
            { messageId: 'missing' },
            { messageId: 'missing' },
          ],
          output:
            'export interface Item { id: string }\nexport type Id = string\nexport class Box {}\n',
        },
        {
          code: 'function helper() { return 1 }\nexport { helper }\n',
          errors: [{ messageId: 'missingAlreadyReExported' }],
          output: null,
        },
        {
          code: 'function helper() { return 1 }\nexport default helper\n',
          errors: [{ messageId: 'missingAlreadyReExported' }],
          output: null,
        },
      ],
    })
  })

  it('supports getFilename and sourceCode.text fallbacks and ignores declarations without an id', () => {
    const reports: unknown[] = []
    const visitors = rule.create({
      getFilename: () => 'mod.mts',
      sourceCode: {
        ast: { type: 'Program', body: [] },
        text: 'export const x = 1\n',
      },
      report(descriptor: unknown) {
        reports.push(descriptor)
      },
    } as never)
    visitors['Program > FunctionDeclaration']?.({
      type: 'FunctionDeclaration',
    } as never)
    assert.equal(reports.length, 0)
  })
})
