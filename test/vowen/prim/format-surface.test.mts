import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { formatHuman, formatJson } from '../../../packages/prim/src/format.mts'
import {
  capitalize,
  collectNamespacePrimordials,
  deriveNodeBootstrapSurface,
  loadPrimordialsSurface,
  parseExports,
  readSurfaceSources,
  surfaceFiles,
} from '../../../packages/prim/src/surface.mts'

function fixture(t: { after: (fn: () => void) => void }) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-prim-surface-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test('human reports distinguish empty modes and preserve their explanations', () => {
  assert.equal(
    formatHuman([], { mode: 'gaps', targetName: 'example' }),
    'example: surface complete — no gaps.',
  )
  assert.equal(
    formatHuman([], { mode: 'coverage', targetName: 'example' }),
    "example: no migration candidates found. (Either everything's already migrated, or the audited build doesn't exercise built-ins outside of vendored code.)",
  )
  assert.equal(
    formatHuman([], { mode: 'audit', targetName: 'example' }),
    'example: nothing to report.',
  )
})

test('human reports rank groups, distinguish actions, pluralize counts, and limit samples', () => {
  function findings(primordial: string, kind: string, count: number) {
    return Array.from({ length: count }, (_, index) => ({
      primordial,
      kind,
      file: `src/${primordial}-${index}.mts`,
      line: index + 1,
      pattern: `site-${index}`,
    }))
  }
  const output = formatHuman(
    [
      ...findings('MathTrunc', 'gap', 1),
      ...findings('ObjectKeys', 'covered', 5),
      ...findings('TypeErrorCtor', 'redeclaration', 2),
      ...findings('ArrayPrototypeAt', 'gap', 2),
      ...findings('JSONParse', 'redeclaration', 1),
    ],
    { mode: 'audit', targetName: 'example' },
  )
  assert.equal(
    output,
    [
      'example (audit): 11 site(s) → 5 distinct primordial(s)',
      '',
      'replace 5× with `ObjectKeys`',
      '    src/ObjectKeys-0.mts:1  site-0',
      '    src/ObjectKeys-1.mts:2  site-1',
      '    src/ObjectKeys-2.mts:3  site-2',
      '    … and 2 more',
      '',
      'import `TypeErrorCtor` from `./primordials` (2 local redeclarations — drop the local alias)',
      '    src/TypeErrorCtor-0.mts:1  site-0',
      '    src/TypeErrorCtor-1.mts:2  site-1',
      '',
      'add `ArrayPrototypeAt` to utilities/src/primordials.ts (2 call sites)',
      '    src/ArrayPrototypeAt-0.mts:1  site-0',
      '    src/ArrayPrototypeAt-1.mts:2  site-1',
      '',
      'add `MathTrunc` to utilities/src/primordials.ts (1 call site)',
      '    src/MathTrunc-0.mts:1  site-0',
      '',
      'import `JSONParse` from `./primordials` (1 local redeclaration — drop the local alias)',
      '    src/JSONParse-0.mts:1  site-0',
    ].join('\n'),
  )
  const payload = {
    package: '😀',
    findings: [{ name: 'ObjectKeys', sites: 2 }],
  }
  assert.deepEqual(JSON.parse(formatJson(payload)), payload)
})

test('surface parsing retains named declarations, aliases, and nested destructured bindings', t => {
  const root = fixture(t)
  const files = {
    'a.mjs':
      'const local = 1; export { local as ObjectKeys, local as "string-name" }; export const { source: renamed, nested: { deep }, ...rest } = { source: 1, nested: { deep: 2 } }; export const [first, , third = 3, ...tail] = [1, 2, 3]; export function helper() {}; export class Box {}; export default 9;',
    'b.mts':
      'export type Missing = string; export const typed: number = 1; const privateValue = 2; export { privateValue as renamedTyped };',
    'empty.mjs': 'export const {} = {}; export const [] = [];',
  }
  for (const [name, source] of Object.entries(files)) {
    writeFileSync(path.join(root, name), source)
  }
  writeFileSync(
    path.join(root, 'ignored.d.ts'),
    'not valid JavaScript or TypeScript',
  )
  writeFileSync(path.join(root, 'README.md'), 'not a source leaf')
  mkdirSync(path.join(root, 'nested.mjs'))
  writeFileSync(
    path.join(root, 'nested.mjs/hidden.mjs'),
    'export const Hidden = 1',
  )
  assert.deepEqual(
    surfaceFiles(root).map(file => path.basename(file)),
    ['a.mjs', 'b.mts', 'empty.mjs'],
  )
  const result = parseExports(root)
  assert.deepEqual(
    [...result.exports].toSorted(),
    [
      'Box',
      'ObjectKeys',
      'deep',
      'first',
      'helper',
      'renamed',
      'renamedTyped',
      'rest',
      'string-name',
      'tail',
      'third',
      'typed',
    ].toSorted(),
  )
  assert.equal(result.nullable.size, 0)
  assert.equal(result.exportToLeaf.get('ObjectKeys'), 'a.mjs')
  assert.equal(result.exportToLeaf.get('typed'), 'b.mts')
  const leaves = new Map([['Preserved', 'manual.mjs']])
  assert.equal(
    readSurfaceSources(root, leaves),
    Object.values(files).join('\n'),
  )
  assert.equal(leaves.get('Preserved'), 'manual.mjs')
  assert.equal(leaves.get('renamedTyped'), 'b.mts')
  assert.deepEqual(
    [...parseExports(path.join(root, 'b.mts')).exports].toSorted(),
    ['renamedTyped', 'typed'],
  )
})

