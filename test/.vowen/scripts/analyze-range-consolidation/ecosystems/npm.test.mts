import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  NPM_PURL_TYPE,
  buildPnpmReadingContext,
  collectNpmRegistryVersions,
  detectNpmEcosystem,
  invertConsumerEdges,
  isNpmRegistryVersion,
  npmEcosystemAdapter,
  readImporterConsumerEvidence,
  readNpmFamilies,
  readPackageConsumerEvidence,
  readPnpmFamilyReading,
  readPnpmFamilyReadings,
} from '../../../../../.vowen/scripts/analyze-range-consolidation/ecosystems/npm.mts'
import { parsePnpmLockfileText } from '../../../../../.vowen/scripts/eco/pnpm-lockfile.mts'

function createTempRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-npm-adapter-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('NPM_PURL_TYPE and isNpmRegistryVersion distinguish registry versions from source pins', () => {
  assert.equal(NPM_PURL_TYPE, 'pkg:npm')
  assert.equal(npmEcosystemAdapter.purlType, 'pkg:npm')
  assert.equal(isNpmRegistryVersion('1.2.3'), true)
  assert.equal(isNpmRegistryVersion('0.0.1-alpha.1'), true)
  assert.equal(isNpmRegistryVersion('link:../pkg'), false)
  assert.equal(isNpmRegistryVersion('https://example.invalid/pkg.tgz'), false)
  assert.equal(
    isNpmRegistryVersion('git+ssh://git@example.invalid/repo'),
    false,
  )
})

test('detectNpmEcosystem checks for package.json in repoRoot', async t => {
  const repoRoot = createTempRepo(t)
  assert.equal(detectNpmEcosystem({ repoRoot }), false)
  assert.equal(await npmEcosystemAdapter.detect({ repoRoot }), false)

  writeFileSync(path.join(repoRoot, 'package.json'), '{"name":"fixture"}\n')
  assert.equal(detectNpmEcosystem({ repoRoot }), true)
  assert.equal(await npmEcosystemAdapter.detect({ repoRoot }), true)
})

test('invertConsumerEdges inverts parent-to-child edges into child-to-parents', () => {
  assert.equal(invertConsumerEdges(new Map()).size, 0)

  const edges = new Map<string, Set<string>>([
    ['a@1.0.0', new Set(['shared@1.0.0', 'only-a@1.0.0'])],
    ['b@2.0.0', new Set(['shared@1.0.0'])],
  ])
  const inverted = invertConsumerEdges(edges)
  assert.deepEqual(
    [...(inverted.get('shared@1.0.0') ?? [])],
    ['a@1.0.0', 'b@2.0.0'],
  )
  assert.deepEqual([...(inverted.get('only-a@1.0.0') ?? [])], ['a@1.0.0'])
  assert.equal(inverted.get('missing@1.0.0'), undefined)
})

test('collectNpmRegistryVersions filters non-registry entries and orders semver versions', () => {
  assert.deepEqual(collectNpmRegistryVersions(undefined), [])
  assert.deepEqual(collectNpmRegistryVersions([]), [])
  assert.deepEqual(
    collectNpmRegistryVersions([
      '2.0.0',
      'link:../local',
      '1.0.0+build.2',
      '1.0.0+build.1',
      'https://example.invalid/foo.tgz',
      '1.2.0',
    ]),
    ['1.0.0+build.1', '1.0.0+build.2', '1.2.0', '2.0.0'],
  )
})

test('readImporterConsumerEvidence handles missing, mismatched, aliased, catalog, and location specifiers', () => {
  const catalogs = new Map([
    ['default', new Map([['chalk', '^5.3.0']])],
    ['tools', new Map([['chalk', '^4.1.2']])],
  ])

  assert.equal(
    readImporterConsumerEvidence({
      catalogs,
      declaration: {
        importer: '.',
        kind: 'dependencies',
        name: 'chalk',
        specifier: '^5.0.0',
        version: undefined,
      },
      familyName: 'chalk',
    }),
    undefined,
  )

  assert.equal(
    readImporterConsumerEvidence({
      catalogs,
      declaration: {
        importer: '.',
        kind: 'dependencies',
        name: 'chalk',
        specifier: '^5.0.0',
        version: '(peer@1.0.0)',
      },
      familyName: 'chalk',
    }),
    undefined,
  )

  assert.equal(
    readImporterConsumerEvidence({
      catalogs,
      declaration: {
        importer: '.',
        kind: 'dependencies',
        name: 'other',
        specifier: '^1.0.0',
        version: '1.0.0',
      },
      familyName: 'chalk',
    }),
    undefined,
  )

  const catalogRow = readImporterConsumerEvidence({
    catalogs,
    declaration: {
      importer: 'packages/app',
      kind: 'devDependencies',
      name: 'chalk',
      specifier: 'catalog:tools',
      version: '4.1.2',
    },
    familyName: 'chalk',
  })
  assert.deepEqual(catalogRow, {
    consumer: 'packages/app (devDependencies chalk)',
    consumerKind: 'importer',
    declaredRange: '^4.1.2',
    rangeSource: 'pnpm-lock.yaml catalogs.tools.chalk.specifier',
    resolvedVersion: '4.1.2',
    unreadableReason: undefined,
  })

  const aliasRow = readImporterConsumerEvidence({
    catalogs,
    declaration: {
      importer: '.',
      kind: 'dependencies',
      name: 'my-chalk',
      specifier: 'npm:chalk@^5.0.0',
      version: 'chalk@5.3.0(supports-color@9.0.0)',
    },
    familyName: 'chalk',
  })
  assert.deepEqual(aliasRow, {
    consumer: '. (dependencies my-chalk)',
    consumerKind: 'importer',
    declaredRange: '^5.0.0',
    rangeSource: 'pnpm-lock.yaml importers',
    resolvedVersion: '5.3.0',
    unreadableReason: undefined,
  })

  const workspaceRow = readImporterConsumerEvidence({
    catalogs,
    declaration: {
      importer: 'packages/cli',
      kind: 'dependencies',
      name: 'chalk',
      specifier: 'workspace:*',
      version: '5.3.0',
    },
    familyName: 'chalk',
  })
  assert.equal(workspaceRow?.declaredRange, undefined)
  assert.match(workspaceRow?.unreadableReason ?? '', /workspace:/)
})

