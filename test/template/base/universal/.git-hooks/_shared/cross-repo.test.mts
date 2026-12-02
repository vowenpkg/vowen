import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import {
  analyzeCrossRepositoryPaths,
  scanRepositoryReferences,
} from '../../../../../../template/base/universal/.git-hooks/_shared/cross-repo.mts'

function setupRepo(
  t: { after: (fn: () => void) => void },
  prefix = 'vowen-cross-repo-',
): { workspace: string; root: string; outside: string } {
  const workspace = mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const root = path.join(workspace, 'repo')
  const outside = path.join(workspace, 'outside')
  mkdirSync(path.join(root, '.git'), { recursive: true })
  mkdirSync(path.join(root, 'src'), { recursive: true })
  mkdirSync(outside, { recursive: true })
  writeFileSync(path.join(outside, 'secret.txt'), 'secret', 'utf8')
  return { workspace, root, outside }
}

test('analyzeCrossRepositoryPaths detects escaping imports, requires, and fs reads', t => {
  const { root } = setupRepo(t)
  const file = path.join(root, 'src/entry.mts')

  const source = [
    'import "../outside-import.mts"',
    'import { a } from "../../outside/secret.txt"',
    'export * from "../../outside/all.mts"',
    'export const local = 1',
    'const dyn = import("../../outside/dyn.mts")',
    'const r = require("../../outside/req.cjs")',
    'const s = fs.readFileSync("../outside/read.txt")',
    'const bare = readFile("../outside/bare.txt")',
    'const emptyRead = readFileSync()',
    'const okMod = require("node:fs")',
    'const okNodeModules = require("../node_modules/pkg/index.js")',
    'const okKernel = fs.readFileSync("/proc/cpuinfo")',
    'const okPlaceholder = fs.readFileSync("file:///REPO/data.txt")',
    'const customOk = custom.readFileSync("../../outside/ignored.txt")',
    'const okWrite = fs.writeFileSync("../../outside/ignored.txt", "")',
    'const okInside = fs.readFileSync("./src/local.txt")',
  ].join('\n')

  const analysis = analyzeCrossRepositoryPaths(source, file, { root })
  assert.deepEqual(analysis.unproven, [])
  assert.deepEqual(
    analysis.hits.map(hit => [hit.lineNumber, hit.matched]),
    [
      [2, '../../outside/secret.txt'],
      [3, '../../outside/all.mts'],
      [5, '../../outside/dyn.mts'],
      [6, '../../outside/req.cjs'],
      [7, '../outside/read.txt'],
      [8, '../outside/bare.txt'],
    ],
  )
})

test('analyzeCrossRepositoryPaths tracks bindings, mutations, params, and unproven expressions', t => {
  const { root } = setupRepo(t)
  const file = path.join(root, 'src/bindings.mts')

  const source = [
    'const outDir = "../outside"',
    'let reassigned = "./safe"',
    'reassigned = "../outside"',
    'let counter = 0',
    'counter++',
    'var dup = "./a"',
    'var dup = "./b"',
    'const { destructured } = { destructured: "./a" }',
    'function fn(param, { nested }) { return readFileSync(param); }',
    'const arrow = p => readFileSync(p)',
    'readFileSync(outDir + "/x.txt")',
    'readFileSync(reassigned); readFileSync(counter)',
    'readFileSync(dup)',
  ].join('\n')

  const analysis = analyzeCrossRepositoryPaths(source, file, { root })
  assert.deepEqual(
    analysis.hits.map(hit => [hit.lineNumber, hit.matched]),
    [[11, '../outside/x.txt']],
  )
  assert.deepEqual(analysis.unproven, [9, 10, 12, 13])
})

