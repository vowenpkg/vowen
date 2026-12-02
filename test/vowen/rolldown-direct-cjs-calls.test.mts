import test from 'node:test'
import assert from 'node:assert/strict'
import { rolldown as bundleWithRolldown } from 'rolldown'
import { parseAst } from 'rolldown/parseAst'
import { directCjsCalls } from '../../packages/pasta/rolldown/plugins/direct-cjs-calls.mts'

function render(plugin, code, options = {}) {
  return plugin.renderChunk.call(
    { parse: input => parseAst(input) },
    code,
    {},
    options,
  )
}

test('directCjsCalls rewrites safe CJS interop calls with full coverage of matchers, auto-detect, shadowing, and sourcemaps', async () => {
  for (const bad of [
    { autoDetect: 'no' },
    { bindings: 'str' },
    { bindings: [''] },
    { bindings: ['.a'] },
    { bindings: ['a.'] },
    { bindings: [1] },
    { exclude: {} },
  ]) {
    assert.throws(() => directCjsCalls(bad as never), /Invalid/)
  }

  assert.equal(
    directCjsCalls({ autoDetect: false, bindings: [] }).renderChunk(
      '(0, a.b)()',
      {},
      {},
    ),
    null,
  )
  assert.equal(directCjsCalls().renderChunk('export const x = 1', {}, {}), null)

  const regexOut = render(
    directCjsCalls({ autoDetect: false, bindings: /^import_a$/g }),
    'function f(){return(0,import_a.f)(1) + (0, import_a.g)(2)}',
    { sourcemap: true },
  )
  assert.equal(
    regexOut.code,
    'function f(){return import_a.f(1) + import_a.g(2)}',
  )
  assert.equal(regexOut.map.version, 3)

  const predOut = render(
    directCjsCalls({
      autoDetect: false,
      bindings: (obj, prop) => obj === 'a' && prop !== 'no',
      exclude: ['a.skip'],
    }),
    '(0, a.ok)(); (0, a.no)(); (0, a.skip)(); (0, a[k])();',
  )
  assert.equal(predOut.code, 'a.ok(); (0, a.no)(); (0, a.skip)(); a[k]();')

  const memberOut = render(
    directCjsCalls({
      autoDetect: false,
      bindings: ['a.ok', /^b$/],
    }),
    [
      '((0), a.ok)(); (0, a.no)(); (/* c */ 0, b.x)(); (0 /* , */, b.y)();',
      '(0 // ,\n, b.z)(); (0, b.tag)`hi`;',
      'function g(){return(0, // c\n b.w)(1)}',
      'function h(o){with(o){(0, b.x)()}}',
    ].join('\n'),
    { sourcemap: true },
  )
  assert.match(
    memberOut.code,
    /a\.ok\(\); \(0, a\.no\)\(\); \(\/\* c \*\/ b\.x\)\(\); b\.y\(\);/,
  )
  assert.match(memberOut.code, /b\.z\(\); b\.tag`hi`;/)
  assert.match(memberOut.code, /with\(o\)\{\(0, b\.x\)\(\)\}/)

  const bundle = await bundleWithRolldown({
    input: 'fixture:entry',
    plugins: [
      {
        name: 'fixture-cjs',
        resolveId: id =>
          id === 'fixture:entry' || id === 'cjs-mod' ? id : null,
        load: id => {
          if (id === 'fixture:entry') {
            return [
              'import { ok, arrow, "a-b" as ab, usesThis, nestedArrowThis, directEval, nestedFnOk, hoisted } from "cjs-mod";',
              'export const run = x => [ok(x), arrow(x), ab(x), usesThis(), nestedArrowThis()(), directEval(), nestedFnOk()(), hoisted(x), (0, eval)("1")];',
            ].join('\n')
          }
          if (id === 'cjs-mod') {
            return [
              'exports.ok = function(x) { return x + 1 };',
              'exports.arrow = x => x * 2;',
              'exports["a-b"] = function(x) { return x - 1 };',
              'exports.usesThis = function() { return this };',
              'exports.nestedArrowThis = function() { return () => this };',
              'exports.directEval = function() { return eval("this") };',
              'exports.nestedFnOk = function() { return function() { return this } };',
              'exports.hoisted = hoisted;',
              'function hoisted(x) { return x + 2 }',
            ].join('\n')
          }
          return null
        },
      },
      directCjsCalls(),
    ],
  })
  try {
    const out = await bundle.generate({ format: 'esm', sourcemap: true })
    const chunk = out.output.find(item => item.type === 'chunk')!
    assert.match(chunk.code, /import_cjs_mod\.ok\(x\)/)
    assert.match(chunk.code, /\(0,\s*import_cjs_mod\.usesThis\)\(\)/)
    assert.match(chunk.code, /\(0,\s*eval\)\("1"\)/)
  } finally {
    await bundle.close()
  }

  const shadowCode = [
    'import { z } from "ext";',
    'var i = __toESM((__commonJSMin((e, m) => {',
    '  const fn = x => x;',
    '  m.exports = { f: fn, "g": function() { class K { e() {} } e: break e; return { e: K }.e } };',
    '  m.exports.h = () => 1;',
    '}))());',
    'class C {}',
    'function s1([, i]) { for (k = 0; k < 1; k++) {} return (0, i.f)() }',
    'function s2({ a: i = 1, ...r }) { return (0, i.f)() }',
    'const s3 = function i(...r) { return (0, i.f)() };',
    'function s4() { if (1) { var i = 0 } return (0, i.f)() }',
    'function s5() { { const i = 0; (0, i.f)() } }',
    'function s6(v) { switch ((0, i.f)()) { case 1: let i = 0; (0, i.f)() } }',
    'function s7() { try {} catch (i) { (0, i.f)() } }',
    'function s8() { for (let i = 0;;) { (0, i.f)(); break } }',
    'function s9() { for (const i of x) { (0, i.f)() } }',
    'const s10 = class i extends (0, i.f)() { m() { return (0, i.f)() } };',
    'class s11 { static { const i = 0; (0, i.f)() } }',
    'function s12(v = (0, i.f)()) { var i = 0; return [v, (0, i.f)()] }',
    'export const ok = () => (0, i.f)() + (0, i["g"])() + (0, i.h)();',
    'export { z, C, s1, s2, s3, s4, s5, s6, s7, s8, s9, s10, s11, s12 };',
  ].join('\n')
  const shadowOut = render(directCjsCalls(), shadowCode)
  assert.match(shadowOut.code, /i\.f\(\) \+ i\["g"\]\(\) \+ i\.h\(\)/)
  assert.match(
    shadowOut.code,
    /s1\(\[, i\]\) \{ for \(k = 0; k < 1; k\+\+\) \{\} return \(0, i\.f\)\(\) \}/,
  )
  assert.match(
    shadowOut.code,
    /switch \(i\.f\(\)\) \{ case 1: let i = 0; \(0, i\.f\)\(\) \}/,
  )
  assert.match(
    shadowOut.code,
    /class i extends i\.f\(\) \{ m\(\) \{ return \(0, i\.f\)\(\) \} \}/,
  )
  assert.match(
    shadowOut.code,
    /class s11 \{ static \{ const i = 0; \(0, i\.f\)\(\) \} \}/,
  )
  assert.match(
    shadowOut.code,
    /s12\(v = i\.f\(\)\) \{ var i = 0; return \[v, \(0, i\.f\)\(\)\] \}/,
  )

  for (const unsafe of [
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); i = x; (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); i++; (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); for (i of a) {} (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); i.f = fn; (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); i.f++; (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); delete i?.f; (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); for (i.f of a) {} (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); [i.f = 1] = a; (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); [...i.f] = a; (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); [i.f] = a; (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); ({ a: i.f } = o); (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); Object.assign(i, o); (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); var j = r(); j.f = fn; (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); export { r }; (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = __toESM(r()); i.default.f = fn; (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); switch (Object.assign(i, o)) { case 0: let i = 1; } (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); function p(x = Object.assign(i, o)) { let i = 1; return x } p(); (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); function p(x = Object.assign(i, o)) { var i = 1; return x } p(); (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); var i = x; (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); var { i } = o; (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); if (ok) { var i = x } (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1 }); var i = r(); function i() {} (0, i.f)();',
    'var r = __commonJSMin(async e => { e.f = () => 1 }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin(({ a }) => { a() }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin((e, m, e2) => { e.f = () => 1; e2.f = fn }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin((e, { exports: m }) => { e.f = () => 1 }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin(function(e) { e.f = () => 1; arguments[0].f = fn }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin((e, m) => { e.f = () => 1; eval("e.f = fn") }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin((e, m) => { e.f = () => 1; with (o) {} }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = () => 1; e.f = () => 2 }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin(e => { e[k] = () => 1 }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = unknownFn }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin(e => { let fn = () => 1; fn = () => 2; e.f = fn }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin(e => { function fn() {} if (c) { var fn = () => 1 } e.f = fn }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin(e => { function fn() {} if (c) { function fn() {} } e.f = fn }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin(e => { function fn() {} var { fn } = o; e.f = fn }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin(e => { function fn() {} function fn() {} e.f = fn }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin(e => { class fn {} e.f = fn }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin((e, m) => { m.exports = () => 1 }); var i = r(); (0, i.default)();',
    'var r = __commonJSMin((e, m) => { m.exports = { ...o } }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin((e, m) => { m.exports = { get f() { return () => 1 } } }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin((e, m) => { m.exports = { [k]: () => 1 } }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin((e, m) => { m.exports = { f() { return super.x } } }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin((e, m) => { e.f = function() { with (x) {} } }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin((e, m) => { e.a = () => 1; m.exports = { b: () => 2 } }); var i = r(); (0, i.b)();',
    'var r = __commonJSMin((e, m) => { m.exports = { b: () => 2 }; e.a = () => 1 }); var i = r(); (0, i.b)();',
    'var r = __commonJSMin((e, m) => { m.exports = { a: () => 1 }; m.exports = { b: () => 2 } }); var i = r(); (0, i.b)();',
    'var r = __commonJSMin(e => { const h = e; h.f = () => 1 }); var i = r(); (0, i.f)();',
    'var r = __commonJSMin(e => { e.f = 123 }); var i = r(); (0, i.f)();',
  ]) {
    assert.equal(render(directCjsCalls(), unsafe), null, unsafe)
  }
})
