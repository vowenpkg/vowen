import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  auditNpmOverrides,
  collectNpmOverrideRoster,
  readNpmOverrideAuditRows,
  readVowenCanonicalOverrides,
  resolveNpmOverridePin,
} from '../../../../../.vowen/scripts/analyze-range-consolidation/ecosystems/npm-override-audit.mts'
import { parsePnpmLockfileText } from '../../../../../.vowen/scripts/eco/pnpm-lockfile.mts'
import {
  resolveOverridePinManifestPath,
  resolvePnpmLockPath,
} from '../../../../../.vowen/scripts/paths.mts'

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-override-audit-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

test('resolveNpmOverridePin handles direct versions, ranges, and npm: aliases', () => {
  assert.deepEqual(
    resolveNpmOverridePin({ name: 'lodash', value: '4.17.21' }),
    {
      pinnedVersion: '4.17.21',
      redirectsToOtherPackage: false,
    },
  )
  assert.deepEqual(
    resolveNpmOverridePin({ name: 'lodash', value: '^4.17.21' }),
    {
      pinnedVersion: undefined,
      redirectsToOtherPackage: false,
    },
  )
  assert.deepEqual(
    resolveNpmOverridePin({ name: 'lodash', value: 'catalog:' }),
    {
      pinnedVersion: undefined,
      redirectsToOtherPackage: false,
    },
  )
  assert.deepEqual(
    resolveNpmOverridePin({ name: 'gopd', value: 'npm:@scope/gopd@1.0.7' }),
    {
      pinnedVersion: '1.0.7',
      redirectsToOtherPackage: true,
    },
  )
  assert.deepEqual(
    resolveNpmOverridePin({ name: 'gopd', value: 'npm:gopd@1.2.0' }),
    {
      pinnedVersion: '1.2.0',
      redirectsToOtherPackage: false,
    },
  )
  assert.deepEqual(
    resolveNpmOverridePin({ name: 'gopd', value: 'npm:alt-gopd@^1.0.0' }),
    {
      pinnedVersion: undefined,
      redirectsToOtherPackage: true,
    },
  )
})

test('readVowenCanonicalOverrides returns empty map when absent and parses manifest when present', t => {
  const dir = makeTempDir(t)
  const missingPath = path.join(dir, 'catalog-overrides.mts')
  assert.equal(readVowenCanonicalOverrides(missingPath).size, 0)

  writeFileSync(
    missingPath,
    [
      'export const VOWEN_CANONICAL_OVERRIDES = {',
      "  'lodash': '4.17.21',",
      "  'semver@>=5.0.0 <7.6.0': '7.6.0',",
      '}',
    ].join('\n'),
  )
  const parsed = readVowenCanonicalOverrides(missingPath)
  assert.equal(parsed.get('lodash'), '4.17.21')
  assert.equal(parsed.get('semver@>=5.0.0 <7.6.0'), '7.6.0')
})

test('collectNpmOverrideRoster merges canonical and lockfile maps, lets applied win, and skips invalid keys', () => {
  const canonicalOverrides = new Map<string, string>([
    ['unapplied-pkg', '1.0.0'],
    ['shared-pkg@^1.0.0', '1.2.0'],
    ['@invalid-key', '1.0.0'],
  ])
  const lockfileOverrides = new Map<string, string>([
    ['shared-pkg@^1.0.0', '1.2.3'],
    ['repo-only', 'npm:other-pkg@2.0.0'],
  ])

  const roster = collectNpmOverrideRoster({
    canonicalOverrides,
    lockfileOverrides,
  })
  assert.deepEqual(
    roster.map(entry => ({
      appliedToTree: entry.appliedToTree,
      key: entry.key,
      name: entry.name,
      origin: entry.origin,
      pinnedVersion: entry.pinnedVersion,
      redirectsToOtherPackage: entry.redirectsToOtherPackage,
      scopeRange: entry.scopeRange,
      value: entry.value,
    })),
    [
      {
        appliedToTree: true,
        key: 'repo-only',
        name: 'repo-only',
        origin: 'repo-specific',
        pinnedVersion: '2.0.0',
        redirectsToOtherPackage: true,
        scopeRange: undefined,
        value: 'npm:other-pkg@2.0.0',
      },
      {
        appliedToTree: true,
        key: 'shared-pkg@^1.0.0',
        name: 'shared-pkg',
        origin: 'vowen-canonical',
        pinnedVersion: '1.2.3',
        redirectsToOtherPackage: false,
        scopeRange: '^1.0.0',
        value: '1.2.3',
      },
      {
        appliedToTree: false,
        key: 'unapplied-pkg',
        name: 'unapplied-pkg',
        origin: 'vowen-canonical',
        pinnedVersion: '1.0.0',
        redirectsToOtherPackage: false,
        scopeRange: undefined,
        value: '1.0.0',
      },
    ],
  )
})

