import assert from 'node:assert/strict'
import path from 'node:path'
import { describe, it } from 'node:test'

import {
  appendImportFixes,
  summarizeImportTarget,
  vowenSourceSpecifier,
} from '../../../../../.config/oxlint-plugin/_shared/inject-import.mts'

import type {
  AstNode,
  RuleFix,
  RuleFixer,
} from '../../../../../.config/oxlint-plugin/lib/rule/types.mts'

function makeFixer(): RuleFixer {
  const op = (kind: string, detail: unknown): RuleFix =>
    ({ detail, kind }) as unknown as RuleFix
  return {
    insertTextAfter: (node, text) => op('after', { node, text }),
    insertTextBefore: (node, text) => op('before', { node, text }),
    insertTextBeforeRange: (range, text) => op('beforeRange', { range, text }),
    remove: node => op('remove', { node }),
    replaceText: (node, text) => op('replace', { node, text }),
  }
}

describe('inject-import', () => {
  it('computes relative vowen source specifiers', () => {
    const file = path.resolve('src/a/b/file.mts')
    const sameDir = vowenSourceSpecifier(file, 'src/a/b/helper.mts')
    assert.equal(sameDir, './helper.mts')

    const parentDir = vowenSourceSpecifier(file, 'src/shared/helper.mts')
    assert.equal(parentDir, '../../shared/helper.mts')
  })

  it('summarizes import targets including merge candidates and local collisions', () => {
    const fooSpec: AstNode = {
      importKind: 'value',
      imported: { name: 'foo', type: 'Identifier' },
      local: { name: 'foo', type: 'Identifier' },
      type: 'ImportSpecifier',
    }
    const typeSpec: AstNode = {
      importKind: 'type',
      imported: { name: 'FooType', type: 'Identifier' },
      local: { name: 'FooType', type: 'Identifier' },
      type: 'ImportSpecifier',
    }
    const valueImport: AstNode<'ImportDeclaration'> = {
      importKind: 'value',
      source: { type: 'Literal', value: './mod.mts' },
      specifiers: [
        {
          local: { name: 'def', type: 'Identifier' },
          type: 'ImportDefaultSpecifier',
        },
        fooSpec,
        typeSpec,
      ],
      type: 'ImportDeclaration',
    }
    const typeOnlyImport: AstNode<'ImportDeclaration'> = {
      importKind: 'type',
      source: { type: 'Literal', value: './mod.mts' },
      specifiers: [typeSpec],
      type: 'ImportDeclaration',
    }

    const program: AstNode<'Program'> = {
      body: [
        typeOnlyImport,
        valueImport,
        {
          declaration: {
            id: { name: 'localFn', type: 'Identifier' },
            type: 'FunctionDeclaration',
          },
          type: 'ExportNamedDeclaration',
        },
        {
          declaration: {
            declarations: [
              {
                id: { name: 'localVar', type: 'Identifier' },
                type: 'VariableDeclarator',
              },
            ],
            type: 'VariableDeclaration',
          },
          type: 'ExportNamedDeclaration',
        },
        {
          id: { name: 'localClass', type: 'Identifier' },
          type: 'ClassDeclaration',
        },
      ],
      range: [0, 100],
      type: 'Program',
    }

    // Without localName: exercises `!localName` continue branch.
    const noLocalSummary = summarizeImportTarget(
      program,
      'bar',
      undefined,
      './mod.mts',
    )
    assert.equal(noLocalSummary.hasImport, false)
    assert.equal(noLocalSummary.hasLocal, false)
    assert.equal(noLocalSummary.lastImport, valueImport)
    assert.equal(noLocalSummary.sameSourceLastSpecifier, fooSpec)

    // With localName matching exported FunctionDeclaration: exercises declaresNamedFunctionOrClass.
    const fnCollision = summarizeImportTarget(program, 'bar', 'localFn')
    assert.equal(fnCollision.hasLocal, true)

    // With localName matching exported VariableDeclaration: exercises declaresNamedVariable.
    const varCollision = summarizeImportTarget(program, 'bar', 'localVar')
    assert.equal(varCollision.hasLocal, true)

    // With localName matching ClassDeclaration.
    const classCollision = summarizeImportTarget(program, 'bar', 'localClass')
    assert.equal(classCollision.hasLocal, true)
  })

  it('builds fixer operations for merge, append-after-import, and empty-program insert', () => {
    const fixer = makeFixer()
    const specNode: AstNode = { type: 'ImportSpecifier' }
    const lastImportNode: AstNode = { type: 'ImportDeclaration' }

    // 1. Merge into existing same-source import + hoist after lastImport.
    const mergeOps = appendImportFixes(
      {
        hasImport: false,
        hasLocal: false,
        lastImport: lastImportNode,
        sameSourceLastSpecifier: specNode,
      },
      fixer,
      "import { bar } from './mod.mts'",
      'const bar = makeBar()',
      'bar',
    )
    assert.deepEqual(mergeOps, [
      { detail: { node: specNode, text: ', bar' }, kind: 'after' },
      {
        detail: { node: lastImportNode, text: '\n\nconst bar = makeBar()' },
        kind: 'after',
      },
    ])

    // 2. Append new import after lastImport when no merge target.
    const afterImportOps = appendImportFixes(
      {
        hasImport: false,
        hasLocal: true,
        lastImport: lastImportNode,
        sameSourceLastSpecifier: undefined,
      },
      fixer,
      "import { bar } from './other.mts'",
      'const bar = makeBar()',
    )
    assert.deepEqual(afterImportOps, [
      {
        detail: {
          node: lastImportNode,
          text: "\nimport { bar } from './other.mts'",
        },
        kind: 'after',
      },
    ])

    // 3. Insert at [0, 0] when program has no imports.
    const topOps = appendImportFixes(
      {
        hasImport: false,
        hasLocal: false,
        lastImport: undefined,
        sameSourceLastSpecifier: undefined,
      },
      fixer,
      "import { bar } from './other.mts'",
      'const bar = makeBar()',
    )
    assert.deepEqual(topOps, [
      {
        detail: { range: [0, 0], text: "import { bar } from './other.mts'\n" },
        kind: 'beforeRange',
      },
      {
        detail: { range: [0, 0], text: 'const bar = makeBar()\n\n' },
        kind: 'beforeRange',
      },
    ])
  })
})
