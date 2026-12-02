import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import rule from '../../../../../../.config/oxlint-plugin/vowen/no-namespace-import/index.mts'
import { RuleTester } from '../../shared/rule-tester.mts'

describe('no-namespace-import', () => {
  it('flags namespace imports and autofixes safe member-read usages to named imports', () => {
    new RuleTester().run('no-namespace-import', rule, {
      valid: [
        { code: "import { readFile } from 'node:fs/promises'\n" },
        { code: "import * as path from 'node:path'\n" },
        {
          code: "import * as mod from './mod.mts'\n",
          filename: 'mod.test.mts',
        },
      ],
      invalid: [
        {
          code: "import * as mod from './mod.mts'\n",
          errors: [{ messageId: 'noNamespaceImport' }],
          output: null,
        },
        {
          code: "import * as sdk from '@vowen/sdk/client'\n",
          errors: [{ messageId: 'noNamespaceImport' }],
          output: null,
        },
        {
          code: "import * as mod from './mod.mts';\nexport const a = mod.beta(mod.alpha)\n",
          errors: [{ messageId: 'noNamespaceImport' }],
          output:
            "import { alpha, beta } from './mod.mts';\nexport const a = beta(alpha)\n",
        },
        {
          code: "import * as mod from './mod.mts'\nexport function run() {\n  return mod.helper()\n}\n",
          errors: [{ messageId: 'noNamespaceImport' }],
          output:
            "import { helper } from './mod.mts'\nexport function run() {\n  return helper()\n}\n",
        },
        {
          code: "import * as foo from './mod.mts'\nexport const x = foo.foo()\n",
          errors: [{ messageId: 'noNamespaceImport' }],
          output: "import { foo } from './mod.mts'\nexport const x = foo()\n",
        },
        // Unsafe shapes stay report-only (output equals unchanged input so --fix is verified)
        {
          code: "import * as mod from './mod.mts'\nexport const x = mod\n",
          errors: [{ messageId: 'noNamespaceImport' }],
          output: "import * as mod from './mod.mts'\nexport const x = mod\n",
        },
        {
          code: "import * as mod from './mod.mts'\nexport const x = mod.default\n",
          errors: [{ messageId: 'noNamespaceImport' }],
          output:
            "import * as mod from './mod.mts'\nexport const x = mod.default\n",
        },
        {
          code: "import * as mod from './mod.mts'\nexport const x = mod.delete('a')\n",
          errors: [{ messageId: 'noNamespaceImport' }],
          output:
            "import * as mod from './mod.mts'\nexport const x = mod.delete('a')\n",
        },
        {
          code: "import * as mod from './mod.mts'\nexport const x = mod?.foo()\n",
          errors: [{ messageId: 'noNamespaceImport' }],
          output:
            "import * as mod from './mod.mts'\nexport const x = mod?.foo()\n",
        },
        {
          code: "import * as mod from './mod.mts'\nmod.foo = 1\n",
          errors: [{ messageId: 'noNamespaceImport' }],
          output: "import * as mod from './mod.mts'\nmod.foo = 1\n",
        },
        {
          code: "import * as mod from './mod.mts'\ndelete mod.foo\n",
          errors: [{ messageId: 'noNamespaceImport' }],
          output: "import * as mod from './mod.mts'\ndelete mod.foo\n",
        },
        {
          code: "import * as mod from './mod.mts'\nmod.count++\n",
          errors: [{ messageId: 'noNamespaceImport' }],
          output: "import * as mod from './mod.mts'\nmod.count++\n",
        },
        {
          code: "import * as mod from './mod.mts'\n;({ a: mod.val } = { a: 1 })\n",
          errors: [{ messageId: 'noNamespaceImport' }],
          output:
            "import * as mod from './mod.mts'\n;({ a: mod.val } = { a: 1 })\n",
        },
        {
          code: "import * as mod from './mod.mts'\nconst foo = 1\nexport const x = [foo, mod.foo]\n",
          errors: [{ messageId: 'noNamespaceImport' }],
          output:
            "import * as mod from './mod.mts'\nconst foo = 1\nexport const x = [foo, mod.foo]\n",
        },
        {
          code: "import { foo } from './other.mts'\nimport * as mod from './mod.mts'\nexport const x = [foo, mod.foo]\n",
          errors: [{ messageId: 'noNamespaceImport' }],
          output:
            "import { foo } from './other.mts'\nimport * as mod from './mod.mts'\nexport const x = [foo, mod.foo]\n",
        },
        {
          code: "import * as mod from './mod.mts'\nfunction foo() { return 1 }\nexport const x = [foo(), mod.foo]\n",
          errors: [{ messageId: 'noNamespaceImport' }],
          output:
            "import * as mod from './mod.mts'\nfunction foo() { return 1 }\nexport const x = [foo(), mod.foo]\n",
        },
        {
          code: "import * as mod from './mod.mts'\nexport const foo = () => mod.foo()\n",
          errors: [{ messageId: 'noNamespaceImport' }],
          output:
            "import * as mod from './mod.mts'\nexport const foo = () => mod.foo()\n",
        },
        {
          code: "import * as mod from './mod.mts'\nexport function foo() { return mod.foo() }\n",
          errors: [{ messageId: 'noNamespaceImport' }],
          output:
            "import * as mod from './mod.mts'\nexport function foo() { return mod.foo() }\n",
        },
        {
          code: "import * as mod from './mod.mts'\nexport type foo = string\nexport const x = mod.foo()\n",
          errors: [{ messageId: 'noNamespaceImport' }],
          output:
            "import * as mod from './mod.mts'\nexport type foo = string\nexport const x = mod.foo()\n",
        },
        {
          code: "import * as mod from './mod.mts'\nconst { a: foo = 1, ...rest } = obj\nexport const x = [foo, rest, mod.foo]\n",
          errors: [{ messageId: 'noNamespaceImport' }],
          output:
            "import * as mod from './mod.mts'\nconst { a: foo = 1, ...rest } = obj\nexport const x = [foo, rest, mod.foo]\n",
        },
        {
          code: "import * as mod from './mod.mts'\nconst [, ...foo] = arr\nexport const x = [foo, mod.foo]\n",
          errors: [{ messageId: 'noNamespaceImport' }],
          output:
            "import * as mod from './mod.mts'\nconst [, ...foo] = arr\nexport const x = [foo, mod.foo]\n",
        },
        {
          code: "import * as mod from './mod.mts'\nexport function run() {\n  const foo = 1\n  return mod.foo() + foo\n}\n",
          errors: [{ messageId: 'noNamespaceImport' }],
          output:
            "import * as mod from './mod.mts'\nexport function run() {\n  const foo = 1\n  return mod.foo() + foo\n}\n",
        },
        {
          code: "import * as mod from './mod.mts'\nexport function run(foo: number) {\n  return mod.foo() + foo\n}\n",
          errors: [{ messageId: 'noNamespaceImport' }],
          output:
            "import * as mod from './mod.mts'\nexport function run(foo: number) {\n  return mod.foo() + foo\n}\n",
        },
        {
          code: "import * as mod from './mod.mts'\ntry { throw 1 } catch (foo) { mod.foo(foo) }\n",
          errors: [{ messageId: 'noNamespaceImport' }],
          output:
            "import * as mod from './mod.mts'\ntry { throw 1 } catch (foo) { mod.foo(foo) }\n",
        },
        {
          code: "import type * as mod from './mod.mts'\nexport type X = mod.Foo\n",
          errors: [{ messageId: 'noNamespaceImport' }],
          output:
            "import type * as mod from './mod.mts'\nexport type X = mod.Foo\n",
        },
        {
          code: "import def, * as mod from './mod.mts'\nexport const x = [def, mod.foo]\n",
          errors: [{ messageId: 'noNamespaceImport' }],
          output:
            "import def, * as mod from './mod.mts'\nexport const x = [def, mod.foo]\n",
        },
      ],
    })
  })

  it('handles defensive AST and missing-scope edge cases safely', () => {
    const reports: unknown[] = []
    const visitor = rule.create({
      filename: 'src/a.mts',
      report(arg: unknown) {
        reports.push(arg)
      },
      sourceCode: {
        ast: { body: [] },
        getScope: () => undefined,
        getText: () => '',
      },
    } as never)
    visitor.ImportDeclaration?.({
      source: { value: './mod.mts' },
      specifiers: [{ type: 'ImportNamespaceSpecifier', local: { name: 'm' } }],
    } as never)
    assert.equal(reports.length, 1)

    // Scope with cyclic child and a member without parent
    const reports2: unknown[] = []
    const spec = { type: 'ImportNamespaceSpecifier', local: { name: 'm' } }
    const id = { name: 'm', range: [30, 31], parent: undefined as unknown }
    const member = {
      type: 'MemberExpression',
      object: id,
      computed: false,
      property: { type: 'Identifier', name: 'fn' },
      parent: undefined,
    }
    id.parent = member
    const scope: Record<string, unknown> = {
      references: [
        { identifier: { name: 'other', range: [40, 45] } },
        {
          identifier: { name: 'm', range: [12, 13] },
          resolved: { defs: [{ node: spec }] },
        },
        { identifier: id, resolved: { defs: [{ node: spec }] } },
      ],
      childScopes: [],
    }
    scope['childScopes'] = [scope]
    const visitor2 = rule.create({
      getFilename: () => 'src/b.mts',
      getSourceCode: () => ({
        ast: { body: [] },
        getScope: () => scope,
        getText: (n: unknown) =>
          (n as { raw?: string })?.raw ?? "import * as m from './mod.mts'",
      }),
      report(arg: unknown) {
        reports2.push(arg)
      },
    } as never)
    visitor2.ImportDeclaration?.({
      range: [0, 30],
      source: { value: './mod.mts', raw: "'./mod.mts'" },
      specifiers: [spec],
    } as never)
    assert.equal(reports2.length, 1)
  })
})
