import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-vowen-lib-env/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-vowen-lib-env', () => {
  it('flags direct process.env reads inside scripts/ while allowing writes and token keys', () => {
    new RuleTester().run('prefer-vowen-lib-env', rule, {
      valid: [
        {
          filename: 'scripts/run.mts',
          code: "export const token = process.env.SOCKET_API_TOKEN\nprocess.env.CUSTOM_VAR = '1'\n",
        },
        {
          filename: 'src/app.mts',
          code: 'export const envVal = process.env.NODE_ENV\n',
        },
        {
          filename: 'test/scripts/run.mts',
          code: 'export const envVal = process.env.NODE_ENV\n',
        },
        {
          filename: 'node_modules/pkg/scripts/run.mts',
          code: 'export const envVal = process.env.NODE_ENV\n',
        },
        {
          filename: 'scripts/dep-zero.mts',
          code: '// zero-dependency script\nexport const envVal = process.env.NODE_ENV\n',
        },
        {
          filename: 'scripts/non-const.mts',
          code: 'let p = process\nexport const envVal = p.env.NODE_ENV\n',
        },
        {
          filename: 'scripts/param.mts',
          code: 'export function read(process: { env: Record<string, string> }) {\n  return process.env.NODE_ENV\n}\n',
        },
        {
          filename: 'scripts/multi-def.mts',
          code: 'var p = process\nvar p = process\nexport const envVal = p.env.NODE_ENV\n',
        },
        {
          filename: 'scripts/type-import.mts',
          code: "import type proc from 'node:process'\nexport type Env = typeof proc.env\n",
        },
        {
          filename: 'scripts/destructure-write.mts',
          code: "const obj = { a: '1' }\n;({ a: process.env.DESTR } = obj)\nfor (process.env.LOOP_KEY in obj) {\n  // write target\n}\n",
        },
      ],
      invalid: [
        {
          filename: 'scripts/run.mts',
          code: 'export const mode = process.env.NODE_ENV\n',
          errors: [{ messageId: 'preferEnv' }],
        },
        {
          filename: 'scripts/run.mts',
          code: "process.env.MODE = 'prod'\nexport const mode = process.env.MODE\n",
          errors: [{ messageId: 'preferEnv' }],
          output: null,
        },
        {
          filename: 'scripts/import-default.mts',
          code: "import proc from 'node:process'\nexport const a = proc.env['FOO']\n",
          errors: [{ messageId: 'preferEnv' }],
        },
        {
          filename: 'scripts/import-ns.mts',
          code: "import * as proc from 'process'\nexport const a = proc.env.FOO\n",
          errors: [{ messageId: 'preferEnv' }],
        },
        {
          filename: 'scripts/import-named-default.mts',
          code: "import { default as proc } from 'node:process'\nconst alias = proc\nexport const a = alias.env.FOO\n",
          errors: [{ messageId: 'preferEnv' }],
        },
        {
          filename: 'scripts/computed-and-delete.mts',
          code: "const k = 'KEY'\ndelete process.env.DEL\nexport const a = process.env.DEL\nexport const b = process.env[k]\n",
          errors: [{ messageId: 'preferEnv' }, { messageId: 'preferEnv' }],
          output: null,
        },
        {
          filename: 'scripts/update-and-nested.mts',
          code: "process.env.COUNT++\nconst o = { [process.env.PROP_KEY ?? 'x']: 1 }\nexport function f(x = process.env.DEF_ARG) {\n  return [o, x, process.env.COUNT]\n}\n",
          errors: [
            { messageId: 'preferEnv' },
            { messageId: 'preferEnv' },
            { messageId: 'preferEnv' },
          ],
          output: null,
        },
        {
          filename: 'scripts/cts-file.cts',
          code: 'export const mode = process.env.NODE_ENV\n',
          errors: [{ messageId: 'preferEnv' }],
          output: null,
        },
      ],
    })
  })

  it('produces autofixes for imports, shebangs, collisions, and existing getters', () => {
    function makeFixer() {
      return {
        replaceText: (node: unknown, text: string) => ({
          op: 'replace',
          node,
          text,
        }),
        insertTextAfter: (node: unknown, text: string) => ({
          op: 'insertAfter',
          node,
          text,
        }),
        insertTextAfterRange: (range: [number, number], text: string) => ({
          op: 'insertAfterRange',
          range,
          text,
        }),
        insertTextBeforeRange: (range: [number, number], text: string) => ({
          op: 'insertBeforeRange',
          range,
          text,
        }),
      }
    }

    function makeEnvRead(key: string) {
      const procId = { type: 'Identifier', name: 'process', parent: undefined }
      const envProp = { type: 'Identifier', name: 'env' }
      const envExpr = {
        type: 'MemberExpression',
        object: procId,
        property: envProp,
        computed: false,
        parent: undefined as unknown,
      }
      const keyProp = { type: 'Identifier', name: key }
      const readNode = {
        type: 'MemberExpression',
        object: envExpr,
        property: keyProp,
        computed: false,
        parent: undefined as unknown,
      }
      envExpr.parent = readNode
      return { procId, readNode }
    }

    // 1. Fresh module with shebang and special characters in key
    {
      const reports: Array<{ fix: (f: unknown) => unknown }> = []
      const { readNode } = makeEnvRead("A'B\\C\nD\rE")
      const ast = {
        type: 'Program',
        sourceType: 'module',
        body: [],
      }
      const scope = {
        upper: null,
        set: new Map(),
        through: [{ identifier: { name: 'getEnvValue' } }],
        childScopes: [],
      }
      const visitor = rule.create({
        filename: 'scripts/run.mts',
        sourceCode: {
          ast,
          text: '#!/usr/bin/env node\nconst x = process.env.FOO\n',
          getScope: () => scope,
          getText: () => '',
        },
        report(arg: { fix: (f: unknown) => unknown }) {
          reports.push(arg)
        },
      } as never)

      visitor.MemberExpression?.(readNode as never)
      visitor['Program:exit']?.({} as never)
      assert.equal(reports.length, 1)
      const fixes = reports[0]!.fix(makeFixer()) as Array<{
        op: string
        text: string
      }>
      assert.equal(fixes[0]!.text, "getEnvValue1('A\\'B\\\\C\\nD\\rE')")
      assert.equal(fixes[1]!.op, 'insertAfterRange')
      assert.match(fixes[1]!.text, /getEnvValue as getEnvValue1/)
    }

    // 2. Existing aliased import + non-matching import + shadowed specifier + cycle in isBuiltinProcess
    {
      const reports: Array<{ fix: (f: unknown) => unknown }> = []
      const { readNode } = makeEnvRead('NODE_ENV')
      const shadowedSpec = {
        type: 'ImportSpecifier',
        importKind: 'value',
        imported: { type: 'Identifier', name: 'getEnvValue' },
        local: { type: 'Identifier', name: 'shadowedEnv' },
      }
      const validSpec = {
        type: 'ImportSpecifier',
        importKind: 'value',
        imported: { type: 'Identifier', name: 'getEnvValue' },
        local: { type: 'Identifier', name: 'readEnv' },
      }
      const typeSpec = {
        type: 'ImportSpecifier',
        importKind: 'type',
        imported: { type: 'Identifier', name: 'getEnvValue' },
        local: { type: 'Identifier', name: 'TypeEnv' },
      }
      const runtimeSpec = '../.vowen/scripts/paths/runtime.mts'
      const ast = {
        type: 'Program',
        sourceType: 'module',
        body: [
          {
            type: 'ImportDeclaration',
            importKind: 'type',
            source: { value: runtimeSpec },
            specifiers: [typeSpec],
          },
          {
            type: 'ImportDeclaration',
            importKind: 'value',
            source: { value: runtimeSpec },
            specifiers: [typeSpec, shadowedSpec, validSpec],
          },
        ],
      }
      const upperScope = {
        upper: null,
        set: new Map([
          ['readEnv', { defs: [{ node: validSpec }] }],
          ['shadowedEnv', { defs: [{ node: {} }] }],
        ]),
        through: [],
        childScopes: [],
      }
      const innerScope = {
        upper: upperScope,
        set: new Map(),
        through: [],
        childScopes: [],
      }
      // Self-referential const to hit seen.has(node)
      const selfDecl = {
        type: 'VariableDeclarator',
        id: { type: 'Identifier', name: 'loop' },
        init: null as unknown,
        parent: { type: 'VariableDeclaration', kind: 'const' },
      }
      const loopId = { type: 'Identifier', name: 'loop' }
      selfDecl.init = loopId
      upperScope.set.set('loop', {
        defs: [{ type: 'Variable', node: selfDecl }],
      } as never)

      const loopMember = {
        type: 'MemberExpression',
        object: {
          type: 'MemberExpression',
          object: loopId,
          property: { type: 'Identifier', name: 'env' },
          computed: false,
        },
        property: { type: 'Identifier', name: 'FOO' },
        computed: false,
      }

      const visitor = rule.create({
        filename: 'scripts/run.mts',
        sourceCode: {
          ast,
          text: 'const x = process.env.NODE_ENV\n',
          getScope: () => innerScope,
          getText: () => '',
        },
        report(arg: { fix: (f: unknown) => unknown }) {
          reports.push(arg)
        },
      } as never)

      visitor.MemberExpression?.(loopMember as never)
      visitor.MemberExpression?.(readNode as never)
      visitor['Program:exit']?.({} as never)
      assert.equal(reports.length, 1)
      const fixes = reports[0]!.fix(makeFixer()) as Array<{
        op: string
        text: string
      }>
      assert.equal(fixes.length, 1)
      assert.equal(fixes[0]!.text, "readEnv('NODE_ENV')")
    }

    // 3. CJS / script sourceType returns null fix; fresh module without shebang uses appendImportFixes
    {
      const reports: Array<{ fix: (f: unknown) => unknown }> = []
      const { readNode } = makeEnvRead('NODE_ENV')
      const visitor = rule.create({
        filename: 'scripts/run.cjs',
        sourceCode: {
          ast: { type: 'Program', sourceType: 'script', body: [] },
          text: 'const x = process.env.NODE_ENV\n',
          getScope: () => ({
            upper: null,
            set: new Map(),
            through: [],
            childScopes: [],
          }),
          getText: () => '',
        },
        report(arg: { fix: (f: unknown) => unknown }) {
          reports.push(arg)
        },
      } as never)
      visitor.MemberExpression?.(readNode as never)
      visitor['Program:exit']?.({} as never)
      assert.equal(reports[0]!.fix(makeFixer()), null)
    }

    // 4. Fresh module without shebang uses appendImportFixes
    {
      const reports: Array<{ fix: (f: unknown) => unknown }> = []
      const { readNode } = makeEnvRead('NODE_ENV')
      const visitor = rule.create({
        filename: 'scripts/run.mts',
        sourceCode: {
          ast: { type: 'Program', sourceType: 'module', body: [] },
          text: 'const x = process.env.NODE_ENV\n',
          getScope: () => ({
            upper: null,
            set: new Map(),
            through: [],
            childScopes: [],
          }),
          getText: () => '',
        },
        report(arg: { fix: (f: unknown) => unknown }) {
          reports.push(arg)
        },
      } as never)
      visitor.MemberExpression?.(readNode as never)
      visitor['Program:exit']?.({} as never)
      const fixes = reports[0]!.fix(makeFixer()) as Array<{
        op: string
        text: string
      }>
      assert.equal(fixes.length, 2)
      assert.equal(fixes[1]!.op, 'insertBeforeRange')
    }
  })
})
