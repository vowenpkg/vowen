import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type {
  AstNode,
  RuleContext,
  RuleScope,
} from '../../../../../../.config/oxlint-plugin/lib/rule/types.mts'
import rule from '../../../../../../.config/oxlint-plugin/vowen/prefer-node-builtin-imports/index.mts'
import { RuleTester } from '../../_shared/rule-tester.mts'

describe('prefer-node-builtin-imports', () => {
  it('enforces cherry-pick imports for node:fs and default imports for node:fs/promises, path, os, crypto', () => {
    new RuleTester().run('prefer-node-builtin-imports', rule, {
      valid: [
        {
          code: "import { existsSync } from 'node:fs'\nimport fs from 'node:fs/promises'\nimport path from 'node:path'\nexport { existsSync, fs, path }\n",
        },
        {
          code: "import type * as fs from 'node:fs'\nexport type Fs = typeof fs\n",
        },
        {
          code: "// @lockstep-mirror packages/foo/bar.ts @ 0000000000000000000000000000000000000000\nimport fs from 'node:fs'\nexport const ok = fs.existsSync('a')\n",
        },
        {
          code: "import * as path from 'node:path'\nimport os, { homedir } from 'node:os'\nimport { something } from './local.mts'\nexport { homedir, os, path, something }\n",
        },
      ],
      invalid: [
        {
          code: "import fs from 'node:fs'\nexport const ok = fs.existsSync('a.txt')\n",
          errors: [{ messageId: 'fsDefault' }],
          output:
            "import { existsSync } from 'node:fs'\nexport const ok = existsSync('a.txt')\n",
        },
        {
          code: "import * as fs from 'node:fs';\nexport function check() { return fs.existsSync('a.txt') }\n",
          errors: [{ messageId: 'fsNamespace' }],
          output:
            "import { existsSync } from 'node:fs';\nexport function check() { return existsSync('a.txt') }\n",
        },
        {
          code: "import fs from 'node:fs'\nexport const ref = fs\n",
          errors: [{ messageId: 'fsDefault' }],
          output: null,
        },
        {
          code: "import fs from 'node:fs'\nexport function bad() { return fs }\nexport function other() { return 1 }\n",
          errors: [{ messageId: 'fsDefault' }],
          output: null,
        },
        {
          code: "import fs from 'node:fs'\n",
          errors: [{ messageId: 'fsDefault' }],
          output: null,
        },
        {
          code: "import { existsSync } from './other.mts'\nimport fs from 'node:fs'\nexport const ok = fs.existsSync('a.txt')\n",
          errors: [{ messageId: 'fsDefault' }],
          output: null,
        },
        {
          code: "const existsSync = () => true\nimport fs from 'node:fs'\nexport const ok = fs.existsSync('a.txt')\n",
          errors: [{ messageId: 'fsDefault' }],
          output: null,
        },
        {
          code: "import * as fsPromises from 'node:fs/promises'\nexport const p = fsPromises.readFile('a.txt')\n",
          errors: [{ messageId: 'fsPromisesNamespace' }],
          output:
            "import fsPromises from 'node:fs/promises'\nexport const p = fsPromises.readFile('a.txt')\n",
        },
        {
          code: "import * as fsPromises from 'node:fs/promises'\nexport const bag = { readFile: fsPromises.readFile }\nexport const kind = typeof fsPromises.readFile\n",
          errors: [{ messageId: 'fsPromisesNamespace' }],
          output:
            "import fsPromises from 'node:fs/promises'\nexport const bag = { readFile: fsPromises.readFile }\nexport const kind = typeof fsPromises.readFile\n",
        },
        {
          code: "import * as fsPromises from 'node:fs/promises'\nexport const raw = fsPromises\n",
          errors: [{ messageId: 'fsPromisesNamespace' }],
          output: null,
        },
        {
          code: "import * as fsPromises from 'node:fs/promises'\nexport const r = fsPromises['readFile']('a')\n",
          errors: [{ messageId: 'fsPromisesNamespace' }],
          output: null,
        },
        {
          code: "import * as fsPromises from 'node:fs/promises'\n;[fsPromises.readFile] = []\n",
          errors: [{ messageId: 'fsPromisesNamespace' }],
          output: null,
        },
        {
          code: "import * as fsPromises from 'node:fs/promises'\n;({ a: fsPromises.readFile } = { a: 1 })\n",
          errors: [{ messageId: 'fsPromisesNamespace' }],
          output: null,
        },
        {
          code: "import * as fsPromises from 'node:fs/promises'\nfsPromises.readFile = async () => ''\n",
          errors: [{ messageId: 'fsPromisesNamespace' }],
          output: null,
        },
        {
          code: "import * as fsPromises from 'node:fs/promises'\ndelete fsPromises.readFile\n",
          errors: [{ messageId: 'fsPromisesNamespace' }],
          output: null,
        },
        {
          code: "import { join } from 'node:path'\nexport const out = join('a', 'b')\n",
          errors: [{ messageId: 'preferDefault' }],
          output:
            "import path from 'node:path'\nexport const out = path.join('a', 'b')\n",
        },
        {
          code: "import { createHash } from 'node:crypto';\nexport function hash(s: string) { return createHash('sha256').update(s).digest('hex') }\n",
          errors: [{ messageId: 'preferDefault' }],
          output:
            "import crypto from 'node:crypto';\nexport function hash(s: string) { return crypto.createHash('sha256').update(s).digest('hex') }\n",
        },
        {
          code: "import path from './other.mts'\nimport { join } from 'node:path'\nexport const out = join('a', 'b')\n",
          errors: [{ messageId: 'preferDefault' }],
          output: null,
        },
        {
          code: "const os = {}\nimport { homedir } from 'node:os'\nexport const home = homedir()\n",
          errors: [{ messageId: 'preferDefault' }],
          output: null,
        },
      ],
    })
  })

  it('handles defensive AST and scope edge cases safely', () => {
    const reports: unknown[] = []
    const makeContext = (
      getScope: (node: AstNode) => RuleScope | undefined,
      getDeclaredVariables: (
        node: AstNode,
      ) => Array<{ name: string; references: Array<{ identifier: AstNode }> }>,
    ) =>
      ({
        report: (info: unknown) => {
          reports.push(info)
        },
        sourceCode: {
          ast: { body: [] },
          getCommentsInside: () => [],
          getDeclaredVariables,
          getScope,
          getText: () => '',
        },
      }) as unknown as RuleContext

    // 1. Non-string source value, missing scope for node:fs and node:path.
    const v1 = rule.create(
      makeContext(
        () => undefined,
        () => [],
      ),
    )
    v1.ImportDeclaration({
      type: 'ImportDeclaration',
      source: { value: 123 },
      specifiers: [],
    } as unknown as AstNode<'ImportDeclaration'>)
    v1.ImportDeclaration({
      type: 'ImportDeclaration',
      source: { value: 'node:fs' },
      specifiers: [{ type: 'ImportDefaultSpecifier', local: { name: 'fs' } }],
    } as unknown as AstNode<'ImportDeclaration'>)
    v1.ImportDeclaration({
      type: 'ImportDeclaration',
      source: { value: 'node:path' },
      specifiers: [
        {
          type: 'ImportSpecifier',
          imported: { type: 'Identifier', name: 'join' },
          local: { name: 'join' },
        },
      ],
    } as unknown as AstNode<'ImportDeclaration'>)

    // 2. Scope graph with repeated scope + reference inside import range +
    //    orphaned MemberExpression parent in fs/promises.
    const fsSpec = { type: 'ImportDefaultSpecifier', local: { name: 'fs' } }
    const pathSpec = {
      type: 'ImportSpecifier',
      imported: { type: 'Identifier', name: 'join' },
      local: { name: 'join' },
    }
    const cyclicScope = {
      childScopes: [],
      references: [],
    } as unknown as RuleScope
    ;(cyclicScope as unknown as { childScopes: RuleScope[] }).childScopes = [
      cyclicScope,
    ]
    const orphanIdent = { type: 'Identifier', name: 'fsPromises' }
    const orphanMember = {
      type: 'MemberExpression',
      computed: false,
      object: orphanIdent,
      property: { type: 'Identifier', name: 'readFile' },
    }
    ;(orphanIdent as unknown as { parent: AstNode }).parent =
      orphanMember as unknown as AstNode

    const v2 = rule.create(
      makeContext(
        node => {
          if (
            (node as { source?: { value: string } }).source?.value === 'node:fs'
          ) {
            return {
              childScopes: [cyclicScope],
              references: [
                {
                  identifier: {
                    name: 'fs',
                    range: [0, 5],
                  },
                  resolved: { defs: [{ node: fsSpec }] },
                },
              ],
            } as unknown as RuleScope
          }
          return {
            childScopes: [cyclicScope],
            references: [
              {
                identifier: {
                  name: 'join',
                  range: [0, 5],
                },
                resolved: { defs: [{ node: pathSpec }] },
              },
            ],
          } as unknown as RuleScope
        },
        () => [
          {
            name: 'fsPromises',
            references: [{ identifier: orphanIdent as unknown as AstNode }],
          },
        ],
      ),
    )

    v2.ImportDeclaration({
      type: 'ImportDeclaration',
      range: [0, 20],
      source: { value: 'node:fs' },
      specifiers: [fsSpec],
    } as unknown as AstNode<'ImportDeclaration'>)

    const pathNode = {
      type: 'ImportDeclaration',
      range: [0, 20],
      source: { value: 'node:path' },
      specifiers: [pathSpec],
    } as unknown as AstNode<'ImportDeclaration'>
    v2.ImportDeclaration(pathNode)
    const pathReport = reports.at(-1) as { fix?: (f: unknown) => unknown }
    pathReport.fix?.({ replaceText: () => ({}) })

    v2.ImportDeclaration({
      type: 'ImportDeclaration',
      source: { value: 'node:fs/promises' },
      specifiers: [
        { type: 'ImportNamespaceSpecifier', local: { name: 'fsPromises' } },
      ],
    } as unknown as AstNode<'ImportDeclaration'>)

    assert.ok(reports.length >= 4)
  })
})
