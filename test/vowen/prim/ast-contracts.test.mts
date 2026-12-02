import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { walk, parse } from '../../../packages/prim/src/acorn-wasm.mts'
import {
  buildLineStarts,
  isBundlerHelperAssignment,
  isDeclarationFile,
  isExportsInteropGlue,
  isObjectPrototypeIdiom,
  isSourceFile,
  lineColumnAt,
  PARSE_OPTIONS,
} from '../../../packages/prim/src/audit/support.mts'
import {
  buildVisitors,
  isTopLevelDeclaration,
  nearestAncestor,
} from '../../../packages/prim/src/audit/visitors.mts'
import { auditDirectory } from '../../../packages/prim/src/audit/index.mts'
import { rewriteFile } from '../../../packages/prim/src/codemod.mts'

type Recorded = {
  pattern: string
  primordial: string | undefined
  offset: number
}
function audit(source: string, exported: string[] = []) {
  const recorded: Recorded[] = []
  const redeclared: Array<{ name: string; pattern: string }> = []
  const visitors = buildVisitors({
    currentFile: {
      src: source,
      relPath: 'src/example.mjs',
      lineStarts: buildLineStarts(source),
    },
    exported: new Set(exported),
    record: (_file, offset, pattern, primordial) =>
      recorded.push({ offset, pattern, primordial }),
    recordRedeclaration: (_file, _offset, name, pattern) =>
      redeclared.push({ name, pattern }),
  })
  walk(source, visitors, PARSE_OPTIONS)
  return { recorded, redeclared }
}
function fixture(t: { after: (fn: () => void) => void }) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-prim-ast-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test('audits distinguish constructor surfaces and preserve recorded call locations', () => {
  for (const [exports, expected] of [
    [['SetCtor'], 'SetCtor'],
    [['Set'], 'Set'],
    [[], 'SetCtor'],
  ] as const) {
    const found = audit('new Set()', [...exports]).recorded
    assert.equal(found.length, 1)
    assert.equal(found[0].primordial, expected)
    assert.equal(found[0].pattern, 'new Set(...)')
  }
  const source = 'const padding = 1;\nObject.keys({ value: 1 })'
  const found = audit(source).recorded.find(
    row => row.pattern === 'Object.keys(...)',
  )
  assert.ok(found)
  assert.equal(found.offset, source.indexOf('Object.keys'))
  assert.equal(found.primordial, 'ObjectKeys')
  assert.deepEqual(audit('new Custom(); new holder.Thing()').recorded, [])
})

test('audits report top-level primordial aliases and decline local or non-alias values', () => {
  const cases: Array<[string, Array<{ name: string; pattern: string }>]> = [
    [
      'const ErrorCtor = Error',
      [{ name: 'ErrorCtor', pattern: 'const ErrorCtor = Error' }],
    ],
    [
      'const JSONParse = JSON.parse',
      [{ name: 'JSONParse', pattern: 'const JSONParse = JSON.parse' }],
    ],
    [
      'const JSONParse = holder.inner.parse',
      [{ name: 'JSONParse', pattern: 'const JSONParse = ?.parse' }],
    ],
    [
      '{ const JSONParse = JSON.parse }',
      [{ name: 'JSONParse', pattern: 'const JSONParse = JSON.parse' }],
    ],
    ['const Other = Error', []],
    ['let ErrorCtor', []],
    ['const ErrorCtor = makeError()', []],
    ['const ErrorCtor = 1', []],
    ['const JSONParse = JSON["parse"]', []],
    ['const { parse: JSONParse } = JSON', []],
    ['function outer() { const ErrorCtor = Error }', []],
    ['const outer = function () { const ErrorCtor = Error }', []],
    ['const outer = () => { const ErrorCtor = Error }', []],
  ]
  for (const [source, expected] of cases) {
    assert.deepEqual(
      audit(source, ['ErrorCtor', 'JSONParse']).redeclared,
      expected,
      source,
    )
  }
})

