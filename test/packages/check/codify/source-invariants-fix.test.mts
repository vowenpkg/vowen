import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  buildUnifiedPatch,
  checkSourceInvariantsText,
  fixSourceInvariants,
  fixSourceInvariantsText,
  runCheckSourceInvariantsCli,
} from '../../../../packages/check/codify/source-invariants.mts'

test('fixSourceInvariantsText mechanically fixes all safe laws without touching literals/comments', () => {
  const input = [
    '// keep parseInt("1") and items.sort() in comments untouched',
    'const note = "new Date().getTime() instanceof Array"',
    'const sorted = items.sort((a, b) => a - b)',
    'const rev = items.reverse()',
    "const rel = filePath.split(path.sep).join('/')",
    'const multi = text',
    "  .split('\\r\\n')",
    "  .join('\\n')",
    'const n = parseInt(raw, 10) + parseFloat(raw)',
    'const bad = isNaN(n) || !isFinite(n)',
    'const ts1 = new Date().getTime()',
    'const ts2 = +new Date()',
    'const isArr = payload.items instanceof Array',
    'const flag = count > 0 ? true : false',
    'const neg = ready ? false : true',
    'items.forEach(item => processItem(item))',
    'rows.forEach((row, idx) => {',
    '  handle(row, idx)',
    '})',
  ].join('\n')

  const res = fixSourceInvariantsText('src/demo.mts', input, {
    includePatch: true,
  })
  assert.equal(res.changed, true)
  assert.ok(res.patch && res.patch.includes('--- a/src/demo.mts'))

  // Comments and strings stayed untouched
  assert.ok(
    res.output.includes(
      '// keep parseInt("1") and items.sort() in comments untouched',
    ),
  )
  assert.ok(
    res.output.includes('const note = "new Date().getTime() instanceof Array"'),
  )

  // Mechanical fixes applied cleanly
  assert.ok(
    res.output.includes('const sorted = items.toSorted((a, b) => a - b)'),
  )
  assert.ok(res.output.includes('const rev = items.toReversed()'))
  assert.ok(
    res.output.includes("const rel = filePath.replaceAll(path.sep, '/')"),
  )
  assert.ok(res.output.includes(".replaceAll('\\r\\n', '\\n')"))
  assert.ok(
    res.output.includes('Number.parseInt(raw, 10) + Number.parseFloat(raw)'),
  )
  assert.ok(res.output.includes('Number.isNaN(n) || !Number.isFinite(n)'))
  assert.ok(res.output.includes('const ts1 = Date.now()'))
  assert.ok(res.output.includes('const ts2 = Date.now()'))
  assert.ok(res.output.includes('const isArr = Array.isArray(payload.items)'))
  assert.ok(res.output.includes('const flag = count > 0'))
  assert.ok(res.output.includes('const neg = !ready'))
  assert.ok(
    res.output.includes(
      'for (let i = 0, { length } = items; i < length; i += 1) {',
    ),
  )
  assert.ok(
    res.output.includes(
      'for (let idx = 0, { length } = rows; idx < length; idx += 1) {',
    ),
  )

  // Output passes all 40 source invariants with ZERO remaining violations!
  assert.deepEqual(checkSourceInvariantsText('src/demo.mts', res.output), [])
})

test('fixSourceInvariantsText safely skips semantics-altering edge cases', () => {
  const input = [
    'items.sort()',
    'items.reverse()',
    "const x = raw.split(/\\s+/).join(' ')",
    "const y = raw.split(',', 2).join(';')",
    'const sum = base + new Date()',
    'const check = !val instanceof Array',
    'mySet.forEach(item => use(item))',
    'items.forEach(item => {',
    '  if (!item) return',
    '  use(item)',
    '})',
    'function parseInt(s: string) { return Number.parseInt(s, 10) }',
  ].join('\n')

  const res = fixSourceInvariantsText('src/edge.mts', input)
  assert.equal(res.changed, false)
  assert.equal(res.output, input)
  assert.ok(res.skipped.some(s => s.rule === 'no-inplace-sort'))
  assert.ok(res.skipped.some(s => s.rule === 'no-inplace-reverse'))
  assert.ok(res.skipped.some(s => s.rule === 'no-split-join-replace'))
  assert.ok(res.skipped.some(s => s.rule === 'no-instanceof-array'))
  assert.ok(res.skipped.some(s => s.rule === 'no-foreach-loop'))
  assert.equal(buildUnifiedPatch('src/edge.mts', input, input), '')
})

