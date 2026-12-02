import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type {
  AstNode,
  RuleContext,
} from '../../../../../../.config/oxlint-plugin/lib/rule/types.mts'
import rule, {
  isExcludedSource,
  isInfiniteLoop,
} from '../../../../../../.config/oxlint-plugin/vowen/prefer-modern-syntax/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-modern-syntax', () => {
  it('flags getReader() + while(true)/read()/done/break loops outside excluded paths', () => {
    new RuleTester().run('prefer-modern-syntax', rule, {
      valid: [
        {
          filename: 'src/stream.mts',
          code: 'export async function readAll(stream: ReadableStream<Uint8Array>) {\n  for await (const chunk of stream) {\n    void chunk\n  }\n}\n',
        },
        {
          filename: 'src/polyfills/stream.mts',
          code: 'export async function readAll(stream: ReadableStream<Uint8Array>) {\n  const reader = stream.getReader()\n  while (true) {\n    const { done } = await reader.read()\n    if (done) {\n      break\n    }\n  }\n}\n',
        },
        {
          filename: 'src/.claude/hooks/read.mts',
          code: 'export async function readAll(stream: ReadableStream<Uint8Array>) {\n  const reader = stream.getReader()\n  for (;;) {\n    const { done } = await reader.read()\n    if (done) {\n      break\n    }\n  }\n}\n',
        },
        {
          filename: 'src/stream.mts',
          code: 'export const topReader = topStream.getReader()\n',
        },
        {
          filename: 'src/stream.mts',
          code: 'export async function uncaptured(stream: ReadableStream<Uint8Array>) {\n  stream.getReader()\n  const { read } = stream.getReader()\n  void read\n}\n',
        },
        {
          filename: 'src/stream.mts',
          code: 'export async function noBreakOrOtherAwait(stream: ReadableStream<Uint8Array>, p: Promise<void>, cond: boolean) {\n  const reader = stream.getReader()\n  while (true) {\n    await p\n    const { done } = await reader.read()\n    if (done) {\n      continue\n    }\n  }\n  while (cond) {\n    const { done } = await reader.read()\n    if (done) {\n      break\n    }\n  }\n}\n',
        },
      ],
      invalid: [
        {
          filename: 'src/stream.mts',
          code: 'export async function readAll(stream: ReadableStream<Uint8Array>) {\n  const reader = stream.getReader()\n  while (true) {\n    const { done } = await reader.read()\n    if (done) {\n      break\n    }\n  }\n}\n',
          errors: [{ messageId: 'preferModernSyntax' }],
        },
        {
          filename: 'src/stream.mts',
          code: 'export const readAll = async (stream: ReadableStream<Uint8Array>) => {\n  const r = stream.getReader()\n  for (;;) {\n    const res = await r.read()\n    if (res.done) {\n      break\n    }\n  }\n}\n',
          errors: [{ messageId: 'preferModernSyntax' }],
        },
        {
          filename: 'src/stream.mts',
          code: 'export const readForTrue = async function (stream: ReadableStream<Uint8Array>) {\n  const r = stream.getReader()\n  for (; true; ) {\n    const res = await r.read()\n    if (res.done) {\n      break\n    }\n  }\n}\n',
          errors: [{ messageId: 'preferModernSyntax' }],
        },
      ],
    })
  })

  it('handles exported helpers and orphan parent chains safely', () => {
    assert.equal(isExcludedSource('src/polyfills/a.mts'), true)
    assert.equal(isExcludedSource('src/regular.mts'), false)
    assert.equal(
      isInfiniteLoop({
        type: 'WhileStatement',
        test: { type: 'Identifier', name: 'true' },
      } as unknown as AstNode),
      true,
    )
    assert.equal(
      isInfiniteLoop({
        type: 'ForStatement',
        test: { type: 'Identifier', name: 'true' },
      } as unknown as AstNode),
      true,
    )

    const reports: unknown[] = []
    const visitor = rule.create({
      filename: 'src/stream.mts',
      report: info => {
        reports.push(info)
      },
      sourceCode: { visitorKeys: {} },
    } as unknown as RuleContext)
    assert.ok(visitor.CallExpression)
    visitor.CallExpression({
      type: 'CallExpression',
      callee: {
        type: 'MemberExpression',
        computed: false,
        property: { type: 'Identifier', name: 'getReader' },
      },
      parent: {
        type: 'VariableDeclarator',
        id: { type: 'Identifier', name: 'reader' },
      },
    } as unknown as AstNode<'CallExpression'>)
    assert.equal(reports.length, 0)
  })
})
