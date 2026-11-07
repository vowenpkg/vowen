import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  detectImportCycles,
  extractImports,
  formatValidationReport,
  getOutgoingEdges,
  isRelativeSpecifier,
  nodeAbsForKey,
  nodeKey,
  shortenForReport,
  stripExt,
  validateRewrites,
} from '../../catalog/cli/prim/src/validate.mts'

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-prim-graph-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

function rewrite(root, name, newSource) {
  return { absPath: path.join(root, name), relPath: name, newSource }
}

test('import extraction reads declarations and reexports while ignoring dynamic imports and literal text', () => {
  assert.deepEqual(
    extractImports(
      `
    import fs from 'node:fs'; import './side.mjs';
    export { value } from './values.mjs'; export * from '../other.mjs';
    const text = "import './fake.mjs'"; import('./dynamic.mjs'); export const answer = 42;
  `,
      '/tmp/entry.mjs',
    ),
    ['node:fs', './side.mjs', './values.mjs', '../other.mjs'],
  )
  assert.deepEqual(
    extractImports(
      "import type { Value } from './types.mts'; const answer: number = 42; export * from './leaf.mts'",
      '/tmp/entry.mts',
    ),
    ['./leaf.mts'],
  )
  assert.throws(() => extractImports('export const =', '/tmp/invalid.mjs'))
  assert.equal(isRelativeSpecifier('./leaf'), true)
  assert.equal(isRelativeSpecifier('../leaf'), true)
  assert.equal(isRelativeSpecifier('node:fs'), false)
  assert.equal(isRelativeSpecifier('package/leaf'), false)
})

test('edge lookup prefers planned source, caches results, and tolerates missing or malformed dependencies', t => {
  const root = fixture(t)
  const file = path.join(root, 'entry.mjs')
  writeFileSync(file, "import './disk.mjs'")
  const key = nodeKey(file)
  const planned = rewrite(
    root,
    'entry.mjs',
    "import './planned.mjs'; import 'node:fs'; export * from '../outside.mjs'",
  )
  const cache = new Map()
  const edges = getOutgoingEdges(key, file, new Map([[key, planned]]), cache)
  assert.deepEqual(edges, [
    nodeKey(path.join(root, 'planned.mjs')),
    nodeKey(path.join(root, '../outside.mjs')),
  ])
  assert.equal(getOutgoingEdges(key, file, new Map(), cache), edges)
  assert.deepEqual(getOutgoingEdges(key, file, new Map(), new Map()), [
    nodeKey(path.join(root, 'disk.mjs')),
  ])
  assert.deepEqual(
    getOutgoingEdges(
      'missing',
      path.join(root, 'absent.mjs'),
      new Map(),
      new Map(),
    ),
    [],
  )
  writeFileSync(file, 'export const =')
  assert.deepEqual(getOutgoingEdges(key, file, new Map(), new Map()), [])
})

test('cycle validation follows actual sibling files and uses planned replacements before disk contents', t => {
  const root = fixture(t)
  const a = rewrite(root, 'a.mjs', "import './b.mjs'")
  writeFileSync(path.join(root, 'b.mjs'), "import './a.mjs'")
  const findings = detectImportCycles([a])
  assert.equal(findings.length, 1)
  assert.equal(findings[0].kind, 'cycle')
  assert.equal(findings[0].file, 'a.mjs')
  assert.equal(
    findings[0].detail,
    `cycle path: ${shortenForReport(nodeKey(a.absPath))} → ${shortenForReport(nodeKey(path.join(root, 'b.mjs')))} → ${shortenForReport(nodeKey(a.absPath))}`,
  )
  assert.deepEqual(
    detectImportCycles([a, rewrite(root, 'b.mjs', 'export const safe = true')]),
    [],
  )
  assert.deepEqual(detectImportCycles([]), [])
})