test('analyzeCrossRepositoryPaths handles symlinked files, template composition layers, and symlinks outside root', t => {
  const { workspace, root, outside } = setupRepo(t)

  // Template composition layer where root !== physicalRoot.
  const manifestDir = path.join(root, 'scripts/repo/commit-sync/manifest')
  mkdirSync(manifestDir, { recursive: true })
  writeFileSync(
    path.join(manifestDir, 'bundle.json'),
    JSON.stringify({ mirror: [{ path: 'src', type: 'dir' }] }),
  )
  writeFileSync(
    path.join(manifestDir, 'vowen-files.json'),
    JSON.stringify({ files: { 'entry.mts': {} } }),
  )

  const layerRoot = path.join(root, 'template/base/universal')
  mkdirSync(path.join(layerRoot, 'src'), { recursive: true })
  const layerRootFile = path.join(layerRoot, 'entry.mts')
  const layerSubFile = path.join(layerRoot, 'src/sub.mts')

  const layerRootAnalysis = analyzeCrossRepositoryPaths(
    'import "./src/ok.mts"\nimport "../outside.mts"\n',
    layerRootFile,
    { root },
  )
  assert.deepEqual(
    layerRootAnalysis.hits.map(hit => [hit.lineNumber, hit.matched]),
    [[2, '../outside.mts']],
  )

  const layerSubAnalysis = analyzeCrossRepositoryPaths(
    'const inPhysical = require("../../../scripts/repo/commit-sync/manifest/bundle.json")\nconst esc = require("../../../../../outside/secret.txt")\n',
    layerSubFile,
    { root },
  )
  assert.deepEqual(
    layerSubAnalysis.hits.map(hit => [hit.lineNumber, hit.matched]),
    [[2, '../../../../../outside/secret.txt']],
  )

  // Symlink escaping outside root when root === physicalRoot.
  const linkPath = path.join(root, 'src/escape-link')
  symlinkSync(outside, linkPath)
  const symlinkAnalysis = analyzeCrossRepositoryPaths(
    'fs.readFileSync("./src/escape-link/secret.txt")',
    path.join(root, 'src/use-link.mts'),
    { root },
  )
  assert.equal(symlinkAnalysis.hits.length, 1)

  // scanRepositoryReferences without explicit options.root and with no .git ancestor.
  const orphanDir = path.join(workspace, 'orphan')
  mkdirSync(orphanDir, { recursive: true })
  const orphanFile = path.join(orphanDir, 'standalone.mts')
  const orphanHits = scanRepositoryReferences(
    'import "../outside/secret.txt"\n',
    orphanFile,
  )
  assert.equal(orphanHits.length, 1)
})

test('analyzeCrossRepositoryPaths handles manifests, unparseable non-JS files, and empty inputs', t => {
  const { root } = setupRepo(t)

  const jsonHits = analyzeCrossRepositoryPaths(
    [
      '{',
      '  # comment ignored: "file:../outside"',
      '  "dep": "file:../outside/pkg",',
      '  "lnk": "link:/outside/pkg",',
      '  "rel": "../outside/rel.json",',
      '  "win": "C:/outside/win.json",',
      '  "placeholder": "file:///REPO/local"',
      '}',
    ].join('\n'),
    path.join(root, 'package.json'),
    { root },
  )
  assert.deepEqual(
    jsonHits.hits.map(hit => [hit.lineNumber, hit.matched]),
    [
      [3, 'file:../outside/pkg'],
      [4, 'link:/outside/pkg'],
      [5, '../outside/rel.json'],
      [6, 'C:/outside/win.json'],
    ],
  )

  const gitmodulesHits = analyzeCrossRepositoryPaths(
    '[submodule "ext"]\n\turl = "../outside/sub"\n',
    path.join(root, '.gitmodules'),
    { root },
  )
  assert.deepEqual(
    gitmodulesHits.hits.map(hit => [hit.lineNumber, hit.matched]),
    [[2, '../outside/sub']],
  )

  const unparseable = analyzeCrossRepositoryPaths(
    'not valid javascript @@@',
    path.join(root, 'notes.md'),
    { root },
  )
  assert.deepEqual(unparseable, { hits: [], unproven: [1] })

  const blank = analyzeCrossRepositoryPaths(
    '   \n  ',
    path.join(root, 'notes.md'),
    { root },
  )
  assert.deepEqual(blank, { hits: [], unproven: [] })
})

test('analyzeCrossRepositoryPaths exercises AST cache hits, eviction, and large-source bypass', t => {
  const { root } = setupRepo(t)
  const file = path.join(root, 'src/cache.mts')

  const repeated = 'import "../../outside/repeated.mts"\n'
  assert.equal(
    analyzeCrossRepositoryPaths(repeated, file, { root }).hits.length,
    1,
  )
  assert.equal(
    analyzeCrossRepositoryPaths(repeated, file, { root }).hits.length,
    1,
  )

  for (let i = 0; i < 34; i += 1) {
    const res = analyzeCrossRepositoryPaths(`const v${i} = ${i}\n`, file, {
      root,
    })
    assert.equal(res.hits.length, 0)
  }

  const huge = `${' '.repeat(262_150)}import "../../outside/huge.mts"\n`
  const hugeResult = analyzeCrossRepositoryPaths(huge, file, { root })
  assert.equal(hugeResult.hits.length, 1)
})
