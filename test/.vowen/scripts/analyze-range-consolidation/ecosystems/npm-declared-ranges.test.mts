import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  PNPM_CATALOG_PREFIX,
  PNPM_DEFAULT_CATALOG,
  collectPnpmCatalogSpecifiers,
  collectPnpmOverriddenNames,
  collectPnpmOverrideEntries,
  collectPnpmPeerRanges,
  findPnpmInstalledManifest,
  parseNpmAliasSpecifier,
  parsePnpmOverrideKey,
  parsePnpmOverrideKeyName,
  readPnpmManifestDeclaredRange,
  readPnpmVirtualStoreEntries,
  reduceNpmSpecifier,
  resolveNpmDeclaredRange,
} from '../../../../../.vowen/scripts/analyze-range-consolidation/ecosystems/npm-declared-ranges.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-declared-ranges-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

test('collectPnpmCatalogSpecifiers parses catalogs and stops at next top-level key', () => {
  const lines = [
    "lockfileVersion: '9.0'",
    '',
    'catalogs:',
    '  # stray comment before first catalog',
    '  default:',
    '    lodash:',
    "      specifier: '^4.17.21'",
    '      version: 4.17.21',
    "    '@scope/pkg':",
    '      specifier: ^1.2.3',
    '      version: 1.2.3',
    "  'react18':",
    '    react:',
    "      specifier: '18.3.1'",
    '      version: 18.3.1',
    '    orphan-no-specifier:',
    '      version: 1.0.0',
    '  empty-catalog:',
    'importers:',
    '  .:',
    '    dependencies:',
    '      lodash:',
    '        specifier: ^4.17.21',
    '        version: 4.17.21',
  ]

  const catalogs = collectPnpmCatalogSpecifiers(lines)
  assert.equal(catalogs.size, 3)
  assert.equal(catalogs.get(PNPM_DEFAULT_CATALOG)?.get('lodash'), '^4.17.21')
  assert.equal(catalogs.get(PNPM_DEFAULT_CATALOG)?.get('@scope/pkg'), '^1.2.3')
  assert.equal(catalogs.get('react18')?.get('react'), '18.3.1')
  assert.equal(catalogs.get('react18')?.get('orphan-no-specifier'), undefined)
  assert.equal(catalogs.get('empty-catalog')?.size, 0)
})

test('collectPnpmCatalogSpecifiers handles specifier before entry and sparse/trailing lines', () => {
  const lines = [
    'catalogs:',
    '  default:',
    '      specifier: ^9.9.9',
    '    valid:',
    '      specifier: ~2.0.0',
  ]
  const sparse = [...lines]
  // Exercise `lines[i] ?? ''` fallback if an element is undefined
  ;(sparse as Array<string | undefined>).push(undefined)
  const catalogs = collectPnpmCatalogSpecifiers(sparse as string[])
  assert.equal(catalogs.get('default')?.size, 1)
  assert.equal(catalogs.get('default')?.get('valid'), '~2.0.0')
})

test('parsePnpmOverrideKey and parsePnpmOverrideKeyName handle scoped, ranged, and invalid keys', () => {
  assert.deepEqual(parsePnpmOverrideKey('lodash'), {
    name: 'lodash',
    scopeRange: undefined,
  })
  assert.deepEqual(parsePnpmOverrideKey('semver@>=5.0.0 <7.6.0'), {
    name: 'semver',
    scopeRange: '>=5.0.0 <7.6.0',
  })
  assert.deepEqual(parsePnpmOverrideKey('@scope/pkg'), {
    name: '@scope/pkg',
    scopeRange: undefined,
  })
  assert.deepEqual(parsePnpmOverrideKey('@scope/pkg@^1.0.0'), {
    name: '@scope/pkg',
    scopeRange: '^1.0.0',
  })
  assert.equal(parsePnpmOverrideKey(''), undefined)
  assert.equal(parsePnpmOverrideKey('@invalid'), undefined)
  assert.equal(parsePnpmOverrideKey('foo@'), undefined)

  assert.equal(parsePnpmOverrideKeyName('semver@^7.0.0'), 'semver')
  assert.equal(parsePnpmOverrideKeyName('@invalid'), undefined)
})

