import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  applyPrimordialsImports,
  ensureImports,
  escapeRegex,
  findInsertionPoint,
  leadingCommentEnd,
} from '../../catalog/cli/prim/src/import-emit.mts'
import {
  atomicWrite,
  buildByteToCharMap,
  findClosingParen,
  findOpenParen,
  repairEndPositions,
  skipTrivia,
  walkAst,
} from '../../catalog/cli/prim/src/source-text.mts'
import { parse } from '../../catalog/cli/prim/src/acorn-wasm.mts'

function fixture(t: { after: (fn: () => void) => void }) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-prim-edit-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(
    path.join(root, 'surface.mjs'),
    'export const ObjectKeys = Object.keys; export const MathCeil = Math.ceil',
  )
  writeFileSync(
    path.join(root, 'surface.cjs'),
    'module.exports = { ObjectKeys: Object.keys, MathCeil: Math.ceil }',
  )
  return root
}
async function execute(root: string, name: string, source: string) {
  const file = path.join(root, name)
  writeFileSync(file, source)
  return import(pathToFileURL(file).href)
}

test('ESM/CJS imports execute, merge without duplicates, and keep explicit aliases', async t => {
  const root = fixture(t)
  const esm = ensureImports(
    "import { ObjectKeys } from './surface.mjs';\nexport const value = [ObjectKeys({ a: 1 }), MathCeil(1.2)]",
    ['MathCeil'],
    { kind: 'esm', specifier: './surface.mjs' },
  )
  assert.equal(esm.importAdded, true)
  assert.deepEqual((await execute(root, 'plain.mjs', esm.newSource)).value, [
    ['a'],
    2,
  ])
  assert.deepEqual(
    ensureImports(esm.newSource, ['ObjectKeys', 'MathCeil'], {
      kind: 'esm',
      specifier: './surface.mjs',
    }),
    { newSource: esm.newSource, importAdded: false },
  )
  const cjs = ensureImports(
    "const { ObjectKeys: LocalObjectKeys } = require('./surface.cjs');\nmodule.exports = [LocalObjectKeys({ a: 1 }), LocalMathCeil(1.2)]",
    ['ObjectKeys', 'MathCeil'],
    { kind: 'cjs', specifier: './surface.cjs', aliasPrefix: 'Local' },
  )
  assert.deepEqual(
    (await execute(root, 'aliased.cjs', cjs.newSource)).default,
    [['a'], 2],
  )
  assert.equal(
    ensureImports(cjs.newSource, ['ObjectKeys', 'MathCeil'], {
      kind: 'cjs',
      specifier: './surface.cjs',
      aliasPrefix: 'Local',
    }).importAdded,
    false,
  )
  const fresh = ensureImports(
    'export const value = LocalObjectKeys({ a: 1 })',
    ['ObjectKeys'],
    { kind: 'esm', specifier: './surface.mjs', aliasPrefix: 'Local' },
  )
  assert.deepEqual(
    (await execute(root, 'fresh-alias.mjs', fresh.newSource)).value,
    ['a'],
  )
  const merged = ensureImports(
    "import { ObjectKeys as LocalObjectKeys } from './surface.mjs';\nexport const value = [LocalObjectKeys({ a: 1 }), LocalMathCeil(1.2)]",
    ['MathCeil'],
    { kind: 'esm', specifier: './surface.mjs', aliasPrefix: 'Local' },
  )
  assert.deepEqual(
    (await execute(root, 'merged-alias.mjs', merged.newSource)).value,
    [['a'], 2],
  )
})

