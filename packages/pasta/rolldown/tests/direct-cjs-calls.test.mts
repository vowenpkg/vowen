import test from 'node:test'
import assert from 'node:assert/strict'
import { directCjsCalls } from '../plugins/direct-cjs-calls.mts'
import { build } from './build-fixture.mts'
import {
  bundleCjs,
  execEsm,
  loadRolldown,
  renderWithParse,
} from './direct-cjs-calls-fixture.mts'

test('auto-detect rewrites provably this-free CJS calls and preserves this-sensitive and indirect eval calls', async () => {
  const { chunk, warnings } = await bundleCjs(
    [
      'import { add, arrow, "a-b" as ab, usesThis, defaultThis, nestedArrowThis, directEval, nestedFnOk, hoisted } from "cjs-lib";',
      'export function run(x) {',
      '  return {',
      '    add: add(x),',
      '    arrow: arrow(x),',
      '    ab: ab(x),',
      '    usesThis: usesThis(),',
      '    defaultThis: defaultThis(),',
      '    nestedArrowThis: nestedArrowThis()(),',
      '    directEval: directEval(),',
      '    nestedFnOk: nestedFnOk()(),',
      '    hoisted: hoisted(x),',
      '    indirectEval: (0, eval)("40 + 2"),',
      '  };',
      '}',
    ].join('\n'),
    {
      'cjs-lib': [
        'exports.add = function(x) { return x + 1 };',
        'exports.arrow = x => x * 2;',
        'exports["a-b"] = function(x) { return x - 1 };',
        'exports.usesThis = function() { return this };',
        'exports.defaultThis = function(v = this) { return v };',
        'exports.nestedArrowThis = function() { return () => this };',
        'exports.directEval = function() { return eval("this") };',
        'exports.nestedFnOk = function() { return function() { return typeof this } };',
        'exports.hoisted = hoisted;',
        'function hoisted(x) { return x + 10 }',
      ].join('\n'),
    },
    [directCjsCalls()],
    { sourcemap: true },
  )

  assert.deepEqual(
    warnings.filter(w => w.code !== 'EVAL'),
    [],
  )
  assert.ok(chunk.map)
  assert.match(chunk.code, /import_cjs_lib\.add\(x\)/)
  assert.match(chunk.code, /import_cjs_lib\.arrow\(x\)/)
  assert.match(chunk.code, /import_cjs_lib\["a-b"\]\(x\)/)
  assert.match(chunk.code, /import_cjs_lib\.nestedFnOk\(\)\(\)/)
  assert.match(chunk.code, /import_cjs_lib\.hoisted\(x\)/)
  assert.match(chunk.code, /\(0,\s*import_cjs_lib\.usesThis\)\(\)/)
  assert.match(chunk.code, /\(0,\s*import_cjs_lib\.defaultThis\)\(\)/)
  assert.match(chunk.code, /\(0,\s*import_cjs_lib\.nestedArrowThis\)\(\)/)
  assert.match(chunk.code, /\(0,\s*import_cjs_lib\.directEval\)\(\)/)
  assert.match(chunk.code, /\(0,\s*eval\)\("40 \+ 2"\)/)

  const mod = await execEsm(chunk.code)
  assert.deepEqual(mod.run(5), {
    add: 6,
    arrow: 10,
    ab: 4,
    usesThis: undefined,
    defaultThis: undefined,
    nestedArrowThis: undefined,
    directEval: undefined,
    nestedFnOk: 'undefined',
    hoisted: 15,
    indirectEval: 42,
  })
})