test('fixSourceInvariants and CLI --dry-run / --fix operate cleanly on disk', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-src-fix-'))
  try {
    mkdirSync(path.join(root, 'src'), { recursive: true })
    const file = path.join(root, 'src/sample.mts')
    writeFileSync(
      file,
      'export const ts = new Date().getTime()\nexport const n = parseInt("42", 10)\n',
    )

    const dry = fixSourceInvariants(root, { dryRun: true, includePatch: true })
    assert.equal(dry.changedFiles, 1)
    assert.equal(dry.appliedFixes, 2)
    assert.ok(readFileSync(file, 'utf8').includes('getTime'))

    assert.equal(runCheckSourceInvariantsCli(['--dry-run'], root), 0)
    assert.equal(runCheckSourceInvariantsCli(['--fix', '--json'], root), 0)
    const after = readFileSync(file, 'utf8')
    assert.equal(
      after,
      'export const ts = Date.now()\nexport const n = Number.parseInt("42", 10)\n',
    )
    assert.equal(runCheckSourceInvariantsCli(['--fix'], root), 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('fixSourceInvariantsText handles complex ternaries, Set/Map declarations, shadowing, unary instanceof, method decls, and $-patterns safely', () => {
  const fixable = [
    'const eq = a === b ? true : false',
    'const neq = a === b ? false : true',
    'const call = fn(a, b) ? true : false',
    'const idx = arr[0] ? true : false',
    'const zero = foo() ? true : false',
    'const grouped = (a || b) ? false : true',
    'const conj = a && b ? true : false',
    'const mixed = a > 0 && obj ? true : false',
    'const optArr = a?.[0] instanceof Array',
    'const optSort = items?.sort()',
    'const length = 5',
    'items.forEach(item => log(item, length))',
    'const i = 9',
    'rows.forEach(row => log(row, i))',
  ].join('\n')

  const res = fixSourceInvariantsText('src/complex.mts', fixable)
  assert.equal(res.changed, true)
  assert.ok(res.output.includes('const eq = a === b'))
  assert.ok(res.output.includes('const neq = !(a === b)'))
  assert.ok(res.output.includes('const call = Boolean(fn(a, b))'))
  assert.ok(res.output.includes('const idx = Boolean(arr[0])'))
  assert.ok(res.output.includes('const zero = Boolean(foo())'))
  assert.ok(res.output.includes('const grouped = !((a || b))'))
  assert.ok(res.output.includes('const conj = Boolean(a && b)'))
  assert.ok(res.output.includes('const mixed = Boolean(a > 0 && obj)'))
  assert.ok(res.output.includes('const optArr = Array.isArray(a?.[0])'))
  assert.ok(res.output.includes('const optSort = items?.toSorted()'))
  assert.ok(
    res.output.includes(
      'for (let i = 0, { length: len } = items; i < len; i += 1) {',
    ),
  )
  assert.ok(
    res.output.includes(
      'for (let idx = 0, { length } = rows; idx < length; idx += 1) {',
    ),
  )
  // Rewritten JS must parse with zero SyntaxErrors and zero invariant violations
  assert.doesNotThrow(() => new Function(res.output))
  assert.deepEqual(checkSourceInvariantsText('src/complex.mts', res.output), [])

  // Unsafe / non-array / declaration cases MUST be skipped untouched
  const unsafe = [
    'const seen = new Set([1, 2])',
    'seen.forEach(x => log(x))',
    'function run(m: Map<string, number>) {',
    '  m.forEach(v => log(v))',
    '}',
    'items.forEach(x => { log(x) }, thisArg)',
    'items.forEach(/* keep */ x => log(x))',
    'items.forEach(x => { log(x) } /* end */)',
    'items.forEach(items => log(items))',
    'const p = await getItems() instanceof Array',
    'const f = new Foo() instanceof Array',
    'const t = typeof x instanceof Array',
    'class Custom { isNaN(x: number) { return false } }',
    'const obj = { parseInt(s: string) { return 0 } }',
    'const inc = x++ + new Date()',
    "const d1 = s.split('a').join('$&')",
    "const d2 = s.split('a').join('$$')",
  ].join('\n')

  const skippedRes = fixSourceInvariantsText('src/unsafe.mts', unsafe)
  assert.equal(
    skippedRes.changed,
    false,
    `Unexpected edits: ${skippedRes.output}`,
  )
  assert.equal(skippedRes.output, unsafe)
})

test('fixSourceInvariantsText mechanically fixes Pass 3 laws and skips mutating loops safely', () => {
  const input = [
    'const map = Object.create(null)',
    'const missing = void 0',
    'const g = global.fetch',
    'const plat = os.platform()',
    'const arch = os.arch()',
    'const s = raw.trimLeft().trimRight()',
    'for (let i = 0; i < items.length; i++) {',
    '  use(items[i])',
    '}',
    'const length = 99',
    'for (let j = 0; j < rows.length; j += 1) {',
    '  use(rows[j], length)',
    '}',
    'for (let q = 0; q < queue.length; q += 1) {',
    '  queue.push(q)',
    '}',
  ].join('\n')

  const res = fixSourceInvariantsText('src/pass3.mts', input)
  assert.equal(res.changed, true)
  assert.ok(res.output.includes('const map = { __proto__: null }'))
  assert.ok(res.output.includes('const missing = undefined'))
  assert.ok(res.output.includes('const g = globalThis.fetch'))
  assert.ok(res.output.includes('const plat = process.platform'))
  assert.ok(res.output.includes('const arch = process.arch'))
  assert.ok(res.output.includes('const s = raw.trimStart().trimEnd()'))
  assert.ok(
    res.output.includes(
      'for (let i = 0, { length } = items; i < length; i += 1)',
    ),
  )
  assert.ok(
    res.output.includes(
      'for (let j = 0, { length: len } = rows; j < len; j += 1)',
    ),
  )
  // Mutating queue.push() loop must NOT cache .length.
  assert.ok(res.output.includes('for (let q = 0; q < queue.length; q += 1)'))
  // Rewritten code must be valid JS syntax.
  assert.doesNotThrow(() => new Function(res.output))
})

test('fixSourceInvariantsText mechanically fixes Pass 4 laws (NaN compare and octal fs mode)', () => {
  const input = [
    'const a = value === NaN',
    'const b = count !== NaN',
    'const expr = x + y === NaN',
    "writeFileSync(dst, data, { mode: '0600' })",
    "mkdirSync(dir, { mode: '755', recursive: true })",
  ].join('\n')

  const res = fixSourceInvariantsText('src/pass4.mts', input)
  assert.equal(res.changed, true)
  assert.ok(res.output.includes('const a = Number.isNaN(value)'))
  assert.ok(res.output.includes('const b = !Number.isNaN(count)'))
  // Arithmetic binary expression on LHS must not be partially rewritten.
  assert.ok(res.output.includes('const expr = x + y === NaN'))
  assert.ok(res.output.includes('writeFileSync(dst, data, { mode: 0o600 })'))
  assert.ok(
    res.output.includes('mkdirSync(dir, { mode: 0o755, recursive: true })'),
  )
  assert.doesNotThrow(() => new Function(res.output))
})

test('fixSourceInvariantsText mechanically fixes Pass 5 laws (throw Error, debugger, node: builtins, strict assert)', () => {
  const input = [
    "import { readFileSync } from 'fs'",
    "import { readFile } from 'fs/promises'",
    "import assert from 'node:assert'",
    "import oldAssert from 'assert'",
    'export function fail(msg: string): never {',
    '  debugger',
    '  throw TypeError(msg)',
    '}',
    "const doc = \"from 'fs' and throw Error('ok')\"",
  ].join('\n')

  const res = fixSourceInvariantsText('src/pass5.mts', input)
  assert.equal(res.changed, true)
  assert.ok(res.output.includes("import { readFileSync } from 'node:fs'"))
  assert.ok(res.output.includes("import { readFile } from 'node:fs/promises'"))
  assert.ok(res.output.includes("import assert from 'node:assert/strict'"))
  assert.ok(res.output.includes("import oldAssert from 'node:assert/strict'"))
  assert.equal(res.output.includes('debugger'), false)
  assert.ok(res.output.includes('throw new TypeError(msg)'))
  // String literal mentions must remain untouched.
  assert.ok(res.output.includes("from 'fs' and throw Error('ok')"))
})

test('fixSourceInvariantsText mechanically fixes Pass 6 laws (readFileSync utf8, Buffer.byteLength, new Date())', () => {
  const input = [
    "const a = readFileSync(filePath).toString('utf8')",
    'const b = readFileSync(otherPath).toString()',
    'const len1 = Buffer.from(payload).length',
    "const len2 = Buffer.from('hello').byteLength",
    'const when = new Date(Date.now())',
  ].join('\n')

  const res = fixSourceInvariantsText('src/pass6.mts', input)
  assert.equal(res.changed, true)
  assert.ok(res.output.includes("const a = readFileSync(filePath, 'utf8')"))
  assert.ok(res.output.includes("const b = readFileSync(otherPath, 'utf8')"))
  assert.ok(res.output.includes('const len1 = Buffer.byteLength(payload)'))
  assert.ok(res.output.includes("const len2 = Buffer.byteLength('hello')"))
  assert.ok(res.output.includes('const when = new Date()'))
  assert.doesNotThrow(() => new Function(res.output))
})

test('fixSourceInvariantsText mechanically fixes Pass 7 laws (generic new Array, zlib constants, os.networkInterfaces)', () => {
  const input = [
    'const rows = new Array<string>(count)',
    'const level = zlib.Z_BEST_COMPRESSION',
    'const ifaces = os.getNetworkInterfaces()',
  ].join('\n')

  const res = fixSourceInvariantsText('src/pass7.mts', input)
  assert.equal(res.changed, true)
  assert.ok(
    res.output.includes('const rows = Array.from<string>({ length: count })'),
  )
  assert.ok(
    res.output.includes('const level = zlib.constants.Z_BEST_COMPRESSION'),
  )
  assert.ok(res.output.includes('const ifaces = os.networkInterfaces()'))
})

test('fixSourceInvariantsText mechanically fixes Pass 8 laws (Array<T>, Buffer.isBuffer, utf16le)', () => {
  const input = [
    'const tasks: Promise<void>[] = []',
    'const ok = chunk instanceof Buffer',
    "const text = buf.toString('ucs2')",
    "const text2 = buf.toString('ucs-2')",
  ].join('\n')

  const res = fixSourceInvariantsText('src/pass8.mts', input)
  assert.equal(res.changed, true)
  assert.ok(res.output.includes('const tasks: Array<Promise<void>> = []'))
  assert.ok(res.output.includes('const ok = Buffer.isBuffer(chunk)'))
  assert.ok(res.output.includes("const text = buf.toString('utf16le')"))
  assert.ok(res.output.includes("const text2 = buf.toString('utf16le')"))
})

test('fixSourceInvariantsText mechanically fixes Pass 9 laws (union Array<T>, parseInt radix, double semicolon)', () => {
  const input = [
    "const kinds: ('baseline' | 'candidate')[] = []",
    'const n = Number.parseInt(raw)',
    "const m = Number.parseInt('42')",
    'const x = 1;;',
  ].join('\n')

  const res = fixSourceInvariantsText('src/pass9.mts', input)
  assert.equal(res.changed, true)
  assert.ok(
    res.output.includes("const kinds: Array<'baseline' | 'candidate'> = []"),
  )
  assert.ok(res.output.includes('const n = Number.parseInt(raw, 10)'))
  assert.ok(res.output.includes("const m = Number.parseInt('42', 10)"))
  assert.ok(res.output.includes('const x = 1;'))
  assert.equal(res.output.includes(';;'), false)
})

test('fixSourceInvariantsText mechanically fixes Pass 10 laws (object Array<T>, Object.is NaN, !!bool, Array.from([]))', () => {
  const input = [
    'const rows: { id: string; count: number }[] = []',
    'const bad = Object.is(value, NaN)',
    'const flag = !!true',
    'const off = !!false',
    'const empty = Array.from([])',
  ].join('\n')

  const res = fixSourceInvariantsText('src/pass10.mts', input)
  assert.equal(res.changed, true)
  assert.ok(
    res.output.includes(
      'const rows: Array<{ id: string; count: number }> = []',
    ),
  )
  assert.ok(res.output.includes('const bad = Number.isNaN(value)'))
  assert.ok(res.output.includes('const flag = true'))
  assert.ok(res.output.includes('const off = false'))
  assert.ok(res.output.includes('const empty = []'))
})

test('fixSourceInvariantsText mechanically fixes Pass 11 laws (TS wrapper types, utf8, zlib strategy, Boolean literal)', () => {
  const input = [
    'const label: String = "ok"',
    'function fn(n: Number): Boolean { return Boolean(1) }',
    "const raw = readFileSync(p, 'utf-8')",
    'const strat = zlib.Z_FILTERED',
    'const off = Boolean(0)',
  ].join('\n')

  const res = fixSourceInvariantsText('src/pass11.mts', input)
  assert.equal(res.changed, true)
  assert.ok(res.output.includes('const label: string = "ok"'))
  assert.ok(
    res.output.includes('function fn(n: number): boolean { return true }'),
  )
  assert.ok(res.output.includes("const raw = readFileSync(p, 'utf8')"))
  assert.ok(res.output.includes('const strat = zlib.constants.Z_FILTERED'))
  assert.ok(res.output.includes('const off = false'))
})

test('fixSourceInvariantsText mechanically fixes Passes 12–16 laws (15 codemods)', () => {
  const input = [
    "const b = Buffer.from('')",
    'const p1 = path.join()',
    'const p2 = path.resolve()',
    "const p3 = path.join('')",
    'child.kill(9)',
    'const s = raw.trim().trimEnd()',
    'const obj = Object.assign({}, {})',
    'const set = new Set([...items])',
    'const d = Math.abs(Math.abs(delta))',
    'function id<T extends unknown>(x: T): T { return x }',
    "const lit1 = 'ok' as string",
    'const lit2 = 42 as number',
    'const lit3 = true as boolean',
    'type Dup = string | string',
    'type Ro = readonly readonly string[]',
    'async function run() {',
    '  const a = await await load()',
    '  const c = await 42',
    '  return [a, c]',
    '}',
  ].join('\n')

  const res = fixSourceInvariantsText('src/passes12-16.mts', input)
  assert.equal(res.changed, true)
  assert.ok(res.output.includes('const b = Buffer.alloc(0)'))
  assert.ok(res.output.includes("const p1 = '.'"))
  assert.ok(res.output.includes('const p2 = process.cwd()'))
  assert.ok(res.output.includes("const p3 = '.'"))
  assert.ok(res.output.includes("child.kill('SIGKILL')"))
  assert.ok(res.output.includes('const s = raw.trim()'))
  assert.ok(res.output.includes('const obj = {}'))
  assert.ok(res.output.includes('const set = new Set(items)'))
  assert.ok(res.output.includes('const d = Math.abs(delta)'))
  assert.ok(res.output.includes('function id<T>(x: T): T { return x }'))
  assert.ok(res.output.includes("const lit1 = 'ok'"))
  assert.ok(res.output.includes('const lit2 = 42'))
  assert.ok(res.output.includes('const lit3 = true'))
  assert.ok(res.output.includes('type Dup = string'))
  assert.ok(res.output.includes('type Ro = readonly string[]'))
  assert.ok(res.output.includes('const a = await load()'))
  assert.ok(res.output.includes('const c = 42'))
})

test('fixSourceInvariantsText mechanically fixes Passes 17–21 laws (15 codemods)', () => {
  const input = [
    "import pkg from './package.json' assert { type: 'json' }",
    "const q = new URLSearchParams('?a=1&b=2')",
    'const n = structuredClone(42)',
    "chmodSync(target, '0600')",
    "mkdirSync(dir, '755')",
    'const bytes = Uint8Array.from([])',
    'const empty = String.fromCharCode()',
    'const sign = Math.sign(Math.sign(delta))',
    'const next = items.with(-0, val)',
    'type A = Partial<Partial<Cfg>>',
    'type B = Required<Required<Cfg>>',
    'type C = Readonly<Readonly<Cfg>>',
    'type D = NonNullable<NonNullable<Val>>',
    'type E = Promise<Promise<number>>',
    'const f1 = !true',
    'const f2 = !false',
  ].join('\n')

  const res = fixSourceInvariantsText('src/passes17-21.mts', input)
  assert.equal(res.changed, true)
  assert.ok(
    res.output.includes(
      "import pkg from './package.json' with { type: 'json' }",
    ),
  )
  assert.ok(res.output.includes("const q = new URLSearchParams('a=1&b=2')"))
  assert.ok(res.output.includes('const n = 42'))
  assert.ok(res.output.includes('chmodSync(target, 0o600)'))
  assert.ok(res.output.includes('mkdirSync(dir, 0o755)'))
  assert.ok(res.output.includes('const bytes = new Uint8Array(0)'))
  assert.ok(res.output.includes("const empty = ''"))
  assert.ok(res.output.includes('const sign = Math.sign(delta)'))
  assert.ok(res.output.includes('const next = items.with(0, val)'))
  assert.ok(res.output.includes('type A = Partial<Cfg>'))
  assert.ok(res.output.includes('type B = Required<Cfg>'))
  assert.ok(res.output.includes('type C = Readonly<Cfg>'))
  assert.ok(res.output.includes('type D = NonNullable<Val>'))
  assert.ok(res.output.includes('type E = Promise<number>'))
  assert.ok(res.output.includes('const f1 = false'))
  assert.ok(res.output.includes('const f2 = true'))
})

test('fixSourceInvariantsText mechanically fixes Passes 22–26 laws (16 codemods)', () => {
  const input = [
    "const isHttps = url.protocol === 'https'",
    'const emptyBlob = new Blob([])',
    "const joined = [].join(',')",
    'const has = [].includes(item)',
    'const idx = [].indexOf(item)',
    'const first = [].at(0)',
    'const bits = Math.clz32(0)',
    'const f = Math.fround(Math.fround(val))',
    'type A = Awaited<Awaited<Result>>',
    'type B = Uppercase<Uppercase<Name>>',
    'type C = Lowercase<Lowercase<Name>>',
    'type D = Readonly<string>',
    'type E = Partial<number>',
    'type F = Required<boolean>',
    'type G = NonNullable<null>',
    'type H = string | never',
    'type I = never | number',
  ].join('\n')

  const res = fixSourceInvariantsText('src/passes22-26.mts', input)
  assert.equal(res.changed, true)
  assert.ok(res.output.includes("const isHttps = url.protocol === 'https:'"))
  assert.ok(res.output.includes('const emptyBlob = new Blob()'))
  assert.ok(res.output.includes("const joined = ''"))
  assert.ok(res.output.includes('const has = false'))
  assert.ok(res.output.includes('const idx = -1'))
  assert.ok(res.output.includes('const first = undefined'))
  assert.ok(res.output.includes('const bits = 32'))
  assert.ok(res.output.includes('const f = Math.fround(val)'))
  assert.ok(res.output.includes('type A = Awaited<Result>'))
  assert.ok(res.output.includes('type B = Uppercase<Name>'))
  assert.ok(res.output.includes('type C = Lowercase<Name>'))
  assert.ok(res.output.includes('type D = string'))
  assert.ok(res.output.includes('type E = number'))
  assert.ok(res.output.includes('type F = boolean'))
  assert.ok(res.output.includes('type G = never'))
  assert.ok(res.output.includes('type H = string'))
  assert.ok(res.output.includes('type I = number'))
  assert.deepEqual(
    checkSourceInvariantsText('src/passes22-26.mts', res.output),
    [],
  )
})

test('fixSourceInvariantsText mechanically fixes Passes 27–31 laws (26 codemods)', () => {
  const input = [
    'const h = new Headers({})',
    'const ts = new TransformStream({})',
    'const q1 = new URLSearchParams({})',
    "const q2 = new URLSearchParams('')",
    'controller.abort(undefined)',
    "const abs = path.isAbsolute('')",
    'const fmt = path.format({})',
    'const lastIdx = [].lastIndexOf(item)',
    'const spliced = [].toSpliced(0, 1)',
    'const frozen = Object.freeze(Object.freeze(cfg))',
    'const sealed = Object.seal(Object.seal(cfg))',
    'const locked = Object.preventExtensions(Object.preventExtensions(cfg))',
    'const c1 = Math.cos(0)',
    'const c2 = Math.cosh(0)',
    'const l1 = Math.log1p(0)',
    'const e1 = Math.expm1(0)',
    'const cb0 = Math.cbrt(0)',
    'const cb1 = Math.cbrt(1)',
    'const sq0 = Math.sqrt(0)',
    'const sq1 = Math.sqrt(1)',
    'const lg2 = Math.log2(1)',
    'const lg10 = Math.log10(1)',
    'type A = Capitalize<Capitalize<Name>>',
    'type B = Uncapitalize<Uncapitalize<Name>>',
    'type C = NoInfer<NoInfer<Val>>',
    'type D = Required<never>',
    'type E = Partial<never>',
    'type F = NonNullable<never>',
    'type G = Awaited<string>',
  ].join('\n')

  const res = fixSourceInvariantsText('src/passes27-31.mts', input)
  assert.equal(res.changed, true)
  assert.ok(res.output.includes('const h = new Headers()'))
  assert.ok(res.output.includes('const ts = new TransformStream()'))
  assert.ok(res.output.includes('const q1 = new URLSearchParams()'))
  assert.ok(res.output.includes('const q2 = new URLSearchParams()'))
  assert.ok(res.output.includes('controller.abort()'))
  assert.ok(res.output.includes('const abs = false'))
  assert.ok(res.output.includes("const fmt = ''"))
  assert.ok(res.output.includes('const lastIdx = -1'))
  assert.ok(res.output.includes('const spliced = []'))
  assert.ok(res.output.includes('const frozen = Object.freeze(cfg)'))
  assert.ok(res.output.includes('const sealed = Object.seal(cfg)'))
  assert.ok(res.output.includes('const locked = Object.preventExtensions(cfg)'))
  assert.ok(res.output.includes('const c1 = 1'))
  assert.ok(res.output.includes('const c2 = 1'))
  assert.ok(res.output.includes('const l1 = 0'))
  assert.ok(res.output.includes('const e1 = 0'))
  assert.ok(res.output.includes('const cb0 = 0'))
  assert.ok(res.output.includes('const cb1 = 1'))
  assert.ok(res.output.includes('const sq0 = 0'))
  assert.ok(res.output.includes('const sq1 = 1'))
  assert.ok(res.output.includes('const lg2 = 0'))
  assert.ok(res.output.includes('const lg10 = 0'))
  assert.ok(res.output.includes('type A = Capitalize<Name>'))
  assert.ok(res.output.includes('type B = Uncapitalize<Name>'))
  assert.ok(res.output.includes('type C = NoInfer<Val>'))
  assert.ok(res.output.includes('type D = never'))
  assert.ok(res.output.includes('type E = never'))
  assert.ok(res.output.includes('type F = never'))
  assert.ok(res.output.includes('type G = string'))
  assert.deepEqual(
    checkSourceInvariantsText('src/passes27-31.mts', res.output),
    [],
  )
})

test('fixSourceInvariantsText mechanically fixes Passes 32–36 laws (26 codemods)', () => {
  const input = [
    "const can = URL.canParse('')",
    'const buf = Buffer.from([])',
    "const blen = Buffer.byteLength('')",
    "const isEnc = Buffer.isEncoding('')",
    'const arr1 = Array.of()',
    "const arr2 = Array.from('')",
    'const u8 = Uint8Array.of()',
    'const sSize = new Set().size',
    'const mSize = new Map().size',
    'const m1 = Math.acos(1)',
    'const m2 = Math.acosh(1)',
    'const m3 = Math.atan2(0, 1)',
    'const m4 = Math.log(1)',
    'const m5 = Math.asinh(0)',
    'const m6 = Math.atanh(0)',
    'const bi = BigInt(0n)',
    "const esc = RegExp.escape('')",
    'type A = Readonly<never>',
    'type B = Uppercase<never>',
    'type C = Lowercase<never>',
    'type D = Capitalize<never>',
    'type E = Uncapitalize<never>',
    'type F = Awaited<never>',
    'type G = Partial<unknown>',
    'type H = Required<unknown>',
    'type I = Readonly<unknown>',
  ].join('\n')

  const res = fixSourceInvariantsText('src/passes32-36.mts', input)
  assert.equal(res.changed, true)
  assert.ok(res.output.includes('const can = false'))
  assert.ok(res.output.includes('const buf = Buffer.alloc(0)'))
  assert.ok(res.output.includes('const blen = 0'))
  assert.ok(res.output.includes('const isEnc = false'))
  assert.ok(res.output.includes('const arr1 = []'))
  assert.ok(res.output.includes('const arr2 = []'))
  assert.ok(res.output.includes('const u8 = new Uint8Array(0)'))
  assert.ok(res.output.includes('const sSize = 0'))
  assert.ok(res.output.includes('const mSize = 0'))
  assert.ok(res.output.includes('const m1 = 0'))
  assert.ok(res.output.includes('const m2 = 0'))
  assert.ok(res.output.includes('const m3 = 0'))
  assert.ok(res.output.includes('const m4 = 0'))
  assert.ok(res.output.includes('const m5 = 0'))
  assert.ok(res.output.includes('const m6 = 0'))
  assert.ok(res.output.includes('const bi = 0n'))
  assert.ok(res.output.includes("const esc = ''"))
  assert.ok(res.output.includes('type A = never'))
  assert.ok(res.output.includes('type B = never'))
  assert.ok(res.output.includes('type C = never'))
  assert.ok(res.output.includes('type D = never'))
  assert.ok(res.output.includes('type E = never'))
  assert.ok(res.output.includes('type F = never'))
  assert.ok(res.output.includes('type G = unknown'))
  assert.ok(res.output.includes('type H = unknown'))
  assert.ok(res.output.includes('type I = unknown'))
  assert.deepEqual(
    checkSourceInvariantsText('src/passes32-36.mts', res.output),
    [],
  )
})

test('fixSourceInvariantsText mechanically fixes Passes 37–41 laws (26 codemods)', () => {
  const input = [
    "const stripped = stripVTControlCharacters('')",
    "const b64 = Buffer.from('', 'base64')",
    'const locs = Intl.NumberFormat.supportedLocalesOf([])',
    'const hdrs = new Headers([])',
    'const own = Reflect.ownKeys({})',
    'const c1 = Math.clz32(1)',
    'const c2 = Math.clz32(-1)',
    'const l2 = Math.log2(2)',
    'const l10 = Math.log10(10)',
    'const sg = Math.sign(-1)',
    'const cb = Math.cbrt(-1)',
    'const desc = Object.getOwnPropertyDescriptors({})',
    "const u8 = Uint8Array.from('')",
    'const qs = new URLSearchParams([])',
    'const b1 = Boolean(Boolean(flag))',
    'const s1 = String(String(val))',
    'const n1 = Number(Number(raw))',
    "type A = Uppercase<''>",
    "type B = Lowercase<''>",
    "type C = Capitalize<''>",
    "type D = Uncapitalize<''>",
    'type E = Pick<Config, keyof Config>',
    'type F = NonNullable<string>',
    'const ok = !!Boolean(ready)',
    'const j1 = JSON.stringify(null)',
    'const j2 = JSON.stringify(true)',
    'const j3 = JSON.stringify({})',
    'const j4 = JSON.stringify([])',
    "const j5 = JSON.stringify('')",
  ].join('\n')

  const res = fixSourceInvariantsText('src/passes37-41.mts', input)
  assert.equal(res.changed, true)
  assert.ok(res.output.includes("const stripped = ''"))
  assert.ok(res.output.includes('const b64 = Buffer.alloc(0)'))
  assert.ok(res.output.includes('const locs = []'))
  assert.ok(res.output.includes('const hdrs = new Headers()'))
  assert.ok(res.output.includes('const own = []'))
  assert.ok(res.output.includes('const c1 = 31'))
  assert.ok(res.output.includes('const c2 = 0'))
  assert.ok(res.output.includes('const l2 = 1'))
  assert.ok(res.output.includes('const l10 = 1'))
  assert.ok(res.output.includes('const sg = -1'))
  assert.ok(res.output.includes('const cb = -1'))
  assert.ok(res.output.includes('const desc = {}'))
  assert.ok(res.output.includes('const u8 = new Uint8Array(0)'))
  assert.ok(res.output.includes('const qs = new URLSearchParams()'))
  assert.ok(res.output.includes('const b1 = Boolean(flag)'))
  assert.ok(res.output.includes('const s1 = String(val)'))
  assert.ok(res.output.includes('const n1 = Number(raw)'))
  assert.ok(res.output.includes("type A = ''"))
  assert.ok(res.output.includes("type B = ''"))
  assert.ok(res.output.includes("type C = ''"))
  assert.ok(res.output.includes("type D = ''"))
  assert.ok(res.output.includes('type E = Config'))
  assert.ok(res.output.includes('type F = string'))
  assert.ok(res.output.includes('const ok = Boolean(ready)'))
  assert.ok(res.output.includes("const j1 = 'null'"))
  assert.ok(res.output.includes("const j2 = 'true'"))
  assert.ok(res.output.includes("const j3 = '{}'"))
  assert.ok(res.output.includes("const j4 = '[]'"))
  assert.ok(res.output.includes(`const j5 = '""'`))
  assert.deepEqual(
    checkSourceInvariantsText('src/passes37-41.mts', res.output),
    [],
  )
})

test('fixSourceInvariantsText mechanically fixes Passes 42–46 laws (26 codemods)', () => {
  const input = [
    "const parsedUrl = URL.parse('')",
    "const csum = crc32('')",
    "const b1 = btoa('')",
    "const u1 = encodeURIComponent('')",
    'const f32 = Float32Array.of()',
    'const u32 = Uint32Array.from([])',
    'const h0 = Math.hypot()',
    'const ts = [].toSpliced()',
    'const fr = Math.fround(1)',
    'const a0 = Math.abs(-0)',
    'const a5 = Math.abs(-5)',
    'const s1 = [].toString()',
    'const s2 = [].toLocaleString()',
    'const nf = Number.isFinite(Number.NaN)',
    'const nn = Number.isNaN(Number.NaN)',
    'const ks = Object.keys({ __proto__: null })',
    'type A = Awaited<Promise<never>>',
    'type B = NonNullable<null | undefined>',
    'type C = Exclude<string, number>',
    'type D = Extract<string, number>',
    'type E = keyof null',
    'type F = Awaited<Promise<string>>',
    'type G = Partial<{}>',
    'type H = Required<{}>',
    'type I = Readonly<{}>',
    'const jn = JSON.stringify(NaN)',
  ].join('\n')

  const res = fixSourceInvariantsText('src/passes42-46.mts', input)
  assert.equal(res.changed, true)
  assert.ok(res.output.includes('const parsedUrl = null'))
  assert.ok(res.output.includes('const csum = 0'))
  assert.ok(res.output.includes("const b1 = ''"))
  assert.ok(res.output.includes("const u1 = ''"))
  assert.ok(res.output.includes('const f32 = new Float32Array(0)'))
  assert.ok(res.output.includes('const u32 = new Uint32Array(0)'))
  assert.ok(res.output.includes('const h0 = 0'))
  assert.ok(res.output.includes('const ts = []'))
  assert.ok(res.output.includes('const fr = 1'))
  assert.ok(res.output.includes('const a0 = 0'))
  assert.ok(res.output.includes('const a5 = 5'))
  assert.ok(res.output.includes("const s1 = ''"))
  assert.ok(res.output.includes("const s2 = ''"))
  assert.ok(res.output.includes('const nf = false'))
  assert.ok(res.output.includes('const nn = true'))
  assert.ok(res.output.includes('const ks = []'))
  assert.ok(res.output.includes('type A = never'))
  assert.ok(res.output.includes('type B = never'))
  assert.ok(res.output.includes('type C = string'))
  assert.ok(res.output.includes('type D = never'))
  assert.ok(res.output.includes('type E = never'))
  assert.ok(res.output.includes('type F = string'))
  assert.ok(res.output.includes('type G = {}'))
  assert.ok(res.output.includes('type H = {}'))
  assert.ok(res.output.includes('type I = {}'))
  assert.ok(res.output.includes("const jn = 'null'"))
  assert.deepEqual(
    checkSourceInvariantsText('src/passes42-46.mts', res.output),
    [],
  )
})

test('fixSourceInvariantsText mechanically fixes Passes 47–51 laws (24 codemods)', () => {
  const input = [
    'const b1 = Buffer.from(new Uint8Array(0))',
    'const b2 = Buffer.from(new ArrayBuffer(0))',
    'const uf = util.format()',
    "const ns = path.toNamespacedPath('')",
    "const pn = path.normalize('')",
    'const a1 = Array.from(new Set())',
    'const a2 = Array.from(new Map())',
    'const a3 = [...[]]',
    'const o1 = { ...{} }',
    'const o2 = Object.fromEntries(new Map())',
    'const s1 = new Set(new Set())',
    'const m1 = new Map(new Map())',
    'const m2 = Math.abs(42)',
    'const m3 = Math.log(Math.E)',
    'const m4 = Math.hypot(0, 0)',
    'const m5 = Math.atan2(0, 0)',
    'const n1 = Number.isInteger(Number.NaN)',
    'const n2 = Number.isFinite(Number.POSITIVE_INFINITY)',
    'const sr = String.raw({ raw: [] })',
    'type T1 = NonNullable<{}>',
    'type T2 = Awaited<{}>',
    'type T3 = ThisParameterType<unknown>',
    'type T4 = OmitThisParameter<unknown>',
    'type T5 = Awaited<unknown>',
  ].join('\n')

  const res = fixSourceInvariantsText('src/passes47-51.mts', input)
  assert.equal(res.changed, true)
  assert.ok(res.output.includes('const b1 = Buffer.alloc(0)'))
  assert.ok(res.output.includes('const b2 = Buffer.alloc(0)'))
  assert.ok(res.output.includes("const uf = ''"))
  assert.ok(res.output.includes("const ns = ''"))
  assert.ok(res.output.includes("const pn = '.'"))
  assert.ok(res.output.includes('const a1 = []'))
  assert.ok(res.output.includes('const a2 = []'))
  assert.ok(res.output.includes('const a3 = []'))
  assert.ok(res.output.includes('const o1 = {}'))
  assert.ok(res.output.includes('const o2 = {}'))
  assert.ok(res.output.includes('const s1 = new Set()'))
  assert.ok(res.output.includes('const m1 = new Map()'))
  assert.ok(res.output.includes('const m2 = 42'))
  assert.ok(res.output.includes('const m3 = 1'))
  assert.ok(res.output.includes('const m4 = 0'))
  assert.ok(res.output.includes('const m5 = 0'))
  assert.ok(res.output.includes('const n1 = false'))
  assert.ok(res.output.includes('const n2 = false'))
  assert.ok(res.output.includes("const sr = ''"))
  assert.ok(res.output.includes('type T1 = {}'))
  assert.ok(res.output.includes('type T2 = {}'))
  assert.ok(res.output.includes('type T3 = unknown'))
  assert.ok(res.output.includes('type T4 = unknown'))
  assert.ok(res.output.includes('type T5 = unknown'))
  assert.deepEqual(
    checkSourceInvariantsText('src/passes47-51.mts', res.output),
    [],
  )
})

test('fixSourceInvariantsText mechanically fixes Passes 52–56 laws (25 codemods)', () => {
  const input = [
    'const b1 = Buffer.from(Buffer.alloc(0))',
    'const q1 = new URLSearchParams().toString()',
    "const r1 = path.relative('', '')",
    'const c1 = crc32(Buffer.alloc(0))',
    'const f1 = Float16Array.of()',
    'const f2 = Float16Array.from([])',
    'const m1 = Math.f16round(1)',
    "const u1 = Uint8Array.fromBase64('')",
    "const u2 = Uint8Array.fromHex('')",
    'const s1 = new Uint8Array(0).toBase64()',
    'const s2 = new Uint8Array(0).toHex()',
    'const sz1 = new URLSearchParams().size',
    'const bl1 = new ArrayBuffer(0).byteLength',
    'const bl2 = new Uint8Array(0).byteLength',
    'const bl3 = new DataView(new ArrayBuffer(0)).byteLength',
    'const u3 = Uint8Array.from(new Set())',
    "const st1 = new Set('')",
    'const lf1 = Atomics.isLockFree(0)',
    'type T1 = NoInfer<unknown>',
    'type T2 = ThisParameterType<void>',
    'type T3 = OmitThisParameter<null>',
    'type T4 = Awaited<Promise<unknown>>',
    'type T5 = Awaited<Promise<{}>>',
    'type T6 = Exclude<null, undefined>',
    'type T7 = Extract<null, undefined>',
  ].join('\n')

  const res = fixSourceInvariantsText('src/passes52-56.mts', input)
  assert.equal(res.changed, true)
  assert.ok(res.output.includes('const b1 = Buffer.alloc(0)'))
  assert.ok(res.output.includes("const q1 = ''"))
  assert.ok(res.output.includes("const r1 = ''"))
  assert.ok(res.output.includes('const c1 = 0'))
  assert.ok(res.output.includes('const f1 = new Float16Array(0)'))
  assert.ok(res.output.includes('const f2 = new Float16Array(0)'))
  assert.ok(res.output.includes('const m1 = 1'))
  assert.ok(res.output.includes('const u1 = new Uint8Array(0)'))
  assert.ok(res.output.includes('const u2 = new Uint8Array(0)'))
  assert.ok(res.output.includes("const s1 = ''"))
  assert.ok(res.output.includes("const s2 = ''"))
  assert.ok(res.output.includes('const sz1 = 0'))
  assert.ok(res.output.includes('const bl1 = 0'))
  assert.ok(res.output.includes('const bl2 = 0'))
  assert.ok(res.output.includes('const bl3 = 0'))
  assert.ok(res.output.includes('const u3 = new Uint8Array(0)'))
  assert.ok(res.output.includes('const st1 = new Set()'))
  assert.ok(res.output.includes('const lf1 = false'))
  assert.ok(res.output.includes('type T1 = unknown'))
  assert.ok(res.output.includes('type T2 = unknown'))
  assert.ok(res.output.includes('type T3 = null'))
  assert.ok(res.output.includes('type T4 = unknown'))
  assert.ok(res.output.includes('type T5 = {}'))
  assert.ok(res.output.includes('type T6 = null'))
  assert.ok(res.output.includes('type T7 = never'))
  assert.deepEqual(
    checkSourceInvariantsText('src/passes52-56.mts', res.output),
    [],
  )
})

test('fixSourceInvariantsText mechanically fixes Passes 57–61 laws (29 codemods)', () => {
  const input = [
    'const eq1 = Buffer.alloc(0).equals(Buffer.alloc(0))',
    'const cmp1 = Buffer.compare(Buffer.alloc(0), Buffer.alloc(0))',
    'const cat1 = Buffer.concat([Buffer.alloc(0)])',
    'const usp1 = Array.from(new URLSearchParams())',
    'const hdr1 = Array.from(new Headers())',
    'const u1 = new Uint8Array(0).slice()',
    'const u2 = new Uint8Array(0).join()',
    'const u3 = new Uint8Array(0).toString()',
    'const u4 = new Uint8Array(0).length',
    'const u5 = new Uint8Array(0).byteOffset',
    'const u6 = new Uint8Array(0).toReversed()',
    "const s1 = ''.localeCompare('')",
    "const s2 = ''.isWellFormed()",
    "const s3 = ''.toWellFormed()",
    'const m1 = new Map(new Set())',
    'const a1 = Array.from(new Uint8Array(0))',
    'const st1 = new Set(new Map())',
    'const st2 = new Set(new Uint8Array(0))',
    'const ni1 = Number.isInteger(Number.POSITIVE_INFINITY)',
    'type T1 = ThisParameterType<string>',
    'type T2 = OmitThisParameter<number>',
    'type T3 = Exclude<bigint, string>',
    'type T4 = Extract<symbol, number>',
    'type T5 = NonNullable<[]>',
    'type T6 = Awaited<[]>',
    'type T7 = Required<[]>',
    'type T8 = Partial<[]>',
    'type T9 = Readonly<[]>',
    'type T10 = NoInfer<[]>',
  ].join('\n')

  const res = fixSourceInvariantsText('src/passes57-61.mts', input)
  assert.equal(res.changed, true)
  assert.ok(res.output.includes('const eq1 = true'))
  assert.ok(res.output.includes('const cmp1 = 0'))
  assert.ok(res.output.includes('const cat1 = Buffer.alloc(0)'))
  assert.ok(res.output.includes('const usp1 = []'))
  assert.ok(res.output.includes('const hdr1 = []'))
  assert.ok(res.output.includes('const u1 = new Uint8Array(0)'))
  assert.ok(res.output.includes("const u2 = ''"))
  assert.ok(res.output.includes("const u3 = ''"))
  assert.ok(res.output.includes('const u4 = 0'))
  assert.ok(res.output.includes('const u5 = 0'))
  assert.ok(res.output.includes('const u6 = new Uint8Array(0)'))
  assert.ok(res.output.includes('const s1 = 0'))
  assert.ok(res.output.includes('const s2 = true'))
  assert.ok(res.output.includes("const s3 = ''"))
  assert.ok(res.output.includes('const m1 = new Map()'))
  assert.ok(res.output.includes('const a1 = []'))
  assert.ok(res.output.includes('const st1 = new Set()'))
  assert.ok(res.output.includes('const st2 = new Set()'))
  assert.ok(res.output.includes('const ni1 = false'))
  assert.ok(res.output.includes('type T1 = unknown'))
  assert.ok(res.output.includes('type T2 = number'))
  assert.ok(res.output.includes('type T3 = bigint'))
  assert.ok(res.output.includes('type T4 = never'))
  assert.ok(res.output.includes('type T5 = []'))
  assert.ok(res.output.includes('type T6 = []'))
  assert.ok(res.output.includes('type T7 = []'))
  assert.ok(res.output.includes('type T8 = []'))
  assert.ok(res.output.includes('type T9 = readonly []'))
  assert.ok(res.output.includes('type T10 = []'))
  assert.deepEqual(
    checkSourceInvariantsText('src/passes57-61.mts', res.output),
    [],
  )
})