test('import-like template text remains a value and does not absorb real imports', async t => {
  const root = fixture(t)
  const literal = "\nimport { ObjectKeys } from './surface.mjs'\n"
  const source =
    'const banner = `' +
    literal +
    '`;\nexport const value = [banner, MathCeil(1.2)]'
  const result = ensureImports(source, ['MathCeil'], {
    kind: 'esm',
    specifier: './surface.mjs',
  })
  assert.deepEqual(
    (await execute(root, 'literal.mjs', result.newSource)).value,
    [literal, 2],
  )
  const cjsLiteral = "const { ObjectKeys } = require('./surface.cjs')"
  const cjs = ensureImports(
    `const banner = ${JSON.stringify(cjsLiteral)};\nmodule.exports = [banner, MathCeil(1.2)]`,
    ['MathCeil'],
    { kind: 'cjs', specifier: './surface.cjs' },
  )
  assert.deepEqual(
    (await execute(root, 'cjs-literal.cjs', cjs.newSource)).default,
    [cjsLiteral, 2],
  )
})

test('import merges preserve comments, distinct aliases, defaults and empty binding lists', async t => {
  const root = fixture(t)
  const comment = '/* keep é中😀 */'
  const esm = ensureImports(
    `import { ${comment} ObjectKeys as ExistingKeys } from './surface.mjs';\nexport const value = [ExistingKeys({ a: 1 }), ObjectKeys({ b: 2 }), MathCeil(1.2)]`,
    ['ObjectKeys', 'MathCeil'],
    { kind: 'esm', specifier: './surface.mjs' },
  )
  assert.ok(esm.newSource.includes(comment))
  assert.deepEqual((await execute(root, 'distinct.mjs', esm.newSource)).value, [
    ['a'],
    ['b'],
    2,
  ])
  const cjs = ensureImports(
    `const { ${comment} ObjectKeys: ExistingKeys = Object.keys, ...rest } = require('./surface.cjs');\nmodule.exports = [ExistingKeys({ a: 1 }), MathCeil(1.2), rest.MathCeil(2.2)]`,
    ['MathCeil'],
    { kind: 'cjs', specifier: './surface.cjs' },
  )
  assert.ok(cjs.newSource.includes(comment))
  assert.deepEqual(
    (await execute(root, 'defaults.cjs', cjs.newSource)).default,
    [['a'], 2, 3],
  )
  for (const kind of ['esm', 'cjs'] as const) {
    const source =
      kind === 'esm'
        ? `import { ${comment} } from './surface.mjs';\nexport const value = MathCeil(1.2)`
        : `const { ${comment} } = require('./surface.cjs');\nmodule.exports = MathCeil(1.2)`
    const result = ensureImports(source, ['MathCeil'], {
      kind,
      specifier: './surface.' + (kind === 'esm' ? 'mjs' : 'cjs'),
    })
    assert.ok(result.newSource.includes(comment))
    const module = await execute(
      root,
      'empty.' + (kind === 'esm' ? 'mjs' : 'cjs'),
      result.newSource,
    )
    assert.equal(kind === 'esm' ? module.value : module.default, 2)
  }
})

test('rewrite application deduplicates parser spans and emits working per-leaf imports', async t => {
  const root = fixture(t)
  const source =
    'export const value = Math.ceil(1.2) + Object.keys({ a: 1 }).length'
  const math = {
    start: source.indexOf('Math.ceil'),
    end: source.indexOf('Math.ceil') + 'Math.ceil'.length,
    replacement: 'MathCeil',
  }
  const object = {
    start: source.indexOf('Object.keys'),
    end: source.indexOf('Object.keys') + 'Object.keys'.length,
    replacement: 'ObjectKeys',
  }
  const calls: string[] = []
  const result = applyPrimordialsImports(
    source,
    [math, object, math],
    new Set(['ObjectKeys', 'MathCeil']),
    {
      kind: 'esm',
      specifier: file => {
        calls.push(file)
        return './surface.mjs'
      },
    },
    path.join(root, 'applied.mjs'),
  )
  assert.deepEqual(calls, [path.join(root, 'applied.mjs')])
  assert.equal(result.importAdded, true)
  assert.equal((await execute(root, 'applied.mjs', result.newSource)).value, 3)
  const leaves: string[] = []
  const split = applyPrimordialsImports(
    source,
    [math, object],
    new Set(['ObjectKeys', 'MathCeil', 'UnusedMetadata']),
    {
      kind: 'esm',
      splitByLeaf: {
        exportToLeaf: new Map([
          ['ObjectKeys', 'object.mjs'],
          ['MathCeil', 'math.mjs'],
        ]),
        leafSpecifier: (_file, leaf) => {
          leaves.push(leaf)
          return './' + leaf
        },
      },
    },
    path.join(root, 'split.mjs'),
  )
  writeFileSync(
    path.join(root, 'math.mjs'),
    'export const MathCeil = Math.ceil',
  )
  writeFileSync(
    path.join(root, 'object.mjs'),
    'export const ObjectKeys = Object.keys',
  )
  assert.deepEqual(leaves, ['math.mjs', 'object.mjs'])
  assert.equal((await execute(root, 'split.mjs', split.newSource)).value, 3)
  const repeat = applyPrimordialsImports(
    split.newSource,
    [],
    new Set(['ObjectKeys', 'MathCeil']),
    {
      kind: 'esm',
      splitByLeaf: {
        exportToLeaf: new Map([
          ['ObjectKeys', 'object.mjs'],
          ['MathCeil', 'math.mjs'],
        ]),
        leafSpecifier: (_file, leaf) => './' + leaf,
      },
    },
    path.join(root, 'split.mjs'),
  )
  assert.equal(repeat.importAdded, false)
  assert.equal(repeat.newSource, split.newSource)
})