test('collectPnpmOverrideEntries and collectPnpmOverriddenNames parse overrides block', () => {
  const lines = [
    "lockfileVersion: '9.0'",
    'overrides:',
    '  # comment ignored',
    '  lodash: 4.17.21',
    "  'semver@>=5.0.0 <7.6.0': '7.6.0'",
    "  '@scope/pkg': 'npm:@scope/alt@2.0.0'",
    '  @malformed: 1.0.0',
    'catalogs:',
    '  default:',
  ]

  const entries = collectPnpmOverrideEntries(lines)
  assert.equal(entries.get('lodash'), '4.17.21')
  assert.equal(entries.get('semver@>=5.0.0 <7.6.0'), '7.6.0')
  assert.equal(entries.get('@scope/pkg'), 'npm:@scope/alt@2.0.0')
  assert.equal(entries.get('@malformed'), '1.0.0')

  const names = collectPnpmOverriddenNames(lines)
  assert.deepEqual([...names].toSorted(), ['@scope/pkg', 'lodash', 'semver'])
})

test('collectPnpmPeerRanges collects peerDependencies per depPath and ignores other blocks', () => {
  const lines = [
    'importers:',
    '  .:',
    'packages:',
    '  # line before any depPath',
    '      peer-before-pkg: ^1.0.0',
    '  foo@1.0.0:',
    '    resolution: {integrity: sha512-abc}',
    '    peerDependencies:',
    "      react: '^18.0.0'",
    '      react-dom: ^18.0.0',
    '    dependencies:',
    '      not-a-peer: ^1.0.0',
    "  '@scope/bar@2.0.0(react@18.3.1)':",
    '    peerDependencies:',
    '      react: ">=18"',
    'snapshots:',
    '  foo@1.0.0:',
  ]

  const peers = collectPnpmPeerRanges(lines)
  assert.equal(peers.size, 2)
  assert.equal(peers.get('foo@1.0.0')?.get('react'), '^18.0.0')
  assert.equal(peers.get('foo@1.0.0')?.get('react-dom'), '^18.0.0')
  assert.equal(peers.get('foo@1.0.0')?.get('not-a-peer'), undefined)
  assert.equal(peers.get('@scope/bar@2.0.0')?.get('react'), '">=18"')
})

test('parseNpmAliasSpecifier and reduceNpmSpecifier handle aliases, locations, empty, and ranges', () => {
  assert.deepEqual(parseNpmAliasSpecifier('npm:@scope/gopd@1.0.7'), {
    name: '@scope/gopd',
    range: '1.0.7',
  })
  assert.deepEqual(parseNpmAliasSpecifier('npm:gopd@^1.0.0'), {
    name: 'gopd',
    range: '^1.0.0',
  })
  assert.equal(parseNpmAliasSpecifier('^1.0.0'), undefined)

  assert.deepEqual(reduceNpmSpecifier('npm:gopd@^1.0.0'), {
    range: '^1.0.0',
    unreadableReason: undefined,
  })
  for (const prefix of [
    'file:../local',
    'git+https://example.com/repo.git',
    'git://example.com/repo.git',
    'http://example.com/pkg.tgz',
    'https://example.com/pkg.tgz',
    'link:../pkg',
    'portal:../pkg',
    'workspace:*',
  ]) {
    const res = reduceNpmSpecifier(prefix)
    assert.equal(res.range, undefined)
    assert.match(
      res.unreadableReason ?? '',
      /names a location, not a registry range/,
    )
  }
  assert.deepEqual(reduceNpmSpecifier(''), {
    range: undefined,
    unreadableReason: 'the specifier is empty',
  })
  assert.deepEqual(reduceNpmSpecifier('^2.3.4'), {
    range: '^2.3.4',
    unreadableReason: undefined,
  })
})