test('audit exemptions suppress generated glue, hardened idioms, and non-actionable members', () => {
  const excluded = [
    'Object.defineProperty(exports, "__esModule", { value: true })',
    'Object.defineProperty(module.exports, "__esModule", { value: true })',
    'Object.prototype.hasOwnProperty.call(target, key)',
    'var __define = Object.defineProperty',
    'const value = Object[computed]',
    'const value = Math.PI',
    'const value = Error.prepareStackTrace',
    'Error.prepareStackTrace(error, stack)',
    'const value = Symbol.for',
    'Symbol.for("key")',
    'path.isAbsolute(value)',
    'service.test(value)',
    'service.transform(value)',
    'value["toUpperCase"]()',
    'factory().toUpperCase()',
    'ordinary(value)',
  ]
  for (const source of excluded) {
    assert.deepEqual(audit(source).recorded, [], source)
  }
  for (const source of [
    'Object.defineProperty()',
    'Object.defineProperty(holder.exports, "value", {})',
    'Object.defineProperty(module["exports"], "value", {})',
    'Object.defineProperty(module.alternate, "value", {})',
  ]) {
    assert.ok(
      audit(source).recorded.some(
        row => row.primordial === 'ObjectDefineProperty',
      ),
      source,
    )
  }
  assert.ok(
    audit('Object.keys(exports)').recorded.some(
      row => row.primordial === 'ObjectKeys',
    ),
  )
  assert.ok(
    audit('const ordinaryAlias = Object.defineProperty').recorded.some(
      row => row.pattern === 'Object.defineProperty',
    ),
  )
  for (const source of [
    'function __factory() { return Object.keys }',
    'const __factory = function () { return Object.keys }',
    'const __factory = () => Object.keys',
  ]) {
    assert.ok(
      audit(source).recorded.some(row => row.pattern === 'Object.keys'),
      source,
    )
  }
})

test('audit prototype metadata identifies method evidence and marks receiver guesses', async t => {
  const cases = [
    [
      'label.toUpperCase()',
      'StringPrototypeToUpperCase',
      'label.toUpperCase(...)  [method: String]',
    ],
    [
      'str.slice(1)',
      'StringPrototypeSlice',
      'str.slice(...)  [guessed: String]',
    ],
    [
      're.test(value)',
      'RegExpPrototypeTest',
      're.test(...)  [guessed: RegExp]',
    ],
  ]
  for (const [source, primordial, pattern] of cases) {
    assert.ok(
      audit(source).recorded.some(
        row => row.primordial === primordial && row.pattern === pattern,
      ),
      source,
    )
  }
  const root = fixture(t)
  writeFileSync(
    path.join(root, 'example.mjs'),
    'const promise = { load() { return 1 } }; promise.load()',
  )
  const findings = await auditDirectory({
    targetRoot: root,
    scanDir: root,
    exported: new Set(),
  })
  assert.deepEqual([...findings], [])
})

test('visitor callbacks recognize real interop callee nodes with explicit ancestor chains', () => {
  type Node = Parameters<typeof isExportsInteropGlue>[0]
  type Program = Node & { body: Array<{ expression: Node }> }
  function program(source: string) {
    return parse(source, PARSE_OPTIONS) as Program
  }
  const root = program(
    'Object.defineProperty(exports, "__esModule", { value: true })',
  )
  const call = root.body[0].expression
  assert.equal(isExportsInteropGlue(call), true)
  const recorded: string[] = []
  const visitors = buildVisitors({
    currentFile: { src: '', relPath: 'example.mjs', lineStarts: [0] },
    exported: new Set(),
    record: (_file, _offset, pattern) => recorded.push(pattern),
    recordRedeclaration: (_file, _offset, _name, pattern) =>
      recorded.push(pattern),
  })
  visitors.MemberExpression(call.callee!, [root, call, call.callee!])
  assert.deepEqual(recorded, [])
  assert.equal(
    isExportsInteropGlue(program('ordinary()').body[0].expression),
    false,
  )
  for (const source of [
    'Object["prototype"].hasOwnProperty',
    'Object.prototype["hasOwnProperty"]',
    'Other.prototype.hasOwnProperty',
    'Object.other.hasOwnProperty',
    'Object.prototype',
  ]) {
    assert.equal(
      isObjectPrototypeIdiom(program(source).body[0].expression),
      false,
      source,
    )
  }
  const hardened = program('Object.prototype.hasOwnProperty')
  const outer = hardened.body[0].expression
  assert.equal(isObjectPrototypeIdiom(outer), true)
  visitors.MemberExpression(outer.object!, [hardened, outer, outer.object!])
  assert.deepEqual(recorded, [])
})