test('not-yet-written TypeScript plans retain their parse context throughout cycle traversal', t => {
  const root = fixture(t)
  const plans = [
    rewrite(root, 'a.mts', "import './b.mts'; export const value: number = 1"),
    rewrite(root, 'b.mts', "import './a.mts'; export const value: number = 2"),
  ]
  assert.deepEqual(
    detectImportCycles(plans).map(f => [f.kind, f.file]),
    [
      ['cycle', 'a.mts'],
      ['cycle', 'b.mts'],
    ],
  )
})

test('acyclic diamond graphs reuse leaves and report only the closed portion of a reachable cycle', t => {
  const root = fixture(t)
  const plans = [
    rewrite(root, 'a.mjs', "import './b.mjs'; import './c.mjs'"),
    rewrite(root, 'b.mjs', "import './leaf.mjs'"),
    rewrite(root, 'c.mjs', "import './leaf.mjs'"),
    rewrite(root, 'leaf.mjs', 'export const value = 1'),
  ]
  assert.deepEqual(detectImportCycles(plans), [])
  const cycle = detectImportCycles([
    plans[0],
    rewrite(root, 'b.mjs', "import './c.mjs'"),
    rewrite(root, 'c.mjs', "import './b.mjs'"),
  ])
  assert.equal(cycle.length, 3)
  const b = shortenForReport(nodeKey(path.join(root, 'b.mjs')))
  const c = shortenForReport(nodeKey(path.join(root, 'c.mjs')))
  assert.equal(cycle[0].detail, `cycle path: ${b} → ${c} → ${b}`)
})

test('batch validation identifies protected roots, invalid output and self imports before reporting remediation', t => {
  const root = fixture(t)
  const plans = [
    rewrite(root, 'primordials/object.mts', 'export const x = 1'),
    rewrite(root, 'broken.mjs', 'export const ='),
    rewrite(root, 'self.mjs', "import './self'; import 'node:fs'"),
  ]
  const findings = validateRewrites(plans, {
    primordialsRoot: path.join(root, 'primordials'),
  })
  assert.deepEqual(
    findings.map(f => [f.kind, f.file]),
    [
      ['inside-primordials-root', 'primordials/object.mts'],
      ['unparseable', 'broken.mjs'],
      ['self-import', 'self.mjs'],
      ['cycle', 'self.mjs'],
    ],
  )
  assert.ok(
    findings.every(f => typeof f.detail === 'string' && f.detail.length > 0),
  )
  assert.equal(formatValidationReport([]), '')
  const report = formatValidationReport([
    { kind: 'unparseable', file: 'bad.mjs', message: 'invalid output' },
  ])
  assert.ok(report.includes('[unparseable] bad.mjs\n    invalid output'))
  assert.ok(report.includes('No files were modified.'))
  assert.deepEqual(
    validateRewrites([
      rewrite(root, 'safe.mjs', "import 'node:fs'; export const value = 1"),
    ]),
    [],
  )
})

test('node identities preserve planned extension hints and probe existing sibling modules', t => {
  const root = fixture(t)
  const file = path.join(root, 'leaf.mjs')
  const key = nodeKey(file)
  assert.equal(nodeAbsForKey(key, file), file)
  writeFileSync(file, 'export const value = 1')
  assert.equal(nodeAbsForKey(key, key), file)
  assert.equal(nodeAbsForKey(key, path.join(root, 'other.mjs')), file)
  assert.equal(
    nodeAbsForKey(path.join(root, 'missing'), ''),
    path.join(root, 'missing'),
  )
  assert.equal(nodeKey('C:\\project\\leaf.mts'), 'C:/project/leaf')
  assert.equal(stripExt('leaf.unknown'), 'leaf.unknown')
  assert.equal(stripExt('leaf.tsx'), 'leaf')
  assert.equal(shortenForReport('leaf'), 'leaf')
  assert.equal(shortenForReport('parent/leaf'), 'parent/leaf')
})