test('resolveNpmDeclaredRange resolves direct, catalog, missing catalog, and undefined specifiers', () => {
  const catalogs = collectPnpmCatalogSpecifiers([
    'catalogs:',
    '  default:',
    '    lodash:',
    '      specifier: ^4.17.21',
    '  tools:',
    '    esbuild:',
    '      specifier: npm:esbuild-wasm@^0.24.0',
    '    localpkg:',
    '      specifier: link:../localpkg',
  ])

  assert.deepEqual(
    resolveNpmDeclaredRange({
      catalogs,
      name: 'lodash',
      specifier: undefined,
    }),
    {
      range: undefined,
      source: 'pnpm-lock.yaml importers',
      unreadableReason: 'the lockfile records no specifier for the declaration',
    },
  )

  assert.deepEqual(
    resolveNpmDeclaredRange({
      catalogs,
      name: 'lodash',
      specifier: PNPM_CATALOG_PREFIX,
    }),
    {
      range: '^4.17.21',
      source: 'pnpm-lock.yaml catalogs.default.lodash.specifier',
      unreadableReason: undefined,
    },
  )

  assert.deepEqual(
    resolveNpmDeclaredRange({
      catalogs,
      name: 'esbuild',
      specifier: `${PNPM_CATALOG_PREFIX}tools`,
    }),
    {
      range: '^0.24.0',
      source: 'pnpm-lock.yaml catalogs.tools.esbuild.specifier',
      unreadableReason: undefined,
    },
  )

  assert.deepEqual(
    resolveNpmDeclaredRange({
      catalogs,
      name: 'localpkg',
      specifier: `${PNPM_CATALOG_PREFIX}tools`,
    }),
    {
      range: undefined,
      source: 'pnpm-lock.yaml catalogs.tools.localpkg.specifier',
      unreadableReason:
        'a `link:` specifier names a location, not a registry range',
    },
  )

  assert.deepEqual(
    resolveNpmDeclaredRange({
      catalogs,
      name: 'missing',
      specifier: `${PNPM_CATALOG_PREFIX}tools`,
    }),
    {
      range: undefined,
      source: 'pnpm-lock.yaml catalogs.tools.missing.specifier',
      unreadableReason: 'catalog `tools` has no entry for missing',
    },
  )

  assert.deepEqual(
    resolveNpmDeclaredRange({
      catalogs,
      name: 'missing',
      specifier: `${PNPM_CATALOG_PREFIX}nonexistent`,
    }),
    {
      range: undefined,
      source: 'pnpm-lock.yaml catalogs.nonexistent.missing.specifier',
      unreadableReason: 'catalog `nonexistent` has no entry for missing',
    },
  )

  assert.deepEqual(
    resolveNpmDeclaredRange({
      catalogs,
      name: 'zod',
      specifier: '^3.23.0',
    }),
    {
      range: '^3.23.0',
      source: 'pnpm-lock.yaml importers',
      unreadableReason: undefined,
    },
  )
})