test('AST support handles ancestry, declaration files, and line boundaries', () => {
  type Node = Parameters<typeof nearestAncestor>[1]
  const program = parse(
    'const ordinary = Object.keys',
    PARSE_OPTIONS,
  ) as Node & { body: Array<Node & { declarations: Node[] }> }
  const declaration = program.body[0].declarations[0]
  assert.equal(nearestAncestor([program, declaration], declaration), program)
  assert.equal(nearestAncestor([declaration], declaration), undefined)
  assert.equal(nearestAncestor([], declaration), undefined)
  assert.equal(isTopLevelDeclaration([program, declaration]), true)
  assert.equal(isTopLevelDeclaration([]), false)
  assert.equal(isBundlerHelperAssignment([program, declaration]), false)
  const generated = parse(
    'const __define = Object.defineProperty',
    PARSE_OPTIONS,
  ) as typeof program
  assert.equal(
    isBundlerHelperAssignment([generated, generated.body[0].declarations[0]]),
    true,
  )
  assert.equal(isBundlerHelperAssignment([program]), false)
  assert.equal(isBundlerHelperAssignment([]), false)
  for (const name of ['surface.d.ts', 'surface.d.mts', 'surface.d.cts']) {
    assert.equal(isDeclarationFile(name), true)
    assert.equal(isSourceFile(name), false)
  }
  for (const name of ['source.mjs', 'source.ts', 'source.cts', 'source.jsx']) {
    assert.equal(isSourceFile(name), true)
  }
  assert.equal(isSourceFile('README.md'), false)
  const starts = buildLineStarts('one\ntwo\nlast')
  assert.deepEqual(starts, [0, 4, 8])
  assert.deepEqual(lineColumnAt(starts, 0), { line: 1, column: 1 })
  assert.deepEqual(lineColumnAt(starts, 3), { line: 1, column: 4 })
  assert.deepEqual(lineColumnAt(starts, 6), { line: 2, column: 3 })
  assert.deepEqual(lineColumnAt(starts, 11), { line: 3, column: 4 })
})

const helperSource = `
const calls = {};
const count = (name, fn) => (...args) => { calls[name] = (calls[name] || 0) + 1; return fn(...args) };
function MapCtor(...args) { calls.MapCtor = (calls.MapCtor || 0) + 1; return new Map(...args) }
module.exports = {
 calls, MapCtor,
 ObjectKeys: count('ObjectKeys', Object.keys), MathCeil: count('MathCeil', Math.ceil),
 ArrayPrototypeMap: count('ArrayPrototypeMap', Function.prototype.call.bind(Array.prototype.map)),
 StringPrototypeToUpperCase: count('StringPrototypeToUpperCase', Function.prototype.call.bind(String.prototype.toUpperCase)),
 RegExpPrototypeTest: count('RegExpPrototypeTest', Function.prototype.call.bind(RegExp.prototype.test)),
 BufferPrototypeToString: count('BufferPrototypeToString', Function.prototype.call.bind(Buffer.prototype.toString)),
 PromisePrototypeThen: count('PromisePrototypeThen', Function.prototype.call.bind(Promise.prototype.then)),
 SymbolFor: count('SymbolFor', Symbol.for), ErrorPrepareStackTrace: () => 'not a callable static',
};`

