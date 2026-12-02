import test from 'node:test'
import assert from 'node:assert/strict'
import { directCjsCalls } from '../plugins/direct-cjs-calls.mts'
import { renderWithParse } from './direct-cjs-calls-fixture.mts'

test('syntax edge cases: keyword spacing, comments, nesting, parens, optional calls, and tagged templates', () => {
  const plugin = directCjsCalls({
    autoDetect: false,
    bindings: ['import_x'],
  })

  const cases = [
    [
      'function f(){return(0,import_x.a)(1)}',
      'function f(){return import_x.a(1)}',
    ],
    ['((0, import_x.a))(1);', 'import_x.a(1);'],
    ['((0, import_x.a)(1));', '(import_x.a(1));'],
    ['((0), import_x.a)(1);', 'import_x.a(1);'],
    ['(0, (import_x.a))(1);', '(import_x.a)(1);'],
    ['(/* c */ 0, import_x.a)(1);', '(/* c */ import_x.a)(1);'],
    ['(0, import_x.a /* c */)(1);', '(import_x.a /* c */)(1);'],
    ['(0 /* , */, import_x.a)(1);', 'import_x.a(1);'],
    ['(0 // ,\n, import_x.a)(1);', 'import_x.a(1);'],
    ['(0 // ,\r, import_x.a)(1);', 'import_x.a(1);'],
    [
      'function f(){return (0, // c\n import_x.a)(1)}',
      'function f(){return (// c\n import_x.a)(1)}',
    ],
    [
      'function f(){throw (0, /* c */\n import_x.a)(1)}',
      'function f(){throw (/* c */\n import_x.a)(1)}',
    ],
    [
      'function* g(){yield (0, // c\n import_x.a)(1)}',
      'function* g(){yield (// c\n import_x.a)(1)}',
    ],
    [
      'async function* g(){await(0,import_x.a)();yield(0,import_x.a)();typeof(0,import_x.a)();void(0,import_x.a)();delete(0,import_x.a)();throw(0,import_x.a)();}',
      'async function* g(){await import_x.a();yield import_x.a();typeof import_x.a();void import_x.a();delete import_x.a();throw import_x.a();}',
    ],
    ['(0, import_x.a)((0, import_x.b)(1));', 'import_x.a(import_x.b(1));'],
    ['(0, import_x[(0, import_x.k)()])(1);', 'import_x[import_x.k()](1);'],
    ['(0, import_x.a)?.(1);', 'import_x.a?.(1);'],
    ['(0, import_x.tag)`hi ${1}`;', 'import_x.tag`hi ${1}`;'],
  ]
  for (const [input, expected] of cases) {
    const out = renderWithParse(plugin, input, { sourcemap: true })
    assert.equal(out.code, expected, input)
    assert.equal(out.map.version, 3, input)
  }

  // Cases that MUST NOT be rewritten.
  const untouched = [
    '(0, eval)("1");',
    '(1, import_x.a)(1);',
    '("0", import_x.a)(1);',
    '(0, side(), import_x.a)(1);',
    '(0, import_x?.a)(1);',
    '(0, getObj().a)(1);',
    'function shadowedParam(import_x) { return (0, import_x.a)(); }',
    'function withScope(o) { with (o) { (0, import_x.a)(); } }',
  ]
  for (const input of untouched) {
    assert.equal(renderWithParse(plugin, input), null, input)
  }
})