test('readPnpmVirtualStoreEntries and findPnpmInstalledManifest locate virtual store manifests', t => {
  const dir = makeTempDir(t)
  const missingDir = path.join(dir, 'does-not-exist')
  assert.deepEqual(readPnpmVirtualStoreEntries(missingDir), [])

  const storeDir = path.join(dir, 'node_modules', '.pnpm')
  const exactPkgDir = path.join(storeDir, 'foo@1.0.0', 'node_modules', 'foo')
  const peerScopedDir = path.join(
    storeDir,
    '@scope+bar@2.0.0_react@18.3.1',
    'node_modules',
    '@scope',
    'bar',
  )
  const incompleteDir = path.join(storeDir, 'baz@1.0.0', 'node_modules', 'baz')
  mkdirSync(exactPkgDir, { recursive: true })
  mkdirSync(peerScopedDir, { recursive: true })
  mkdirSync(incompleteDir, { recursive: true })

  const exactManifest = path.join(exactPkgDir, 'package.json')
  const scopedManifest = path.join(peerScopedDir, 'package.json')
  writeFileSync(exactManifest, '{"name":"foo"}')
  writeFileSync(scopedManifest, '{"name":"@scope/bar"}')

  const entries = readPnpmVirtualStoreEntries(storeDir)
  assert.equal(entries.length, 3)

  assert.equal(
    findPnpmInstalledManifest({
      name: 'foo',
      storeEntries: entries,
      version: '1.0.0',
      virtualStoreDir: storeDir,
    }),
    exactManifest,
  )
  assert.equal(
    findPnpmInstalledManifest({
      name: '@scope/bar',
      storeEntries: entries,
      version: '2.0.0',
      virtualStoreDir: storeDir,
    }),
    scopedManifest,
  )
  // Matching folder name without package.json returns undefined
  assert.equal(
    findPnpmInstalledManifest({
      name: 'baz',
      storeEntries: entries,
      version: '1.0.0',
      virtualStoreDir: storeDir,
    }),
    undefined,
  )
  // Unmatched package returns undefined
  assert.equal(
    findPnpmInstalledManifest({
      name: 'qux',
      storeEntries: entries,
      version: '1.0.0',
      virtualStoreDir: storeDir,
    }),
    undefined,
  )
})

test('readPnpmManifestDeclaredRange reads dependencies in priority order and reports unreadable manifests', t => {
  const dir = makeTempDir(t)

  const missingPath = path.join(dir, 'missing.json')
  const missingRes = readPnpmManifestDeclaredRange({
    dependencyName: 'dep',
    manifestPath: missingPath,
  })
  assert.equal(missingRes.range, undefined)
  assert.equal(missingRes.source, missingPath)
  assert.match(
    missingRes.unreadableReason ?? '',
    /^its installed manifest could not be read \(/,
  )

  const invalidPath = path.join(dir, 'invalid.json')
  writeFileSync(invalidPath, '{not valid json')
  const invalidRes = readPnpmManifestDeclaredRange({
    dependencyName: 'dep',
    manifestPath: invalidPath,
  })
  assert.equal(invalidRes.range, undefined)
  assert.match(
    invalidRes.unreadableReason ?? '',
    /^its installed manifest could not be read \(/,
  )

  const manifestPath = path.join(dir, 'package.json')
  writeFileSync(
    manifestPath,
    JSON.stringify({
      dependencies: { a: '^1.0.0', nonString: 123 },
      optionalDependencies: null,
      peerDependencies: { b: '>=2.0.0' },
    }),
  )

  assert.deepEqual(
    readPnpmManifestDeclaredRange({
      dependencyName: 'a',
      manifestPath,
    }),
    {
      range: '^1.0.0',
      source: `${manifestPath} dependencies.a`,
      unreadableReason: undefined,
    },
  )
  assert.deepEqual(
    readPnpmManifestDeclaredRange({
      dependencyName: 'b',
      manifestPath,
    }),
    {
      range: '>=2.0.0',
      source: `${manifestPath} peerDependencies.b`,
      unreadableReason: undefined,
    },
  )
  assert.deepEqual(
    readPnpmManifestDeclaredRange({
      dependencyName: 'nonString',
      manifestPath,
    }),
    {
      range: undefined,
      source: manifestPath,
      unreadableReason:
        'its installed manifest declares no range for nonString',
    },
  )

  const optPath = path.join(dir, 'opt.json')
  writeFileSync(
    optPath,
    JSON.stringify({
      dependencies: 'invalid-block',
      optionalDependencies: { opt: '~3.1.0' },
    }),
  )
  assert.deepEqual(
    readPnpmManifestDeclaredRange({
      dependencyName: 'opt',
      manifestPath: optPath,
    }),
    {
      range: '~3.1.0',
      source: `${optPath} optionalDependencies.opt`,
      unreadableReason: undefined,
    },
  )
})