async function rewrite(
  root: string,
  source: string,
  names: string[],
  typed = false,
  nullable = new Set<string>(),
) {
  writeFileSync(path.join(root, 'helpers.cjs'), helperSource)
  const extension = typed ? '.cts' : '.cjs'
  const file = path.join(root, 'entry' + extension)
  const result = await rewriteFile({
    absPath: file,
    source,
    aiDisambiguate: false,
    apply: false,
    exported: new Set(names),
    includeGuessed: true,
    nullable,
    relPath: 'entry' + extension,
    targetRoot: root,
    importStyle: {
      kind: 'cjs',
      specifier: './helpers.cjs',
      aliasPrefix: 'Local',
    },
  })
  const output = path.join(root, 'output' + extension)
  writeFileSync(output, result.newSource ?? source)
  const executed = await import(pathToFileURL(output).href)
  const fixtureRequire = createRequire(
    pathToFileURL(path.join(root, 'probe.cjs')),
  )
  return {
    result,
    value: executed.default,
    calls: fixtureRequire('./helpers.cjs').calls,
  }
}

test('static, constructor, and prototype rewrites execute copied aliases including nullable TypeScript', async t => {
  const root = fixture(t)
  const names = [
    'MapCtor',
    'ObjectKeys',
    'MathCeil',
    'ArrayPrototypeMap',
    'StringPrototypeToUpperCase',
    'RegExpPrototypeTest',
    'BufferPrototypeToString',
    'PromisePrototypeThen',
  ]
  const source = `
const map: Map<string, number> = new Map([['a', 1]]);
const arr = [1, 2], str = 'hello', re = /x/, buf = Buffer.from('x'), promise = Promise.resolve(3);
module.exports = {
 mapValue: map.get('a'), keys: Object.keys({ a: 1 }), rounded: Math.ceil(1.2),
 mapped: arr.map(value => value * 2), upper: str.toUpperCase(), matched: re.test('x'),
 decoded: buf.toString(), pending: promise.then(value => value + 1),
 optional: Object?.keys({ optional: 1 }), computed: Object['keys']({ computed: 1 }),
};`
  const output = await rewrite(root, source, names, true, new Set(names))
  assert.equal(output.result.rewrites, 8)
  assert.equal(output.value.mapValue, 1)
  assert.deepEqual(output.value.keys, ['a'])
  assert.equal(output.value.rounded, 2)
  assert.deepEqual(output.value.mapped, [2, 4])
  assert.equal(output.value.upper, 'HELLO')
  assert.equal(output.value.matched, true)
  assert.equal(output.value.decoded, 'x')
  assert.equal(await output.value.pending, 4)
  assert.deepEqual(output.value.optional, ['optional'])
  assert.deepEqual(output.value.computed, ['computed'])
  assert.deepEqual(
    output.calls,
    Object.fromEntries(names.map(name => [name, 1])),
  )
  for (const [index, typed, nullable] of [
    [0, false, new Set(['MapCtor', 'ObjectKeys'])],
    [1, true, new Set<string>()],
  ] as const) {
    const child = path.join(root, 'variant-' + index)
    mkdirSync(child)
    const variant = await rewrite(
      child,
      "module.exports = [new Map([['a', 2]]).get('a'), Object.keys({ a: 1 })]",
      ['MapCtor', 'ObjectKeys'],
      typed,
      nullable,
    )
    assert.deepEqual(variant.value, [2, ['a']])
    assert.deepEqual(variant.calls, { MapCtor: 1, ObjectKeys: 1 })
  }
})

test('destructured, parameter, catch, and class bindings prevent accidental global rewrites', async t => {
  const root = fixture(t)
  const custom = "{ keys() { return 'custom' } }"
  const cases = [
    [
      `const { Object } = { Object: ${custom} }; module.exports = Object.keys()`,
      'custom',
    ],
    [`const [Object] = [${custom}]; module.exports = Object.keys()`, 'custom'],
    [
      `const { Object = ${custom} } = {}; module.exports = Object.keys()`,
      'custom',
    ],
    [
      `const { ...Object } = ${custom}; module.exports = Object.keys()`,
      'custom',
    ],
    [
      `function run(Object = ${custom}) { return Object.keys() } module.exports = run()`,
      'custom',
    ],
    [
      `const run = Object => Object.keys(); module.exports = run(${custom})`,
      'custom',
    ],
    [
      `try { throw ${custom} } catch (Object) { module.exports = Object.keys() }`,
      'custom',
    ],
    [
      "class Object { static keys() { return 'custom' } } module.exports = Object.keys()",
      'custom',
    ],
    [
      'const run = function Object() {}; module.exports = Object.keys({ native: 1 })',
      ['native'],
    ],
    [
      'const run = class Object {}; module.exports = Object.keys({ native: 1 })',
      ['native'],
    ],
    [
      'function rest(...Object) { return Object[0] } module.exports = rest(7)',
      7,
    ],
  ] as const
  for (const [index, [source, expected]] of cases.entries()) {
    const child = path.join(root, 'binding-' + index)
    mkdirSync(child)
    const output = await rewrite(child, source, ['ObjectKeys'])
    assert.equal(output.result.rewrites, 0, source)
    assert.deepEqual(output.value, expected, source)
    assert.deepEqual(output.calls, {}, source)
  }
})