test('readNpmOverrideAuditRows classifies retirable, load-bearing, and unproven entries from lockfile graph', t => {
  const dir = makeTempDir(t)
  const lockText = [
    "lockfileVersion: '9.0'",
    '',
    'overrides:',
    "  'retirable-pkg': '1.0.0'",
    "  'forced-pkg': '2.0.0'",
    "  'alias-pkg': 'npm:replacement@1.0.0'",
    "  'unused-pkg': '3.0.0'",
    '',
    'importers:',
    '  .:',
    '    dependencies:',
    '      retirable-pkg:',
    '        specifier: ^1.0.0',
    '        version: 1.0.0',
    '      forced-pkg:',
    '        specifier: ^1.0.0',
    '        version: 2.0.0',
    '',
    'packages:',
    '  retirable-pkg@1.0.0:',
    '    resolution: {integrity: sha512-aaa}',
    '  forced-pkg@2.0.0:',
    '    resolution: {integrity: sha512-bbb}',
    '',
    'snapshots:',
    '  retirable-pkg@1.0.0: {}',
    '  forced-pkg@2.0.0: {}',
  ].join('\n')

  const graph = parsePnpmLockfileText(lockText)
  const canonicalOverrides = new Map<string, string>([
    ['canonical-unapplied', '1.0.0'],
    ['retirable-pkg', '1.0.0'],
  ])

  const rows = readNpmOverrideAuditRows({
    canonicalOverrides,
    graph,
    repoRoot: dir,
  })

  const byKey = new Map(rows.map(row => [row.entry.key, row]))
  assert.deepEqual(
    rows.map(row => row.entry.key),
    [
      'alias-pkg',
      'canonical-unapplied',
      'forced-pkg',
      'retirable-pkg',
      'unused-pkg',
    ],
  )

  assert.equal(byKey.get('alias-pkg')?.auditClass, 'load-bearing')
  assert.equal(byKey.get('alias-pkg')?.provenBy, 'alias-redirect')

  assert.equal(byKey.get('canonical-unapplied')?.auditClass, 'unproven')
  assert.equal(
    byKey.get('canonical-unapplied')?.entry.origin,
    'vowen-canonical',
  )

  assert.equal(byKey.get('forced-pkg')?.auditClass, 'load-bearing')
  assert.equal(byKey.get('forced-pkg')?.provenBy, 'forced-consumer')

  assert.equal(byKey.get('retirable-pkg')?.auditClass, 'retirable')
  assert.equal(byKey.get('retirable-pkg')?.provenBy, 'single-declared-range')
  assert.equal(byKey.get('retirable-pkg')?.entry.origin, 'vowen-canonical')

  assert.equal(byKey.get('unused-pkg')?.auditClass, 'unproven')
})

test('auditNpmOverrides fails loudly on missing lockfile or unreadable canonical manifest and succeeds on valid repo', t => {
  const missingRepo = makeTempDir(t)
  const missingResult = auditNpmOverrides({ repoRoot: missingRepo })
  assert.equal(missingResult.ok, false)
  if (!missingResult.ok) {
    assert.match(missingResult.reason, /^cannot read the pnpm lockfile/)
    assert.match(missingResult.reason, /absent/)
  }

  const badManifestRepo = makeTempDir(t)
  writeFileSync(
    resolvePnpmLockPath(badManifestRepo),
    ["lockfileVersion: '9.0'", 'overrides:', "  'lodash': '4.17.21'"].join(
      '\n',
    ),
  )
  // Create a directory at the manifest path so existsSync is true and readFileSync throws EISDIR
  mkdirSync(resolveOverridePinManifestPath(badManifestRepo), {
    recursive: true,
  })
  const badManifestResult = auditNpmOverrides({ repoRoot: badManifestRepo })
  assert.equal(badManifestResult.ok, false)
  if (!badManifestResult.ok) {
    assert.match(
      badManifestResult.reason,
      /^cannot read the VOWEN_CANONICAL_OVERRIDES pin manifest/,
    )
  }

  const validRepo = makeTempDir(t)
  writeFileSync(
    resolvePnpmLockPath(validRepo),
    [
      "lockfileVersion: '9.0'",
      'overrides:',
      "  'lodash': '4.17.21'",
      'importers:',
      '  .:',
      '    dependencies:',
      '      lodash:',
      '        specifier: ^4.17.21',
      '        version: 4.17.21',
      'packages:',
      '  lodash@4.17.21:',
      '    resolution: {integrity: sha512-aaa}',
      'snapshots:',
      '  lodash@4.17.21: {}',
    ].join('\n'),
  )
  const manifestPath = resolveOverridePinManifestPath(validRepo)
  mkdirSync(path.dirname(manifestPath), { recursive: true })
  writeFileSync(
    manifestPath,
    [
      'export const VOWEN_CANONICAL_OVERRIDES = {',
      "  'lodash': '4.17.21',",
      '}',
    ].join('\n'),
  )

  const okResult = auditNpmOverrides({ repoRoot: validRepo })
  assert.equal(okResult.ok, true)
  if (okResult.ok) {
    assert.equal(okResult.rows.length, 1)
    assert.equal(okResult.rows[0]?.entry.key, 'lodash')
    assert.equal(okResult.rows[0]?.entry.origin, 'vowen-canonical')
    assert.equal(okResult.rows[0]?.auditClass, 'retirable')
  }
})