test('scope shadowing, reassignments, and conservative factory bailouts stay sound', () => {
  const shadowedCode = [
    'import { import_s as ext } from "other";',
    'var import_s = __commonJSMin(exports => { exports.f = () => 1 })();',
    'class TopClass {}',
    'function f1([, import_s]) { return (0, import_s.f)() }',
    'function f2({ a: import_s = 1, ...rest }) { for (x = 0; x < 1; x++) {} return (0, import_s.f)() }',
    'const f3 = function import_s(...args) { return (0, import_s.f)() };',
    'function f4() { if (true) { var import_s = x } return (0, import_s.f)() }',
    'function f5() { { const import_s = x; (0, import_s.f)() } }',
    'function f6(v) { switch ((0, import_s.f)()) { case 1: let import_s = x; (0, import_s.f)() } }',
    'function f7() { try {} catch (import_s) { (0, import_s.f)() } }',
    'function f8() { for (let import_s = 0; ; ) { (0, import_s.f)(); break } }',
    'function f9() { for (const import_s of list) { (0, import_s.f)() } }',
    'const f10 = class import_s extends (0, import_s.f)() { m() { return (0, import_s.f)() } };',
    'class f11 { static { var import_s = x; (0, import_s.f)() } }',
    'function f12(v = (0, import_s.f)()) { var import_s = x; return [v, (0, import_s.f)()] }',
    'function f13() { return (0, import_s.f)() }',
    'export { ext as import_s, TopClass, f1, f2, f3, f4, f5, f6, f7, f8, f9, f10, f11, f12, f13 };',
  ].join('\n')

  const out = renderWithParse(directCjsCalls(), shadowedCode)
  assert.match(out.code, /function f13\(\) \{ return import_s\.f\(\) \}/)
  assert.match(
    out.code,
    /function f6\(v\) \{ switch \(import_s\.f\(\)\) \{ case 1: let import_s = x; \(0, import_s\.f\)\(\) \} \}/,
  )
  assert.match(
    out.code,
    /function f12\(v = import_s\.f\(\)\) \{ var import_s = x; return \[v, \(0, import_s\.f\)\(\)\] \}/,
  )
  assert.match(
    out.code,
    /class import_s extends import_s\.f\(\) \{ m\(\) \{ return \(0, import_s\.f\)\(\) \} \}/,
  )
  assert.match(
    out.code,
    /class f11 \{ static \{ var import_s = x; \(0, import_s\.f\)\(\) \} \}/,
  )
  for (let i = 1; i <= 9; i += 1) {
    assert.match(
      out.code,
      new RegExp(`f${i}[\\s\\S]*?\\(0, import_s\\.f\\)\\(\\)`),
      `f${i} must remain indirect`,
    )
  }

  // Reassigned / duplicated / mutated / escaped / unsafe factory patterns must all be skipped by autoDetect.
  const unsafeAutoCases = [
    // Reassigned top-level import binding
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); i = x; (0, i.f)();',
    // UpdateExpression / for-of reassignment
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); i++; (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); for (i of a) {} (0, i.f)();',
    // External property mutations and escaping uses of namespace or factory
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); i.f = function() { return this }; (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); i.f++; (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); delete i.f; (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); delete i?.f; (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); for (i.f of a) {} (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); [i.f] = a; (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); [...i.f] = a; (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); [i.f = 1] = a; (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); ({ a: i.f } = o); (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); Object.assign(i, o); (0, i.f)();',
    // Switch discriminant and function default parameter mutations are NOT shadowed by body decls
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); switch (Object.assign(i, o)) { case 0: let i = 1; } (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); function p(x = Object.assign(i, o)) { let i = 1; return x } p(); (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); function p(x = Object.assign(i, o)) { var i = 1; return x } p(); (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); function p(x = Object.assign(i, o)) { function i() {} return x } p(); (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); const p = (x = Object.assign(i, o)) => { let i = 1; return x }; p(); (0, i.f)();',
    // Direct eval or with in factory body can mutate exports/module
    'var r = __commonJSMin((e, m) => { e.f = () => 1; eval("e.f = function() { return this }") }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin((e, m) => { e.f = () => 1; with (o) { f = 1 } }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); var raw = r(); raw.f = fn; (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); export { r }; (0, i.f)();',
    'export var i = __commonJSMin(e => { e.f = () => 1 })(); (0, i.f)();',
    'var i = __commonJSMin(e => { e.f = () => 1 })(); export { i }; (0, i.f)();',
    // __toESM .default remapping, mutation, and escape
    'var r = __commonJSMin(e => { e.default = () => 1 }); var i = __toESM(r()); (0, i.default)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = __toESM(r()); i.default.f = fn; (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = __toESM(r()); export const d = i.default; (0, i.f)();',
    // Duplicate top-level declarations (direct, hoisted, destructured, function/class)
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); var i = x; (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); var { i } = o; (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); if (ok) { var i = x } (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); function i() {} (0, i.f)();',
    // Async / non-block / invalid-param / arguments-using factories
    'var r = __commonJSMin(async e => { e.f = () => 1 }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin(() => { }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin(({ a }) => { a() }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin((e, { exports: m }) => { e.f = () => 1; m.f = fn }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin((e, m, e2) => { e.f = () => 1; e2.f = fn }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin(function(e) { e.f = () => 1; arguments[0].f = fn }); var i = r(); (0, i.f)();',
    // Export assigned twice, dynamic key, __proto__, Object.prototype, nested/conditional export, shadowed local fn
    'var r = __commonJSMin(e => { e.f = () => 1; e.f = function() { return this } }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin(e => { e[k] = () => 1 }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin(e => { e.__proto__ = o; e.f = () => 1 }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin(e => { e.toString = () => 1 }); var i = r(); (0, i.toString)();',
    'var r = __commonJSMin(e => { if (false) { e.toString = () => 1 } }); var i = r(); (0, i.toString)();',
    'var r = __commonJSMin(e => { function f() { return 1 } { const f = function() { return this }; e.f = f } }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin(e => { function f() { return 1 } var { f } = o; e.f = f }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = unknownFn }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin(e => { let fn = () => 1; fn = function() { return this }; e.f = fn }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin(e => { function fn() { return 1 } if (c) { var fn = function() { return this } } e.f = fn }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin(e => { function fn() { return 1 } if (c) { function fn() { return this } } e.f = fn }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin(e => { function fn() { return 1 } function fn() { return this } e.f = fn }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin(e => { class fn {} e.f = fn }); var i = r(); (0, i.f)();',
    // module.exports bailouts: non-object, spread, getter, computed key, __proto__, super, with, mixed writes
    'var r = __commonJSMin((e, m) => { m.exports = () => 1 }); var i = r(); (0, i.default)();',
    'var r = __commonJSMin((e, m) => { m.exports = { ...other } }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin((e, m) => { m.exports = { __proto__: other, f: () => 1 } }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin((e, m) => { m.exports = { get f() { return () => 1 } } }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin((e, m) => { m.exports = { [dyn]: () => 1 } }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin((e, m) => { m.exports = { f() { return super.x } } }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin((e, m) => { e.f = function() { with (x) { return 1 } } }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin((e, m) => { e.a = () => 1; m.exports = { b: () => 2 } }); var i = r(); (0, i.b)();',
    'var r = __commonJSMin((e, m) => { m.exports.a = () => 1; m.exports = { b: () => 2 } }); var i = r(); (0, i.b)();',
    'var r = __commonJSMin((e, m) => { m.exports = { b: () => 2 }; e.a = () => 1 }); var i = r(); (0, i.b)();',
    'var r = __commonJSMin((e, m) => { m.exports = { a: () => 1 }; m.exports = { b: () => 2 } }); var i = r(); (0, i.b)();',
    'var r = __commonJSMin(e => { e.f = 123 }); var i = r(); (0, i.f)();',
  ]
  for (const code of unsafeAutoCases) {
    assert.equal(renderWithParse(directCjsCalls(), code), null, code)
  }
})