test('import bindings remain local and are never replaced by primordial aliases', async t => {
  const root = fixture(t)
  writeFileSync(
    path.join(root, 'custom.mjs'),
    "export const Object = { keys: () => 'named' }; export default { keys: () => 'default' }; export const ceil = () => 7",
  )
  const cases = [
    [
      "import { Object } from './custom.mjs'; export const value = Object.keys()",
      'named',
    ],
    [
      "import Object from './custom.mjs'; export const value = Object.keys()",
      'default',
    ],
    [
      "import * as Math from './custom.mjs'; export const value = Math.ceil()",
      7,
    ],
  ] as const
  for (const [index, [source, expected]] of cases.entries()) {
    const file = path.join(root, 'import-' + index + '.mjs')
    const result = await rewriteFile({
      absPath: file,
      source,
      aiDisambiguate: false,
      apply: false,
      exported: new Set(['ObjectKeys', 'MathCeil']),
      includeGuessed: true,
      nullable: new Set(),
      relPath: path.basename(file),
      targetRoot: root,
      importStyle: { kind: 'esm', specifier: './unused.mjs' },
    })
    assert.equal(result.rewrites, 0)
    writeFileSync(file, source)
    assert.equal((await import(pathToFileURL(file).href)).value, expected)
  }
})

test('unavailable surfaces, unknown receivers, and deliberate static exemptions stay unchanged', async t => {
  const root = fixture(t)
  const cases = [
    ["module.exports = new Map([['a', 2]]).get('a')", [], 2],
    ['module.exports = Object.keys({ a: 1 })', [], ['a']],
    [
      'const arr = [1, 2]; module.exports = arr.map(value => value + 1)',
      [],
      [2, 3],
    ],
    [
      "const service = { test() { return 'custom' } }; module.exports = service.test()",
      ['RegExpPrototypeTest'],
      'custom',
    ],
    [
      'const promise = { load() { return 9 } }; module.exports = promise.load()',
      ['PromisePrototypeLoad'],
      9,
    ],
    [
      'const path = require("node:path"); module.exports = path.isAbsolute("/")',
      ['StringPrototypeIsAbsolute'],
      true,
    ],
    [
      'module.exports = Symbol.keyFor(Symbol.for("fixture"))',
      ['SymbolFor'],
      'fixture',
    ],
    [
      'function unused() { return Error.prepareStackTrace({}, []) } module.exports = 5',
      ['ErrorPrepareStackTrace'],
      5,
    ],
    [
      'class Custom { constructor() { this.value = 3 } } module.exports = new Custom().value',
      ['MapCtor'],
      3,
    ],
    [
      'class Map { constructor() { this.value = 7 } } module.exports = new Map().value',
      ['MapCtor'],
      7,
    ],
    [
      "const holder = { Map }; module.exports = new holder.Map([['a', 3]]).get('a')",
      ['MapCtor'],
      3,
    ],
  ] as const
  for (const [index, [source, names, expected]] of cases.entries()) {
    const child = path.join(root, 'unchanged-' + index)
    mkdirSync(child)
    const output = await rewrite(child, source, [...names])
    assert.equal(output.result.rewrites, 0, source)
    assert.deepEqual(output.value, expected, source)
    assert.deepEqual(output.calls, {}, source)
  }
})
