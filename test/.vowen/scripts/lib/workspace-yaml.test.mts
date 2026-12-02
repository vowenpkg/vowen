import assert from 'node:assert/strict'
import test from 'node:test'

import {
  findYamlBlockEnd,
  hasVersioningGroups,
  parseCatalogBlock,
  parseListBlock,
  parseNamedCatalogs,
  removeCatalogEntry,
  spliceCatalogEntry,
} from '../../../../.vowen/scripts/lib/workspace-yaml.mts'

test('parseCatalogBlock parses default catalog block with quotes, comments, and blanks', () => {
  const yaml = [
    'packages:',
    "  - 'packages/*'",
    '',
    '# top-level comment before catalog',
    'catalog:',
    '  # https://github.com/owner/repo',
    "  '@scope/pkg': '^1.2.3' # trailing comment",
    '  "quoted-double": "2.0.0"',
    '',
    '# unindented comment inside catalog block',
    '  bare-pkg: 3.4.5',
    '  not-an-entry-line',
    '',
    'overrides:',
    "  'other-pkg': '9.9.9'",
  ].join('\r\n')

  assert.deepEqual(parseCatalogBlock(yaml), {
    '@scope/pkg': '^1.2.3',
    'bare-pkg': '3.4.5',
    'quoted-double': '2.0.0',
  })

  assert.deepEqual(parseCatalogBlock(yaml, { blockKey: 'overrides' }), {
    'other-pkg': '9.9.9',
  })

  assert.deepEqual(parseCatalogBlock(yaml, { blockKey: 'missing' }), {})
})

test('parseListBlock parses bullet items and stops at next top-level key', () => {
  const yaml = [
    'catalog:',
    '  react: 19.0.0',
    '',
    'packages:',
    '  # indented comment',
    '',
    "  - 'packages/*' # workspace packages",
    '  - "apps/*"',
    '  - tools/*',
    "  - '!**/test/**'",
    '  not-a-bullet',
    '# unindented comment stays inside block',
    '  - extras/*',
    '',
    'overrides:',
    '  - should-not-appear',
  ].join('\n')

  assert.deepEqual(parseListBlock(yaml, { blockKey: 'packages' }), [
    'packages/*',
    'apps/*',
    'tools/*',
    '!**/test/**',
    'extras/*',
  ])

  assert.deepEqual(parseListBlock(yaml, { blockKey: 'missing' }), [])
})

test('parseNamedCatalogs parses nested named catalogs and ignores out-of-scope lines', () => {
  const yaml = [
    'packages:',
    '  - apps/*',
    '',
    'catalogs:',
    '    orphan-entry: 1.0.0',
    '',
    '  react17:',
    '    # comment inside named catalog',
    '    react: ^17.0.2 # pin',
    "    'react-dom': '17.0.2'",
    '  "next14":',
    '    next: 14.2.0',
    '',
    'catalog:',
    '  react: 19.0.0',
  ].join('\n')

  assert.deepEqual(parseNamedCatalogs(yaml), {
    next14: {
      next: '14.2.0',
    },
    react17: {
      react: '^17.0.2',
      'react-dom': '17.0.2',
    },
  })
})

test('spliceCatalogEntry creates catalog block when absent', () => {
  const result = spliceCatalogEntry('packages:\n  - apps/*', 'zod', '3.23.0')
  assert.equal(result, "catalog:\n  'zod': 3.23.0\n\npackages:\n  - apps/*")
})

test('spliceCatalogEntry updates existing entry in place and no-ops when unchanged', () => {
  const yaml = [
    'catalog:',
    '  alpha: 1.0.0',
    "  'beta.pkg': 2.0.0",
    '',
    'overrides:',
    '  alpha: 0.9.0',
  ].join('\n')

  assert.equal(spliceCatalogEntry(yaml, 'alpha', '1.0.0'), yaml)

  assert.equal(
    spliceCatalogEntry(yaml, 'beta.pkg', '2.1.0'),
    [
      'catalog:',
      '  alpha: 1.0.0',
      "  'beta.pkg': 2.1.0",
      '',
      'overrides:',
      '  alpha: 0.9.0',
    ].join('\n'),
  )
})