test('readPackageConsumerEvidence prefers lockfile peerDependencies and falls back to virtual store manifest', t => {
  const repoRoot = createTempRepo(t)
  const virtualStoreDir = path.join(repoRoot, 'node_modules', '.pnpm')

  const scopedPkgDir = path.join(
    virtualStoreDir,
    '@scope+parent@1.0.0_peer@2.0.0',
    'node_modules',
    '@scope',
    'parent',
  )
  mkdirSync(scopedPkgDir, { recursive: true })
  writeFileSync(
    path.join(scopedPkgDir, 'package.json'),
    JSON.stringify({
      name: '@scope/parent',
      version: '1.0.0',
      dependencies: { chalk: '^5.0.0' },
    }),
  )

  const missingDepPkgDir = path.join(
    virtualStoreDir,
    'plain@1.0.0',
    'node_modules',
    'plain',
  )
  mkdirSync(missingDepPkgDir, { recursive: true })
  writeFileSync(
    path.join(missingDepPkgDir, 'package.json'),
    JSON.stringify({ name: 'plain', version: '1.0.0' }),
  )

  const storeEntries = ['@scope+parent@1.0.0_peer@2.0.0', 'plain@1.0.0']
  const peerRanges = new Map([
    ['peer-consumer@1.0.0', new Map([['chalk', '>=4.0.0']])],
  ])

  assert.deepEqual(
    readPackageConsumerEvidence({
      consumerDepPath: 'peer-consumer@1.0.0',
      familyName: 'chalk',
      peerRanges,
      resolvedVersion: '5.3.0',
      storeEntries,
      virtualStoreDir,
    }),
    {
      consumer: 'peer-consumer@1.0.0',
      consumerKind: 'package',
      declaredRange: '>=4.0.0',
      rangeSource:
        'pnpm-lock.yaml packages.peer-consumer@1.0.0.peerDependencies.chalk',
      resolvedVersion: '5.3.0',
      unreadableReason: undefined,
    },
  )

  const manifestRow = readPackageConsumerEvidence({
    consumerDepPath: '@scope/parent@1.0.0',
    familyName: 'chalk',
    peerRanges,
    resolvedVersion: '5.3.0',
    storeEntries,
    virtualStoreDir,
  })
  assert.equal(manifestRow.declaredRange, '^5.0.0')
  assert.equal(manifestRow.unreadableReason, undefined)
  assert.match(manifestRow.rangeSource, /dependencies\.chalk$/)

  const absentDepRow = readPackageConsumerEvidence({
    consumerDepPath: 'plain@1.0.0',
    familyName: 'chalk',
    peerRanges,
    resolvedVersion: '5.3.0',
    storeEntries,
    virtualStoreDir,
  })
  assert.equal(absentDepRow.declaredRange, undefined)
  assert.match(
    absentDepRow.unreadableReason ?? '',
    /declares no range for chalk/,
  )

  const notInstalledRow = readPackageConsumerEvidence({
    consumerDepPath: 'ghost@1.0.0',
    familyName: 'chalk',
    peerRanges,
    resolvedVersion: '4.1.2',
    storeEntries,
    virtualStoreDir,
  })
  assert.equal(notInstalledRow.declaredRange, undefined)
  assert.equal(notInstalledRow.rangeSource, virtualStoreDir)
  assert.match(
    notInstalledRow.unreadableReason ?? '',
    /not installed in the virtual store/,
  )

  const unparsableDepPathRow = readPackageConsumerEvidence({
    consumerDepPath: 'not-a-dep-path',
    familyName: 'chalk',
    peerRanges,
    resolvedVersion: '4.1.2',
    storeEntries,
    virtualStoreDir,
  })
  assert.equal(unparsableDepPathRow.declaredRange, undefined)
  assert.equal(unparsableDepPathRow.rangeSource, virtualStoreDir)
})

