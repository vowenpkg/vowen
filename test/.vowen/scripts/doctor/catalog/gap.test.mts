import assert from 'node:assert/strict'
import test from 'node:test'

import {
  applyCatalogFixes,
  collectCatalogRefs,
  diagnoseCatalogGaps,
} from '../../../../../.vowen/scripts/doctor/catalog/gap.mts'

test('collectCatalogRefs collects default, named, and overrides catalog refs while ignoring invalid entries', () => {
  const workspaceYaml = [
    'packages:',
    '  - packages/*',
    '',
    'overrides:',
    "  'foo': 'catalog:'",
    "  'bar': 'catalog:default'",
    "  'baz': 'catalog:react17'",
    "  'pinned': '1.2.3'",
  ].join('\n')

  const refs = collectCatalogRefs({
    packageJsons: [
      {
        content: '{ invalid json',
        path: 'packages/broken/package.json',
      },
      {
        content: JSON.stringify({
          dependencies: {
            alpha: 'catalog:',
            beta: 'catalog:default',
            ignoredNum: 42,
            ignoredRange: '^1.0.0',
          },
          devDependencies: 'not-an-object',
          optionalDependencies: {
            gamma: 'catalog:legacy',
          },
          peerDependencies: null,
        }),
        path: 'packages/app/package.json',
      },
    ],
    workspaceYaml,
  })

  assert.deepEqual(refs, [
    {
      catalogName: undefined,
      dep: 'alpha',
      source: 'packages/app/package.json',
    },
    {
      catalogName: undefined,
      dep: 'beta',
      source: 'packages/app/package.json',
    },
    {
      catalogName: 'legacy',
      dep: 'gamma',
      source: 'packages/app/package.json',
    },
    {
      catalogName: undefined,
      dep: 'foo',
      source: 'pnpm-workspace.yaml (overrides)',
    },
    {
      catalogName: undefined,
      dep: 'bar',
      source: 'pnpm-workspace.yaml (overrides)',
    },
    {
      catalogName: 'react17',
      dep: 'baz',
      source: 'pnpm-workspace.yaml (overrides)',
    },
  ])
})

test('diagnoseCatalogGaps reports missing vowenYaml and handles unresolvable refs', () => {
  const workspaceYaml = ['catalog:', '  present: 1.0.0'].join('\n')
  const { findings, fixes } = diagnoseCatalogGaps({
    refs: [
      { catalogName: undefined, dep: 'present', source: 'package.json' },
      { catalogName: undefined, dep: 'missing', source: 'package.json' },
    ],
    vowenYaml: undefined,
    workspaceYaml,
  })

  assert.deepEqual(fixes, [])
  assert.equal(findings.length, 2)
  assert.equal(findings[0]!.fixable, false)
  assert.equal(findings[0]!.where, '.config/pnpm-workspace.vowen.yaml')
  assert.equal(findings[0]!.what, 'Vowen catalog file missing')
  assert.equal(findings[1]!.fixable, false)
  assert.match(findings[1]!.what, /Unknown catalog dep: 'missing'/)
})

test('diagnoseCatalogGaps handles named catalogs, deduplication, optional entries, and colon-containing versions', () => {
  const workspaceYaml = [
    'catalog:',
    '  already: 2.0.0',
    '',
    'catalogs:',
    '  react17:',
    '    react: 17.0.2',
  ].join('\n')

  const vowenYaml = [
    'catalog:',
    '  rolldown: 1.0.0-beta.1',
    "  aliased: 'npm:other@1.2.3'",
    '',
    'catalogOptional:',
    '  optpkg: 3.4.5',
  ].join('\n')

  const { findings, fixes } = diagnoseCatalogGaps({
    refs: [
      { catalogName: undefined, dep: 'already', source: 'a/package.json' },
      { catalogName: undefined, dep: 'rolldown', source: 'a/package.json' },
      // Duplicate default-catalog ref should be deduplicated
      { catalogName: undefined, dep: 'rolldown', source: 'b/package.json' },
      // Optional catalog entry + version with colon (gets quoted)
      { catalogName: undefined, dep: 'optpkg', source: 'a/package.json' },
      { catalogName: undefined, dep: 'aliased', source: 'a/package.json' },
      // Unknown default-catalog dep
      { catalogName: undefined, dep: 'unknown', source: 'a/package.json' },
      // Named-catalog: present, missing entry in existing block, missing block
      { catalogName: 'react17', dep: 'react', source: 'a/package.json' },
      { catalogName: 'react17', dep: 'react-dom', source: 'a/package.json' },
      { catalogName: 'missingCat', dep: 'foo', source: 'a/package.json' },
    ],
    vowenYaml,
    workspaceYaml,
  })

  assert.deepEqual(fixes, [
    { name: 'rolldown', version: '1.0.0-beta.1' },
    { name: 'optpkg', version: '3.4.5' },
    { name: 'aliased', version: "'npm:other@1.2.3'" },
  ])

  assert.equal(findings.length, 6)

  const rolldownFinding = findings[0]!
  assert.equal(rolldownFinding.fixable, true)
  assert.equal(rolldownFinding.where, 'a/package.json')
  assert.match(rolldownFinding.what, /Catalog entry missing: 'rolldown'/)

  const optFinding = findings[1]!
  assert.equal(optFinding.fixable, true)
  assert.match(optFinding.wanted, /'optpkg': 3\.4\.5/)

  const aliasedFinding = findings[2]!
  assert.equal(aliasedFinding.fixable, true)
  assert.match(aliasedFinding.wanted, /'aliased': 'npm:other@1\.2\.3'/)

  const unknownFinding = findings[3]!
  assert.equal(unknownFinding.fixable, false)
  assert.match(unknownFinding.what, /Unknown catalog dep: 'unknown'/)

  const missingNamedEntry = findings[4]!
  assert.equal(missingNamedEntry.fixable, false)
  assert.match(
    missingNamedEntry.what,
    /Named-catalog entry missing: 'react-dom' in catalog 'react17'/,
  )

  const missingNamedBlock = findings[5]!
  assert.equal(missingNamedBlock.fixable, false)
  assert.match(
    missingNamedBlock.what,
    /Named-catalog entry missing: 'foo' in catalog 'missingCat'/,
  )
})

test('applyCatalogFixes splices fixes into workspaceYaml in order', () => {
  const workspaceYaml = ['catalog:', '  alpha: 1.0.0', '  zeta: 2.0.0'].join(
    '\n',
  )

  const unchanged = applyCatalogFixes({ fixes: [], workspaceYaml })
  assert.equal(unchanged, workspaceYaml)

  const updated = applyCatalogFixes({
    fixes: [
      { name: 'beta', version: '1.2.3' },
      { name: 'aliased', version: "'npm:other@1.0.0'" },
    ],
    workspaceYaml,
  })
  assert.equal(
    updated,
    [
      'catalog:',
      "  'aliased': 'npm:other@1.0.0'",
      '  alpha: 1.0.0',
      "  'beta': 1.2.3",
      '  zeta: 2.0.0',
    ].join('\n'),
  )
})
