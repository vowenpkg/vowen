import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-refined-record/index.mts'
import type {
  AstNode,
  RuleContext,
} from '../../../../../../.config/oxlint-plugin/lib/rule/types.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-refined-record', () => {
  it('flags unrefined Record<string, T> types except JSON-serialized files or refined keys', () => {
    new RuleTester().run('prefer-refined-record', rule, {
      valid: [
        {
          code: 'type RepoId = string & { readonly __brand: "RepoId" }\nexport type ByRepo = Record<RepoId, string[]>\nexport const m = new Map<string, string[]>()\n',
        },
        {
          code: 'export type JsonDoc = Record<string, string[]>\nexport function dump(doc: JsonDoc) {\n  return JSON.stringify(doc)\n}\n',
        },
        {
          code: '// oxlint-disable-next-line vowen/prefer-refined-record -- exception\nexport type Exempt = Record<string, string[]>\n',
        },
        {
          code: 'export type BareRecord = Record\nexport type OneArgRecord = Record<string>\nexport type ObjectRecord = Record<string, { id: string }>\nexport type PrimitiveRecord = Record<string, string>\n',
        },
      ],
      invalid: [
        {
          code: 'export type FileListMap = Record<string, string[]>\n',
          errors: [{ messageId: 'banned' }],
        },
        {
          code: 'interface Entry { id: string }\nexport type EntryMap = Record<string, Entry>\nexport type EntryListMap = Record<string, Entry[]>\n',
          errors: [{ messageId: 'banned' }, { messageId: 'banned' }],
        },
      ],
    })
  })

  it('handles getText fallback when sourceCode.text is unavailable', () => {
    const reported: unknown[] = []
    const visitors = rule.create({
      getSourceCode: () => ({
        getText: () => '',
        getCommentsBefore: () => [],
      }),
      report: (arg: unknown) => {
        reported.push(arg)
      },
    } as unknown as RuleContext)

    visitors.TSTypeReference({
      type: 'TSTypeReference',
      typeName: { type: 'Identifier', name: 'Record' },
      typeArguments: {
        params: [
          { type: 'TSStringKeyword' },
          {
            type: 'TSTypeReference',
            typeName: { type: 'Identifier', name: 'Entry' },
          },
        ],
      },
    } as unknown as AstNode<'TSTypeReference'>)

    const fallbackVisitors = rule.create({
      getSourceCode: () => ({
        getCommentsBefore: () => [],
      }),
      report: (arg: unknown) => {
        reported.push(arg)
      },
    } as unknown as RuleContext)

    fallbackVisitors.TSTypeReference({
      type: 'TSTypeReference',
      typeName: { type: 'Identifier', name: 'Record' },
      typeArguments: {
        params: [
          { type: 'TSStringKeyword' },
          {
            type: 'TSTypeReference',
            typeName: { type: 'Identifier', name: 'Entry' },
          },
        ],
      },
    } as unknown as AstNode<'TSTypeReference'>)

    assert.equal(reported.length, 2)
  })
})
