import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule, {
  hasObjectValue,
  isGlobalIdentifier,
} from '../../../../../../.config/oxlint-plugin/vowen/prefer-vowen-lib-json-format/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-vowen-lib-json-format', () => {
  it('flags formatted JSON.stringify(obj, null, indent) + newline calls', () => {
    new RuleTester().run('prefer-vowen-lib-json-format', rule, {
      valid: [
        {
          filename: 'src/report.mts',
          code: [
            'export const raw = JSON.stringify({ a: 1 })',
            "export const custom = JSON.stringify({ a: 1 }, ['a'], 2) + '\\n'",
            "export const zeroIndent = JSON.stringify({ a: 1 }, null, 0) + '\\n'",
            "export const emptyStrIndent = JSON.stringify({ a: 1 }, null, '') + '\\n'",
            'const indent = 2',
            "export const varIndent = JSON.stringify({ a: 1 }, null, indent) + '\\n'",
            'let mutObj = { a: 1 }',
            "export const mutOut = JSON.stringify(mutObj, null, 2) + '\\n'",
            'const typedObj: Record<string, number> = { a: 1 }',
            "export const typedOut = JSON.stringify(typedObj, null, 2) + '\\n'",
            'var redeclared = { a: 1 }',
            'var redeclared = { a: 2 }',
            "export const multiOut = JSON.stringify(redeclared, null, 2) + '\\n'",
            "export const paramOut = (obj: object) => JSON.stringify(obj, null, 2) + '\\n'",
            "export const callOut = (() => JSON.stringify(JSON.parse('{}'), null, 2) + '\\n')()",
            'declare const undeclaredObj: Record<string, unknown>',
            "export const undeclOut = JSON.stringify(undeclaredObj, null, 2) + '\\n'",
            '',
          ].join('\n'),
        },
        {
          filename: 'src/json/format.mts',
          code: 'export const out = `${JSON.stringify({ a: 1 }, null, 2)}\\n`\n',
        },
        {
          filename: 'src/.claude/hooks/report.mts',
          code: "export const out = JSON.stringify({ a: 1 }, null, 2) + '\\n'\n",
        },
      ],
      invalid: [
        {
          filename: 'src/report.mts',
          code: "export const out = JSON.stringify({ a: 1 }, null, 2) + '\\n'\n",
          errors: [{ messageId: 'preferFormatter' }],
        },
        {
          filename: 'src/report.mts',
          code: 'const data = { ok: true }\nexport const out = `${JSON.stringify(data, undefined, 2)}\\n`\n',
          errors: [{ messageId: 'preferFormatter' }],
        },
        {
          filename: 'src/report.mts',
          code: "export const out = JSON['stringify']({ a: 1 }, void 0, '  ') + '\\n'\n",
          errors: [{ messageId: 'preferFormatter' }],
        },
      ],
    })
  })

  it('handles missing getScope and unmapped globals in isGlobalIdentifier', () => {
    assert.equal(
      isGlobalIdentifier(
        { type: 'Literal', value: 1 } as never,
        { getScope: () => null } as never,
      ),
      false,
    )
    assert.equal(
      isGlobalIdentifier(
        { type: 'Identifier', name: 'JSON' } as never,
        {} as never,
      ),
      false,
    )
    assert.equal(
      isGlobalIdentifier(
        { type: 'Identifier', name: 'JSON' } as never,
        {
          getScope: () => ({ set: new Map(), upper: null }),
        } as never,
      ),
      true,
    )

    assert.equal(
      hasObjectValue(
        { type: 'Identifier', name: 'missingObj' } as never,
        {
          getScope: () => ({
            set: new Map(),
            upper: { set: new Map(), upper: null },
          }),
        } as never,
      ),
      false,
    )

    const visitor = rule.create({
      sourceCode: { getScope: () => ({ set: new Map(), upper: null }) },
      report() {},
    } as never)
    assert.equal(typeof visitor.CallExpression, 'function')
  })
})