test('emitted V3 sourcemap maps post-edit tokens to exact original line and column', () => {
  const vlqChars =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  const decodeLine = encoded => {
    if (!encoded) {
      return []
    }
    return encoded.split(',').map(seg => {
      const vals = []
      let i = 0
      while (i < seg.length) {
        let result = 0
        let shift = 0
        let digit
        do {
          digit = vlqChars.indexOf(seg[i++])
          result |= (digit & 31) << shift
          shift += 5
        } while (digit & 32)
        vals.push(result & 1 ? -(result >>> 1) : result >>> 1)
      }
      return vals
    })
  }

  const input = [
    'function f() {',
    '',
    '  return(0,',
    '    import_x.a)(1) + (0, import_x.b)(2);',
    '}',
  ].join('\n')
  const res = renderWithParse(
    directCjsCalls({ autoDetect: false, bindings: ['import_x'] }),
    input,
    { sourcemap: true },
  )
  assert.equal(
    res.code,
    ['function f() {', '', '  return import_x.a(1) + import_x.b(2);', '}'].join(
      '\n',
    ),
  )

  // Decode all mappings and verify `import_x.a` and `import_x.b` point to exact original lines/cols.
  let inLine = 0
  let inCol = 0
  const decoded = res.map.mappings.split(';').map(line => {
    let outCol = 0
    return decodeLine(line).map(([dOutCol, , dInLine, dInCol]) => {
      outCol += dOutCol
      inLine += dInLine
      inCol += dInCol
      return { outCol, inLine, inCol }
    })
  })
  // Output line 2: "  return import_x.a(1) + import_x.b(2);"
  const line2 = decoded[2]
  assert.ok(
    line2.some(m => m.outCol === 9 && m.inLine === 3 && m.inCol === 4),
    `expected import_x.a mapping in ${JSON.stringify(line2)}`,
  )
  assert.ok(
    line2.some(m => m.outCol === 25 && m.inLine === 3 && m.inCol === 25),
    `expected import_x.b mapping in ${JSON.stringify(line2)}`,
  )
  // Output line 3: "}" -> original line 4 col 0
  assert.ok(
    decoded[3].some(m => m.outCol === 0 && m.inLine === 4 && m.inCol === 0),
  )
})