test('allowlisted bindings, member allowlists, regexes, predicates, and excludes work in real builds', async () => {
  const cjsLib = [
    'const helper = exports;',
    'helper.safe = function(x) { return x + 1 };',
    'helper.keepIndirect = function() { return this };',
  ].join('\n')

  const autoOnly = await bundleCjs(
    'import { safe, keepIndirect } from "cjs-dyn"; export const r = () => [safe(2), keepIndirect()];',
    { 'cjs-dyn': cjsLib },
    [directCjsCalls()],
  )
  assert.match(autoOnly.chunk.code, /\(0,\s*import_cjs_dyn\.safe\)\(2\)/)

  const allowlisted = await bundleCjs(
    'import { safe, keepIndirect } from "cjs-dyn"; export const r = () => [safe(2), keepIndirect()];',
    { 'cjs-dyn': cjsLib },
    [
      directCjsCalls({
        autoDetect: false,
        bindings: [/^import_cjs_dyn(?:\$\d+)?$/],
        exclude: ['import_cjs_dyn.keepIndirect'],
      }),
    ],
  )
  assert.match(allowlisted.chunk.code, /import_cjs_dyn\.safe\(2\)/)
  assert.match(
    allowlisted.chunk.code,
    /\(0,\s*import_cjs_dyn\.keepIndirect\)\(\)/,
  )
  const mod = await execEsm(allowlisted.chunk.code)
  assert.deepEqual(mod.r(), [3, undefined])

  // Single RegExp (including global flag) and predicate function matchers.
  const regexRes = renderWithParse(
    directCjsCalls({ autoDetect: false, bindings: /^import_a$/g }),
    'const x = (0, import_a.f)(1) + (0, import_a.g)(2);',
  )
  assert.equal(regexRes.code, 'const x = import_a.f(1) + import_a.g(2);')

  const predSeen = []
  const predRes = renderWithParse(
    directCjsCalls({
      autoDetect: false,
      bindings: (obj, prop) => {
        predSeen.push([obj, prop])
        return obj === 'import_a' && prop !== 'skip'
      },
    }),
    '(0, import_a.ok)(); (0, import_a.skip)(); (0, import_a[dyn])();',
  )
  assert.equal(
    predRes.code,
    'import_a.ok(); (0, import_a.skip)(); import_a[dyn]();',
  )
  assert.deepEqual(predSeen, [
    ['import_a', 'ok'],
    ['import_a', 'skip'],
    ['import_a', null],
  ])

  const memberOnly = renderWithParse(
    directCjsCalls({ autoDetect: false, bindings: ['import_a.ok'] }),
    '(0, import_a.ok)(); (0, import_a.other)(); (0, import_a[dyn])();',
  )
  assert.equal(
    memberOnly.code,
    'import_a.ok(); (0, import_a.other)(); (0, import_a[dyn])();',
  )
})

test('module.exports object literals, __toESM, inline factories, and minified builds rewrite cleanly', async () => {
  const { chunk } = await bundleCjs(
    'import { inc, who, sub } from "cjs-obj"; import def from "cjs-obj"; export const run = x => [inc(x), who(), sub(x), def.inc(x)];',
    {
      'cjs-obj': [
        'module.exports = { inc(x) { return x + 1 }, who() { return this }, "sub": x => x - 1 };',
      ].join('\n'),
    },
    [directCjsCalls()],
    { minify: true },
  )
  assert.doesNotMatch(chunk.code, /\(0,[^)]*\.inc\)/)
  const mod = await execEsm(chunk.code)
  assert.deepEqual(mod.run(4), [5, undefined, 3, 5])

  // Inline __commonJSMin IIFE wrapped in __toESM.
  const inlineOut = renderWithParse(
    directCjsCalls(),
    [
      'var import_inline = __toESM((__commonJSMin((exports, module) => {',
      '  const localFn = x => x + 1;',
      '  module.exports = { a: localFn, "b-c": function(x) { return x } };',
      '  module.exports.d = function() { class K { exports() {} } exports: break exports; return { exports: K }.exports };',
      '}))());',
      'export const y = (0, import_inline.a)(1) + (0, import_inline["b-c"])(2) + (0, import_inline.d)();',
    ].join('\n'),
    { sourcemap: true },
  )
  assert.match(
    inlineOut.code,
    /import_inline\.a\(1\) \+ import_inline\["b-c"\]\(2\) \+ import_inline\.d\(\)/,
  )
  assert.equal(inlineOut.map.version, 3)
})

