import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-undefined-over-null/index.mts'
import { RuleTester } from '../../shared/rule-tester.mts'

const LOCKSTEP_HEADER =
  '// @lockstep-mirror packages/core/src/lib/yoga.ts @ 0c8c4f7cff2927e3df63a9757a45eff9a343611c\n'

describe('prefer-undefined-over-null', () => {
  it('flags non-exempt null literals without failing on semantic null idioms', () => {
    new RuleTester().run('prefer-undefined-over-null', rule, {
      valid: [
        {
          code: `${LOCKSTEP_HEADER}export const skipped = null\n`,
        },
        {
          code: [
            'const proto = { __proto__: null }',
            "const protoStr = { '__proto__': null }",
            'const protoCast = { __proto__: null as never }',
            'const empty = Object.create(null)',
            'const target = {}',
            'Object.setPrototypeOf(target, null)',
            'Reflect.setPrototypeOf(target, null)',
            'const json = JSON.stringify(proto, null, 2)',
            'declare function JSONStringify(v: unknown, r: null, s: number): string',
            'const jsonAlias = JSONStringify(proto, null, 2)',
            'const eq = json === null',
            'const loose = json == null',
            'const neq = json != null',
            'switch (json) { case null: break }',
            'const typed: string | null = null',
            'let sentinel = null',
            'sentinel = null',
            'export const isSent = sentinel === null',
            'expect(empty).toBe(null)',
            'expect(empty).toEqual([1, null])',
            'expect(empty).toEqual({ k: null })',
            'expect(empty).toEqual([...[null]])',
            'export { eq, isSent, jsonAlias, loose, neq, protoCast, protoStr, typed }',
            '',
          ].join('\n'),
        },
      ],
      invalid: [
        {
          code: 'export const missing = null\n',
          errors: [{ messageId: 'preferUndefined' }],
          output: null,
        },
        {
          code: 'export function getVal(): string | null {\n  return null\n}\n',
          errors: [{ messageId: 'preferUndefinedNoFix' }],
          output: null,
        },
        {
          code: 'export function withDefault(x: string | null = null) {\n  return x\n}\n',
          errors: [{ messageId: 'preferUndefinedNoFix' }],
          output: null,
        },
        {
          code: 'export const casted = null as string | null\n',
          errors: [{ messageId: 'preferUndefinedNoFix' }],
          output: null,
        },
        {
          code: 'export const fnArrow = (): string | null => {\n  return null\n}\n',
          errors: [{ messageId: 'preferUndefinedNoFix' }],
          output: null,
        },
        {
          code: 'export const fnExpr = (): string | null => null\n',
          errors: [{ messageId: 'preferUndefinedNoFix' }],
          output: null,
        },
        {
          code: 'const obj: { a?: unknown } = {}\nobj.a = null\n',
          errors: [{ messageId: 'preferUndefined' }],
          output: null,
        },
        {
          code: 'let unguarded = null\nconsole.log(unguarded)\n',
          errors: [{ messageId: 'preferUndefined' }],
          output: 'let unguarded = undefined\nconsole.log(unguarded)\n',
        },
        {
          // Local binding with a sentinel comment stays suggestion-only.
          code: '// sentinel: uninitialized cache slot\nlet cachedSlot = null\nconsole.log(cachedSlot)\n',
          errors: [{ messageId: 'preferUndefined' }],
          output: null,
        },
        {
          // Local binding with loose null comparison stays suggestion-only.
          code: 'let looseGuard = null\nconsole.log(looseGuard == null)\n',
          errors: [{ messageId: 'preferUndefined' }],
          output: null,
        },
        {
          // Local binding re-exported via `export { x }` stays suggestion-only.
          code: 'const reExported = null\nexport { reExported }\n',
          errors: [{ messageId: 'preferUndefined' }],
          output: null,
        },
        {
          // Local binding passed to `Object.create`, `JSON.stringify`, `JSONStringify`,
          // `typeof`, `switch case null:`, later `= null`, or inline `/* sentinel */`
          // stays suggestion-only.
          code: 'const proto = null\nObject.create(proto)\n',
          errors: [{ messageId: 'preferUndefined' }],
          output: null,
        },
        {
          code: 'const payload = null\nJSON.stringify({ payload })\n',
          errors: [{ messageId: 'preferUndefined' }],
          output: null,
        },
        {
          code: 'const primPayload = null\nJSONStringify({ primPayload })\n',
          errors: [{ messageId: 'preferUndefined' }],
          output: null,
        },
        {
          code: 'const kind = null\nconsole.log(typeof kind)\n',
          errors: [{ messageId: 'preferUndefined' }],
          output: null,
        },
        {
          code: 'let sw = null\nswitch (sw) { case null: break }\n',
          errors: [{ messageId: 'preferUndefined' }],
          output: null,
        },
        {
          code: 'let reset = null\nreset = null\n',
          errors: [
            { messageId: 'preferUndefined' },
            { messageId: 'preferUndefined' },
          ],
          output: null,
        },
        {
          code: 'const inlineBlock = null /* sentinel */\nconsole.log(inlineBlock)\n',
          errors: [{ messageId: 'preferUndefined' }],
          output: null,
        },
        {
          code: 'export const normalProp = { a: null }\n',
          errors: [{ messageId: 'preferUndefined' }],
          output: null,
        },
        {
          code: 'export const sum = (1 as number) + (null as unknown as number)\n',
          errors: [{ messageId: 'preferUndefined' }],
          output: null,
        },
        {
          code: 'export const nonAssert = [foo(null), foo.bar(null), obj[0](null)]\n',
          errors: [
            { messageId: 'preferUndefined' },
            { messageId: 'preferUndefined' },
            { messageId: 'preferUndefined' },
          ],
          output: null,
        },
        {
          code: 'export const nonStringify = [foo(obj, null, 2), foo.stringify(obj, null, 2), JSON.stringify(null, undefined, 2)]\n',
          errors: [
            { messageId: 'preferUndefined' },
            { messageId: 'preferUndefined' },
            { messageId: 'preferUndefined' },
          ],
          output: null,
        },
        {
          code: 'export const nonProto = [Object.assign({}, null), Object[0](null)]\n',
          errors: [
            { messageId: 'preferUndefined' },
            { messageId: 'preferUndefined' },
          ],
          output: null,
        },
        {
          code: 'export const nonNullTyped: unknown = null\n',
          errors: [{ messageId: 'preferUndefined' }],
          output: null,
        },
        {
          code: 'export const nonNullDefault = (x: unknown = null) => x\n',
          errors: [{ messageId: 'preferUndefined' }],
          output: null,
        },
        {
          code: 'if (true) { const blockVar = null; console.log(blockVar) }\n',
          errors: [{ messageId: 'preferUndefined' }],
          output:
            'if (true) { const blockVar = undefined; console.log(blockVar) }\n',
        },
        {
          code: 'const plainArg = null\nconsume(plainArg)\n',
          errors: [{ messageId: 'preferUndefined' }],
          output: 'const plainArg = undefined\nconsume(plainArg)\n',
        },
        {
          code: 'export const nonNullCast = null as unknown\n',
          errors: [{ messageId: 'preferUndefined' }],
          output: null,
        },
      ],
    })
  })

  it('invokes suggestion fixer and handles edge AST/context fallbacks', () => {
    const reports: Array<{
      messageId: string
      suggest?: Array<{ fix: (fixer: unknown) => unknown }>
    }> = []
    const program = { type: 'Program', parent: undefined }
    const nullLiteral = {
      type: 'Literal',
      value: null,
      raw: 'null',
      parent: program,
    }
    const nonNullLiteral = {
      type: 'Literal',
      value: 42,
      raw: '42',
      parent: program,
    }
    const visitor = rule.create({
      sourceCode: {
        getText: () => '',
        getScope: () => ({ variables: [], upper: null }),
      },
      report(arg: (typeof reports)[number]) {
        reports.push(arg)
      },
    } as never)

    visitor.Literal?.(nonNullLiteral as never)
    visitor.Literal?.(nullLiteral as never)

    assert.equal(reports.length, 1)
    assert.equal(reports[0]!.messageId, 'preferUndefined')
    const fixed = reports[0]!.suggest![0]!.fix({
      replaceText: (n: unknown, text: string) => ({ n, text }),
    })
    assert.deepEqual(fixed, { n: nullLiteral, text: 'undefined' })

    const unguardedAssign = {
      type: 'Literal',
      value: null,
      raw: 'null',
      parent: {
        type: 'AssignmentExpression',
        operator: '=',
        left: { type: 'Identifier', name: 'undeclared' },
      },
    }
    ;(unguardedAssign.parent as { right: unknown }).right = unguardedAssign
    visitor.Literal?.(unguardedAssign as never)
    assert.equal(reports.length, 2)

    const typedDeclNoRange = {
      type: 'Literal',
      value: null,
      raw: 'null',
      parent: {
        type: 'VariableDeclarator',
        id: { type: 'Identifier', name: 'x' },
      },
    }
    ;(typedDeclNoRange.parent as { init: unknown }).init = typedDeclNoRange
    visitor.Literal?.(typedDeclNoRange as never)
    assert.equal(reports.length, 3)

    const detachedNull = {
      type: 'Literal',
      value: null,
      raw: 'null',
      parent: undefined,
    }
    visitor.Literal?.(detachedNull as never)
    assert.equal(reports.length, 4)

    const keylessPropNull = {
      type: 'Literal',
      value: null,
      raw: 'null',
      parent: {
        type: 'Property',
        key: undefined,
      },
    }
    visitor.Literal?.(keylessPropNull as never)
    assert.equal(reports.length, 5)

    const varDeclNonInitNull = {
      type: 'Literal',
      value: null,
      raw: 'null',
      parent: undefined as unknown,
    }
    varDeclNonInitNull.parent = {
      type: 'VariableDeclarator',
      id: varDeclNonInitNull,
      init: undefined,
    }
    visitor.Literal?.(varDeclNonInitNull as never)
    assert.equal(reports.length, 6)

    const getSrcReports: unknown[] = []
    const getSrcVisitor = rule.create({
      getSourceCode: () => ({
        getText: () => '',
        getScope: () => ({ variables: [], upper: null }),
      }),
      report(arg: unknown) {
        getSrcReports.push(arg)
      },
    } as never)
    const declWithNullScope = {
      type: 'Literal',
      value: null,
      raw: 'null',
      parent: {
        type: 'VariableDeclarator',
        id: { type: 'Identifier', name: 'y' },
      },
    }
    ;(declWithNullScope.parent as { init: unknown }).init = declWithNullScope
    getSrcVisitor.Literal?.(declWithNullScope as never)
    assert.equal(getSrcReports.length, 1)
  })
})
