import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  collectImporterDeclarations,
  collectImporterProductionRoots,
  collectLockfileCatalogEntries,
  collectProductionClosure,
  collectProductionRootsFromDeclarations,
  collectResolvedVersions,
  collectSnapshotEdges,
  isProductionDependencyKind,
  parsePnpmDepPath,
  parsePnpmDepPathKeyLine,
  parsePnpmLockfileText,
  parsePnpmNestedEntry,
  readPnpmLockfile,
  readPnpmLockfileVersion,
  resolvePnpmDepPath,
  stripPnpmPeerSuffix,
  stripYamlQuotes,
  walkDependencyClosure,
} from '../../../../.vowen/scripts/eco/pnpm-lockfile.mts'

const SAMPLE_V9_LOCKFILE = [
  "lockfileVersion: '9.0'",
  '',
  'settings:',
  '  autoInstallPeers: true',
  '',
  'catalogs:',
  '  default:',
  '    chalk:',
  '      specifier: ^5.3.0',
  '      version: 5.3.0',
  '    incomplete-no-version:',
  '      specifier: ^1.0.0',
  '',
  '  react19:',
  '    react:',
  "      specifier: '^19.0.0'",
  "      version: '19.0.0(scheduler@0.25.0)'",
  '',
  'importers:',
  '  # stray comment before importer',
  '  .:',
  '    # stray comment before kind',
  '    dependencies:',
  '      chalk:',
  '        specifier: catalog:',
  '        version: 5.3.0',
  '      gopd-alias:',
  '        specifier: npm:@scope/gopd@^1.0.0',
  "        version: '@scope/gopd@1.0.7(peer@1.0.0)'",
  '    devDependencies:',
  '      vitest:',
  '        specifier: ^2.0.0',
  '        version: 2.0.0',
  "  'packages/app':",
  '    optionalDependencies:',
  '      fsevents:',
  '        specifier: ^2.3.3',
  '        version: 2.3.3',
  '    dependencies:',
  '      unresolved-dep:',
  '        specifier: ^1.0.0',
  '',
  'packages:',
  '  chalk@5.3.0:',
  '    resolution: {integrity: sha512-abc}',
  '',
  "  '@scope/gopd@1.0.7':",
  '    resolution: {integrity: sha512-def}',
  '',
  '  fsevents@2.3.3:',
  '    resolution: {integrity: sha512-ghi}',
  '',
  '  vitest@2.0.0:',
  '    resolution: {integrity: sha512-jkl}',
  '',
  '  leaf-a@1.0.0:',
  '    resolution: {integrity: sha512-mno}',
  '',
  '  leaf-b@1.0.0:',
  '    resolution: {integrity: sha512-pqr}',
  '',
  'snapshots:',
  '  # before first snapshot key',
  '  chalk@5.3.0:',
  '    dependencies:',
  '      leaf-a: 1.0.0',
  '    devDependencies:',
  '      vitest: 2.0.0',
  '',
  "  '@scope/gopd@1.0.7(peer@1.0.0)':",
  '    optionalDependencies:',
  '      leaf-b: 1.0.0',
  '',
  "  '@scope/gopd@1.0.7(other@2.0.0)':",
  '    dependencies:',
  '      chalk: 5.3.0',
  '',
  '  leaf-a@1.0.0:',
  '    optional: true',
  '    dependencies:',
  '      chalk: 5.3.0',
  '',
  '  vitest@2.0.0: {}',
  '  trailing-section-marker:',
].join('\n')