test('validates options and skips quickly when disabled or no candidate calls exist', async () => {
  for (const invalid of [
    { autoDetect: 'yes' },
    { bindings: 'import_react' },
    { bindings: [''] },
    { bindings: ['.prop'] },
    { bindings: ['obj.'] },
    { bindings: [123] },
    { exclude: {} },
  ]) {
    assert.throws(() => directCjsCalls(invalid), /Invalid/)
  }

  const noop = directCjsCalls({ autoDetect: false, bindings: [] })
  assert.equal(noop.renderChunk('(0, a.b)()', {}, {}), null)

  const res = await build(`export const x = 1`, [directCjsCalls()])
  assert.match(res.output[0].code, /const x = 1/)
})

test('split-chunk CJS calls stay conservative under autoDetect and rewrite via bindings allowlist', async () => {
  const { rolldown } = loadRolldown()
  const makeBundle = async plugins => {
    const bundle = await rolldown({
      input: { a: 'fixture:a', b: 'fixture:b' },
      plugins: [
        {
          name: 'fixture-split',
          resolveId: id =>
            ['fixture:a', 'fixture:b', 'shared-cjs'].includes(id) ? id : null,
          load: id => {
            if (id === 'fixture:a') {
              return 'import { inc } from "shared-cjs"; export const a = x => inc(x);'
            }
            if (id === 'fixture:b') {
              return 'import { inc } from "shared-cjs"; export const b = x => inc(x) + 1;'
            }
            if (id === 'shared-cjs') {
              return 'exports.inc = function(x) { return x + 1 };'
            }
            return null
          },
        },
        ...plugins,
      ],
    })
    try {
      const out = await bundle.generate({
        charset: 'ascii',
        comments: { annotation: true, jsdoc: false, legal: true },
        format: 'esm',
      })
      return out.output.filter(item => item.type === 'chunk')
    } finally {
      await bundle.close()
    }
  }

  const autoChunks = await makeBundle([directCjsCalls()])
  const autoA = autoChunks.find(c => c.name === 'a')
  assert.match(autoA.code, /\(0,\s*import_shared_cjs\.inc\)\(x\)/)

  const allowChunks = await makeBundle([
    directCjsCalls({ bindings: [/^import_shared_cjs(?:\$\d+)?$/] }),
  ])
  const allowA = allowChunks.find(c => c.name === 'a')
  const allowB = allowChunks.find(c => c.name === 'b')
  assert.match(allowA.code, /import_shared_cjs\.inc\(x\)/)
  assert.match(allowB.code, /import_shared_cjs\.inc\(x\)/)
})

test('CJS output format rewrites external require() calls via bindings and local CJS via autoDetect', async () => {
  const { rolldown } = loadRolldown()
  const bundle = await rolldown({
    input: 'fixture:entry',
    external: ['ext-cjs'],
    plugins: [
      {
        name: 'fixture-cjs-out',
        resolveId: id =>
          id === 'fixture:entry' || id === 'local-cjs' ? id : null,
        load: id => {
          if (id === 'fixture:entry') {
            return 'import { inc } from "local-cjs"; import { ext, keep } from "ext-cjs"; export const run = x => inc(x) + ext(x) + keep(x);'
          }
          if (id === 'local-cjs') {
            return 'exports.inc = function(x) { return x + 1 };'
          }
          return null
        },
      },
      directCjsCalls({
        bindings: ['ext_cjs'],
        exclude: ['ext_cjs.keep'],
      }),
    ],
  })
  try {
    const out = await bundle.generate({
      charset: 'ascii',
      comments: { annotation: true, jsdoc: false, legal: true },
      format: 'cjs',
      sourcemap: true,
    })
    const chunk = out.output.find(item => item.type === 'chunk')
    assert.match(chunk.code, /import_local_cjs\.inc\(x\)/)
    assert.match(chunk.code, /ext_cjs\.ext\(x\)/)
    assert.match(chunk.code, /\(0,\s*ext_cjs\.keep\)\(x\)/)
    assert.ok(chunk.map)
  } finally {
    await bundle.close()
  }
})