test('import insertion points respect real prologues and comment boundary cases', async t => {
  const root = fixture(t)
  const cases = [
    ['const value = 1', 0],
    ['/** doc */\nexport const value = MathCeil(1.2)', '/** doc */\n'.length],
    [
      '#!/usr/bin/env node\n/** doc */\nexport const value = MathCeil(1.2)',
      '#!/usr/bin/env node\n/** doc */\n'.length,
    ],
    [
      '// first\n// second\nexport const value = MathCeil(1.2)',
      '// first\n// second\n'.length,
    ],
    ['/* unterminated', 0],
    ['#!/usr/bin/env node', 0],
    ['// only', '// only'.length],
  ] as const
  for (const [source, expected] of cases) {
    assert.equal(leadingCommentEnd(source), expected)
  }
  const withImport =
    "import { ObjectKeys } from './surface.mjs';\nconst value = 1"
  assert.equal(
    findInsertionPoint(withImport),
    withImport.indexOf('\nconst value'),
  )
  const withRequire =
    "const previous = require('./surface.cjs');\nconst value = 1"
  assert.equal(
    findInsertionPoint(withRequire),
    withRequire.indexOf('\nconst value'),
  )
  const mixed =
    "const previous = require('./surface.cjs');\nimport { ObjectKeys } from './surface.mjs';\nconst value = 1"
  assert.equal(findInsertionPoint(mixed), mixed.indexOf('\nconst value'))
  const escaped = 'surface.[x]+(name).mjs'
  writeFileSync(path.join(root, escaped), 'export const MathCeil = Math.ceil')
  const result = ensureImports(
    `import { MathCeil } from './${escaped}';\nexport const value = MathCeil(1.2)`,
    ['MathCeil'],
    { kind: 'esm', specifier: './' + escaped },
  )
  assert.equal(result.importAdded, false)
  assert.equal((await execute(root, 'escaped.mjs', result.newSource)).value, 2)
  assert.equal(
    new RegExp('^' + escapeRegex('a.b*+?[](){}^$|\\') + '$').test(
      'a.b*+?[](){}^$|\\',
    ),
    true,
  )
})