test('scalar and dep-path helpers parse and normalize pnpm lockfile tokens', () => {
  assert.equal(isProductionDependencyKind('dependencies'), true)
  assert.equal(isProductionDependencyKind('optionalDependencies'), true)
  assert.equal(isProductionDependencyKind('devDependencies'), false)
  assert.equal(isProductionDependencyKind('peerDependencies'), false)

  assert.deepEqual(parsePnpmDepPath('foo@1.0.0'), {
    name: 'foo',
    version: '1.0.0',
  })
  assert.deepEqual(
    parsePnpmDepPath('@scope/foo@1.2.3(react@18.0.0)(@types/node@20.0.0)'),
    { name: '@scope/foo', version: '1.2.3' },
  )
  assert.equal(parsePnpmDepPath('not-a-dep-path'), undefined)

  assert.deepEqual(parsePnpmDepPathKeyLine("  '@scope/foo@1.0.0(p@1)': "), {
    name: '@scope/foo',
    version: '1.0.0',
  })
  assert.equal(parsePnpmDepPathKeyLine('    resolution: {}'), undefined)

  assert.deepEqual(parsePnpmNestedEntry("      '@scope/bar': '^2.0.0'"), {
    name: '@scope/bar',
    value: "'^2.0.0'",
  })
  assert.equal(parsePnpmNestedEntry('    dependencies:'), undefined)

  assert.equal(stripYamlQuotes("'9.0'"), '9.0')
  assert.equal(stripYamlQuotes("''"), '')
  assert.equal(stripYamlQuotes("'"), "'")
  assert.equal(stripYamlQuotes('9.0'), '9.0')

  assert.equal(stripPnpmPeerSuffix('1.0.0(peer@2.0.0)'), '1.0.0')
  assert.equal(stripPnpmPeerSuffix('1.0.0'), '1.0.0')

  assert.equal(resolvePnpmDepPath('foo', ' 1.0.0 '), 'foo@1.0.0')
  assert.equal(
    resolvePnpmDepPath('gopd', "'@scope/gopd@1.0.7(react@18.0.0)'"),
    '@scope/gopd@1.0.7',
  )
})

test('readPnpmLockfileVersion handles quoted, bare, absent, and sparse arrays', () => {
  assert.equal(readPnpmLockfileVersion(["lockfileVersion: '9.0'"]), '9.0')
  assert.equal(readPnpmLockfileVersion(['lockfileVersion: 6.0']), '6.0')
  assert.equal(readPnpmLockfileVersion(['packages:']), undefined)
  const sparse: string[] = []
  sparse.length = 1
  assert.equal(readPnpmLockfileVersion(sparse), undefined)
})

test('section collectors handle importers, catalogs, versions, snapshots, and closures', () => {
  const lines = SAMPLE_V9_LOCKFILE.split('\n')

  const versions = collectResolvedVersions(lines)
  assert.deepEqual([...(versions.get('chalk') ?? [])], ['5.3.0'])
  assert.deepEqual([...(versions.get('@scope/gopd') ?? [])], ['1.0.7'])

  // Empty/non-sectioned lines and trailing unindented section coverage
  const versionsAfterPackages = collectResolvedVersions([
    'packages:',
    '  foo@1.0.0:',
    '    resolution: {}',
    'otherRootKey:',
    '  bar@2.0.0:',
  ])
  assert.equal(versionsAfterPackages.has('foo'), true)
  assert.equal(versionsAfterPackages.has('bar'), false)

  const declarations = collectImporterDeclarations([
    ...lines,
    'importers:',
    '  extra:',
  ])
  assert.equal(declarations.length, 5)
  assert.deepEqual(declarations[0], {
    importer: '.',
    kind: 'dependencies',
    name: 'chalk',
    specifier: 'catalog:',
    version: '5.3.0',
  })
  assert.deepEqual(declarations[4], {
    importer: 'packages/app',
    kind: 'dependencies',
    name: 'unresolved-dep',
    specifier: '^1.0.0',
    version: undefined,
  })

  const roots = collectProductionRootsFromDeclarations(declarations)
  assert.deepEqual([...roots].toSorted(), [
    '@scope/gopd@1.0.7',
    'chalk@5.3.0',
    'fsevents@2.3.3',
  ])
  assert.deepEqual(collectImporterProductionRoots(lines), roots)

  const catalogs = collectLockfileCatalogEntries(lines)
  assert.deepEqual(catalogs, [
    {
      catalog: 'default',
      name: 'chalk',
      specifier: '^5.3.0',
      version: '5.3.0',
    },
    {
      catalog: 'react19',
      name: 'react',
      specifier: '^19.0.0',
      version: '19.0.0',
    },
  ])
  assert.deepEqual(collectLockfileCatalogEntries(['packages:']), [])

  const edges = collectSnapshotEdges([
    ...lines,
    'afterSnapshots:',
    '  ignored@1.0.0:',
  ])
  assert.deepEqual([...(edges.get('chalk@5.3.0') ?? [])], ['leaf-a@1.0.0'])
  assert.deepEqual([...(edges.get('@scope/gopd@1.0.7') ?? [])].toSorted(), [
    'chalk@5.3.0',
    'leaf-b@1.0.0',
  ])
  assert.deepEqual([...(edges.get('leaf-a@1.0.0') ?? [])], ['chalk@5.3.0'])

  const closure = collectProductionClosure(lines)
  assert.deepEqual([...closure].toSorted(), [
    '@scope/gopd@1.0.7',
    'chalk@5.3.0',
    'fsevents@2.3.3',
    'leaf-a@1.0.0',
    'leaf-b@1.0.0',
  ])

  // Standalone walkDependencyClosure handles cycles and missing edge keys.
  assert.deepEqual(
    [
      ...walkDependencyClosure(
        ['a@1', 'missing@1'],
        new Map([
          ['a@1', new Set(['b@1', 'a@1'])],
          ['b@1', new Set(['a@1'])],
        ]),
      ),
    ].toSorted(),
    ['a@1', 'b@1', 'missing@1'],
  )

  // Handle sparse line arrays cleanly across collectors.
  const sparseLines: string[] = []
  sparseLines.length = 1
  assert.equal(collectResolvedVersions(sparseLines).size, 0)
  assert.equal(collectImporterDeclarations(sparseLines).length, 0)
  assert.equal(collectLockfileCatalogEntries(sparseLines).length, 0)
  assert.equal(collectSnapshotEdges(sparseLines).size, 0)
})

