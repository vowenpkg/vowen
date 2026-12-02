import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  applyPrimordialsImports,
  ensureImports,
  leadingCommentEnd,
} from '../../../packages/prim/src/import-emit.mts'

function fixture(t) {
  const root = mkdtempSync(
    path.join(os.tmpdir(), 'vowen-prim-import-branches-'),
  )
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(
    path.join(root, 'helper.mjs'),
    'export const ObjectKeys = Object.keys; export const ObjectValues = Object.values; export const MathCeil = Math.ceil; export default 42',
  )
  writeFileSync(
    path.join(root, 'helper.cjs'),
    'module.exports = { ObjectKeys: Object.keys, ObjectValues: Object.values, MathCeil: Math.ceil, nested: { sentinel: 42 } }',
  )
  async function execute(name, source) {
    const file = path.join(root, name)
    writeFileSync(file, source)
    return import(pathToFileURL(file).href)
  }
  return { root, execute }
}

test('ESM additions coexist with side-effect, default, namespace and quoted-name imports', async t => {
  const { execute } = fixture(t)
  const cases = [
    ["import './helper.mjs';", 'MathCeil(1.2)', 2],
    [
      "import defaultValue from './helper.mjs';",
      '[defaultValue, MathCeil(1.2)]',
      [42, 2],
    ],
    [
      "import * as helpers from './helper.mjs';",
      '[helpers.ObjectKeys({ a: 1 }), MathCeil(1.2)]',
      [['a'], 2],
    ],
    [
      "import { 'ObjectKeys' as ExistingKeys } from './helper.mjs';",
      '[ExistingKeys({ a: 1 }), MathCeil(1.2)]',
      [['a'], 2],
    ],
  ]
  for (const [index, [prologue, expression, expected]] of cases.entries()) {
    const result = ensureImports(
      prologue + '\nexport const value = ' + expression,
      ['MathCeil'],
      { kind: 'esm', specifier: './helper.mjs' },
    )
    assert.equal(result.importAdded, true)
    assert.deepEqual(
      (await execute(`case-${index}.mjs`, result.newSource)).value,
      expected,
    )
    assert.deepEqual(
      ensureImports(result.newSource, ['MathCeil'], {
        kind: 'esm',
        specifier: './helper.mjs',
      }),
      { newSource: result.newSource, importAdded: false },
    )
  }
})

test('CJS merges retain string keys and assignment defaults, and ignore nested patterns or unrelated calls', async t => {
  const { execute } = fixture(t)
  const prologue =
    "const { 'ObjectKeys': LocalObjectKeys = Object.keys, nested: { sentinel } } = require('./helper.cjs');"
  const result = ensureImports(
    prologue +
      '\nmodule.exports = [LocalObjectKeys({ a: 1 }), LocalMathCeil(1.2), sentinel]',
    ['ObjectKeys', 'MathCeil'],
    { kind: 'cjs', specifier: './helper.cjs', aliasPrefix: 'Local' },
  )
  assert.deepEqual((await execute('defaults.cjs', result.newSource)).default, [
    ['a'],
    2,
    42,
  ])
  const unrelated = ensureImports(
    "const { MathCeil: other } = Math;\nconst { ObjectKeys } = require('./helper.cjs');\nmodule.exports = [ObjectKeys({ a: 1 }), MathCeil(1.2)]",
    ['MathCeil'],
    { kind: 'cjs', specifier: './helper.cjs' },
  )
  assert.deepEqual(
    (await execute('unrelated.cjs', unrelated.newSource)).default,
    [['a'], 2],
  )
  assert.equal(
    leadingCommentEnd('/* doc without newline */export const value = 42'),
    '/* doc without newline */'.length,
  )
})

test('multiple used exports sharing a split leaf produce one executable helper import', async t => {
  const { root, execute } = fixture(t)
  const calls = []
  const source =
    'export const value = [ObjectKeys({ a: 1 }), ObjectValues({ a: 1 })]'
  const result = applyPrimordialsImports(
    source,
    [],
    new Set(['ObjectKeys', 'ObjectValues']),
    {
      kind: 'esm',
      splitByLeaf: {
        exportToLeaf: new Map([
          ['ObjectKeys', 'helper.mjs'],
          ['ObjectValues', 'helper.mjs'],
        ]),
        leafSpecifier: (file, leaf) => {
          calls.push([file, leaf])
          return './' + leaf
        },
      },
    },
    path.join(root, 'split.mjs'),
  )
  assert.deepEqual(calls, [[path.join(root, 'split.mjs'), 'helper.mjs']])
  assert.deepEqual((await execute('split.mjs', result.newSource)).value, [
    ['a'],
    [1],
  ])
})
