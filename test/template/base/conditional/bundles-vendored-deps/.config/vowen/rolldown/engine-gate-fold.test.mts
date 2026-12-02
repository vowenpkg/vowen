import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

const AST_OVERRIDE_KEY = Symbol.for('vowen.test.parseAstOverride')

const magicStringEntry = path.resolve(
  import.meta.dirname,
  '../../../../../../../../node_modules/.pnpm/node_modules/magic-string/dist/index.mjs',
)

let realParseAstUrl = ''

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === 'rolldown/parseAst' &&
      context.parentURL !== 'mock:parseAst'
    ) {
      const resolved = nextResolve(specifier, context)
      realParseAstUrl = resolved.url
      return { shortCircuit: true, url: 'mock:parseAst' }
    }
    try {
      return nextResolve(specifier, context)
    } catch (err) {
      if (specifier === 'magic-string' && existsSync(magicStringEntry)) {
        return { shortCircuit: true, url: pathToFileURL(magicStringEntry).href }
      }
      throw err
    }
  },
  load(url, context, nextLoad) {
    if (url === 'mock:parseAst') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import { parseAst as realParseAst } from ${JSON.stringify(realParseAstUrl)}
          export function parseAst(code, opts) {
            const override = globalThis[Symbol.for('vowen.test.parseAstOverride')]
            if (typeof override === 'function') {
              return override(code, opts, realParseAst)
            }
            return realParseAst(code, opts)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  collectGateBindings,
  createEngineGateFoldPlugin,
  foldVerdict,
  isNodeVersionHelperSource,
  readEnginesNode,
} =
  await import('../../../../../../../../template/base/conditional/bundles-vendored-deps/.config/vowen/rolldown/engine-gate-fold.mts')

function makeTempPkg(t: test.TestContext, pkgJsonContent?: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-engine-gate-fold-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  if (pkgJsonContent !== undefined) {
    writeFileSync(path.join(dir, 'package.json'), pkgJsonContent)
  }
  return dir
}

test('readEnginesNode validates package.json and engines.node', t => {
  const missingDir = makeTempPkg(t)
  assert.throws(() => readEnginesNode(missingDir), {
    message: /cannot read/,
  })

  const badJsonDir = makeTempPkg(t, '{not valid json')
  assert.throws(() => readEnginesNode(badJsonDir), {
    message: /cannot read/,
  })

  const noEnginesDir = makeTempPkg(t, JSON.stringify({ name: 'x' }))
  assert.throws(() => readEnginesNode(noEnginesDir), {
    message: /declares no valid engines\.node range/,
  })

  const nonStringDir = makeTempPkg(t, JSON.stringify({ engines: { node: 26 } }))
  assert.throws(() => readEnginesNode(nonStringDir), {
    message: /declares no valid engines\.node range/,
  })

  const badRangeDir = makeTempPkg(
    t,
    JSON.stringify({ engines: { node: 'not-a-semver-range' } }),
  )
  assert.throws(() => readEnginesNode(badRangeDir), {
    message: /declares no valid engines\.node range/,
  })

  const validDir = makeTempPkg(
    t,
    JSON.stringify({ engines: { node: '>=18.0.0' } }),
  )
  assert.equal(readEnginesNode(validDir), '>=18.0.0')
})

test('foldVerdict computes interval subset and disjointness', () => {
  assert.equal(foldVerdict('>=18.0.0', 'not-a-range'), undefined)
  assert.equal(foldVerdict('>=18.0.0', '>=16.7.0'), true)
  assert.equal(foldVerdict('>=18.0.0', '<18.0.0'), false)
  assert.equal(foldVerdict('^18 || ^20', '>=99.0.0'), false)
  assert.equal(foldVerdict('>=18.0.0', '>=20.0.0'), undefined)
  assert.equal(foldVerdict('>=18.0.0', '>=99.0.0'), undefined)
})

test('collectGateBindings handles malformed AST, imports, and requires', () => {
  assert.equal(collectGateBindings({}).size, 0)

  const bindings = collectGateBindings({
    body: [
      {
        type: 'ImportDeclaration',
        source: { type: 'Literal', value: 'semver' },
        specifiers: [
          {
            type: 'ImportDefaultSpecifier',
            local: { type: 'Identifier', name: 'svDefault' },
          },
          {
            type: 'ImportNamespaceSpecifier',
            local: { type: 'Identifier', name: 'svNs' },
          },
          {
            type: 'ImportSpecifier',
            imported: { type: 'Identifier', name: 'satisfies' },
            local: { type: 'Identifier', name: 'satNamed' },
          },
          {
            type: 'ImportSpecifier',
            imported: { type: 'Literal', value: 'gte' },
            local: { type: 'Identifier', name: 'gteStr' },
          },
          {
            type: 'ImportSpecifier',
            imported: { type: 'Identifier', name: 'valid' },
            local: { type: 'Identifier', name: 'ignoredValid' },
          },
          {
            type: 'ImportSpecifier',
            imported: { type: 'NumericLiteral', value: 1 },
            local: { type: 'Identifier', name: 'badImported' },
          },
          {
            type: 'UnknownSpecifier',
            local: { type: 'Identifier', name: 'unknownSpec' },
          },
        ],
      },
      {
        type: 'ImportDeclaration',
        source: { type: 'Literal', value: 'semver' },
        specifiers: 'not-an-array',
      },
      {
        type: 'ExportNamedDeclaration',
        declaration: {
          type: 'VariableDeclaration',
          declarations: [
            {
              type: 'VariableDeclarator',
              id: { type: 'Identifier', name: 'expDeep' },
              init: {
                type: 'CallExpression',
                callee: { type: 'Identifier', name: 'require' },
                arguments: [
                  { type: 'Literal', value: 'semver/functions/lte.js' },
                ],
              },
            },
            {
              type: 'VariableDeclarator',
              id: { type: 'ObjectPattern', properties: 'not-an-array' },
              init: {
                type: 'CallExpression',
                callee: { type: 'Identifier', name: 'require' },
                arguments: [{ type: 'Literal', value: 'semver' }],
              },
            },
          ],
        },
      },
      {
        type: 'VariableDeclaration',
        declarations: 'not-an-array',
      },
      {
        type: 'VariableDeclaration',
        declarations: [{ type: 'OtherNode' }],
      },
    ],
  })

  assert.deepEqual(bindings.get('svDefault'), { kind: 'semver-module' })
  assert.deepEqual(bindings.get('svNs'), { kind: 'semver-module' })
  assert.deepEqual(bindings.get('satNamed'), {
    fn: 'satisfies',
    kind: 'semver-fn',
  })
  assert.deepEqual(bindings.get('gteStr'), { fn: 'gte', kind: 'semver-fn' })
  assert.deepEqual(bindings.get('expDeep'), { fn: 'lte', kind: 'semver-fn' })
  assert.equal(bindings.has('ignoredValid'), false)
  assert.equal(bindings.has('badImported'), false)
  assert.equal(bindings.has('unknownSpec'), false)
})

test('isNodeVersionHelperSource verifies CJS and ESM helper modules', () => {
  const validSources: Array<[string, string]> = [
    [
      'cjs-obj.js',
      `const semver = require('semver')
const satisfies = range => semver.satisfies(process.version, range)
module.exports = {
  satisfies,
}`,
    ],
    [
      'cjs-str-key.js',
      `const { satisfies } = require('semver')
function sat(r) {
  return satisfies(process.version, r)
}
module.exports = { 'satisfies': sat }`,
    ],
    [
      'cjs-exports-member.js',
      `const semver = require('semver')
const sat = function (r) {
  return semver.satisfies(process.version, r)
}
exports.satisfies = sat`,
    ],
    [
      'cjs-module-exports-member.js',
      `const semver = require('semver')
function sat(r) {
  return semver.satisfies(process.version, r, { includePrerelease: true })
}
module.exports.satisfies = sat`,
    ],
    [
      'esm-fn.mjs',
      `import semver from 'semver'
export function satisfies(range) {
  return semver.satisfies(process.version, range)
}`,
    ],
    [
      'esm-const.mts',
      `import { satisfies as s } from 'semver'
export const extra = 1, satisfies = (range: string) => s(process.version, range)`,
    ],
    [
      'esm-specifier.mjs',
      `import * as semver from 'semver'
const check = r => semver.satisfies(process.version, r)
export { check as satisfies }`,
    ],
    [
      'esm-str-specifier.mjs',
      `import semver from 'semver'
const check = r => semver.satisfies(process.version, r)
export { check as 'satisfies' }`,
    ],
  ]

  for (const [id, src] of validSources) {
    assert.equal(
      isNodeVersionHelperSource(src, id),
      true,
      `expected ${id} to verify`,
    )
  }

  const invalidSources: Array<[string, string]> = [
    ['bad-syntax.js', 'const = ;'],
    ['no-wrappers.js', 'export const x = 1'],
    [
      'empty-params.js',
      `import semver from 'semver'
export function satisfies() { return semver.satisfies(process.version, '>=18') }`,
    ],
    [
      'destructured-param.js',
      `import semver from 'semver'
export function satisfies([r]) { return semver.satisfies(process.version, r) }`,
    ],
    [
      'multi-stmt-block.js',
      `import semver from 'semver'
export function satisfies(r) { const x = r; return semver.satisfies(process.version, x) }`,
    ],
    [
      'non-return-stmt.js',
      `import semver from 'semver'
export function satisfies(r) { semver.satisfies(process.version, r) }`,
    ],
    ['non-call-block.js', `export function satisfies(r) { return true }`],
    ['non-call-arrow.js', `export const satisfies = r => true`],
    [
      'wrong-callee-ident.js',
      `const other = () => true
export function satisfies(r) { return other(process.version, r) }`,
    ],
    [
      'wrong-callee-member.js',
      `import semver from 'semver'
export function satisfies(r) { return semver.gte(process.version, r) }`,
    ],
    [
      'wrong-callee-iife.js',
      `export function satisfies(r) { return (() => true)(process.version, r) }`,
    ],
    [
      'wrong-callee-nested.js',
      `import semver from 'semver'
export function satisfies(r) { return a.b.satisfies(process.version, r) }`,
    ],
    [
      'wrong-arg-count.js',
      `import semver from 'semver'
export function satisfies(r) { return semver.satisfies(process.version) }`,
    ],
    [
      'wrong-arg-first.js',
      `import semver from 'semver'
export function satisfies(r) { return semver.satisfies(other.version, r) }`,
    ],
    [
      'wrong-arg-second-literal.js',
      `import semver from 'semver'
export function satisfies(r) { return semver.satisfies(process.version, '>=18') }`,
    ],
    [
      'wrong-arg-second-other.js',
      `import semver from 'semver'
export function satisfies(r) { return semver.satisfies(process.version, other) }`,
    ],
    [
      'non-wrapper-decls.js',
      `import semver from 'semver'
const { a } = 1
const b = 2
export function other(r) { return semver.satisfies(process.version, r) }`,
    ],
    [
      'not-exported-as-satisfies-decl.js',
      `import semver from 'semver'
export const other = r => semver.satisfies(process.version, r)`,
    ],
    [
      'satisfies-is-non-wrapper-other-is-wrapper.js',
      `import semver from 'semver'
const other = r => semver.satisfies(process.version, r)
export function satisfies() { return false }`,
    ],
    [
      'satisfies-wrapper-not-exported-var-or-class.ts',
      `import semver from 'semver'
const satisfies = (r: string) => semver.satisfies(process.version, r)
export class Unused {}
export const other = 1`,
    ],
    [
      'not-exported-as-satisfies-spec.js',
      `import semver from 'semver'
const other = r => semver.satisfies(process.version, r)
export { other as notSatisfies }`,
    ],
    [
      'export-all.js',
      `import semver from 'semver'
const other = r => semver.satisfies(process.version, r)
export * from './other'`,
    ],
    [
      'cjs-bad-obj-props.js',
      `const semver = require('semver')
const sat = r => semver.satisfies(process.version, r)
module.exports = { [dyn]: sat, ...rest, other: sat }`,
    ],
    [
      'cjs-bad-assignments.js',
      `const semver = require('semver')
const sat = r => semver.satisfies(process.version, r)
module.exports = sat
exports.other = sat
other.satisfies = sat
exports.satisfies = () => true
x = 1
x += 1
foo()`,
    ],
  ]

  for (const [id, src] of invalidSources) {
    assert.equal(
      isNodeVersionHelperSource(src, id),
      false,
      `expected ${id} to be rejected`,
    )
  }
})

test('createEngineGateFoldPlugin folds direct semver gates and supports nativeMagicString', async t => {
  const pkgDir = makeTempPkg(
    t,
    JSON.stringify({ engines: { node: '>=18.0.0' } }),
  )
  const plugin = createEngineGateFoldPlugin({ packageDir: pkgDir })
  const transform = plugin.transform as (
    this: unknown,
    code: string,
    id: string,
    meta?: unknown,
  ) => Promise<{ code: string; map?: string } | undefined>

  // Default option uses process.cwd() package.json (engines.node >= 26)
  const defaultPlugin = createEngineGateFoldPlugin()
  assert.equal(defaultPlugin.name, 'engine-gate-fold')

  const logs: string[] = []
  t.mock.method(console, 'info', (msg: string) => {
    logs.push(msg)
  })

  // Cheap bail: neither 'satisfies' nor 'process.version'
  assert.equal(
    await transform.call({}, 'export const x = 1', 'a.js'),
    undefined,
  )

  // Parse error
  assert.equal(
    await transform.call({}, 'const satisfies = ;', 'bad.js'),
    undefined,
  )

  // No bindings
  assert.equal(
    await transform.call({}, 'const v = process.version', 'nobind.js'),
    undefined,
  )

  // Bindings exist, but no valid gate sites
  const noSitesCode = `
    import semver from 'semver'
    import 'side-effect'
    import foo from 'other-pkg'
    import { satisfies as badPkgSat } from 'other-pkg'
    const a = 1
    const b = notReq('semver')
    const c = obj.require('semver')
    const d = require()
    const e = require('semver', 'x')
    const f = require(dyn)
    const [g] = require('semver')
    const h = require('other-pkg')
    semver.valid(process.version)
    semver(process.version, '>=16.0.0')
    semver.satisfies(process.version)
    semver.satisfies(other, '>=16.0.0')
    semver.satisfies(process.version, dyn)
    semver.gte(process.version, 'not-a-version')
    ;(() => {})()
    a.b.satisfies(process.version, '>=16.0.0')
    unknown.satisfies(process.version, '>=16.0.0')
    semver[dyn](process.version, '>=16.0.0')
    badPkgSat(process.version, '>=16.0.0')
    foo.satisfies(process.version, '>=16.0.0')
  `
  assert.equal(await transform.call({}, noSitesCode, 'nosites.js'), undefined)

  // Only partial/unparsable verdicts -> untouched
  const untouchedCode = `
    import semver from 'semver'
    export const partial = semver.satisfies(process.version, '>=20.0.0')
    export const bad = semver.satisfies(process.version, 'not-a-range')
  `
  assert.equal(
    await transform.call({}, untouchedCode, 'untouched.js'),
    undefined,
  )

  // Folds various ESM/CJS/TS semver shapes and emits JS sourcemap
  const tsCode = `
    import semver from 'semver'
    import deepSat from 'semver/functions/satisfies'
    import deepGte from 'semver/functions/gte.js'
    const { gt, lte: lteFn, valid, [comp]: dynProp, destruct: [nested], ...rest } = require('semver')
    export const s1: boolean = semver.satisfies(process.version, '>=16.7.0')
    export const s2 = semver['lt'](process.version, '18.0.0')
    export const s3 = deepSat(process.version, '>=18.0.0')
    export const s4 = deepGte(process.version, '18.0.0')
    export const s5 = gt(process.version, '17.0.0')
    export const s6 = lteFn(process.version, '17.9.9')
    export const s7 = semver.satisfies(process.version, '>=20.0.0')
  `
  const jsRes = await transform.call({}, tsCode, 'mod.ts')
  assert.ok(jsRes)
  assert.ok(jsRes.map)
  assert.match(jsRes.code, /s1: boolean = true/)
  assert.match(jsRes.code, /s2 = false/)
  assert.match(jsRes.code, /s3 = true/)
  assert.match(jsRes.code, /s4 = true/)
  assert.match(jsRes.code, /s5 = true/)
  assert.match(jsRes.code, /s6 = false/)
  assert.match(jsRes.code, /s7 = semver\.satisfies/)
  assert.equal(logs.length, 6)
  assert.match(logs[0]!, /engine-gate-fold: mod\.ts:.*→ true/)

  // Native MagicString path
  const overwrites: Array<[number, number, string]> = []
  const fakeNativeMs = {
    overwrite(start: number, end: number, content: string) {
      overwrites.push([start, end, content])
    },
  }
  const simpleCode = `import { satisfies } from 'semver'\nexport const ok = satisfies(process.version, '>=16.0.0')\n`
  const nativeRes = await transform.call({}, simpleCode, 'native.js', {
    magicString: fakeNativeMs,
  })
  assert.ok(nativeRes)
  assert.equal(nativeRes.map, undefined)
  assert.equal(nativeRes.code as unknown, fakeNativeMs)
  assert.equal(overwrites.length, 1)
  assert.equal(overwrites[0]![2], 'true')
})

test('createEngineGateFoldPlugin verifies and caches vendored helper modules', async t => {
  const pkgDir = makeTempPkg(
    t,
    JSON.stringify({ engines: { node: '>=18.0.0' } }),
  )
  const validHelperPath = path.join(pkgDir, 'node-helper.js')
  writeFileSync(
    validHelperPath,
    `const semver = require('semver')
const satisfies = range => semver.satisfies(process.version, range)
module.exports = {
  satisfies,
}`,
  )
  const fakeHelperPath = path.join(pkgDir, 'fake-helper.js')
  writeFileSync(fakeHelperPath, `module.exports = { satisfies: () => true }`)

  const plugin = createEngineGateFoldPlugin({ packageDir: pkgDir })
  const transform = plugin.transform as (
    this: unknown,
    code: string,
    id: string,
  ) => Promise<{ code: string; map?: string } | undefined>

  t.mock.method(console, 'info', () => {})

  const consumerCode = `
    const node = require('./node-helper.js')
    const { satisfies: helperSat, other: helperOther } = require('./node-helper.js')
    export const a = node.satisfies('>=16.7.0')
    export const b = helperSat('<18.0.0')
    export const c = node.satisfies('>=16.7.0', true)
    export const d = node.satisfies(dynRange)
    export const e = node('>=16.7.0')
    export const f = node.other('>=16.7.0')
  `
  const consumerId = path.join(pkgDir, 'consumer.js')

  // No resolver on context -> untouched
  assert.equal(await transform.call({}, consumerCode, consumerId), undefined)

  // Resolver throws -> untouched
  assert.equal(
    await transform.call(
      {
        resolve: async () => {
          throw new Error('boom')
        },
      },
      consumerCode,
      consumerId,
    ),
    undefined,
  )

  // Resolver returns external or null -> untouched
  assert.equal(
    await transform.call(
      { resolve: async () => ({ id: validHelperPath, external: true }) },
      consumerCode,
      consumerId,
    ),
    undefined,
  )
  assert.equal(
    await transform.call(
      { resolve: async () => null },
      consumerCode,
      consumerId,
    ),
    undefined,
  )

  // Resolver points to unreadable/virtual file -> untouched and cached as false
  const missingHelperPath = path.join(pkgDir, 'missing.js')
  assert.equal(
    await transform.call(
      { resolve: async () => ({ id: `${missingHelperPath}?v=1` }) },
      consumerCode,
      consumerId,
    ),
    undefined,
  )

  // Resolver points to unverified helper -> untouched and cached as false
  assert.equal(
    await transform.call(
      { resolve: async () => ({ id: fakeHelperPath }) },
      consumerCode,
      consumerId,
    ),
    undefined,
  )

  // Resolver points to valid helper (with query suffix) -> folds a & b, hits cache on b
  let resolveCount = 0
  const folded = await transform.call(
    {
      resolve: async () => {
        resolveCount += 1
        return { id: `${validHelperPath}?cjs` }
      },
    },
    consumerCode,
    consumerId,
  )
  assert.ok(folded)
  assert.equal(resolveCount, 2)
  assert.match(folded.code, /a = true/)
  assert.match(folded.code, /b = false/)
  assert.match(folded.code, /c = node\.satisfies\('>=16\.7\.0', true\)/)
  assert.match(folded.code, /d = node\.satisfies\(dynRange\)/)
  assert.match(folded.code, /e = node\('>=16\.7\.0'\)/)
  assert.match(folded.code, /f = node\.other\('>=16\.7\.0'\)/)
})

test('defensive AST shape guards handle malformed parser nodes', async t => {
  const pkgDir = makeTempPkg(
    t,
    JSON.stringify({ engines: { node: '>=18.0.0' } }),
  )
  const plugin = createEngineGateFoldPlugin({ packageDir: pkgDir })
  const transform = plugin.transform as (
    this: unknown,
    code: string,
    id: string,
  ) => Promise<{ code: string; map?: string } | undefined>

  const setAst = (ast: unknown): void => {
    ;(globalThis as Record<PropertyKey, unknown>)[AST_OVERRIDE_KEY] = () => ast
  }
  t.after(() => {
    delete (globalThis as Record<PropertyKey, unknown>)[AST_OVERRIDE_KEY]
  })

  // Missing Program.body in isNodeVersionHelperSource
  setAst({})
  assert.equal(isNodeVersionHelperSource('x', 'a.js'), false)

  // Missing FunctionDeclaration.body
  setAst({
    body: [
      {
        type: 'FunctionDeclaration',
        id: { type: 'Identifier', name: 'satisfies' },
        params: [{ type: 'Identifier', name: 'r' }],
      },
    ],
  })
  assert.equal(isNodeVersionHelperSource('x', 'a.js'), false)

  // Missing ExportNamedDeclaration.specifiers, MemberExpression.object, AssignmentExpression.left
  setAst({
    body: [
      {
        type: 'ImportDeclaration',
        source: { type: 'Literal', value: 'semver' },
        specifiers: [
          {
            type: 'ImportDefaultSpecifier',
            local: { type: 'Identifier', name: 'semver' },
          },
        ],
      },
      {
        type: 'FunctionDeclaration',
        id: { type: 'Identifier', name: 'satisfies' },
        params: [{ type: 'Identifier', name: 'r' }],
        body: {
          type: 'BlockStatement',
          body: [
            {
              type: 'ReturnStatement',
              argument: {
                type: 'CallExpression',
                callee: {
                  type: 'MemberExpression',
                  object: { type: 'Identifier', name: 'semver' },
                  property: { type: 'Identifier', name: 'satisfies' },
                },
                arguments: [
                  {
                    type: 'MemberExpression',
                    object: { type: 'Identifier', name: 'process' },
                    property: { type: 'Identifier', name: 'version' },
                  },
                  { type: 'Identifier', name: 'r' },
                ],
              },
            },
          ],
        },
      },
      {
        type: 'ExportNamedDeclaration',
        specifiers: 'not-an-array',
      },
      {
        type: 'ExpressionStatement',
        expression: {
          type: 'AssignmentExpression',
          operator: '=',
          left: {
            type: 'MemberExpression',
            property: { type: 'Identifier', name: 'satisfies' },
          },
          right: { type: 'Identifier', name: 'satisfies' },
        },
      },
      {
        type: 'ExpressionStatement',
        expression: {
          type: 'AssignmentExpression',
          operator: '=',
        },
      },
    ],
  })
  assert.equal(isNodeVersionHelperSource('x', 'a.js'), false)

  // Missing CallExpression.callee/arguments in transform
  setAst({
    body: [
      {
        type: 'ImportDeclaration',
        source: { type: 'Literal', value: 'semver' },
        specifiers: [
          {
            type: 'ImportDefaultSpecifier',
            local: { type: 'Identifier', name: 'semver' },
          },
        ],
      },
      {
        type: 'ExpressionStatement',
        expression: {
          type: 'CallExpression',
        },
      },
    ],
  })
  assert.equal(
    await transform.call(
      {},
      'semver.satisfies(process.version, ">=16")',
      'm.js',
    ),
    undefined,
  )
})