const FIXTURE_LOCKFILE = [
  "lockfileVersion: '9.0'",
  '',
  'overrides:',
  '  chalk: 5.3.0',
  '',
  'catalogs:',
  '  default:',
  '    chalk:',
  '      specifier: ^5.0.0',
  '      version: 5.3.0',
  '',
  'importers:',
  '  .:',
  '    dependencies:',
  '      chalk:',
  '        specifier: catalog:',
  '        version: 5.3.0',
  '      helper:',
  '        specifier: ^1.0.0',
  '        version: 1.0.0',
  '      singleton:',
  '        specifier: ^1.0.0',
  '        version: 1.0.0',
  '      local-pkg:',
  '        specifier: link:../local-pkg',
  '        version: link:../local-pkg',
  '',
  'packages:',
  '  chalk@4.1.2:',
  '    resolution: {integrity: sha512-aaa}',
  '  chalk@5.3.0:',
  '    resolution: {integrity: sha512-bbb}',
  '  helper@1.0.0:',
  '    resolution: {integrity: sha512-ccc}',
  '    peerDependencies:',
  '      chalk: ^4.1.0',
  '  singleton@1.0.0:',
  '    resolution: {integrity: sha512-ddd}',
  '',
  'snapshots:',
  '  chalk@4.1.2: {}',
  '  chalk@5.3.0: {}',
  '  helper@1.0.0:',
  '    dependencies:',
  '      chalk: 4.1.2',
  '  singleton@1.0.0: {}',
  '',
].join('\n')

test('buildPnpmReadingContext, readPnpmFamilyReading, and readPnpmFamilyReadings extract duplicated families', t => {
  const repoRoot = createTempRepo(t)
  const graph = parsePnpmLockfileText(FIXTURE_LOCKFILE)
  const context = buildPnpmReadingContext({ graph, repoRoot })

  assert.equal(context.overriddenNames.has('chalk'), true)
  assert.deepEqual(context.storeEntries, [])

  const readings = readPnpmFamilyReadings({ graph, repoRoot })
  assert.equal(readings.length, 1)
  const chalkReading = readings[0]!
  assert.equal(chalkReading.evidence.name, 'chalk')
  assert.deepEqual(chalkReading.evidence.resolvedVersions, ['4.1.2', '5.3.0'])
  assert.equal(chalkReading.input.hasOverride, true)
  assert.equal(chalkReading.evidence.consumers.length, 2)
  assert.equal(
    chalkReading.evidence.consumers[0]?.consumer,
    '. (dependencies chalk)',
  )
  assert.equal(chalkReading.evidence.consumers[1]?.consumer, 'helper@1.0.0')
  assert.equal(chalkReading.evidence.consumers[1]?.declaredRange, '^4.1.0')
  assert.equal(Object.getPrototypeOf(chalkReading.input.consumers[0]), null)

  // Reading a family with a version that has no package consumers hits the `parents ?? []` path.
  const customReading = readPnpmFamilyReading({
    context,
    name: 'chalk',
    resolvedVersions: ['5.3.0', '6.0.0'],
  })
  assert.equal(customReading.evidence.consumers.length, 1)
})

test('readNpmFamilies and npmEcosystemAdapter handle missing lockfile and valid lockfile', async t => {
  const emptyRepo = createTempRepo(t)
  const missingRead = readNpmFamilies({ repoRoot: emptyRepo })
  assert.equal(missingRead.ok, false)
  if (!missingRead.ok) {
    assert.match(missingRead.reason, /cannot read the pnpm lockfile/)
    assert.match(missingRead.reason, /pnpm install/)
  }

  const adapterMissingRead = await npmEcosystemAdapter.readFamilies({
    repoRoot: emptyRepo,
  })
  assert.equal(adapterMissingRead.ok, false)

  const adapterMissingAudit = await npmEcosystemAdapter.auditOverrides?.({
    repoRoot: emptyRepo,
  })
  assert.equal(adapterMissingAudit?.ok, false)

  const validRepo = createTempRepo(t)
  writeFileSync(path.join(validRepo, 'pnpm-lock.yaml'), FIXTURE_LOCKFILE)

  const validRead = readNpmFamilies({ repoRoot: validRepo })
  assert.equal(validRead.ok, true)
  if (validRead.ok) {
    assert.equal(validRead.readings.length, 1)
    assert.equal(validRead.readings[0]?.evidence.name, 'chalk')
  }

  const adapterValidRead = await npmEcosystemAdapter.readFamilies({
    repoRoot: validRepo,
  })
  assert.equal(adapterValidRead.ok, true)

  const adapterValidAudit = await npmEcosystemAdapter.auditOverrides?.({
    repoRoot: validRepo,
  })
  assert.equal(adapterValidAudit?.ok, true)
  if (adapterValidAudit?.ok) {
    assert.equal(adapterValidAudit.rows.length, 1)
    assert.equal(adapterValidAudit.rows[0]?.entry.name, 'chalk')
  }
})