test('surface resolution uses copied helpers and refuses missing or escaping explicit sources', t => {
  const root = fixture(t)
  assert.throws(
    () => loadPrimordialsSurface(root),
    /No local primordial surface/,
  )
  assert.throws(
    () => loadPrimordialsSurface(root, 'missing.mjs'),
    /unavailable or external/,
  )
  const local = path.join(root, '.vowen/scripts/lib/primordials')
  mkdirSync(local, { recursive: true })
  writeFileSync(
    path.join(local, 'object.mjs'),
    'export const ObjectKeys = Object.keys',
  )
  const copied = loadPrimordialsSurface(root)
  assert.equal(copied.source, local)
  assert.deepEqual([...copied.exports], ['ObjectKeys'])
  assert.equal(
    loadPrimordialsSurface(root, '.vowen/scripts/lib/primordials/object.mjs')
      .source,
    path.join(local, 'object.mjs'),
  )
  const outside = path.join(root, 'outside')
  mkdirSync(outside)
  const externalFile = path.join(outside, 'external.mjs')
  writeFileSync(externalFile, 'export const External = 1')
  const contained = path.join(root, 'contained')
  mkdirSync(contained)
  symlinkSync(externalFile, path.join(contained, 'escaped.mjs'))
  assert.throws(() => surfaceFiles(contained), /escapes its source directory/)
  assert.throws(
    () => loadPrimordialsSurface(contained, '../outside/external.mjs'),
    /unavailable or external/,
  )
  writeFileSync(path.join(root, 'broken.mjs'), 'export const =')
  assert.throws(() => parseExports(path.join(root, 'broken.mjs')))
})

test('bootstrap surfaces include reflected static, prototype, and safe wrapper names', t => {
  assert.equal(capitalize(''), '')
  assert.equal(capitalize('math'), 'Math')
  assert.equal(capitalize('éclair'), 'Éclair')
  const namespaces = new Set<string>()
  collectNamespacePrimordials(namespaces)
  for (const name of [
    'JSONParse',
    'MathCeil',
    'MathPI',
    'ReflectApply',
    'ProxyRevocable',
  ]) {
    assert.ok(namespaces.has(name), name)
  }
  const surface = deriveNodeBootstrapSurface()
  for (const name of [
    'Array',
    'ArrayIsArray',
    'ArrayPrototypeMap',
    'ObjectKeys',
    'SafeMap',
    'SafePromiseAll',
    'SafePromiseRace',
    'uncurryThis',
    'makeSafe',
    'globalThis',
  ]) {
    assert.ok(surface.has(name), name)
  }
  assert.equal(surface.has('ArrayPrototypeConstructor'), false)
  const root = fixture(t)
  const bootstrap = path.join(root, 'per_context/bootstrap-surface.mjs')
  mkdirSync(path.dirname(bootstrap))
  writeFileSync(bootstrap, 'export const LocalHelper = 1')
  const parsed = parseExports(bootstrap)
  assert.ok(parsed.exports.has('LocalHelper'))
  assert.ok(parsed.exports.has('ArrayPrototypeMap'))
  assert.equal(parsed.exportToLeaf.get('LocalHelper'), 'bootstrap-surface.mjs')
})

test('reflection tolerates unavailable globals and never executes namespace accessors', () => {
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `
    import assert from 'node:assert/strict';
    const surface = await import(process.argv[1]);
    Object.defineProperty(globalThis, 'Atomics', { value: undefined, configurable: true });
    Object.defineProperty(globalThis, 'WeakRef', { value: undefined, configurable: true });
    let reads = 0;
    Object.defineProperty(Math, 'fixtureAccessor', { get() { reads++; throw new Error('accessor executed'); }, configurable: true });
    Object.defineProperty(Math, 'constructor', { value: function FixtureConstructor() {}, configurable: true });
    Object.defineProperty(Math, 'prototype', { value: {}, configurable: true });
    const names = surface.deriveNodeBootstrapSurface();
    assert.equal(names.has('WeakRef'), false);
    assert.equal(names.has('AtomicsAdd'), false);
    assert.equal(names.has('MathFixtureAccessor'), false);
    assert.equal(names.has('MathConstructor'), false);
    assert.equal(names.has('MathPrototype'), false);
    assert.equal(reads, 0);
  `,
      new URL('../../../packages/prim/src/surface.mts', import.meta.url).href,
    ],
    { encoding: 'utf8', timeout: 30_000 },
  )
  assert.equal(result.status, 0, result.stderr + result.stdout)
})