test('parsePnpmLockfileText and readPnpmLockfile cover success and failure modes', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pnpm-lock-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  // absent
  const absentRes = readPnpmLockfile(path.join(dir, 'missing.yaml'))
  assert.equal(absentRes.ok, false)
  if (!absentRes.ok) {
    assert.equal(absentRes.problem, 'absent')
  }

  // unreadable (directory path causes readFileSync EISDIR)
  const subDir = mkdtempSync(path.join(dir, 'subdir-'))
  const unreadableRes = readPnpmLockfile(subDir)
  assert.equal(unreadableRes.ok, false)
  if (!unreadableRes.ok) {
    assert.equal(unreadableRes.problem, 'unreadable')
    assert.match(unreadableRes.reason, /EISDIR|illegal operation/i)
  }

  // unrecognized
  const invalidPath = path.join(dir, 'invalid.yaml')
  writeFileSync(invalidPath, 'hello: world\n', 'utf8')
  const invalidRes = readPnpmLockfile(invalidPath)
  assert.equal(invalidRes.ok, false)
  if (!invalidRes.ok) {
    assert.equal(invalidRes.problem, 'unrecognized')
  }

  // valid with lockfileVersion only (empty packages)
  const versionOnlyPath = path.join(dir, 'empty-v9.yaml')
  writeFileSync(versionOnlyPath, "lockfileVersion: '9.0'\r\n", 'utf8')
  const versionOnlyRes = readPnpmLockfile(versionOnlyPath)
  assert.equal(versionOnlyRes.ok, true)
  if (versionOnlyRes.ok) {
    assert.equal(versionOnlyRes.graph.lockfileVersion, '9.0')
    assert.equal(versionOnlyRes.graph.versionsByName.size, 0)
  }

  // valid with packages only (no lockfileVersion)
  const packagesOnlyPath = path.join(dir, 'packages-only.yaml')
  writeFileSync(packagesOnlyPath, 'packages:\n  foo@1.0.0:\n', 'utf8')
  const packagesOnlyRes = readPnpmLockfile(packagesOnlyPath)
  assert.equal(packagesOnlyRes.ok, true)
  if (packagesOnlyRes.ok) {
    assert.equal(packagesOnlyRes.graph.lockfileVersion, undefined)
    assert.equal(packagesOnlyRes.graph.versionsByName.has('foo'), true)
  }

  // full lockfile via readPnpmLockfile and parsePnpmLockfileText
  const fullPath = path.join(dir, 'pnpm-lock.yaml')
  writeFileSync(fullPath, SAMPLE_V9_LOCKFILE.replace(/\n/g, '\r\n'), 'utf8')
  const fullRes = readPnpmLockfile(fullPath)
  assert.equal(fullRes.ok, true)
  if (fullRes.ok) {
    assert.equal(fullRes.graph.lockfileVersion, '9.0')
    assert.equal(fullRes.graph.catalogEntries.length, 2)
    assert.equal(fullRes.graph.importerDeclarations.length, 5)
    assert.equal(fullRes.graph.productionClosure.has('leaf-a@1.0.0'), true)
    assert.equal(fullRes.graph.productionClosure.has('vitest@2.0.0'), false)
  }

  const parsed = parsePnpmLockfileText(SAMPLE_V9_LOCKFILE)
  assert.equal(parsed.lockfileVersion, '9.0')
})
