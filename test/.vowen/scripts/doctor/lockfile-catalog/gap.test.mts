import assert from 'node:assert/strict'
import test from 'node:test'

import {
  diagnoseLockfileCatalogDrift,
  parseLockfileCatalogs,
  unquoteScalar,
} from '../../../../../.vowen/scripts/doctor/lockfile-catalog/gap.mts'

test('unquoteScalar trims and strips one matching layer of single or double quotes', () => {
  assert.equal(unquoteScalar("  '1.2.3'  "), '1.2.3')
  assert.equal(unquoteScalar('  "^4.0.0" '), '^4.0.0')
  assert.equal(unquoteScalar('  5.0.0  '), '5.0.0')
  assert.equal(unquoteScalar('""'), '')
  assert.equal(unquoteScalar("''"), '')
  assert.equal(unquoteScalar("'"), "'")
  assert.equal(unquoteScalar(`'mismatched"`), `'mismatched"`)
})

test('parseLockfileCatalogs returns empty object when no catalogs block exists', () => {
  const yaml = [
    "lockfileVersion: '9.0'",
    '',
    'importers:',
    '  .:',
    '    dependencies: {}',
  ].join('\n')

  assert.deepEqual(structuredClone(parseLockfileCatalogs(yaml)), {})
})

test('parseLockfileCatalogs parses default and named catalogs and stops at next top-level key', () => {
  const yaml = [
    "lockfileVersion: '9.0'",
    '',
    'catalogs:',
    '    orphanedDep:',
    '      specifier: 9.9.9',
    '  strayLineNotACatalog',
    '  default:',
    '    oxlint:',
    '      specifier: ^1.0.0',
    '      version: 1.0.0',
    '',
    "    '@scope/pkg':",
    "      specifier: '2.3.4'",
    '      version: 2.3.4',
    "  'tools':",
    '    tsx:',
    '      specifier: "^4.19.0"',
    '      version: 4.19.0',
    'importers:',
    '  .:',
    '    dependencies:',
    '      ignored:',
    '        specifier: 0.0.1',
  ].join('\r\n')

  assert.deepEqual(structuredClone(parseLockfileCatalogs(yaml)), {
    default: {
      '@scope/pkg': '2.3.4',
      oxlint: '^1.0.0',
    },
    tools: {
      tsx: '^4.19.0',
    },
  })
})

test('diagnoseLockfileCatalogDrift returns empty when synced, forwarded, or unreferenced', () => {
  const workspaceYaml = [
    'catalog:',
    '  oxlint: ^1.0.0',
    '  forwarded: catalog:tools',
    '  unreferenced: ^3.0.0',
    '',
    'catalogs:',
    '  tools:',
    '    tsx: ^4.19.0',
    '    unusedTool: ^1.0.0',
  ].join('\n')

  const lockfileYaml = [
    'catalogs:',
    '  default:',
    '    oxlint:',
    '      specifier: ^1.0.0',
    '    forwarded:',
    '      specifier: ^4.19.0',
    '  tools:',
    '    tsx:',
    '      specifier: ^4.19.0',
  ].join('\n')

  assert.deepEqual(
    diagnoseLockfileCatalogDrift({ lockfileYaml, workspaceYaml }),
    [],
  )
})

test('diagnoseLockfileCatalogDrift reports drift in default and named catalogs sorted by dep and catalog', () => {
  const workspaceYaml = [
    'catalog:',
    '  zod: ^3.24.0',
    '  alpha: ^2.0.0',
    '',
    'catalogs:',
    '  zCatalog:',
    '    vitest: ^3.1.0',
    '  aCatalog:',
    '    oxfmt: ^0.57.0',
  ].join('\n')

  const lockfileYaml = [
    'catalogs:',
    '  default:',
    '    alpha:',
    '      specifier: ^1.0.0',
    '    zod:',
    '      specifier: ^3.23.0',
    '  aCatalog:',
    '    oxfmt:',
    '      specifier: ^0.48.0',
    '  zCatalog:',
    '    vitest:',
    '      specifier: ^3.0.0',
  ].join('\n')

  const findings = diagnoseLockfileCatalogDrift({ lockfileYaml, workspaceYaml })
  assert.equal(findings.length, 4)

  assert.equal(findings[0]!.fixable, false)
  assert.equal(findings[0]!.where, "pnpm-workspace.yaml catalog: 'alpha'")
  assert.equal(
    findings[0]!.what,
    "Lockfile catalog drift: 'alpha' (catalog 'default') is out of sync with pnpm-lock.yaml",
  )
  assert.equal(
    findings[0]!.saw,
    "catalog pins 'alpha': ^2.0.0 but pnpm-lock.yaml resolved it as ^1.0.0",
  )
  assert.equal(
    findings[0]!.wanted,
    "pnpm-lock.yaml catalogs.default.'alpha' specifier == ^2.0.0",
  )
  assert.match(findings[0]!.fix, /Run `pnpm install`/)

  assert.equal(findings[1]!.where, "pnpm-workspace.yaml catalog: 'zod'")
  assert.equal(
    findings[2]!.where,
    "pnpm-workspace.yaml catalogs.aCatalog.'oxfmt'",
  )
  assert.equal(
    findings[3]!.where,
    "pnpm-workspace.yaml catalogs.zCatalog.'vitest'",
  )
})