test('UTF-8 maps and trivia scanners preserve exact character boundaries', () => {
  assert.equal(buildByteToCharMap('ASCII'), undefined)
  assert.deepEqual(
    buildByteToCharMap('aé中😀Z'),
    [0, 1, 1, 2, 2, 2, 3, 3, 3, 3, 5, 6],
  )
  const text = ' \t\r\n// line\n/* block */value'
  assert.equal(skipTrivia(text, 0), text.indexOf('value'))
  assert.equal(skipTrivia('   ', 0), 3)
  assert.equal(skipTrivia('// line', 0), 7)
  assert.equal(
    findOpenParen('fn /* comment */ ()', 2),
    'fn /* comment */ ('.length,
  )
  assert.equal(findOpenParen('fn?.()', 2), -1)
  assert.equal(findOpenParen('fn', 2), -1)
  for (const suffix of [' )', ', )', ' /* block */ )', ' // line\n )']) {
    const source = 'fn(value' + suffix
    assert.equal(findClosingParen(source, 'fn(value'.length), source.length)
  }
  assert.equal(findClosingParen('fn(value + other)', 'fn(value'.length), -1)
  assert.equal(
    findClosingParen('fn(value /* incomplete', 'fn(value'.length),
    -1,
  )
  assert.equal(findClosingParen('fn(value /* closed */', 'fn(value'.length), -1)
})

test('end-position repair and AST walking ignore metadata cycles while retaining descendants', () => {
  const source = 'const result = Object.keys(items)'
  type RecordNode = {
    type: string
    start: number
    end?: number
    body?: RecordNode[]
    [key: string]: unknown
  }
  const ast = parse(source, {
    ecmaVersion: 'latest',
    sourceType: 'module',
  }) as RecordNode
  ast.end = 0
  ast._cache = ast
  ast.loc = { type: 'IgnoredLocation', end: source.length + 100 }
  ast.range = [0, source.length + 100]
  const wrapper = {
    nodes: [ast],
    value: null,
    _cache: ast,
    loc: { end: source.length + 100 },
    range: [source.length + 100],
  }
  const repaired = repairEndPositions(wrapper)
  assert.ok(repaired >= source.indexOf('items') + 'items'.length)
  assert.ok(repaired <= source.length)
  assert.equal(ast.end, repaired)
  assert.equal(repairEndPositions(null), 0)
  assert.equal(repairEndPositions(7), 0)
  const names: string[] = []
  walkAst(wrapper, node => {
    if (node.type === 'Identifier') {
      names.push(node.name)
    }
  })
  assert.deepEqual(names.toSorted(), ['Object', 'items', 'keys', 'result'])
})

test('atomic writes replace complete contents and retain original failures during cleanup', t => {
  const root = fixture(t)
  const file = path.join(root, 'entry.mjs')
  writeFileSync(file, 'original')
  atomicWrite(file, 'complete replacement')
  assert.equal(readFileSync(file, 'utf8'), 'complete replacement')
  assert.equal(
    readdirSync(root).some(name => name.includes('.tmp-')),
    false,
  )
  assert.throws(
    () => atomicWrite(path.join(root, 'missing/entry.mjs'), 'new'),
    error => error.code === 'ENOENT',
  )
  for (const mode of ['write', 'sync', 'cleanup']) {
    const result = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '--eval',
        `
      import assert from 'node:assert/strict'; import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
      const { atomicWrite } = await import(process.argv[1]);
      const [file, mode] = process.argv.slice(2); const original = { writeSync: fs.writeSync, fsyncSync: fs.fsyncSync, closeSync: fs.closeSync, rmSync: fs.rmSync }; const failure = new Error('fixture IO failure');
      if (mode === 'sync') fs.fsyncSync = () => { throw failure };
      else fs.writeSync = () => { throw failure };
      if (mode === 'cleanup') { fs.closeSync = fd => { original.closeSync(fd); throw new Error('fixture close failure') }; fs.rmSync = () => { throw new Error('fixture cleanup failure') }; }
      syncBuiltinESMExports();
      assert.throws(() => atomicWrite(file, 'never replaces target'), error => error === failure);
      Object.assign(fs, original); syncBuiltinESMExports();
      assert.equal(fs.readFileSync(file, 'utf8'), 'complete replacement');
      if (mode !== 'cleanup') assert.equal(fs.readdirSync(new URL('.', 'file://' + file)).some(name => name.includes('.tmp-')), false);
    `,
        new URL('../../catalog/cli/prim/src/source-text.mts', import.meta.url)
          .href,
        file,
        mode,
      ],
      { encoding: 'utf8', timeout: 30_000 },
    )
    assert.equal(result.status, 0, result.stderr + result.stdout)
  }
})