test('spliceCatalogEntry inserts alphabetically, respects doc comments, and skips trailing preamble', () => {
  const yaml = [
    'catalog:',
    '  # doc line 1',
    '  # doc line 2',
    '  delta: 1.0.0',
    '  unparsed-line-without-colon',
    '  zeta: 2.0.0',
    '',
    '# unindented preamble for overrides',
    'overrides:',
    '  foo: 1.0.0',
  ].join('\n')

  const insertedBeforeDoc = spliceCatalogEntry(yaml, 'charlie', '0.5.0')
  assert.equal(
    insertedBeforeDoc,
    [
      'catalog:',
      "  'charlie': 0.5.0",
      '  # doc line 1',
      '  # doc line 2',
      '  delta: 1.0.0',
      '  unparsed-line-without-colon',
      '  zeta: 2.0.0',
      '',
      '# unindented preamble for overrides',
      'overrides:',
      '  foo: 1.0.0',
    ].join('\n'),
  )

  const insertedAtEnd = spliceCatalogEntry(yaml, 'zzz', '9.0.0')
  assert.equal(
    insertedAtEnd,
    [
      'catalog:',
      '  # doc line 1',
      '  # doc line 2',
      '  delta: 1.0.0',
      '  unparsed-line-without-colon',
      '  zeta: 2.0.0',
      "  'zzz': 9.0.0",
      '',
      '# unindented preamble for overrides',
      'overrides:',
      '  foo: 1.0.0',
    ].join('\n'),
  )
})

test('findYamlBlockEnd finds blank line, top-level key, or EOF', () => {
  assert.equal(findYamlBlockEnd(['catalog:', '  a: 1', '', '  b: 2'], 0), 2)
  assert.equal(findYamlBlockEnd(['catalog:', '  a: 1', 'packages:'], 0), 2)
  assert.equal(findYamlBlockEnd(['catalog:', '  a: 1'], 0), 2)
})

test('removeCatalogEntry removes matching entry and no-ops when missing', () => {
  const noCatalog = 'packages:\n  - apps/*'
  assert.equal(removeCatalogEntry(noCatalog, 'react'), noCatalog)

  const yaml = [
    'catalog:',
    "  '@types/node': ^22.0.0",
    '  react: ^19.0.0',
    '',
    'overrides:',
    '  react: ^18.0.0',
  ].join('\n')

  assert.equal(removeCatalogEntry(yaml, 'missing'), yaml)
  assert.equal(
    removeCatalogEntry(yaml, '@types/node'),
    ['catalog:', '  react: ^19.0.0', '', 'overrides:', '  react: ^18.0.0'].join(
      '\n',
    ),
  )
})

test('hasVersioningGroups handles valid, empty, and invalid configurations', () => {
  assert.equal(hasVersioningGroups(null), false)
  assert.equal(hasVersioningGroups(undefined), false)
  assert.equal(hasVersioningGroups({}), false)
  assert.equal(hasVersioningGroups({ versioning: {} }), false)
  assert.equal(hasVersioningGroups({ versioning: { fixed: [[]] } }), false)
  assert.equal(
    hasVersioningGroups({
      versioning: { epics: [{ lead: 'pkg-a', packages: [] }] },
    }),
    false,
  )

  assert.equal(
    hasVersioningGroups({ versioning: { fixed: [['pkg-a', 'pkg-b']] } }),
    true,
  )
  assert.equal(
    hasVersioningGroups({
      versioning: { epics: [{ lead: 'pkg-a', packages: ['pkg-b'] }] },
    }),
    true,
  )

  assert.throws(
    () => hasVersioningGroups('invalid'),
    new TypeError(
      'Invalid workspace configuration; expected an object in pnpm-workspace.yaml. Fix the workspace mapping.',
    ),
  )
  assert.throws(
    () => hasVersioningGroups([]),
    /Invalid workspace configuration/,
  )

  assert.throws(
    () => hasVersioningGroups({ versioning: [] }),
    new TypeError(
      'Invalid versioning mapping in pnpm-workspace.yaml; expected an object. Fix the workspace configuration.',
    ),
  )

  assert.throws(
    () => hasVersioningGroups({ versioning: { fixed: 'bad' } }),
    new TypeError(
      'Invalid versioning.fixed in pnpm-workspace.yaml; expected string arrays. Fix the fixed groups.',
    ),
  )
  assert.throws(
    () => hasVersioningGroups({ versioning: { fixed: [['  ']] } }),
    /Invalid versioning\.fixed/,
  )

  assert.throws(
    () => hasVersioningGroups({ versioning: { epics: 'bad' } }),
    new TypeError(
      'Invalid versioning.epics in pnpm-workspace.yaml; expected lead and packages. Fix the epic groups.',
    ),
  )
  assert.throws(
    () =>
      hasVersioningGroups({
        versioning: { epics: [{ lead: ' ', packages: ['a'] }] },
      }),
    /Invalid versioning\.epics/,
  )
  assert.throws(
    () =>
      hasVersioningGroups({
        versioning: { epics: [{ lead: 'a', packages: [123] }] },
      }),
    /Invalid versioning\.epics/,
  )
})
